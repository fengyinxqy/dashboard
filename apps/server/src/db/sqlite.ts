import { DatabaseSync } from 'node:sqlite';
import type { Db, DbRunResult, DbStatement } from './types';

interface RawStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint };
}

type Executor = <T>(task: () => T) => Promise<T>;

function makeStatement<TRow>(raw: DatabaseSync, sql: string, exec: Executor): DbStatement<TRow> {
  const prepare = (): RawStatement => raw.prepare(sql) as unknown as RawStatement;
  return {
    get: <T = TRow>(...params: unknown[]) => exec(() => prepare().get(...params) as T | undefined),
    all: <T = TRow>(...params: unknown[]) => exec(() => prepare().all(...params) as T[]),
    run: (...params: unknown[]) => exec((): DbRunResult => ({ changes: Number(prepare().run(...params).changes) })),
  };
}

/** 事务内的视图：语句直接在当前连接上执行，不再排队，避免与事务本身互相等待 */
class SqliteTransaction implements Db {
  readonly dialect = 'sqlite' as const;
  readonly supportsSnapshots = true;

  constructor(private readonly raw: DatabaseSync) {}

  private direct = <T>(task: () => T): Promise<T> => {
    try {
      return Promise.resolve(task());
    } catch (error) {
      return Promise.reject(error);
    }
  };

  prepare<TRow = Record<string, unknown>>(sql: string): DbStatement<TRow> {
    return makeStatement<TRow>(this.raw, sql, this.direct);
  }

  exec(sql: string): Promise<void> {
    return this.direct(() => {
      this.raw.exec(sql);
    });
  }

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // 不支持嵌套事务，沿用当前事务连接
    return fn(this);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * SQLite 驱动：底层为同步 API，这里统一包装为异步接口。
 * 所有操作经同一个 Promise 队列串行执行，保证事务内的 BEGIN/COMMIT
 * 不会被并发请求的语句穿插（单连接下语句会混入未提交事务）。
 */
export class SqliteDb implements Db {
  readonly dialect = 'sqlite' as const;
  readonly supportsSnapshots = true;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly txView: SqliteTransaction;

  constructor(private readonly raw: DatabaseSync) {
    this.txView = new SqliteTransaction(raw);
  }

  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  prepare<TRow = Record<string, unknown>>(sql: string): DbStatement<TRow> {
    return makeStatement<TRow>(this.raw, sql, (task) => this.enqueue(task));
  }

  exec(sql: string): Promise<void> {
    return this.enqueue(() => {
      this.raw.exec(sql);
    });
  }

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.raw.exec('BEGIN');
      try {
        const result = await fn(this.txView);
        this.raw.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.raw.exec('ROLLBACK');
        } catch {
          // 回滚失败时保留原始错误
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.enqueue(() => {
      try {
        this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // 内存库或非 WAL 模式下忽略
      }
      this.raw.close();
    });
  }
}

export function createSqliteDb(dbPath: string): Db {
  return new SqliteDb(new DatabaseSync(dbPath));
}
