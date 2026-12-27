import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AssigneeType } from '@dashboard/shared';
import {
  MulticaApiError,
  MulticaTransportError,
  hasMulticaApiToken,
  isRecord,
  requestMulticaJson,
  resolveMulticaApiConfig,
  resolveMulticaCliConfig,
  runProcess,
  truncate,
  type MulticaApiConfig,
  type MulticaCliConfig,
  type ProcessResult,
} from './multica-dispatcher';

const MAX_ERROR_LENGTH = 500;
const CLI_LIST_TIMEOUT_MS = 20_000;
const CLI_ISSUE_TIMEOUT_MS = 20_000;
const CLI_CREATE_TIMEOUT_MS = 30_000;
const CLI_COMMENT_TIMEOUT_MS = 30_000;
const DEFAULT_WEB_URL = 'https://multica.ai';
const DEFAULT_WORKSPACE_SLUG = 'ariel-xw9i';

export type BridgeMode = 'api' | 'cli';

export interface BridgeProject {
  id: string;
  name: string;
}

export interface BridgeAssignee {
  id: string;
  name: string;
  type: AssigneeType;
  capability: string;
}

export interface BridgeRemoteIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  status: string;
  statusCategory: string;
  updatedAt: string | null;
  projectId: string | null;
  assigneeId: string | null;
  assigneeType: AssigneeType | null;
  url: string;
}

export interface BridgeCommentAttachment {
  id: string;
  filename: string;
  url: string;
}

export interface BridgeComment {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  authorId: string | null;
  authorType: string | null;
  attachments: BridgeCommentAttachment[];
}

export interface BridgeAttachmentInput {
  filename: string;
  mimeType?: string;
  bytes: Buffer;
}

export interface BridgeCreateIssueInput {
  title: string;
  description: string;
  projectId: string;
  assigneeId: string;
  assigneeType: AssigneeType;
  attachments?: BridgeAttachmentInput[];
}

export interface BridgeCreatedIssue {
  id: string;
  identifier: string;
  url: string;
}

export interface MulticaBridge {
  readonly mode: BridgeMode;
  readonly defaultProjectId: string | null;
  readonly defaultAssigneeId: string | null;
  readonly defaultAssigneeType: AssigneeType | null;
  issueUrl(identifier: string): string;
  createIssue(input: BridgeCreateIssueInput): Promise<BridgeCreatedIssue>;
  /** 按委派 ID 标记检索远端 issue，用于创建前/失败后对账去重 */
  findIssueByMarker(delegationId: string): Promise<BridgeRemoteIssue | null>;
  getIssue(issueId: string): Promise<BridgeRemoteIssue>;
  listComments(issueId: string): Promise<BridgeComment[]>;
  addComment(issueId: string, content: string, idempotencyKey?: string): Promise<{ id: string | null }>;
  listProjects(): Promise<BridgeProject[]>;
  listAssignees(): Promise<BridgeAssignee[]>;
}

/** 桥接能力不可用（未配置凭据、CLI 不存在等），路由层映射为 503 BRIDGE_UNAVAILABLE */
export class BridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BridgeUnavailableError';
  }
}

/** 桥接远端请求失败；transient 表示超时/网络类，可安全重试 */
export class BridgeRequestError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly transient: boolean = false,
  ) {
    super(message);
    this.name = 'BridgeRequestError';
  }
}

/** 401/403/404 表示当前凭据已无法访问该远端 issue，应标记为不可见而非离线 */
export function isBridgeAccessError(error: unknown): boolean {
  return error instanceof BridgeRequestError && (error.status === 401 || error.status === 403 || error.status === 404);
}

export function isBridgeUnavailableError(error: unknown): boolean {
  return error instanceof BridgeUnavailableError || error instanceof MulticaTransportError;
}

export function delegationMarker(delegationId: string): string {
  return `委派 ID：${delegationId}`;
}

/** 历史提需求工单在远端描述中使用的标记；迁移后委派 ID 与原需求 ID 相同 */
export function legacyFeatureRequestMarker(requestId: string): string {
  return `需求 ID：${requestId}`;
}

/** 远端 issue 是否属于该委派：兼容新委派标记与迁移前的历史提需求标记 */
export function descriptionMatchesDelegation(description: string, delegationId: string): boolean {
  return (
    description.includes(delegationMarker(delegationId)) ||
    description.includes(legacyFeatureRequestMarker(delegationId))
  );
}

