import type { Db } from './db';
import type { AiSecurityPolicy } from './services/insights/ai-url';
import type { WeeklyAiChannel } from './services/insights/weekly-report';
import type { IssueDispatcher } from './services/multica-dispatcher';
import type { MulticaBridge } from './services/multica-bridge';

export interface AppContext {
  db: Db;
  dataDir: string;
  dispatcher: IssueDispatcher | null;
  bridge: MulticaBridge;
  /** 周报 AI 解读授权通道（固定注入）；显式传入 null 表示禁用，未传入时回退到按用户配置解析 */
  weeklyAiChannel?: WeeklyAiChannel | null;
  /** 按受信用户标识解析周报 AI 通道；未注入时由 buildApp 基于数据库配置默认创建 */
  weeklyAiChannelResolver?: (userId: string) => Promise<WeeklyAiChannel | null>;
  /** AI 配置加解密使用的环境变量来源，默认 process.env */
  aiConfigEnv?: NodeJS.ProcessEnv;
  /** 模型地址请求安全策略，默认严格模式（仅公网 https） */
  aiSecurityPolicy?: AiSecurityPolicy;
  /** 测试用时钟，默认取系统时间 */
  now?: () => number;
}
