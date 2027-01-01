import http from 'node:http';
import https from 'node:https';
import { WEEKLY_ACTION_IDS, WEEKLY_ACTION_PRESETS, type AiProvider } from '@dashboard/shared';
import { AiSecretError, decryptAiApiKey } from './ai-crypto';
import {
  AiDestinationError,
  buildAiEndpointUrl,
  createAiSecurityPolicy,
  isLoopbackHostname,
  normalizeAiBaseUrl,
  resolveAllowedAiAddresses,
  type AiDestinationErrorCode,
  type AiSecurityPolicy,
  type NormalizedAiBaseUrl,
} from './ai-url';
import type { WeeklyAiChannel, WeeklyAiInput } from './weekly-report';

export const DEFAULT_CHANNEL_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;
/** Anthropic Messages API 版本头；DeepSeek 的 Anthropic 兼容接口当前忽略此头 */
const ANTHROPIC_VERSION = '2026-10-21';
const USER_AGENT = 'dashboard-weekly-report/1.0';

export type WeeklyAiChannelErrorKind =
  | 'unauthorized'
  | 'rate_limited'
  | 'http_error'
  | 'timeout'
  | 'network'
  | 'redirect_blocked'
  | 'invalid_destination'
  | 'invalid_response'
  | 'config_error';

export interface WeeklyAiChannelErrorOptions {
  statusCode?: number;
  /** 地址校验失败时的细分类别（invalid_destination 专用） */
  destinationCode?: AiDestinationErrorCode;
  /** 目标主机名（若可得），用于区分本机回环与其他目标 */
  hostname?: string;
  /** 请求目标是否为本机回环地址（用于区分“地址被拦截”与“连接失败”的提示） */
  loopbackTarget?: boolean;
  /** 域名解析到内网/保留地址时，命中的解析结果（用于区分 IP 字面量与 DNS / 代理改写） */
  blockedAddresses?: readonly string[];
}

/** 模型通道错误：携带可分类的 kind，由上层转为可操作提示，绝不含 API Key 明文 */
export class WeeklyAiChannelError extends Error {
  readonly kind: WeeklyAiChannelErrorKind;
  readonly statusCode?: number;
  readonly destinationCode?: AiDestinationErrorCode;
  readonly hostname?: string;
  readonly loopbackTarget?: boolean;
  readonly blockedAddresses?: readonly string[];

  constructor(kind: WeeklyAiChannelErrorKind, message: string, options?: WeeklyAiChannelErrorOptions) {
    super(message);
    this.name = 'WeeklyAiChannelError';
    this.kind = kind;
    this.statusCode = options?.statusCode;
    this.destinationCode = options?.destinationCode;
    this.hostname = options?.hostname;
    this.loopbackTarget = options?.loopbackTarget;
    this.blockedAddresses = options?.blockedAddresses;
  }
}

export interface WeeklyAiModelChannelConfig {
  provider: AiProvider;
  /** 已规范化的 Base URL（保存配置时写入） */
  baseUrl: string;
  model: string;
  /** AES-256-GCM 密文，仅在请求时解密 */
  apiKeyCiphertext: string;
}