export interface DelegationDescriptionInput {
  delegationId: string;
  requestId: string;
  title: string;
  description: string;
  expectedDeliverable: string;
}

export function buildDelegationDescription(input: DelegationDescriptionInput): string {
  const body = input.description.trim() || '（提交人未填写补充说明）';
  const deliverable = input.expectedDeliverable.trim() || '（未明确期望交付物，请按任务说明提供可验收的结果）';
  return [
    body,
    '',
    '---',
    '## 期望交付物',
    '',
    deliverable,
    '',
    '来源：个人工作台 · AI 任务委派',
    `需求：${input.title}`,
    delegationMarker(input.delegationId),
    `请求 ID：${input.requestId}`,
  ].join('\n');
}

function issueUrlFor(identifier: string): string {
  const base = (process.env.MULTICA_WEB_URL?.trim() || DEFAULT_WEB_URL).replace(/\/+$/, '');
  const slug = process.env.MULTICA_WORKSPACE_SLUG?.trim() || DEFAULT_WORKSPACE_SLUG;
  return `${base}/${slug}/issues/${encodeURIComponent(identifier)}`;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asAssigneeType(value: unknown): AssigneeType | null {
  return value === 'member' || value === 'agent' || value === 'squad' ? value : null;
}

function unwrapList(json: unknown, keys: string[]): unknown[] {
  if (Array.isArray(json)) return json;
  if (!isRecord(json)) return [];
  for (const key of keys) {
    const value = json[key];
    if (Array.isArray(value)) return value;
  }
  if (Array.isArray(json.data)) return json.data;
  for (const key of keys) {
    const value = json[key];
    if (isRecord(value)) {
      for (const nested of ['items', 'list']) {
        if (Array.isArray(value[nested])) return value[nested] as unknown[];
      }
    }
  }
  return [];
}

function unwrapRecord(json: unknown, keys: string[]): Record<string, unknown> | null {
  if (!isRecord(json)) return null;
  for (const key of keys) {
    const value = json[key];
    if (isRecord(value)) return value;
  }
  if (isRecord(json.data)) return unwrapRecord(json.data, keys) ?? json.data;
  return json;
}

function issueFromRecord(record: Record<string, unknown>): BridgeRemoteIssue | null {
  const id = asString(record.id);
  const identifier = asString(record.identifier);
  if (!id || !identifier) return null;
  const status = asString(record.status) ?? asString(record.status_name) ?? '';
  const statusCategory = asString(record.status_category) ?? status;
  return {
    id,
    identifier,
    title: asString(record.title) ?? '',
    description: typeof record.description === 'string' ? record.description : '',
    status,
    statusCategory,
    updatedAt: asString(record.updated_at) ?? asString(record.last_activity_at),
    projectId: asString(record.project_id),
    assigneeId: asString(record.assignee_id),
    assigneeType: asAssigneeType(record.assignee_type),
    url: asString(record.url) ?? issueUrlFor(identifier),
  };
}

function parseIssuePayload(json: unknown): BridgeRemoteIssue | null {
  const candidates: unknown[] = [];
  if (isRecord(json)) {
    candidates.push(json, json.issue, json.data);
    if (isRecord(json.data)) candidates.push(json.data.issue);
  } else if (Array.isArray(json)) {
    candidates.push(...json);
  }
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const issue = issueFromRecord(candidate);
    if (issue) return issue;
  }
  return null;
}

function parseCommentsPayload(json: unknown): BridgeComment[] {
  const items = unwrapList(json, ['comments']);
  const comments: BridgeComment[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    if (!id) continue;
    const attachments: BridgeCommentAttachment[] = [];
    if (Array.isArray(item.attachments)) {
      for (const raw of item.attachments) {
        if (!isRecord(raw)) continue;
        const attachmentId = asString(raw.id) ?? asString(raw.attachment_id);
        if (!attachmentId) continue;
        attachments.push({
          id: attachmentId,
          filename: asString(raw.filename) ?? asString(raw.name) ?? attachmentId,
          url:
            asString(raw.url) ??
            asString(raw.download_url) ??
            asString(raw.markdown_url) ??
            `/api/attachments/${encodeURIComponent(attachmentId)}/download`,
        });
      }
    }
    comments.push({
      id,
      content: typeof item.content === 'string' ? item.content : '',
      createdAt: asString(item.created_at) ?? '',
      updatedAt: asString(item.updated_at) ?? asString(item.created_at) ?? '',
      authorId: asString(item.author_id),
      authorType: asString(item.author_type),
      attachments,
    });
  }
  comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return comments;
}

