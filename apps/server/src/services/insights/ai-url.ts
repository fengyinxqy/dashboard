import { promises as dns } from 'node:dns';
import net from 'node:net';
import { AI_CONFIG_BASE_URL_MAX_LENGTH, type AiProvider } from '@dashboard/shared';

export type AiDestinationErrorCode =
  | 'invalid_url'
  | 'unsupported_scheme'
  | 'blocked_host'
  | 'blocked_address'
  | 'blocked_loopback'
  | 'dns_failed';

/** 模型地址校验失败；静态校验（保存配置时）与请求前解析校验（调用模型时）共用 */
export class AiDestinationError extends Error {
  readonly code: AiDestinationErrorCode;
  /** 校验失败时已解析出的主机名（若可得），用于区分本机回环地址与其他被拦截地址 */
  readonly hostname?: string;
  /** 域名解析到内网/保留地址时，命中的解析结果（区别于 IP 字面量，便于定位 DNS / 代理改写） */
  readonly blockedAddresses?: readonly string[];

  constructor(
    code: AiDestinationErrorCode,
    message: string,
    options?: { hostname?: string; blockedAddresses?: readonly string[] },
  ) {
    super(message);
    this.name = 'AiDestinationError';
    this.code = code;
    this.hostname = options?.hostname;
    this.blockedAddresses = options?.blockedAddresses;
  }
}

/**
 * 服务端显式配置的本机模型端点（来源：AI_LOCAL_MODEL_ENDPOINTS）。
 * 仅 scheme + 主机（127.0.0.1 / ::1）+ 显式端口完全匹配时才放行本机 HTTP 访问，
 * 避免开放任意本机端口或内网地址。
 */
export interface LocalAiEndpoint {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
  /** 规范化后的 origin，如 http://127.0.0.1:11434，用于日志与错误提示 */
  origin: string;
}

export const AI_LOCAL_MODEL_ENDPOINTS_ENV = 'AI_LOCAL_MODEL_ENDPOINTS';

export interface AiSecurityPolicy {
  /** 允许访问本机/内网地址（http 与私网 IP）。仅用于本地联调与测试，生产默认 false */
  allowPrivateHosts: boolean;
  /** 允许 http://。仅用于本地联调与测试，生产默认 false */
  allowHttp: boolean;
  /** 受控本机端点白名单；为空/未配置时严格拒绝所有本机与内网地址 */
  localEndpoints?: readonly LocalAiEndpoint[];
  /** 解析域名的全部地址；测试可注入以避免真实 DNS 查询 */
  resolveHost(hostname: string): Promise<string[]>;
}

export const DEFAULT_AI_SECURITY_POLICY: AiSecurityPolicy = {
  allowPrivateHosts: false,
  allowHttp: false,
  async resolveHost(hostname: string): Promise<string[]> {
    const results = await dns.lookup(hostname, { all: true, verbatim: true });
    return results.map((item) => item.address);
  },
};

export interface NormalizedAiBaseUrl {
  /** 规范化后的 Base URL：小写主机、去默认端口、去结尾斜杠、折叠重复斜杠 */
  baseUrl: string;
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
  isIpLiteral: boolean;
  /** 规范化路径；根路径为空字符串 */
  pathname: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'metadata.tencentyun.com',
]);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet', '.corp', '.private'];

const BLOCKED_IPV4_RANGES: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const segment = Number(part);
    if (segment > 255) return null;
    value = value * 256 + segment;
  }
  return value;
}

function ipv4InRange(value: number, network: string, prefix: number): boolean {
  const base = ipv4ToInt(network);
  if (base === null) return false;
  const size = 2 ** (32 - prefix);
  const start = Math.floor(base / size) * size;
  return value >= start && value < start + size;
}

function isPublicIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  for (const [network, prefix] of BLOCKED_IPV4_RANGES) {
    if (ipv4InRange(value, network, prefix)) return false;
  }
  return true;
}

