export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface Envelope<T, M = { total?: number }> {
  data: T;
  meta?: M;
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

export function buildQuery(params?: Record<string, string | number | boolean | undefined | null>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as ErrorEnvelope;
    if (body?.error) {
      return new ApiError(
        response.status,
        body.error.code ?? 'API_ERROR',
        body.error.message ?? `请求失败 (${response.status})`,
        body.error.details,
      );
    }
  } catch {
    // non-json error body
  }
  return new ApiError(response.status, 'API_ERROR', `请求失败 (${response.status})`);
}

export async function requestEnvelope<T, M = { total?: number }>(
  path: string,
  init?: RequestInit,
): Promise<Envelope<T, M>> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw await parseError(response);
  }
  if (response.status === 204) {
    return { data: undefined as T };
  }
  return (await response.json()) as Envelope<T, M>;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const body = await requestEnvelope<T>(path, init);
  return body.data;
}

export async function requestWithMeta<T>(
  path: string,
  init?: RequestInit,
): Promise<{ data: T; total: number }> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw await parseError(response);
  }
  const body = (await response.json()) as Envelope<T>;
  const fallbackTotal = Array.isArray(body.data) ? body.data.length : 0;
  return {
    data: body.data,
    total: body.meta?.total ?? fallbackTotal,
  };
}

export async function requestRaw<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as T;
}