function mapMembers(json: unknown): BridgeAssignee[] {
  const result: BridgeAssignee[] = [];
  for (const item of unwrapList(json, ['members', 'data'])) {
    if (!isRecord(item)) continue;
    // 领取人使用成员记录的用户 ID，而不是成员关系 ID
    const id = asString(item.user_id) ?? asString(item.id);
    const name = asString(item.name) ?? asString(item.email);
    if (!id || !name) continue;
    const role = asString(item.role);
    result.push({
      id,
      name,
      type: 'member',
      capability: role ? `成员 · ${role}` : '团队成员',
    });
  }
  return result;
}

function mapAgents(json: unknown): BridgeAssignee[] {
  const result: BridgeAssignee[] = [];
  for (const item of unwrapList(json, ['agents', 'data'])) {
    if (!isRecord(item)) continue;
    if (asString(item.archived_at)) continue;
    const id = asString(item.id);
    const name = asString(item.name);
    if (!id || !name) continue;
    result.push({
      id,
      name,
      type: 'agent',
      capability: asString(item.description) ?? 'AI 执行人',
    });
  }
  return result;
}

function mapSquads(json: unknown): BridgeAssignee[] {
  const result: BridgeAssignee[] = [];
  for (const item of unwrapList(json, ['squads', 'data'])) {
    if (!isRecord(item)) continue;
    if (asString(item.archived_at)) continue;
    const id = asString(item.id);
    const name = asString(item.name);
    if (!id || !name) continue;
    const description = asString(item.description);
    const memberCount = typeof item.member_count === 'number' ? item.member_count : null;
    result.push({
      id,
      name,
      type: 'squad',
      capability: description ?? (memberCount !== null ? `${memberCount} 人小队` : 'AI 小队'),
    });
  }
  return result;
}

