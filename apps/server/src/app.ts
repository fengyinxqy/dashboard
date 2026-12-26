import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { AppContext } from './context';
import { AppError } from './errors';
import { registerRoutes } from './routes';
import { createMulticaDispatcher, type IssueDispatcher } from './services/multica-dispatcher';
import { createMulticaBridge, type MulticaBridge } from './services/multica-bridge';
import { createWeeklyAiChannelResolver } from './services/insights/ai-config';
import { createAiSecurityPolicy } from './services/insights/ai-url';

export interface BuildAppOptions extends Omit<AppContext, 'dispatcher' | 'bridge'> {
  staticDir?: string;
  logger?: boolean | Record<string, unknown>;
  /** 未传入时按环境变量选择：配置 MULTICA_API_TOKEN 走 HTTP API，否则使用本机 Multica CLI */
  dispatcher?: IssueDispatcher | null;
  /** 未传入时按环境变量选择：配置 MULTICA_API_TOKEN 走 HTTP API，否则使用本机 Multica CLI */
  bridge?: MulticaBridge;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? false,
    // 提需求最多附带 5 张 5MB 图片，Base64 后约 36MB，留出 JSON 包装余量
    bodyLimit: 36 * 1024 * 1024,
  });

  const staticDir = options.staticDir;
  const serveStatic = Boolean(staticDir && existsSync(path.join(staticDir, 'index.html')));
  if (serveStatic && staticDir) {
    app.register(fastifyStatic, { root: staticDir });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: '请求参数校验失败', details: error.issues },
      });
    }
    const clientError = error as { statusCode?: number; message?: string };
    if (typeof clientError.statusCode === 'number' && clientError.statusCode >= 400 && clientError.statusCode < 500) {
      return reply.status(clientError.statusCode).send({
        error: { code: 'BAD_REQUEST', message: clientError.message ?? '请求错误' },
      });
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' },
    });
  });

  app.setNotFoundHandler((request, reply) => {
    if (serveStatic && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
  });

  const dispatcher =
    options.dispatcher === undefined
      ? createMulticaDispatcher({ searchDir: process.cwd(), workDir: options.dataDir })
      : options.dispatcher;
  const bridge =
    options.bridge ?? createMulticaBridge({ searchDir: process.cwd(), workDir: options.dataDir });
  const aiConfigEnv = options.aiConfigEnv ?? process.env;
  const aiSecurityPolicy = options.aiSecurityPolicy ?? createAiSecurityPolicy(aiConfigEnv);
  const weeklyAiChannelResolver =
    options.weeklyAiChannelResolver ??
    createWeeklyAiChannelResolver({
      db: options.db,
      env: aiConfigEnv,
      policy: aiSecurityPolicy,
    });
  registerRoutes(app, {
    db: options.db,
    dataDir: options.dataDir,
    dispatcher,
    bridge,
    weeklyAiChannel: options.weeklyAiChannel,
    weeklyAiChannelResolver,
    aiConfigEnv,
    aiSecurityPolicy,
    now: options.now,
  });
  return app;
}