function parseIpv6(raw: string): number[] | null {
  let input = raw.toLowerCase();
  const zone = input.indexOf('%');
  if (zone >= 0) input = input.slice(0, zone);
  if (input.length === 0 || input.includes(':::')) return null;

  // 末尾内嵌 IPv4（如 ::ffff:1.2.3.4）先转为两个 16 位分组
  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = ipv4ToInt(input.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = Math.floor(v4 / 65536) % 65536;
    const lo = v4 % 65536;
    input = `${input.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const halves = input.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (segment === '') return [];
    const result: number[] = [];
    for (const group of segment.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      result.push(parseInt(group, 16));
    }
    return result;
  };

  let groups: number[];
  if (halves.length === 2) {
    const left = parseGroups(halves[0]!);
    const right = parseGroups(halves[1]!);
    if (!left || !right) return null;
    if (left.length + right.length >= 8) return null;
    const zeros = new Array<number>(8 - left.length - right.length).fill(0);
    groups = [...left, ...zeros, ...right];
  } else {
    const parsed = parseGroups(input);
    if (!parsed || parsed.length !== 8) return null;
    groups = parsed;
  }

  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 255, group & 255);
  return bytes;
}

function isPublicIpv6(address: string): boolean {
  const bytes = parseIpv6(address);
  if (!bytes) return false;

  // 未指定地址、回环与 IPv4 兼容地址（::/96）
  if (bytes.slice(0, 12).every((value) => value === 0)) return false;
  // IPv4 映射地址（::ffff:0:0/96）
  if (bytes[10] === 0xff && bytes[11] === 0xff && bytes.slice(0, 10).every((value) => value === 0)) return false;
  // NAT64（64:ff9b::/96）
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) return false;
  // 6to4（2002::/16）可内嵌私有 IPv4
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return false;
  // Teredo（2001:0000::/32）
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return false;
  // 文档地址（2001:db8::/32）
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return false;
  // ULA（fc00::/7）
  if ((bytes[0]! & 0xfe) === 0xfc) return false;
  // 链路本地（fe80::/10）与站点本地（fec0::/10）
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return false;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return false;
  // 组播（ff00::/8）
  if (bytes[0] === 0xff) return false;
  // 仅允许全球单播（2000::/3）
  return (bytes[0]! & 0xe0) === 0x20;
}

export function isPublicIpAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  if (BLOCKED_HOSTNAMES.has(hostname)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return true;
  // 单标签主机名（如 intranet、router）只可能指向内网
  return !hostname.includes('.');
}

/** 判断 IP 字面量是否属于回环地址（127.0.0.0/8、::1 及 IPv4 映射回环） */
export function isLoopbackIpLiteral(hostname: string): boolean {
  const family = net.isIP(hostname);
  if (family === 4) {
    const value = ipv4ToInt(hostname);
    return value !== null && ipv4InRange(value, '127.0.0.0', 8);
  }
  if (family === 6) {
    const bytes = parseIpv6(hostname);
    if (!bytes) return false;
    if (bytes.slice(0, 15).every((value) => value === 0) && bytes[15] === 1) return true;
    if (bytes.slice(0, 10).every((value) => value === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
      return bytes[12] === 127;
    }
    return false;
  }
  return false;
}

/** 判断主机名是否指向本机回环（含 localhost 别名），用于错误提示与阻断分类 */
export function isLoopbackHostname(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === 'localhost') return true;
  return isLoopbackIpLiteral(clean);
}

/** 允许进入本机端点白名单的主机：仅回环 IP 字面量 127.0.0.1 或 ::1 */
function isLocalModelHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '::1';
}

function matchesLocalEndpoint(
  policy: AiSecurityPolicy,
  protocol: 'http:' | 'https:',
  hostname: string,
  port: number,
): boolean {
  return (policy.localEndpoints ?? []).some(
    (endpoint) => endpoint.protocol === protocol && endpoint.hostname === hostname && endpoint.port === port,
  );
}

const LOCAL_ENDPOINT_HINT = `${AI_LOCAL_MODEL_ENDPOINTS_ENV}（如 http://127.0.0.1:11434/v1）`;

/**
 * 解析服务端受控的本机端点白名单（逗号分隔，如 http://127.0.0.1:11434/v1）。
 * 仅接受回环 IP 字面量（127.0.0.1 / ::1）+ 显式端口 + http(s)，非法条目直接忽略（fail closed）。
 */
export function parseLocalAiEndpoints(raw: string | undefined): LocalAiEndpoint[] {
  if (!raw) return [];
  const endpoints: LocalAiEndpoint[] = [];
  const seen = new Set<string>();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) continue;
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    if (url.username || url.password || url.search || url.hash) continue;
    const ipv6Literal = url.hostname.startsWith('[') && url.hostname.endsWith(']');
    const hostname = (ipv6Literal ? url.hostname.slice(1, -1) : url.hostname).toLowerCase();
    if (!isLocalModelHost(hostname)) continue;
    // 从原始 authority 读取显式端口，避免 URL 对默认端口（80/443）的归一化丢失
    const afterScheme = trimmed.slice(trimmed.indexOf('://') + 3);
    const authority = afterScheme.split(/[/?#]/, 1)[0] ?? '';
    const portMatch = /^(\[[^\]]+\]|[^:[\]]+):(\d+)$/.exec(authority);
    if (!portMatch) continue;
    const port = Number(portMatch[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (url.port && Number(url.port) !== port) continue;
    const hostForUrl = ipv6Literal ? `[${hostname}]` : hostname;
    const origin = `${url.protocol}//${hostForUrl}:${port}`;
    if (seen.has(origin)) continue;
    seen.add(origin);
    endpoints.push({ protocol: url.protocol, hostname, port, origin });
  }
  return endpoints;
}

/**
 * 根据环境变量构造默认安全策略：未配置 AI_LOCAL_MODEL_ENDPOINTS 时保持严格公网 HTTPS 策略；
 * 配置后仅放行白名单内 scheme + 回环主机 + 端口的本机模型服务，其余内网/元数据/任意端口仍拒绝。
 */
export function createAiSecurityPolicy(env: NodeJS.ProcessEnv = process.env): AiSecurityPolicy {
  const localEndpoints = parseLocalAiEndpoints(env[AI_LOCAL_MODEL_ENDPOINTS_ENV]);
  if (localEndpoints.length === 0) return DEFAULT_AI_SECURITY_POLICY;
  return {
    allowPrivateHosts: false,
    allowHttp: false,
    localEndpoints,
    resolveHost: DEFAULT_AI_SECURITY_POLICY.resolveHost,
  };
}

/**
 * 静态校验并规范化模型 Base URL：
 * - 仅允许 http(s)，生产默认仅 https（http 仅在 allowHttp 的联调/测试模式或受控本机白名单下允许）
 * - 拒绝内嵌用户名密码、查询参数、锚点、空白与控制字符
 * - 去除末尾斜杠并折叠重复斜杠，便于后续按协议补齐接口路径
 * - 严格模式下拒绝本机/内网主机名与内网、保留 IP 字面量；受控本机白名单按 scheme+主机+端口精确放行
 */
export function normalizeAiBaseUrl(
  raw: string,
  policy: AiSecurityPolicy = DEFAULT_AI_SECURITY_POLICY,
): NormalizedAiBaseUrl {
  const trimmed = raw.trim();
  if (!trimmed) throw new AiDestinationError('invalid_url', '请填写模型服务地址');
  if (trimmed.length > AI_CONFIG_BASE_URL_MAX_LENGTH) {
    throw new AiDestinationError('invalid_url', `模型服务地址不能超过 ${AI_CONFIG_BASE_URL_MAX_LENGTH} 个字符`);
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new AiDestinationError('invalid_url', '模型服务地址不能包含空白或控制字符');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AiDestinationError('invalid_url', '模型服务地址格式不正确，请填写完整 URL（如 https://api.openai.com/v1）');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AiDestinationError('unsupported_scheme', '模型服务地址必须使用 https://（或联调时显式允许的 http://）');
  }
  const protocol: 'http:' | 'https:' = url.protocol === 'http:' ? 'http:' : 'https:';
  if (url.username || url.password) {
    throw new AiDestinationError('invalid_url', '模型服务地址不能包含用户名或密码');
  }
  if (url.search || url.hash) {
    throw new AiDestinationError('invalid_url', '模型服务地址不能包含查询参数或锚点');
  }

  const ipv6Literal = url.hostname.startsWith('[') && url.hostname.endsWith(']');
  const hostname = (ipv6Literal ? url.hostname.slice(1, -1) : url.hostname).toLowerCase();
  if (!hostname) {
    throw new AiDestinationError('invalid_url', '模型服务地址缺少主机名');
  }
  if (hostname.endsWith('.')) {
    throw new AiDestinationError('invalid_url', '模型服务地址主机名不能以点结尾');
  }

  const ipFamily = net.isIP(hostname);
  const isIpLiteral = ipFamily !== 0;
  const defaultPort = protocol === 'https:' ? 443 : 80;
  const port = url.port ? Number(url.port) : defaultPort;
  const localAllowed = matchesLocalEndpoint(policy, protocol, hostname, port);
  if (!policy.allowPrivateHosts && !localAllowed) {
    if (isIpLiteral) {
      if (isLoopbackIpLiteral(hostname)) {
        throw new AiDestinationError(
          'blocked_loopback',
          `模型服务地址指向本机回环地址；仅服务端配置的 ${LOCAL_ENDPOINT_HINT} 白名单允许访问本机模型，云端部署的后端无法经回环地址访问你电脑上的模型服务`,
          { hostname },
        );
      }
      if (!isPublicIpAddress(hostname)) {
        throw new AiDestinationError('blocked_address', '模型服务地址指向内网、本机或保留地址，已拒绝', { hostname });
      }
    } else if (isBlockedHostname(hostname)) {
      throw new AiDestinationError(
        'blocked_host',
        hostname === 'localhost'
          ? `模型服务地址指向本机主机名 localhost；仅服务端配置的 ${LOCAL_ENDPOINT_HINT} 白名单允许访问本机模型，请改用白名单中的回环 IP 地址`
          : '模型服务地址指向本机或内网主机名，已拒绝',
        { hostname },
      );
    }
  }
  if (protocol === 'http:' && !policy.allowHttp && !localAllowed) {
    throw new AiDestinationError(
      'unsupported_scheme',
      `模型服务地址必须使用 https:// 协议；本机模型需在服务端 ${LOCAL_ENDPOINT_HINT} 中显式允许 http:// 端点`,
      { hostname },
    );
  }

  let pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (pathname === '/') pathname = '';
  pathname = pathname.replace(/\/+$/, '');
  if (pathname.length > 300) {
    throw new AiDestinationError('invalid_url', '模型服务地址路径过长');
  }

  const hostForUrl = isIpLiteral && ipFamily === 6 ? `[${hostname}]` : hostname;
  const portSuffix = port === defaultPort ? '' : `:${port}`;
  const baseUrl = `${protocol}//${hostForUrl}${portSuffix}${pathname}`;

  return { baseUrl, protocol, hostname, port, isIpLiteral, pathname };
}

/**
 * 按协议拼接完整接口路径，避免重复拼接版本路径或端点：
 * - OpenAI：已有 /chat/completions 则原样使用；否则追加 /chat/completions
 *   （https://api.openai.com/v1 → /v1/chat/completions；https://api.deepseek.com → /chat/completions）
 * - Anthropic：已有 /messages 则原样使用；路径以 /v1 结尾追加 /messages；否则追加 /v1/messages
 *   （https://api.anthropic.com → /v1/messages；https://api.deepseek.com/anthropic → /anthropic/v1/messages）
 */
export function buildAiEndpointUrl(provider: AiProvider, base: NormalizedAiBaseUrl): URL {
  const path = base.pathname;
  let endpointPath: string;
  if (provider === 'openai') {
    endpointPath = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
  } else if (path.endsWith('/messages')) {
    endpointPath = path;
  } else if (path.endsWith('/v1')) {
    endpointPath = `${path}/messages`;
  } else {
    endpointPath = `${path}/v1/messages`;
  }
  const endpoint = new URL(base.baseUrl);
  endpoint.pathname = endpointPath;
  return endpoint;
}

export interface ResolveAiTargetContext {
  protocol: 'http:' | 'https:';
  port: number;
}

/**
 * 请求前解析并校验目标地址：域名解析出的全部地址都必须是公网地址，
 * 任一命中内网/保留地址即拒绝，防止 DNS 解析绕过与元数据地址访问。
 * 仅当传入 target 且与受控本机白名单的 scheme + 回环 IP + 端口完全匹配时，才放行本机地址。
 */
export async function resolveAllowedAiAddresses(
  hostname: string,
  policy: AiSecurityPolicy = DEFAULT_AI_SECURITY_POLICY,
  target?: ResolveAiTargetContext,
): Promise<string[]> {
  const ipFamily = net.isIP(hostname);
  if (ipFamily !== 0) {
    const localAllowed =
      target !== undefined && matchesLocalEndpoint(policy, target.protocol, hostname, target.port);
    if (!policy.allowPrivateHosts && !localAllowed) {
      if (isLoopbackIpLiteral(hostname)) {
        throw new AiDestinationError(
          'blocked_loopback',
          `模型服务地址指向本机回环地址；仅服务端配置的 ${LOCAL_ENDPOINT_HINT} 白名单允许访问本机模型，已拒绝请求`,
          { hostname },
        );
      }
      if (!isPublicIpAddress(hostname)) {
        throw new AiDestinationError('blocked_address', '模型服务地址指向内网、本机或保留地址，已拒绝请求', {
          hostname,
        });
      }
    }
    return [hostname];
  }
  if (!policy.allowPrivateHosts && isBlockedHostname(hostname)) {
    throw new AiDestinationError('blocked_host', '模型服务地址指向本机或内网主机名，已拒绝请求', { hostname });
  }
  let addresses: string[];
  try {
    addresses = await policy.resolveHost(hostname);
  } catch {
    throw new AiDestinationError('dns_failed', '无法解析模型服务域名，请检查地址与网络', { hostname });
  }
  const valid = addresses.filter((address) => net.isIP(address) !== 0);
  if (valid.length === 0) {
    throw new AiDestinationError('dns_failed', '无法解析模型服务域名，请检查地址与网络', { hostname });
  }
  if (!policy.allowPrivateHosts) {
    const blockedAddresses = valid.filter((address) => !isPublicIpAddress(address));
    if (blockedAddresses.length > 0) {
      throw new AiDestinationError('blocked_address', '模型服务域名解析到内网、本机或保留地址，已拒绝请求', {
        hostname,
        blockedAddresses,
      });
    }
  }
  return valid;
}