function mapProjects(json: unknown): BridgeProject[] {
  const result: BridgeProject[] = [];
  const seen = new Set<string>();
  for (const item of unwrapList(json, ['projects', 'data'])) {
    if (!isRecord(item)) continue;
    if (asString(item.archived_at)) continue;
    const id = asString(item.id);
    const name = asString(item.title) ?? asString(item.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    result.push({ id, name });
  }
  return result;
}

function mergeAssignees(...groups: BridgeAssignee[][]): BridgeAssignee[] {
  const seen = new Set<string>();
  const merged: BridgeAssignee[] = [];
  for (const group of groups) {
    for (const item of group) {
      const key = `${item.type}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

function parseJsonOutput<T>(stdout: string, action: string): T {
  try {
    return JSON.parse(stdout.trim()) as T;
  } catch {
    throw new BridgeRequestError(`无法解析 ${action} 输出：${truncate(stdout, MAX_ERROR_LENGTH)}`, null);
  }
}

function parseCommentId(json: unknown): string | null {
  if (Array.isArray(json)) return null;
  const record = unwrapRecord(json, ['comment']);
  return record ? asString(record.id) : null;
}

class ApiMulticaBridge implements MulticaBridge {
  readonly mode: BridgeMode = 'api';
  readonly defaultProjectId: string | null;
  readonly defaultAssigneeId: string | null;
  readonly defaultAssigneeType: AssigneeType | null = null;

  constructor(private readonly config: MulticaApiConfig) {
    this.defaultProjectId = config.projectId;
    this.defaultAssigneeId = config.assigneeId;
  }

  issueUrl(identifier: string): string {
    return issueUrlFor(identifier);
  }

  private async request(
    pathname: string,
    init: { method: string; headers?: Record<string, string>; body?: string | FormData },
  ): Promise<unknown> {
    try {
      return await requestMulticaJson(this.config, pathname, init);
    } catch (error) {
      if (error instanceof MulticaApiError) {
        throw new BridgeRequestError(error.message, error.status, error.status >= 500 || error.status === 429);
      }
      if (error instanceof MulticaTransportError) {
        throw new BridgeRequestError(error.message, null, true);
      }
      throw new BridgeRequestError(error instanceof Error ? error.message : String(error), null, true);
    }
  }

  private async uploadAttachment(attachment: BridgeAttachmentInput): Promise<{ id: string; markdown: string }> {
    const filename = attachment.filename.trim() || 'attachment';
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(attachment.bytes)], { type: attachment.mimeType || 'application/octet-stream' }),
      filename,
    );
    let json: unknown;
    try {
      json = await this.request('/api/upload-file', { method: 'POST', body: form });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = error instanceof BridgeRequestError ? error.status : null;
      const transient = error instanceof BridgeRequestError ? error.transient : true;
      throw new BridgeRequestError(`上传附件失败（${filename}）：${message}`, status, transient);
    }
    let record: Record<string, unknown> | null = null;
    if (isRecord(json)) {
      const data = isRecord(json.data) ? json.data : null;
      for (const candidate of [json.attachment, data?.attachment, data, json]) {
        if (isRecord(candidate)) {
          record = candidate;
          break;
        }
      }
    }
    const id = record ? asString(record.id) : null;
    if (!record || !id) {
      throw new BridgeRequestError(
        `无法解析附件上传响应：${truncate(JSON.stringify(json ?? ''), MAX_ERROR_LENGTH)}`,
        null,
      );
    }
    const markdownUrl =
      asString(record.markdown_url) ?? asString(record.download_url) ?? `/api/attachments/${encodeURIComponent(id)}/download`;
    return { id, markdown: `![${filename}](${markdownUrl})` };
  }

  async createIssue(input: BridgeCreateIssueInput): Promise<BridgeCreatedIssue> {
    const uploaded: Array<{ id: string; markdown: string }> = [];
    for (const attachment of input.attachments ?? []) {
      uploaded.push(await this.uploadAttachment(attachment));
    }
    const description =
      uploaded.length > 0
        ? `${input.description}\n\n${uploaded.map((item) => item.markdown).join('\n')}`
        : input.description;
    const payload: Record<string, unknown> = {
      title: input.title,
      description,
      project_id: input.projectId,
      assignee_id: input.assigneeId,
      assignee_type: input.assigneeType,
    };
    if (uploaded.length > 0) payload.attachment_ids = uploaded.map((item) => item.id);
    const json = await this.request('/api/issues', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const issue = parseIssuePayload(json);
    if (!issue) {
      throw new BridgeRequestError(
        `无法解析创建 issue 响应：${truncate(JSON.stringify(json ?? ''), MAX_ERROR_LENGTH)}`,
        null,
      );
    }
    return { id: issue.id, identifier: issue.identifier, url: issue.url };
  }

  async findIssueByMarker(delegationId: string): Promise<BridgeRemoteIssue | null> {
    const json = await this.request(
      `/api/issues/search?include_closed=true&limit=10&q=${encodeURIComponent(delegationId)}`,
      { method: 'GET' },
    );
    const items = unwrapList(json, ['issues']);
    for (const item of items) {
      if (!isRecord(item)) continue;
      if (typeof item.description === 'string' && descriptionMatchesDelegation(item.description, delegationId)) {
        const issue = issueFromRecord(item);
        if (issue) return issue;
      }
    }
    return null;
  }

  async getIssue(issueId: string): Promise<BridgeRemoteIssue> {
    const json = await this.request(`/api/issues/${encodeURIComponent(issueId)}`, { method: 'GET' });
    const issue = parseIssuePayload(json);
    if (!issue) {
      throw new BridgeRequestError(
        `无法解析 issue 响应：${truncate(JSON.stringify(json ?? ''), MAX_ERROR_LENGTH)}`,
        null,
      );
    }
    return issue;
  }

  async listComments(issueId: string): Promise<BridgeComment[]> {
    const json = await this.request(`/api/issues/${encodeURIComponent(issueId)}/comments`, { method: 'GET' });
    return parseCommentsPayload(json);
  }

  async addComment(issueId: string, content: string, idempotencyKey?: string): Promise<{ id: string | null }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const json = await this.request(`/api/issues/${encodeURIComponent(issueId)}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content }),
    });
    return { id: parseCommentId(json) };
  }

  async listProjects(): Promise<BridgeProject[]> {
    const workspaceId = this.config.workspaceId;
    const suffix = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : '';
    const json = await this.request(`/api/projects${suffix}`, { method: 'GET' });
    return mapProjects(json);
  }

  async listAssignees(): Promise<BridgeAssignee[]> {
    const workspaceId = this.config.workspaceId;
    const requests: Promise<unknown>[] = [];
    if (workspaceId) {
      requests.push(
        this.request(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, { method: 'GET' }),
        this.request(`/api/agents?workspace_id=${encodeURIComponent(workspaceId)}`, { method: 'GET' }),
      );
    } else {
      requests.push(
        Promise.resolve([]),
        this.request('/api/agents', { method: 'GET' }),
      );
    }
    requests.push(this.request('/api/squads', { method: 'GET' }));
    const [members, agents, squads] = await Promise.all(requests);
    return mergeAssignees(mapAgents(agents), mapSquads(squads), mapMembers(members));
  }
}

