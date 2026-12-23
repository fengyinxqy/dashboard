import type { Db } from './db';
import type { IssueDispatcher } from './services/multica-dispatcher';

export interface AppContext {
  db: Db;
  dataDir: string;
  dispatcher: IssueDispatcher | null;
}
