import { Pool, types, type PoolClient } from 'pg';
import { translateSql } from './sql';
import type { Db, DbRunResult, DbStatement } from './types';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

const STATEMENT_TIMEOUT_MS = Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 15000);

function configureTypeParsers(): void {
  // pg 默认把 int8(bigint) 与 numeric 返回为字符串；COUNT/SUM 等聚合结果统一转成数字
  types.setTypeParser(20, (value) => Number.parseInt(value, 10));
  types.setTypeParser(1700, (value) => Number.parseFloat(value));
}

configureTypeParsers();

function makeStatement<TRow>(executor: Queryable, sql: string): DbStatement<TRow> {
  const execute = async (params: unknown[]) => {
    const { text, values } = translateSql(sql, params);
    return executor.query(text, values);
  };
  return {
    get: async <T = TRow>(...params: unknown[]) => {
      const result = await execute(params);
      return result.rows[0] as T | undefined;
    },
    all: async <T = TRow>(...params: unknown[]) => {
      const result = await execute(params);
      return result.rows as T[];
    },
    run: async (...params: unknown[]): Promise<DbRunResult> => {
      const result = await execute(params);
      return { changes: result.rowCount ?? 0 };
    },
  };
}

/** 绑定到单个连接的事务视图 */
class PostgresTransaction implements Db {
  readonly dialect = 'postgres' as const;
  readonly supportsSnapshots = false;

  constructor(private readonly client: PoolClient) {}

  prepare<TRow = Record<string, unknown>>(sql: string): DbStatement<TRow> {
    return makeStatement<TRow>(this.client, sql);
  }

  async exec(sql: string): Promise<void> {
    await this.client.query(sql);
  }

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // 不支持嵌套事务，沿用当前事务连接
    return fn(this);
  }

  async close(): Promise<void> {
    this.client.release();
  }
}

export class PostgresDb implements Db {
  readonly dialect = 'postgres' as const;
  readonly supportsSnapshots = false;

  constructor(private readonly pool: Pool) {}

  prepare<TRow = Record<string, unknown>>(sql: string): DbStatement<TRow> {
    return makeStatement<TRow>(this.pool, sql);
  }

  async exec(sql: string): Promise<void> {
    // 无参数时 node-postgres 走 simple query，可执行多条语句（迁移文件）
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx = new PostgresTransaction(client);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // 回滚失败时保留原始错误
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function createPostgresDb(connectionString: string): Db {
  const pool = new Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX ?? 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  });
  // 空闲连接出错时避免未捕获的 error 事件导致进程退出
  pool.on('error', (error) => {
    console.error('postgres idle client error', error);
  });
  return new PostgresDb(pool);
}
