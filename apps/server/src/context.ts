import type { Db } from './db';
import type { IssueDispatcher } from './services/multica-dispatcher';
import type { MulticaBridge } from './services/multica-bridge';

export interface AppContext {
  db: Db;
  dataDir: string;
  dispatcher: IssueDispatcher | null;
  bridge: MulticaBridge;
}