class CliMulticaBridge implements MulticaBridge {
  readonly mode: BridgeMode = 'cli';
  readonly defaultProjectId: string | null;
  readonly defaultAssigneeId: string | null;
  readonly defaultAssigneeType: AssigneeType | null = null;

  constructor(private readonly config: MulticaCliConfig) {
    this.defaultProjectId = config.projectId;
    this.defaultAssigneeId = config.assigneeId;
  }

  issueUrl(identifier: string): string {
    return issueUrlFor(identifier);
  }

  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (this.config.workspaceId) env.MULTICA_WORKSPACE_ID = this.config.workspaceId;
    return env;
  }

  private async run(args: string[], timeoutMs: number, action: string): Promise<string> {
    let result: ProcessResult;
    try {
      result = await runProcess(this.config.cliPath, args, this.config.workDir, timeoutMs, this.env());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('无法启动')) throw new BridgeUnavailableError(message);
      throw new BridgeRequestError(message, null, true);
    }
    if (result.exitCode !== 0) {
      const raw = (result.stderr || result.stdout || `退出码 ${result.exitCode ?? 'unknown'}`).trim();
      const message = `${action}失败：${truncate(raw, MAX_ERROR_LENGTH)}`;
      const status = result.exitCode === 4 ? 404 : null;
      const transient =
        status === null && /timeout|超时|ECONN|ETIMEDOUT|ENOTFOUND|socket|network|无法连接|connection/i.test(raw);
      throw new BridgeRequestError(message, status, transient);
    }
    return result.stdout;
  }

  private async withTempFile<T>(name: string, content: string, fn: (fileName: string) => Promise<T>): Promise<T> {
    const filePath = path.join(this.config.workDir, name);
    writeFileSync(filePath, content, 'utf8');
    try {
      return await fn(name);
    } finally {
      try {
        unlinkSync(filePath);
      } catch {
        // 临时文件清理失败不影响结果
      }
    }
  }

  private async writeAttachmentFiles(attachments: BridgeAttachmentInput[]): Promise<{
    dirName: string;
    relativePaths: string[];
  }> {
    const dirName = `.delegation-attachments-${randomUUID()}`;
    const dir = path.join(this.config.workDir, dirName);
    mkdirSync(dir, { recursive: true });
    const relativePaths: string[] = [];
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index]!;
      const base = path.basename(attachment.filename.trim() || `attachment-${index + 1}`).replace(/[^\w.\-]+/g, '_');
      const fileName = `${index + 1}-${base || `attachment-${index + 1}`}`;
      writeFileSync(path.join(dir, fileName), attachment.bytes);
      relativePaths.push(path.join(dirName, fileName));
    }
    return { dirName, relativePaths };
  }

  async createIssue(input: BridgeCreateIssueInput): Promise<BridgeCreatedIssue> {
    const fileName = `.delegation-issue-${randomUUID()}.md`;
    const attachments = input.attachments ?? [];
    let attachmentDir: string | null = null;
    let attachmentPaths: string[] = [];
    if (attachments.length > 0) {
      const written = await this.writeAttachmentFiles(attachments);
      attachmentDir = written.dirName;
      attachmentPaths = written.relativePaths;
    }
    try {
      const stdout = await this.withTempFile(fileName, input.description, (file) => {
        const args = [
          'issue',
          'create',
          '--title',
          input.title,
          '--description-file',
          file,
          '--project',
          input.projectId,
          '--assignee-id',
          input.assigneeId,
          '--output',
          'json',
        ];
        for (const attachmentPath of attachmentPaths) {
          args.push('--attachment', attachmentPath);
        }
        return this.run(args, CLI_CREATE_TIMEOUT_MS, '创建 Multica issue');
      });
      const json = parseJsonOutput<unknown>(stdout, 'multica issue create');
      const issue = parseIssuePayload(json);
      if (!issue) {
        throw new BridgeRequestError(
          `无法解析 multica issue create 输出：${truncate(stdout, MAX_ERROR_LENGTH)}`,
          null,
        );
      }
      return { id: issue.id, identifier: issue.identifier, url: issue.url };
    } finally {
      if (attachmentDir) {
        try {
          rmSync(path.join(this.config.workDir, attachmentDir), { recursive: true, force: true });
        } catch {
          // 临时附件清理失败不影响结果
        }
      }
    }
  }

  async findIssueByMarker(delegationId: string): Promise<BridgeRemoteIssue | null> {
    const stdout = await this.run(
      ['issue', 'search', delegationId, '--include-closed', '--limit', '10', '--output', 'json'],
      CLI_ISSUE_TIMEOUT_MS,
      '检索 Multica issue',
    );
    const json = parseJsonOutput<unknown>(stdout, 'multica issue search');
    for (const item of unwrapList(json, ['issues'])) {
      if (!isRecord(item)) continue;
      if (typeof item.description === 'string' && descriptionMatchesDelegation(item.description, delegationId)) {
        const issue = issueFromRecord(item);
        if (issue) return issue;
      }
    }
    return null;
  }

  async getIssue(issueId: string): Promise<BridgeRemoteIssue> {
    const stdout = await this.run(
      ['issue', 'get', issueId, '--output', 'json'],
      CLI_ISSUE_TIMEOUT_MS,
      '获取 Multica issue',
    );
    const json = parseJsonOutput<unknown>(stdout, 'multica issue get');
    const issue = parseIssuePayload(json);
    if (!issue) {
      throw new BridgeRequestError(
        `无法解析 multica issue get 输出：${truncate(stdout, MAX_ERROR_LENGTH)}`,
        null,
      );
    }
    return issue;
  }

  async listComments(issueId: string): Promise<BridgeComment[]> {
    const stdout = await this.run(
      ['issue', 'comment', 'list', issueId, '--full', '--output', 'json'],
      CLI_ISSUE_TIMEOUT_MS,
      '获取 Multica issue 评论',
    );
    const json = parseJsonOutput<unknown>(stdout, 'multica issue comment list');
    return parseCommentsPayload(json);
  }

  async addComment(issueId: string, content: string, idempotencyKey?: string): Promise<{ id: string | null }> {
    const safeKey = idempotencyKey ? idempotencyKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) : randomUUID();
    const fileName = `.delegation-comment-${safeKey}.md`;
    const stdout = await this.withTempFile(fileName, content, (file) => {
      const args = ['issue', 'comment', 'add', issueId, '--content-file', file, '--output', 'json'];
      if (idempotencyKey) args.push('--idempotency-key', idempotencyKey);
      return this.run(args, CLI_COMMENT_TIMEOUT_MS, '写入 Multica issue 评论');
    });
    try {
      const json = JSON.parse(stdout.trim()) as unknown;
      return { id: parseCommentId(json) };
    } catch {
      return { id: null };
    }
  }

  async listProjects(): Promise<BridgeProject[]> {
    const stdout = await this.run(
      ['project', 'list', '--output', 'json'],
      CLI_LIST_TIMEOUT_MS,
      '获取 Multica 项目列表',
    );
    const json = parseJsonOutput<unknown>(stdout, 'multica project list');
    return mapProjects(json);
  }

  async listAssignees(): Promise<BridgeAssignee[]> {
    const workspaceArgs = ['workspace', 'member', 'list', '--output', 'json'];
    const [membersOut, agentsOut, squadsOut] = await Promise.all([
      this.run(workspaceArgs, CLI_LIST_TIMEOUT_MS, '获取 Multica 成员列表'),
      this.run(['agent', 'list', '--output', 'json'], CLI_LIST_TIMEOUT_MS, '获取 Multica 执行人列表'),
      this.run(['squad', 'list', '--output', 'json'], CLI_LIST_TIMEOUT_MS, '获取 Multica 小队列表'),
    ]);
    const members = mapMembers(parseJsonOutput<unknown>(membersOut, 'multica workspace member list'));
    const agents = mapAgents(parseJsonOutput<unknown>(agentsOut, 'multica agent list'));
    const squads = mapSquads(parseJsonOutput<unknown>(squadsOut, 'multica squad list'));
    return mergeAssignees(agents, squads, members);
  }
}

/** 本地无 MULTICA_API_TOKEN 时使用 CLI；配置令牌后改用 HTTP API */
export function createMulticaBridge(options: { searchDir: string; workDir: string }): MulticaBridge {
  if (hasMulticaApiToken()) {
    return new ApiMulticaBridge(resolveMulticaApiConfig({ searchDir: options.searchDir }));
  }
  return new CliMulticaBridge(resolveMulticaCliConfig(options));
}
