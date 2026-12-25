import type { Db } from './db';
import type { WeeklyAiChannel } from './services/insights/weekly-report';
import type { IssueDispatcher } from './services/multica-dispatcher';
import type { MulticaBridge } from './services/multica-bridge';

export interface AppContext {
  db: Db;
  dataDir: string;
  dispatcher: IssueDispatcher | null;
  bridge: MulticaBridge;
  /** 周报 AI 解读授权通道；未注入时保留基础周报并返回 no_authorization */
  weeklyAiChannel?: WeeklyAiChannel | null;
  /** 测试用时钟，默认取系统时间 */
  now?: () => number;
}
