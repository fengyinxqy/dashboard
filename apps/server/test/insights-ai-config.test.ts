import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiModelConfigView, WeeklyReportResponse } from '@dashboard/shared';
import { buildApp } from '../src/app';
import { openDb, type Db } from '../src/db';
import { createModelWeeklyAiChannel, WeeklyAiChannelError } from '../src/services/insights/ai-channel';
import {
  clearAiModelConfig,
  createWeeklyAiChannelResolver,
  getAiModelConfigView,
  saveAiModelConfig,
} from '../src/services/insights/ai-config';
import { AiSecretError, decryptAiApiKey, encryptAiApiKey } from '../src/services/insights/ai-crypto';
import {
  AiDestinationError,
  buildAiEndpointUrl,
  DEFAULT_AI_SECURITY_POLICY,
  normalizeAiBaseUrl,
  resolveAllowedAiAddresses,
  type AiSecurityPolicy,
} from '../src/services/insights/ai-url';
import { DASHBOARD_USER_HEADER, type WeeklyAiInput } from '../src/services/insights/weekly-report';
import type { IssueDispatchInput } from '../src/services/multica-dispatcher';
import type { MulticaBridge } from '../src/services/multica-bridge';

const TEST_ENV: NodeJS.ProcessEnv = { AI_CONFIG_ENCRYPTION_KEY: 'test-secret-key-at-least-16-chars' };
const TEST_API_KEY = 'sk-test-secret-key-123';

const PRIVATE_TEST_POLICY: AiSecurityPolicy = {
  allowPrivateHosts: true,
  allowHttp: true,
  resolveHost: async () => ['127.0.0.1'],
};

const SAMPLE_INPUT: WeeklyAiInput = {
  week: {
    week_start: '2024-12-30',
    week_end: '2025-01-05',
    effective_end: '2025-01-02',
    status: 'in_progress',
    is_current_week: true,
    label: '2024-12-30 至 2025-01-05 自然周',
  },
  comparison: {
    eligible: true,
    rule: 'previous_same_weekdays',
    previous_interval: { start: '2024-12-23', end: '2024-12-26' },
    reasons: [],
  },
  recorded_days: 4,
  metrics: [
    {
      metric: 'tasks_completed_days',
      label: '完成任务日次',
      unit: 'count',
      value: 2,
      numerator: null,
      denominator: null,
      null_reason: null,
      current_interval: { start: '2024-12-30', end: '2025-01-02' },
      previous_interval: { start: '2024-12-23', end: '2024-12-26' },
      previous_value: 1,
      previous_null_reason: null,
      delta: 1,
      delta_unit: 'count',
    },
  ],
};

// ---------- 加解密 ----------

describe('API Key 加解密', () => {
  it('加密后每行密文不同且可解密还原，格式为 v1:<salt>:<iv>:<tag>:<ciphertext>', async () => {
    const first = await encryptAiApiKey(TEST_API_KEY, TEST_ENV);
    const second = await encryptAiApiKey(TEST_API_KEY, TEST_ENV);
    expect(first).not.toBe(second);
    expect(first).not.toContain(TEST_API_KEY);
    expect(first.split(':')).toHaveLength(5);
    expect(first.startsWith('v1:')).toBe(true);
    await expect(decryptAiApiKey(first, TEST_ENV)).resolves.toBe(TEST_API_KEY);
    await expect(decryptAiApiKey(second, TEST_ENV)).resolves.toBe(TEST_API_KEY);
  });

  it('缺少或长度不足部署密钥时 fail closed', async () => {
    await expect(encryptAiApiKey(TEST_API_KEY, {})).rejects.toMatchObject({
      name: 'AiSecretError',
      reason: 'missing_secret',
    });
    await expect(decryptAiApiKey('v1:a:b:c:d', { AI_CONFIG_ENCRYPTION_KEY: 'short' })).rejects.toMatchObject({
      name: 'AiSecretError',
      reason: 'missing_secret',
    });
  });

  it('部署密钥变化或密文被篡改时拒绝解密并提示重新保存', async () => {
    const ciphertext = await encryptAiApiKey(TEST_API_KEY, TEST_ENV);
    await expect(
      decryptAiApiKey(ciphertext, { AI_CONFIG_ENCRYPTION_KEY: 'another-secret-key-16-chars' }),
    ).rejects.toMatchObject({ name: 'AiSecretError', reason: 'invalid_ciphertext' });

    const parts = ciphertext.split(':');
    const tag = parts[3]!;
    const tamperedTag = `${tag[0] === 'A' ? 'B' : 'A'}${tag.slice(1)}`;
    const tampered = [parts[0], parts[1], parts[2], tamperedTag, parts[4]].join(':');
    await expect(decryptAiApiKey(tampered, TEST_ENV)).rejects.toBeInstanceOf(AiSecretError);

    await expect(decryptAiApiKey('not-a-ciphertext', TEST_ENV)).rejects.toMatchObject({
      name: 'AiSecretError',
      reason: 'invalid_ciphertext',
    });
  });
});

// ---------- 地址规范化与 SSRF 防护 ----------