export interface WeeklyAiModelChannelOptions {
  config: WeeklyAiModelChannelConfig;
  env?: NodeJS.ProcessEnv;
  policy?: AiSecurityPolicy;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

// ---------- 提示词（仅发送聚合指标快照，不含任何私密原文） ----------

function buildSystemPrompt(): string {
  const actionLines = WEEKLY_ACTION_IDS.map((id) => {
    const preset = WEEKLY_ACTION_PRESETS[id];
    return `- ${id}：可引用主指标 ${preset.metrics.join('、')}`;
  }).join('\n');
  return [
    '你是个人工作台的周报解读助手，只能依据给定的聚合指标快照选择 1–3 条行动建议。',
    '严格约束：',
    '1. 只输出一个 JSON 对象，禁止输出 Markdown 代码块、解释、标题、行动文案或其他自由文本。',
    '2. JSON 结构必须严格为 {"suggestions":[{"action":"<行动ID>","evidence":[{"metric":"<指标key>","scope":"current|previous|comparison","value":<数值>}]}]}，不得包含任何额外字段。',
    '3. action 只能从以下枚举中选择：',
    actionLines,
    '4. 每条建议至少引用 1 项、最多 6 项证据；metric 必须是快照中存在的指标 key；scope 为 current 时 value 必须等于当前值，previous 时必须等于上期值，comparison 时必须等于变化值（容差 0.05）；值为 null 的指标不要引用。',
    '5. 不得编造任何数值，不得输出因果断言，建议数量 1–3 条。',
    '6. 只返回 JSON。',
  ].join('\n');
}

function buildUserPrompt(input: WeeklyAiInput): string {
  const snapshot = {
    week: {
      week_start: input.week.week_start,
      week_end: input.week.week_end,
      effective_end: input.week.effective_end,
      status: input.week.status,
    },
    comparison: input.comparison,
    recorded_days: input.recorded_days,
    metrics: input.metrics.map((item) => ({
      metric: item.metric,
      label: item.label,
      unit: item.unit,
      value: item.value,
      previous_value: item.previous_value,
      delta: item.delta,
      delta_unit: item.delta_unit,
      current_interval: item.current_interval,
      previous_interval: item.previous_interval,
    })),
  };
  return `本周聚合指标快照（JSON，仅聚合值）：\n${JSON.stringify(snapshot)}`;
}

function buildRequestBody(provider: AiProvider, model: string, system: string, user: string): string {
  if (provider === 'openai') {
    return JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
  }
  return JSON.stringify({
    model,
    max_tokens: 1024,
    system,
    messages: [{ role: 'user', content: user }],
  });
}

// ---------- HTTP 请求（固定目标 IP、不跟随重定向、限时与限体积） ----------

interface JsonResponse {
  statusCode: number;
  body: string;
}

interface SendJsonRequestOptions {
  endpoint: URL;
  /** 已通过公网校验的远端 IP，连接固定到该地址以避免 DNS 重绑定 */
  address: string;
  serverName: string | null;
  provider: AiProvider;
  apiKey: string;
  body: string;
  timeoutMs: number;
  maxResponseBytes: number;
  loopbackTarget: boolean;
}

function sendJsonRequest(options: SendJsonRequestOptions): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const { endpoint, provider } = options;
    const isHttps = endpoint.protocol === 'https:';
    const bodyBuffer = Buffer.from(options.body, 'utf8');
    const headers: Record<string, string> = {
      host: endpoint.host,
      'content-type': 'application/json',
      accept: 'application/json',
      'content-length': String(bodyBuffer.length),
      'user-agent': USER_AGENT,
    };
    if (provider === 'openai') {
      headers.authorization = `Bearer ${options.apiKey}`;
    } else {
      headers['x-api-key'] = options.apiKey;
      headers['anthropic-version'] = ANTHROPIC_VERSION;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: Error | null, result?: JsonResponse): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (error) reject(error);
      else resolve(result!);
    };

    const requestOptions: https.RequestOptions = {
      host: options.address,
      port: endpoint.port ? Number(endpoint.port) : isHttps ? 443 : 80,
      path: `${endpoint.pathname}${endpoint.search}`,
      method: 'POST',
      headers,
      // 证书与 SNI 仍按真实主机名校验
      ...(isHttps && options.serverName ? { servername: options.serverName } : {}),
    };

    const req = (isHttps ? https : http).request(requestOptions, (res) => {
      const statusCode = res.statusCode ?? 0;
      // 不跟随重定向：3xx 直接拒绝，防止被引导到内网或其他主机
      if (statusCode >= 300 && statusCode < 400) {
        res.resume();
        finish(
          new WeeklyAiChannelError('redirect_blocked', `上游返回重定向（HTTP ${statusCode}），已拒绝跟随`, {
            statusCode,
          }),
        );
        req.destroy();
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > options.maxResponseBytes) {
          finish(
            new WeeklyAiChannelError('invalid_response', '上游响应体超过大小限制，已中止读取', { statusCode }),
          );
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        finish(null, { statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', () => {
        finish(
          new WeeklyAiChannelError('network', '读取上游响应失败', {
            statusCode,
            loopbackTarget: options.loopbackTarget,
          }),
        );
      });
    });

    req.on('error', () => {
      finish(
        new WeeklyAiChannelError('network', '无法连接上游模型服务', {
          loopbackTarget: options.loopbackTarget,
        }),
      );
    });
    timer = setTimeout(() => {
      finish(
        new WeeklyAiChannelError('timeout', `上游请求超时（${Math.round(options.timeoutMs / 1000)}s）`, {
          loopbackTarget: options.loopbackTarget,
        }),
      );
      req.destroy();
    }, options.timeoutMs);
    if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
    req.end(bodyBuffer);
  });
}

function assertSuccessStatus(response: JsonResponse): void {
  const { statusCode } = response;
  if (statusCode >= 200 && statusCode < 300) return;
  if (statusCode === 401 || statusCode === 403) {
    throw new WeeklyAiChannelError('unauthorized', `上游鉴权失败（HTTP ${statusCode}）`, { statusCode });
  }
  if (statusCode === 429) {
    throw new WeeklyAiChannelError('rate_limited', '上游限流或额度不足（HTTP 429）', { statusCode });
  }
  throw new WeeklyAiChannelError('http_error', `上游返回错误（HTTP ${statusCode || '未知'}）`, { statusCode });
}

function parseJsonBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new WeeklyAiChannelError('invalid_response', '上游响应不是合法 JSON');
  }
}

