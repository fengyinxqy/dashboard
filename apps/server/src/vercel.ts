import { timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { openConfiguredDb } from './db';
import { hasMulticaApiToken, MulticaApiDispatcher, resolveMulticaApiConfig } from './services/multica-dispatcher';

// Vercel 函数默认 UTC；业务日期按本地日期计算，未显式配置时默认使用东八区
if (!process.env.TZ) {
  process.env.TZ = 'Asia/Shanghai';
}

/** Vercel 只有 /tmp 可写；配置 DATABASE_URL 后数据持久化在 Postgres，/tmp 仅存附件等临时文件 */
const DEFAULT_DATA_DIR = '/tmp/dashboard';

let appPromise: Promise<FastifyInstance> | null = null;

function getApp(): Promise<FastifyInstance> {
  if (!appPromise) {
    appPromise = createApp().catch((error) => {
      appPromise = null;
      throw error;
    });
  }
  return appPromise;
}

/** Neon / Vercel Postgres 集成写入的环境变量名称不一，按常见顺序取第一个可用值 */
function resolveDatabaseUrl(): string | undefined {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.DATABASE_URL_UNPOOLED,
    process.env.POSTGRES_URL_NON_POOLING,
  ];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

async function createApp(): Promise<FastifyInstance> {
  const dataDir = process.env.DATA_DIR?.trim() || DEFAULT_DATA_DIR;
  mkdirSync(dataDir, { recursive: true });
  const db = await openConfiguredDb(path.join(dataDir, 'dashboard.db'), resolveDatabaseUrl());
  // 无服务器运行时不具备本机 Multica CLI，配置 MULTICA_API_TOKEN 后通过 HTTP API 自动领取
  const dispatcher = hasMulticaApiToken()
    ? new MulticaApiDispatcher(resolveMulticaApiConfig({ searchDir: process.cwd() }))
    : null;
  const app = buildApp({
    db,
    dataDir,
    logger: { level: process.env.LOG_LEVEL ?? 'error' },
    dispatcher,
  });
  await app.ready();
  return app;
}

function basicAuthEnabled(): boolean {
  return Boolean(process.env.DASHBOARD_BASIC_USER?.trim() && process.env.DASHBOARD_BASIC_PASSWORD);
}

function isAuthorized(req: IncomingMessage): boolean {
  if (!basicAuthEnabled()) return true;
  const header = req.headers.authorization;
  if (!header?.startsWith('Basic ')) return false;
  const expected = Buffer.from(
    `${process.env.DASHBOARD_BASIC_USER?.trim()}:${process.env.DASHBOARD_BASIC_PASSWORD}`,
    'utf8',
  );
  const actual = Buffer.from(header.slice(6), 'base64');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isAuthorized(req)) {
    res.statusCode = 401;
    res.setHeader('WWW-Authenticate', 'Basic realm="Dashboard", charset="UTF-8"');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: '需要登录访问' } }));
    return;
  }

  try {
    const app = await getApp();
    app.server.emit('request', req, res);
  } catch (error) {
    console.error('failed to initialize dashboard app', error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: '服务器初始化失败' } }));
    }
  }
}