describe('模型地址规范化、协议路径拼接与防护', () => {
  it('规范化结尾斜杠、重复斜杠、主机大小写与默认端口', () => {
    expect(normalizeAiBaseUrl('https://API.OpenAI.com/v1/', DEFAULT_AI_SECURITY_POLICY).baseUrl).toBe(
      'https://api.openai.com/v1',
    );
    expect(
      normalizeAiBaseUrl('https://api.deepseek.com/anthropic///', DEFAULT_AI_SECURITY_POLICY).baseUrl,
    ).toBe('https://api.deepseek.com/anthropic');
    expect(
      normalizeAiBaseUrl('  https://api.openai.com:443/v1/  ', DEFAULT_AI_SECURITY_POLICY).baseUrl,
    ).toBe('https://api.openai.com/v1');
    expect(normalizeAiBaseUrl('https://api.openai.com/', DEFAULT_AI_SECURITY_POLICY)).toMatchObject({
      baseUrl: 'https://api.openai.com',
      pathname: '',
    });
  });

  it('OpenAI 协议按 Base URL 正确拼接 /chat/completions', () => {
    const cases: Array<[string, string]> = [
      ['https://api.openai.com/v1', 'https://api.openai.com/v1/chat/completions'],
      ['https://api.openai.com/v1/', 'https://api.openai.com/v1/chat/completions'],
      ['https://api.openai.com', 'https://api.openai.com/chat/completions'],
      ['https://api.deepseek.com', 'https://api.deepseek.com/chat/completions'],
      ['https://api.deepseek.com/', 'https://api.deepseek.com/chat/completions'],
      ['https://api.openai.com/v1/chat/completions', 'https://api.openai.com/v1/chat/completions'],
    ];
    for (const [raw, expected] of cases) {
      const base = normalizeAiBaseUrl(raw, DEFAULT_AI_SECURITY_POLICY);
      expect(buildAiEndpointUrl('openai', base).toString(), raw).toBe(expected);
    }
  });

  it('Anthropic 协议按 Base URL 正确拼接 /v1/messages', () => {
    const cases: Array<[string, string]> = [
      ['https://api.anthropic.com', 'https://api.anthropic.com/v1/messages'],
      ['https://api.anthropic.com/', 'https://api.anthropic.com/v1/messages'],
      ['https://api.anthropic.com/v1', 'https://api.anthropic.com/v1/messages'],
      ['https://api.anthropic.com/v1/', 'https://api.anthropic.com/v1/messages'],
      ['https://api.deepseek.com/anthropic', 'https://api.deepseek.com/anthropic/v1/messages'],
      ['https://api.deepseek.com/anthropic/', 'https://api.deepseek.com/anthropic/v1/messages'],
      ['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages'],
    ];
    for (const [raw, expected] of cases) {
      const base = normalizeAiBaseUrl(raw, DEFAULT_AI_SECURITY_POLICY);
      expect(buildAiEndpointUrl('anthropic', base).toString(), raw).toBe(expected);
    }
  });

  it('严格模式拒绝 http、内网/保留 IP、内网主机名与异常 URL', () => {
    const rejected: Array<[string, string]> = [
      ['http://api.openai.com/v1', 'unsupported_scheme'],
      ['ftp://api.openai.com/v1', 'unsupported_scheme'],
      ['https://localhost/v1', 'blocked_host'],
      ['https://127.0.0.1/v1', 'blocked_address'],
      ['https://169.254.169.254/latest', 'blocked_address'],
      ['https://10.0.0.8/v1', 'blocked_address'],
      ['https://172.16.0.1/v1', 'blocked_address'],
      ['https://192.168.1.10/v1', 'blocked_address'],
      ['https://100.64.0.1/v1', 'blocked_address'],
      ['https://[::1]/v1', 'blocked_address'],
      ['https://[fe80::1]/v1', 'blocked_address'],
      ['https://[fc00::1]/v1', 'blocked_address'],
      ['https://[::ffff:127.0.0.1]/v1', 'blocked_address'],
      ['https://metadata.google.internal/computeMetadata', 'blocked_host'],
      ['https://metadata/', 'blocked_host'],
      ['https://router.local/v1', 'blocked_host'],
      ['https://intranet/v1', 'blocked_host'],
      ['https://user:pass@api.openai.com/v1', 'invalid_url'],
      ['https://api.openai.com/v1?key=1', 'invalid_url'],
      ['https://api.openai.com/v1#frag', 'invalid_url'],
      ['https://api.openai.com/v1 /x', 'invalid_url'],
      ['not a url', 'invalid_url'],
      ['', 'invalid_url'],
      ['https://api.openai.com./v1', 'invalid_url'],
    ];
    for (const [raw, code] of rejected) {
      let caught: unknown;
      try {
        normalizeAiBaseUrl(raw, DEFAULT_AI_SECURITY_POLICY);
      } catch (error) {
        caught = error;
      }
      expect(caught, raw).toBeInstanceOf(AiDestinationError);
      expect((caught as AiDestinationError).code, raw).toBe(code);
    }
  });

  it('严格模式允许公网域名与公网 IP', () => {
    expect(normalizeAiBaseUrl('https://api.openai.com/v1', DEFAULT_AI_SECURITY_POLICY).hostname).toBe(
      'api.openai.com',
    );
    expect(normalizeAiBaseUrl('https://8.8.8.8/v1', DEFAULT_AI_SECURITY_POLICY).hostname).toBe('8.8.8.8');
    expect(
      normalizeAiBaseUrl('https://[2606:4700:4700::1111]/v1', DEFAULT_AI_SECURITY_POLICY).hostname,
    ).toBe('2606:4700:4700::1111');
  });

  it('域名解析结果包含内网地址或解析失败时拒绝请求', async () => {
    const publicPolicy: AiSecurityPolicy = {
      allowPrivateHosts: false,
      allowHttp: false,
      resolveHost: async (hostname) =>
        hostname === 'api.example.com' ? ['93.184.216.34'] : ['10.0.0.5'],
    };
    await expect(resolveAllowedAiAddresses('api.example.com', publicPolicy)).resolves.toEqual([
      '93.184.216.34',
    ]);
    await expect(resolveAllowedAiAddresses('rebind.example.com', publicPolicy)).rejects.toMatchObject({
      code: 'blocked_address',
    });

    const mixedPolicy: AiSecurityPolicy = {
      allowPrivateHosts: false,
      allowHttp: false,
      resolveHost: async () => ['93.184.216.34', '127.0.0.1'],
    };
    await expect(resolveAllowedAiAddresses('api.example.com', mixedPolicy)).rejects.toMatchObject({
      code: 'blocked_address',
    });

    const failingPolicy: AiSecurityPolicy = {
      allowPrivateHosts: false,
      allowHttp: false,
      resolveHost: async () => {
        throw new Error('ENOTFOUND');
      },
    };
    await expect(resolveAllowedAiAddresses('api.example.com', failingPolicy)).rejects.toMatchObject({
      code: 'dns_failed',
    });
    await expect(resolveAllowedAiAddresses('127.0.0.1', publicPolicy)).rejects.toMatchObject({
      code: 'blocked_address',
    });
  });
});