function extractTextContent(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (typeof item === 'object' && item !== null) {
        const record = item as Record<string, unknown>;
        if (typeof record.text === 'string') parts.push(record.text);
      }
    }
    return parts.length > 0 ? parts.join('') : null;
  }
  return null;
}

function extractModelText(provider: AiProvider, payload: unknown): string {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new WeeklyAiChannelError('invalid_response', '上游响应结构不符合协议');
  }
  const record = payload as Record<string, unknown>;
  if (provider === 'openai') {
    const choices = record.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new WeeklyAiChannelError('invalid_response', '上游响应缺少 choices');
    }
    const first = choices[0];
    const message =
      typeof first === 'object' && first !== null ? (first as Record<string, unknown>).message : undefined;
    const content =
      typeof message === 'object' && message !== null ? (message as Record<string, unknown>).content : undefined;
    const text = extractTextContent(content);
    if (text === null) {
      throw new WeeklyAiChannelError('invalid_response', '上游响应缺少 choices[0].message.content');
    }
    return text;
  }

  const content = record.content;
  if (!Array.isArray(content)) {
    throw new WeeklyAiChannelError('invalid_response', '上游响应缺少 content 数组');
  }
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item !== 'object' || item === null) continue;
    const block = item as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  if (parts.length === 0) {
    throw new WeeklyAiChannelError('invalid_response', '上游响应缺少 text 内容');
  }
  return parts.join('');
}

function parseModelOutput(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return { raw_text: '' };
  try {
    return JSON.parse(trimmed);
  } catch {
    // 某些模型会包裹 Markdown 代码块，继续尝试提取
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // 继续尝试花括号截取
    }
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      // 落到下方校验失败分支
    }
  }
  // 无法解析为 JSON：交给服务端严格校验器，按 validation_failed 拦截而非伪装成离线
  return { raw_text: trimmed.slice(0, 300) };
}

/**
 * 基于用户自配置模型（OpenAI Chat Completions / Anthropic Messages）的周报 AI 通道。
 * 每次调用都会重新校验目标地址与 DNS 解析结果，并固定连接到已校验 IP。
 */
export function createModelWeeklyAiChannel(options: WeeklyAiModelChannelOptions): WeeklyAiChannel {
  const { config } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CHANNEL_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  return {
    name: `model:${config.provider}:${config.model}`,
    generate(input: WeeklyAiInput) {
      return send(buildSystemPrompt(), buildUserPrompt(input));
    },
    complete(input) {
      return send(input.system, input.user);
    },
    suggestBuffer(metrics) {
      return send(
        '根据已完成任务样本数、实际与预计耗时比中位数、可用分钟和负荷分钟，建议统一的任务时长系数。只返回 JSON {"factor":1.1}，范围 0.75 到 1.5。',
        JSON.stringify(metrics),
      );
    },
  };

  async function send(system: string, user: string): Promise<unknown> {
    const env = options.env ?? process.env;
    const policy = options.policy ?? createAiSecurityPolicy(env);

    let apiKey: string;
    try {
      apiKey = await decryptAiApiKey(config.apiKeyCiphertext, env);
    } catch (error) {
      if (error instanceof AiSecretError) {
        throw new WeeklyAiChannelError('config_error', error.message);
      }
      throw new WeeklyAiChannelError('config_error', '已保存的 API Key 无法解密，请重新保存');
    }

    let normalized: NormalizedAiBaseUrl;
    let addresses: string[];
    try {
      normalized = normalizeAiBaseUrl(config.baseUrl, policy);
      addresses = await resolveAllowedAiAddresses(normalized.hostname, policy, {
        protocol: normalized.protocol,
        port: normalized.port,
      });
    } catch (error) {
      const message = error instanceof AiDestinationError ? error.message : '模型服务地址无效';
      const hostname = error instanceof AiDestinationError ? error.hostname : undefined;
      throw new WeeklyAiChannelError('invalid_destination', message, {
        ...(error instanceof AiDestinationError ? { destinationCode: error.code } : {}),
        ...(hostname !== undefined ? { hostname, loopbackTarget: isLoopbackHostname(hostname) } : {}),
        ...(error instanceof AiDestinationError && error.blockedAddresses
          ? { blockedAddresses: error.blockedAddresses }
          : {}),
      });
    }

    const endpoint = buildAiEndpointUrl(config.provider, normalized);
    const body = buildRequestBody(config.provider, config.model, system, user);
    const response = await sendJsonRequest({
      endpoint,
      address: addresses[0]!,
      serverName: normalized.isIpLiteral ? null : normalized.hostname,
      provider: config.provider,
      apiKey,
      body,
      timeoutMs,
      maxResponseBytes,
      loopbackTarget: isLoopbackHostname(normalized.hostname),
    });
    assertSuccessStatus(response);
    const payload = parseJsonBody(response.body);
    const text = extractModelText(config.provider, payload);
    return parseModelOutput(text);
  }
}
