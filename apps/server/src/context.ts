import type { Db } from './db';

export interface AppContext {
  db: Db;
  dataDir: string;
}
