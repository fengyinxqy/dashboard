import { promises as dns } from 'node:dns';
import net from 'node:net';
import { AI_CONFIG_BASE_URL_MAX_LENGTH, type AiProvider } from '@dashboard/shared';

export type AiDestinationErrorCode =
  | 'invalid_url'
  | 'unsupported_scheme'
  | 'blocked_host'
  | 'blocked_address'
  | 'dns_failed';

/** 模型地址校验失败；静态校验（保存配置时）与请求前解析校验（调用模型时）共用 */
export class AiDestinationError extends Error {
  readonly code: AiDestinationErrorCode;

  constructor(code: AiDestinationErrorCode, message: string) {
    super(message);
    this.name = 'AiDestinationError';
    this.code = code;
  }
}

export interface AiSecurityPolicy {
  /** 允许访问本机/内网地址（http 与私网 IP）。仅用于本地联调与测试，生产默认 false */
  allowPrivateHosts: boolean;
  /** 允许 http://。仅用于本地联调与测试，生产默认 false */
  allowHttp: boolean;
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

/**
 * 静态校验并规范化模型 Base URL：
 * - 仅允许 http(s)，生产默认仅 https（http 仅在 allowHttp 的联调/测试模式下允许）
 * - 拒绝内嵌用户名密码、查询参数、锚点、空白与控制字符
 * - 去除末尾斜杠并折叠重复斜杠，便于后续按协议补齐接口路径
 * - 严格模式下拒绝本机/内网主机名与内网、保留 IP 字面量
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
  if (url.protocol === 'http:' && !policy.allowHttp) {
    throw new AiDestinationError('unsupported_scheme', '模型服务地址必须使用 https:// 协议');
  }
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
  if (!policy.allowPrivateHosts) {
    if (isIpLiteral) {
      if (!isPublicIpAddress(hostname)) {
        throw new AiDestinationError('blocked_address', '模型服务地址指向内网、本机或保留地址，已拒绝');
      }
    } else if (isBlockedHostname(hostname)) {
      throw new AiDestinationError('blocked_host', '模型服务地址指向本机或内网主机名，已拒绝');
    }
  }

  let pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (pathname === '/') pathname = '';
  pathname = pathname.replace(/\/+$/, '');
  if (pathname.length > 300) {
    throw new AiDestinationError('invalid_url', '模型服务地址路径过长');
  }

  const defaultPort = url.protocol === 'https:' ? 443 : 80;
  const port = url.port ? Number(url.port) : defaultPort;
  const hostForUrl = isIpLiteral && ipFamily === 6 ? `[${hostname}]` : hostname;
  const portSuffix = port === defaultPort ? '' : `:${port}`;
  const baseUrl = `${url.protocol}//${hostForUrl}${portSuffix}${pathname}`;

  return { baseUrl, hostname, port, isIpLiteral, pathname };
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

/**
 * 请求前解析并校验目标地址：域名解析出的全部地址都必须是公网地址，
 * 任一命中内网/保留地址即拒绝，防止 DNS 解析绕过与元数据地址访问。
 */
export async function resolveAllowedAiAddresses(
  hostname: string,
  policy: AiSecurityPolicy = DEFAULT_AI_SECURITY_POLICY,
): Promise<string[]> {
  const ipFamily = net.isIP(hostname);
  if (ipFamily !== 0) {
    if (!policy.allowPrivateHosts && !isPublicIpAddress(hostname)) {
      throw new AiDestinationError('blocked_address', '模型服务地址指向内网、本机或保留地址，已拒绝请求');
    }
    return [hostname];
  }
  if (!policy.allowPrivateHosts && isBlockedHostname(hostname)) {
    throw new AiDestinationError('blocked_host', '模型服务地址指向本机或内网主机名，已拒绝请求');
  }
  let addresses: string[];
  try {
    addresses = await policy.resolveHost(hostname);
  } catch {
    throw new AiDestinationError('dns_failed', '无法解析模型服务域名，请检查地址与网络');
  }
  const valid = addresses.filter((address) => net.isIP(address) !== 0);
  if (valid.length === 0) {
    throw new AiDestinationError('dns_failed', '无法解析模型服务域名，请检查地址与网络');
  }
  if (!policy.allowPrivateHosts) {
    for (const address of valid) {
      if (!isPublicIpAddress(address)) {
        throw new AiDestinationError('blocked_address', '模型服务域名解析到内网、本机或保留地址，已拒绝请求');
      }
    }
  }
  return valid;
}