// ---------- 本地模拟上游 ----------

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface MockUpstream {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

type MockHandler = (req: RecordedRequest, res: http.ServerResponse) => void;

async function startMockUpstream(handler: MockHandler): Promise<MockUpstream> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(body);
}

function openAiContent(text: string): unknown {
  return { choices: [{ message: { role: 'assistant', content: text } }] };
}

function anthropicContent(text: string): unknown {
  return { content: [{ type: 'text', text }] };
}

const VALID_MODEL_JSON = JSON.stringify({
  suggestions: [
    {
      action: 'keep_task_rhythm',
      evidence: [{ metric: 'tasks_completed_days', scope: 'current', value: 2 }],
    },
  ],
});

async function encryptedKey(key = TEST_API_KEY): Promise<string> {
  return encryptAiApiKey(key, TEST_ENV);
}

// ---------- 协议适配器 ----------

describe('模型通道协议适配器（真实 HTTP 请求模拟上游）', () => {
  it('OpenAI Chat Completions：路径、Bearer 鉴权、请求体与响应解析', async () => {
    const upstream = await startMockUpstream((_req, res) => sendJson(res, 200, openAiContent(VALID_MODEL_JSON)));
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1/`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      expect(channel.name).toBe('model:openai:gpt-test');
      const output = await channel.generate(SAMPLE_INPUT);
      expect(output).toEqual(JSON.parse(VALID_MODEL_JSON));

      expect(upstream.requests).toHaveLength(1);
      const request = upstream.requests[0]!;
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/v1/chat/completions');
      expect(request.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`);
      expect(request.headers['x-api-key']).toBeUndefined();
      const body = JSON.parse(request.body) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe('gpt-test');
      expect(body.messages.map((item) => item.role)).toEqual(['system', 'user']);
      expect(body.messages[0]!.content).toContain('keep_task_rhythm');
      expect(body.messages[1]!.content).toContain('tasks_completed_days');
    } finally {
      await upstream.close();
    }
  });

  it('DeepSeek OpenAI 兼容地址：根路径直接拼接 /chat/completions', async () => {
    const upstream = await startMockUpstream((_req, res) => sendJson(res, 200, openAiContent(VALID_MODEL_JSON)));
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: upstream.baseUrl,
          model: 'deepseek-flash',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      await channel.generate(SAMPLE_INPUT);
      expect(upstream.requests[0]!.url).toBe('/chat/completions');
      expect(upstream.requests[0]!.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`);
    } finally {
      await upstream.close();
    }
  });

  it('Anthropic Messages：路径、x-api-key、anthropic-version 与 content 解析', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, anthropicContent(VALID_MODEL_JSON)),
    );
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'anthropic',
          baseUrl: `${upstream.baseUrl}/anthropic/`,
          model: 'claude-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      expect(channel.name).toBe('model:anthropic:claude-test');
      const output = await channel.generate(SAMPLE_INPUT);
      expect(output).toEqual(JSON.parse(VALID_MODEL_JSON));

      expect(upstream.requests).toHaveLength(1);
      const request = upstream.requests[0]!;
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/anthropic/v1/messages');
      expect(request.headers['x-api-key']).toBe(TEST_API_KEY);
      expect(request.headers.authorization).toBeUndefined();
      expect(typeof request.headers['anthropic-version']).toBe('string');
      const body = JSON.parse(request.body) as {
        model: string;
        max_tokens: number;
        system: string;
        messages: Array<{ role: string; content: string }>;
      };
      expect(body.model).toBe('claude-test');
      expect(body.max_tokens).toBeGreaterThan(0);
      expect(body.system).toContain('keep_task_rhythm');
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0]!.role).toBe('user');
    } finally {
      await upstream.close();
    }
  });

  it('DeepSeek Anthropic 兼容地址拼接 /anthropic/v1/messages', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, anthropicContent(VALID_MODEL_JSON)),
    );
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'anthropic',
          baseUrl: `${upstream.baseUrl}/anthropic`,
          model: 'deepseek-flash',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      await channel.generate(SAMPLE_INPUT);
      expect(upstream.requests[0]!.url).toBe('/anthropic/v1/messages');
      expect(upstream.requests[0]!.headers['x-api-key']).toBe(TEST_API_KEY);
    } finally {
      await upstream.close();
    }
  });

  it('模型输出不是 JSON 时返回 raw_text 交由严格校验器判定', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent('这不是 JSON 输出')),
    );
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      await expect(channel.generate(SAMPLE_INPUT)).resolves.toEqual({ raw_text: '这不是 JSON 输出' });
    } finally {
      await upstream.close();
    }
  });

  it('401/403、429、5xx 映射为可区分的错误类型', async () => {
    const cases: Array<[number, string]> = [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [429, 'rate_limited'],
      [500, 'http_error'],
    ];
    for (const [status, kind] of cases) {
      const upstream = await startMockUpstream((_req, res) => sendJson(res, status, { error: 'mock' }));
      try {
        const channel = createModelWeeklyAiChannel({
          config: {
            provider: 'openai',
            baseUrl: `${upstream.baseUrl}/v1`,
            model: 'gpt-test',
            apiKeyCiphertext: await encryptedKey(),
          },
          env: TEST_ENV,
          policy: PRIVATE_TEST_POLICY,
        });
        let caught: unknown;
        try {
          await channel.generate(SAMPLE_INPUT);
        } catch (error) {
          caught = error;
        }
        expect(caught, String(status)).toBeInstanceOf(WeeklyAiChannelError);
        expect((caught as WeeklyAiChannelError).kind, String(status)).toBe(kind);
      } finally {
        await upstream.close();
      }
    }
  });

  it('上游超时返回 timeout 错误', async () => {
    const upstream = await startMockUpstream((_req, res) => {
      const timer = setTimeout(() => sendJson(res, 200, openAiContent(VALID_MODEL_JSON)), 2_000);
      timer.unref();
    });
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
        timeoutMs: 120,
      });
      await expect(channel.generate(SAMPLE_INPUT)).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      await upstream.close();
    }
  });

  it('拒绝跟随重定向，目标地址不会被访问', async () => {
    let targetHits = 0;
    const target = await startMockUpstream((_req, res) => {
      targetHits += 1;
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON));
    });
    const redirecting = await startMockUpstream((_req, res) => {
      res.writeHead(302, { location: `${target.baseUrl}/v1/chat/completions` });
      res.end();
    });
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${redirecting.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      await expect(channel.generate(SAMPLE_INPUT)).rejects.toMatchObject({ kind: 'redirect_blocked' });
      expect(targetHits).toBe(0);
      expect(target.requests).toHaveLength(0);
    } finally {
      await redirecting.close();
      await target.close();
    }
  });

  it('响应体超过上限时中止读取', async () => {
    const upstream = await startMockUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('x'.repeat(4096));
    });
    try {
      const channel = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
        maxResponseBytes: 256,
      });
      await expect(channel.generate(SAMPLE_INPUT)).rejects.toMatchObject({ kind: 'invalid_response' });
    } finally {
      await upstream.close();
    }
  });

  it('严格策略下本地/内网地址在请求前被拒绝，密文损坏返回 config_error', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON)),
    );
    try {
      const blocked = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: await encryptedKey(),
        },
        env: TEST_ENV,
        policy: DEFAULT_AI_SECURITY_POLICY,
      });
      await expect(blocked.generate(SAMPLE_INPUT)).rejects.toMatchObject({ kind: 'invalid_destination' });
      expect(upstream.requests).toHaveLength(0);

      const broken = createModelWeeklyAiChannel({
        config: {
          provider: 'openai',
          baseUrl: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          apiKeyCiphertext: 'v1:bad:cipher',
        },
        env: TEST_ENV,
        policy: PRIVATE_TEST_POLICY,
      });
      await expect(broken.generate(SAMPLE_INPUT)).rejects.toMatchObject({ kind: 'config_error' });
      expect(upstream.requests).toHaveLength(0);
    } finally {
      await upstream.close();
    }
  });
});

// ---------- 配置服务 ----------

interface ServiceEnv {
  db: Db;
  dataDir: string;
  cleanup(): Promise<void>;
}

async function setupService(): Promise<ServiceEnv> {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'insights-ai-config-test-'));
  const db = await openDb(path.join(dataDir, 'dashboard.db'));
  return {
    db,
    dataDir,
    async cleanup() {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface ConfigRow {
  user_id: string;
  provider: string;
  base_url: string;
  model: string;
  api_key_ciphertext: string;
  created_at: string;
  updated_at: string;
}

describe('AI 模型配置服务：加密存储、用户隔离与缓存失效', () => {
  let env: ServiceEnv;

  beforeEach(async () => {
    env = await setupService();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  async function rows(): Promise<ConfigRow[]> {
    return env.db
      .prepare<ConfigRow>(
        'SELECT user_id, provider, base_url, model, api_key_ciphertext, created_at, updated_at FROM ai_model_configs ORDER BY user_id',
      )
      .all();
  }

  it('保存配置时密钥仅以密文落库、视图只返回掩码', async () => {
    const view = await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: {
        provider: 'openai',
        base_url: 'https://api.deepseek.com/',
        model: 'deepseek-flash',
        api_key: TEST_API_KEY,
      },
      env: TEST_ENV,
    });
    expect(view).toMatchObject({
      configured: true,
      provider: 'openai',
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      api_key_configured: true,
      api_key_mask: '••••••••',
    });
    expect(JSON.stringify(view)).not.toContain(TEST_API_KEY);

    const stored = await rows();
    expect(stored).toHaveLength(1);
    const row = stored[0]!;
    expect(row.api_key_ciphertext.startsWith('v1:')).toBe(true);
    expect(row.api_key_ciphertext).not.toContain(TEST_API_KEY);
    expect(JSON.stringify(row)).not.toContain(TEST_API_KEY);
    await expect(decryptAiApiKey(row.api_key_ciphertext, TEST_ENV)).resolves.toBe(TEST_API_KEY);

    const readBack = await getAiModelConfigView(env.db, 'alice');
    expect(readBack).toEqual(view);
  });

  it('首次保存必须填写 API Key；协议或地址不变时可沿用旧 Key，变更协议/地址必须重新填写', async () => {
    await expect(
      saveAiModelConfig({
        db: env.db,
        userId: 'alice',
        input: { provider: 'openai', base_url: 'https://api.deepseek.com', model: 'deepseek-flash' },
        env: TEST_ENV,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: '首次保存需要填写 API Key' });

    await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: {
        provider: 'openai',
        base_url: 'https://api.deepseek.com/',
        model: 'deepseek-flash',
        api_key: TEST_API_KEY,
      },
      env: TEST_ENV,
    });
    const before = (await rows())[0]!;

    // 同协议同地址（即使写法带结尾斜杠）只改模型 ID：允许沿用密文
    const updated = await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: { provider: 'openai', base_url: 'https://api.deepseek.com', model: 'deepseek-v4-pro' },
      env: TEST_ENV,
    });
    expect(updated.model).toBe('deepseek-v4-pro');
    const after = (await rows())[0]!;
    expect(after.api_key_ciphertext).toBe(before.api_key_ciphertext);

    // 改地址必须重新填写 Key，旧 Key 绝不发往新地址
    await expect(
      saveAiModelConfig({
        db: env.db,
        userId: 'alice',
        input: { provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-test' },
        env: TEST_ENV,
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '修改模型协议或地址后需要重新填写 API Key（旧 Key 不会发送到新地址）',
    });

    // 改协议同样必须重新填写 Key
    await expect(
      saveAiModelConfig({
        db: env.db,
        userId: 'alice',
        input: { provider: 'anthropic', base_url: 'https://api.deepseek.com', model: 'deepseek-flash' },
        env: TEST_ENV,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('保存与清除都按用户隔离并清除该用户的周报建议缓存', async () => {
    await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: {
        provider: 'openai',
        base_url: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        api_key: TEST_API_KEY,
      },
      env: TEST_ENV,
    });
    await saveAiModelConfig({
      db: env.db,
      userId: 'bob',
      input: {
        provider: 'anthropic',
        base_url: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-flash',
        api_key: 'sk-bob-key',
      },
      env: TEST_ENV,
    });
    await env.db
      .prepare(
        `INSERT INTO weekly_reports
           (id, user_id, week_start, week_end, input_digest, channel, report_json, evidence_json, suggestions_json, generated_at, created_at, updated_at)
         VALUES ('r1', 'alice', '2024-12-30', '2025-01-05', 'digest', 'model:openai:deepseek-flash', '{}', '{}', '[]', '2025-01-02T04:00:00.000Z', '2025-01-02T04:00:00.000Z', '2025-01-02T04:00:00.000Z'),
                ('r2', 'bob', '2024-12-30', '2025-01-05', 'digest', 'model:anthropic:deepseek-flash', '{}', '{}', '[]', '2025-01-02T04:00:00.000Z', '2025-01-02T04:00:00.000Z', '2025-01-02T04:00:00.000Z')`,
      )
      .run();

    expect(await getAiModelConfigView(env.db, 'bob')).toMatchObject({
      provider: 'anthropic',
      base_url: 'https://api.deepseek.com/anthropic',
    });

    await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: { provider: 'openai', base_url: 'https://api.deepseek.com', model: 'deepseek-v4-pro' },
      env: TEST_ENV,
    });
    const aliceCache = await env.db
      .prepare<{ user_id: string }>('SELECT user_id FROM weekly_reports')
      .all();
    expect(aliceCache.map((item) => item.user_id)).toEqual(['bob']);

    const cleared = await clearAiModelConfig(env.db, 'alice');
    expect(cleared.configured).toBe(false);
    expect(await getAiModelConfigView(env.db, 'alice')).toMatchObject({ configured: false });
    expect(await getAiModelConfigView(env.db, 'bob')).toMatchObject({ configured: true });
    expect((await rows()).map((item) => item.user_id)).toEqual(['bob']);
  });

  it('缺少部署加密密钥时保存返回 503，不写入明文也不落库', async () => {
    await expect(
      saveAiModelConfig({
        db: env.db,
        userId: 'alice',
        input: {
          provider: 'openai',
          base_url: 'https://api.deepseek.com',
          model: 'deepseek-flash',
          api_key: TEST_API_KEY,
        },
        env: {},
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 });
    expect(await rows()).toHaveLength(0);
  });

  it('拒绝不符合安全要求的地址且不落库', async () => {
    for (const baseUrl of [
      'http://api.deepseek.com',
      'https://127.0.0.1/v1',
      'https://169.254.169.254/latest',
      'https://metadata.google.internal',
      'https://user:pass@api.deepseek.com',
    ]) {
      await expect(
        saveAiModelConfig({
          db: env.db,
          userId: 'alice',
          input: { provider: 'openai', base_url: baseUrl, model: 'x', api_key: TEST_API_KEY },
          env: TEST_ENV,
        }),
        baseUrl,
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(await rows()).toHaveLength(0);
  });

  it('通道解析器按用户读取配置，未配置返回 null，配置名包含协议与模型', async () => {
    const resolver = createWeeklyAiChannelResolver({ db: env.db, env: TEST_ENV });
    expect(await resolver('alice')).toBeNull();

    await saveAiModelConfig({
      db: env.db,
      userId: 'alice',
      input: {
        provider: 'anthropic',
        base_url: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-flash',
        api_key: TEST_API_KEY,
      },
      env: TEST_ENV,
    });
    const channel = await resolver('alice');
    expect(channel?.name).toBe('model:anthropic:deepseek-flash');
    expect(await resolver('bob')).toBeNull();

    await clearAiModelConfig(env.db, 'alice');
    expect(await resolver('alice')).toBeNull();
  });
});

// ---------- HTTP 接口与周报联调 ----------

interface ScenarioFixture {
  today: string;
  tables: Record<string, Record<string, unknown>[]>;
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/insights-query-fixture.json', import.meta.url), 'utf8'),
) as { scenarios: Record<'cross_year', ScenarioFixture> };

const NOW_MS = Date.parse('2025-01-02T04:00:00Z');

async function seedTables(db: Db, tables: Record<string, Record<string, unknown>[]>): Promise<void> {
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const columns = Object.keys(row);
      const values = columns.map((column) => {
        const value = row[column];
        return value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
      });
      await db
        .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...values);
    }
  }
}

interface Guards {
  dispatcher: { dispatch(input: IssueDispatchInput): Promise<never> };
  bridge: MulticaBridge;
  dispatchCalls: IssueDispatchInput[];
  bridgeCalls: string[];
}

function createGuards(): Guards {
  const dispatchCalls: IssueDispatchInput[] = [];
  const bridgeCalls: string[] = [];
  const record = (method: string) => () => {
    bridgeCalls.push(method);
    throw new Error(`bridge.${method} 不应被调用`);
  };
  const dispatcher = {
    async dispatch(input: IssueDispatchInput): Promise<never> {
      dispatchCalls.push(input);
      throw new Error('dispatcher 不应被调用');
    },
  };
  const bridge = {
    mode: 'cli',
    defaultProjectId: null,
    defaultAssigneeId: null,
    defaultAssigneeType: null,
    issueUrl: record('issueUrl'),
    createIssue: record('createIssue'),
    findIssueByMarker: record('findIssueByMarker'),
    getIssue: record('getIssue'),
    listComments: record('listComments'),
    addComment: record('addComment'),
    listProjects: record('listProjects'),
    listAssignees: record('listAssignees'),
  } as unknown as MulticaBridge;
  return { dispatcher, bridge, dispatchCalls, bridgeCalls };
}

describe('AI 配置 HTTP 接口与周报真实通道联调', () => {
  let env: ServiceEnv;
  let guards: Guards;
  let app: FastifyInstance;

  beforeEach(async () => {
    env = await setupService();
    await seedTables(env.db, fixture.scenarios.cross_year.tables);
    guards = createGuards();
    app = buildApp({
      db: env.db,
      dataDir: env.dataDir,
      dispatcher: guards.dispatcher,
      bridge: guards.bridge,
      aiConfigEnv: TEST_ENV,
      aiSecurityPolicy: PRIVATE_TEST_POLICY,
      now: () => NOW_MS,
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await env.cleanup();
  });

  async function getConfig(user?: string) {
    const res = await app.inject({
      method: 'GET',
      url: '/api/insights/ai-config',
      headers: user ? { [DASHBOARD_USER_HEADER]: user } : {},
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  async function putConfig(payload: Record<string, unknown>, user?: string) {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/insights/ai-config',
      headers: user ? { [DASHBOARD_USER_HEADER]: user } : {},
      payload,
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  async function deleteConfig(user?: string) {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/insights/ai-config',
      headers: user ? { [DASHBOARD_USER_HEADER]: user } : {},
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  async function getReport(user: string) {
    const res = await app.inject({
      method: 'GET',
      url: '/api/insights/weekly-report',
      headers: { [DASHBOARD_USER_HEADER]: user },
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  async function postAi(user: string, payload: Record<string, unknown> = {}) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/insights/weekly-report/ai',
      headers: { [DASHBOARD_USER_HEADER]: user },
      payload,
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }

  it('未配置时周报返回 no_authorization，配置保存不触发推理，主动生成才调用上游并缓存', async () => {
    const initialView = await getConfig('alice');
    expect(initialView.status).toBe(200);
    expect(initialView.body.data).toMatchObject({ configured: false, api_key_mask: null });

    const initialReport = await getReport('alice');
    expect(initialReport.status).toBe(200);
    expect((initialReport.body.data as WeeklyReportResponse).ai).toMatchObject({
      status: 'no_authorization',
      channel: { configured: false, name: null },
    });

    const upstream = await startMockUpstream((_req, res) => sendJson(res, 200, openAiContent(VALID_MODEL_JSON)));
    try {
      const saved = await putConfig(
        {
          provider: 'openai',
          base_url: `${upstream.baseUrl}/v1/`,
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
        'alice',
      );
      expect(saved.status).toBe(200);
      const view = saved.body.data as AiModelConfigView;
      expect(view).toMatchObject({
        configured: true,
        provider: 'openai',
        base_url: `${upstream.baseUrl}/v1`,
        model: 'gpt-test',
        api_key_configured: true,
        api_key_mask: '••••••••',
      });
      expect(JSON.stringify(saved.body)).not.toContain(TEST_API_KEY);
      expect(upstream.requests).toHaveLength(0);

      const opened = await getReport('alice');
      expect((opened.body.data as WeeklyReportResponse).ai).toMatchObject({
        status: 'not_generated',
        channel: { configured: true, name: 'model:openai:gpt-test' },
      });
      expect(upstream.requests).toHaveLength(0);

      const generated = await postAi('alice');
      expect(generated.status).toBe(200);
      const generatedData = generated.body.data as WeeklyReportResponse;
      expect(generatedData.ai.status).toBe('generated');
      expect(generatedData.ai.from_cache).toBe(false);
      expect(generatedData.ai.suggestions[0]!.title).toBe('保持任务完成节奏（完成任务日次）');
      expect(upstream.requests).toHaveLength(1);
      expect(upstream.requests[0]!.url).toBe('/v1/chat/completions');
      expect(upstream.requests[0]!.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`);

      const cached = await postAi('alice');
      expect(cached.body.data.ai).toMatchObject({ status: 'generated', from_cache: true });
      expect(upstream.requests).toHaveLength(1);

      // 同地址只改模型 ID：不要求重填 Key，但清空缓存，下次主动生成会重新请求
      const updated = await putConfig(
        { provider: 'openai', base_url: `${upstream.baseUrl}/v1`, model: 'gpt-test-2' },
        'alice',
      );
      expect(updated.status).toBe(200);
      expect(updated.body.data.model).toBe('gpt-test-2');
      expect(upstream.requests).toHaveLength(1);

      const afterConfig = await getReport('alice');
      expect((afterConfig.body.data as WeeklyReportResponse).ai).toMatchObject({
        status: 'not_generated',
        channel: { configured: true, name: 'model:openai:gpt-test-2' },
      });
      expect(upstream.requests).toHaveLength(1);

      const regenerated = await postAi('alice');
      expect(regenerated.body.data.ai).toMatchObject({ status: 'generated', from_cache: false });
      expect(upstream.requests).toHaveLength(2);

      // 清除配置后回到未配置状态，缓存也一并清除
      const cleared = await deleteConfig('alice');
      expect(cleared.status).toBe(200);
      expect(cleared.body.data).toMatchObject({ configured: false });
      const afterClear = await getReport('alice');
      expect((afterClear.body.data as WeeklyReportResponse).ai).toMatchObject({
        status: 'no_authorization',
        channel: { configured: false, name: null },
      });
      expect(upstream.requests).toHaveLength(2);
      expect(guards.dispatchCalls).toHaveLength(0);
      expect(guards.bridgeCalls).toHaveLength(0);
    } finally {
      await upstream.close();
    }
  });

  it('修改地址必须重新填写 Key，旧 Key 绝不会发送到新地址', async () => {
    const oldUpstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON)),
    );
    const newUpstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON)),
    );
    try {
      const saved = await putConfig(
        {
          provider: 'openai',
          base_url: `${oldUpstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
        'alice',
      );
      expect(saved.status).toBe(200);

      const withoutKey = await putConfig(
        {
          provider: 'openai',
          base_url: `${newUpstream.baseUrl}/v1`,
          model: 'gpt-test',
        },
        'alice',
      );
      expect(withoutKey.status).toBe(400);
      expect(withoutKey.body.error.message).toContain('重新填写 API Key');
      expect(newUpstream.requests).toHaveLength(0);

      const report = await getReport('alice');
      expect((report.body.data as WeeklyReportResponse).ai.channel).toMatchObject({
        configured: true,
        name: 'model:openai:gpt-test',
      });
      const generated = await postAi('alice');
      expect(generated.body.data.ai.status).toBe('generated');
      expect(oldUpstream.requests).toHaveLength(1);
      expect(oldUpstream.requests[0]!.headers.authorization).toBe(`Bearer ${TEST_API_KEY}`);
      expect(newUpstream.requests).toHaveLength(0);

      const switched = await putConfig(
        {
          provider: 'openai',
          base_url: `${newUpstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: 'sk-new-key',
        },
        'alice',
      );
      expect(switched.status).toBe(200);
      const switchedReport = await postAi('alice');
      expect(switchedReport.body.data.ai.status).toBe('generated');
      expect(newUpstream.requests).toHaveLength(1);
      expect(newUpstream.requests[0]!.headers.authorization).toBe('Bearer sk-new-key');
      expect(oldUpstream.requests).toHaveLength(1);
    } finally {
      await oldUpstream.close();
      await newUpstream.close();
    }
  });

  it('Anthropic 协议与 DeepSeek 兼容地址经 HTTP 接口端到端可用', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, anthropicContent(VALID_MODEL_JSON)),
    );
    try {
      const saved = await putConfig(
        {
          provider: 'anthropic',
          base_url: `${upstream.baseUrl}/anthropic/`,
          model: 'deepseek-flash',
          api_key: TEST_API_KEY,
        },
        'alice',
      );
      expect(saved.status).toBe(200);
      expect(saved.body.data.base_url).toBe(`${upstream.baseUrl}/anthropic`);

      const opened = await getReport('alice');
      expect((opened.body.data as WeeklyReportResponse).ai.channel).toMatchObject({
        configured: true,
        name: 'model:anthropic:deepseek-flash',
      });

      const generated = await postAi('alice');
      expect(generated.body.data.ai).toMatchObject({ status: 'generated', from_cache: false });
      expect(upstream.requests[0]!.url).toBe('/anthropic/v1/messages');
      expect(upstream.requests[0]!.headers['x-api-key']).toBe(TEST_API_KEY);
      expect(upstream.requests[0]!.headers.authorization).toBeUndefined();
      expect(typeof upstream.requests[0]!.headers['anthropic-version']).toBe('string');
    } finally {
      await upstream.close();
    }
  });

  it('API Key 无效（401）时保留基础周报并给出可操作提示，不写缓存', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 401, { error: { message: 'invalid api key' } }),
    );
    try {
      await putConfig(
        {
          provider: 'openai',
          base_url: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: 'sk-wrong-key',
        },
        'alice',
      );
      const generated = await postAi('alice');
      expect(generated.status).toBe(200);
      const data = generated.body.data as WeeklyReportResponse;
      expect(data.ai.status).toBe('offline');
      expect(data.ai.message).toContain('鉴权失败');
      expect(data.ai.message).toContain('基础周报');
      expect(data.ai.suggestions).toEqual([]);
      expect(data.sections.achievements).toHaveLength(9);
      expect(upstream.requests).toHaveLength(1);
      expect(JSON.stringify(generated.body)).not.toContain('sk-wrong-key');

      const cached = await env.db
        .prepare<{ count: number }>('SELECT COUNT(*) AS count FROM weekly_reports')
        .get();
      expect(cached?.count).toBe(0);
    } finally {
      await upstream.close();
    }
  });

  it('模型返回不符合契约的内容时判定 validation_failed 而非 offline', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent('不是 JSON 的回复')),
    );
    try {
      await putConfig(
        {
          provider: 'openai',
          base_url: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
        'alice',
      );
      const generated = await postAi('alice');
      const data = generated.body.data as WeeklyReportResponse;
      expect(data.ai.status).toBe('validation_failed');
      expect(data.ai.validation?.passed).toBe(false);
      expect(data.sections.achievements).toHaveLength(9);
      expect(upstream.requests).toHaveLength(1);
    } finally {
      await upstream.close();
    }
  });

  it('配置按受信用户隔离，其他用户未配置时保持 no_authorization', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON)),
    );
    try {
      await putConfig(
        {
          provider: 'openai',
          base_url: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
        'alice',
      );

      const bobConfig = await getConfig('bob');
      expect(bobConfig.body.data).toMatchObject({ configured: false });
      const bobReport = await getReport('bob');
      expect((bobReport.body.data as WeeklyReportResponse).ai).toMatchObject({
        status: 'no_authorization',
        channel: { configured: false, name: null },
      });
      const bobPost = await postAi('bob');
      expect((bobPost.body.data as WeeklyReportResponse).ai.status).toBe('no_authorization');
      expect(upstream.requests).toHaveLength(0);

      const bobSaved = await putConfig(
        {
          provider: 'anthropic',
          base_url: `${upstream.baseUrl}/anthropic`,
          model: 'claude-test',
          api_key: 'sk-bob-key',
        },
        'bob',
      );
      expect(bobSaved.status).toBe(200);
      const aliceConfig = await getConfig('alice');
      expect(aliceConfig.body.data).toMatchObject({
        provider: 'openai',
        model: 'gpt-test',
        base_url: `${upstream.baseUrl}/v1`,
      });
    } finally {
      await upstream.close();
    }
  });

  it('校验失败与缺少部署密钥返回明确错误码', async () => {
    const badProvider = await putConfig(
      {
        provider: 'gemini',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-test',
        api_key: TEST_API_KEY,
      },
      'alice',
    );
    expect(badProvider.status).toBe(400);
    expect(badProvider.body.error.code).toBe('VALIDATION_ERROR');

    const badKeyWithSpace = await putConfig(
      {
        provider: 'openai',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-test',
        api_key: 'sk bad key',
      },
      'alice',
    );
    expect(badKeyWithSpace.status).toBe(400);
    expect(badKeyWithSpace.body.error.code).toBe('VALIDATION_ERROR');

    const ssrfFromStrictApp = buildApp({
      db: env.db,
      dataDir: env.dataDir,
      dispatcher: guards.dispatcher,
      bridge: guards.bridge,
      aiConfigEnv: TEST_ENV,
      now: () => NOW_MS,
    });
    await ssrfFromStrictApp.ready();
    try {
      const res = await ssrfFromStrictApp.inject({
        method: 'PUT',
        url: '/api/insights/ai-config',
        headers: { [DASHBOARD_USER_HEADER]: 'alice' },
        payload: {
          provider: 'openai',
          base_url: 'http://169.254.169.254/latest',
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
      });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error.message).toContain('模型服务地址不符合要求');
    } finally {
      await ssrfFromStrictApp.close();
    }

    const noSecretApp = buildApp({
      db: env.db,
      dataDir: env.dataDir,
      dispatcher: guards.dispatcher,
      bridge: guards.bridge,
      aiConfigEnv: {},
      aiSecurityPolicy: PRIVATE_TEST_POLICY,
      now: () => NOW_MS,
    });
    await noSecretApp.ready();
    try {
      const res = await noSecretApp.inject({
        method: 'PUT',
        url: '/api/insights/ai-config',
        headers: { [DASHBOARD_USER_HEADER]: 'alice' },
        payload: {
          provider: 'openai',
          base_url: 'https://api.deepseek.com',
          model: 'deepseek-flash',
          api_key: TEST_API_KEY,
        },
      });
      expect(res.statusCode).toBe(503);
      const body = JSON.parse(res.body) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(body.error.message).toContain('AI_CONFIG_ENCRYPTION_KEY');
      expect(res.body).not.toContain(TEST_API_KEY);
    } finally {
      await noSecretApp.close();
    }
  });

  it('部署密钥缺失时已有配置调用模型返回 offline 并提示重新保存', async () => {
    const upstream = await startMockUpstream((_req, res) =>
      sendJson(res, 200, openAiContent(VALID_MODEL_JSON)),
    );
    try {
      await putConfig(
        {
          provider: 'openai',
          base_url: `${upstream.baseUrl}/v1`,
          model: 'gpt-test',
          api_key: TEST_API_KEY,
        },
        'alice',
      );
      const noSecretApp = buildApp({
        db: env.db,
        dataDir: env.dataDir,
        dispatcher: guards.dispatcher,
        bridge: guards.bridge,
        aiConfigEnv: {},
        aiSecurityPolicy: PRIVATE_TEST_POLICY,
        now: () => NOW_MS,
      });
      await noSecretApp.ready();
      try {
        const res = await noSecretApp.inject({
          method: 'POST',
          url: '/api/insights/weekly-report/ai',
          headers: { [DASHBOARD_USER_HEADER]: 'alice' },
          payload: {},
        });
        expect(res.statusCode).toBe(200);
        const data = (JSON.parse(res.body) as { data: WeeklyReportResponse }).data;
        expect(data.ai.status).toBe('offline');
        expect(data.ai.message).toContain('模型设置');
        expect(data.ai.message).toContain('基础周报');
        expect(upstream.requests).toHaveLength(0);
      } finally {
        await noSecretApp.close();
      }
    } finally {
      await upstream.close();
    }
  });
});
