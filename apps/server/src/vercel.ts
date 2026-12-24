import { timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app';
import { openDb } from './db';

// Vercel 函数默认 UTC；业务日期按本地日期计算，未显式配置时默认使用东八区
if (!process.env.TZ) {
  process.env.TZ = 'Asia/Shanghai';
}

/** Vercel 只有 /tmp 可写；服务实例回收后写入的数据会丢失 */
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

async function createApp(): Promise<FastifyInstance> {
  const dataDir = process.env.DATA_DIR?.trim() || DEFAULT_DATA_DIR;
  mkdirSync(dataDir, { recursive: true });
  const db = openDb(path.join(dataDir, 'dashboard.db'));
  // 无服务器运行时不具备本机 Multica CLI，关闭页面提需求的自动领取
  const app = buildApp({
    db,
    dataDir,
    logger: { level: process.env.LOG_LEVEL ?? 'error' },
    dispatcher: null,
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
