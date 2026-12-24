export type DbDialect = 'sqlite' | 'postgres';

export interface DbRunResult {
  changes: number;
}

export interface DbStatement<TRow = Record<string, unknown>> {
  /** 命名参数（@name）以单个对象传入；位置参数（?）按顺序传入 */
  get<T = TRow>(...params: unknown[]): Promise<T | undefined>;
  all<T = TRow>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<DbRunResult>;
}

export interface Db {
  readonly dialect: DbDialect;
  /** 仅 SQLite 支持本地 VACUUM INTO 快照 */
  readonly supportsSnapshots: boolean;
  prepare<TRow = Record<string, unknown>>(sql: string): DbStatement<TRow>;
  exec(sql: string): Promise<void>;
  /** 在事务内执行回调；回调收到的 tx 绑定到同一事务连接，事务内所有语句都应使用它 */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function withTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
