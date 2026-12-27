import { createHash, randomUUID } from 'node:crypto';
import type {
  AiDelegation,
  AiDelegationFeedback,
  AiDelegationPreview,
  AiDelegationResultRef,
  AiDelegationStatus,
  AiDelegationStatusCounts,
  AiDelegationSummary,
  AiDelegationSyncResult,
  AssigneeType,
  FeatureRequestAttachmentInput,
} from '@dashboard/shared';
import { withTransaction, type Db } from '../db';
import {
  mapAiDelegation,
  type AiDelegationFeedbackRow,
  type AiDelegationRow,
  type TaskRow,
} from '../db/mappers';
import { AppError } from '../errors';
import {
  listAiDelegationAttachments,
  listAiDelegationAttachmentsByDelegation,
  loadAiDelegationAttachmentPayloads,
  saveAiDelegationAttachments,
} from './ai-delegation-attachments';
import { deriveExpectedDeliverable } from './delegation-text';
import { decodeAttachments } from './feature-request-attachments';
import { syncLegacyFeatureRequests } from './legacy-feature-requests';
import {
  BridgeRequestError,
  buildDelegationDescription,
  isBridgeAccessError,
  isBridgeUnavailableError,
  type BridgeAssignee,
  type BridgeComment,
  type BridgeProject,
  type BridgeRemoteIssue,
  type MulticaBridge,
} from './multica-bridge';

const DISPATCH_LOCK_MS = 60_000;
const STATUS_PROGRESS_MAX = 1000;
const ERROR_MAX = 1000;

const EMPTY_COUNTS: AiDelegationStatusCounts = {
  awaiting_pickup: 0,
  running: 0,
  needs_user: 0,
  pending_acceptance: 0,
  archived: 0,
  failed: 0,
  cancelled: 0,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function clipNullable(value: string, max: number): string | null {
  const clipped = clip(value, max);
  return clipped || null;
}

/** 超时/离线类错误：保留上次可信状态，只记录同步错误 */
function isOfflineError(error: unknown): boolean {
  if (isBridgeUnavailableError(error)) return true;
  return (
    error instanceof BridgeRequestError &&
    (error.transient || (error.status !== null && (error.status >= 500 || error.status === 429)))
  );
}

function toAppError(error: unknown, prefix: string): AppError {
  if (error instanceof AppError) return error;
  if (isBridgeUnavailableError(error)) {
    return AppError.bridgeUnavailable(`${prefix}：${errorMessage(error)}`);
  }
  if (error instanceof BridgeRequestError) {
    if (error.transient || error.status === null || error.status >= 500 || error.status === 429) {
      return AppError.bridgeUnavailable(`${prefix}：${error.message}`);
    }
    return AppError.badRequest(`${prefix}：${error.message}`);
  }
  return new AppError('INTERNAL_ERROR', 500, `${prefix}：${errorMessage(error)}`);
}

/** 远端状态 → 本地状态；未知状态返回 null 表示保留本地状态 */
export function mapRemoteIssueStatus(
  status: string | null | undefined,
  category: string | null | undefined,
): AiDelegationStatus | null {
  const candidates = [category, status].map((value) =>
    typeof value === 'string' ? value.trim().toLowerCase() : '',
  );
  for (const value of candidates) {
    if (!value) continue;
    if (value === 'backlog' || value === 'todo' || value === 'open' || value === 'triage') {
      return 'awaiting_pickup';
    }
    if (value === 'in_progress' || value === 'in-progress' || value === 'started' || value === 'active') {
      return 'running';
    }
    if (value === 'blocked') return 'needs_user';
    if (
      value === 'in_review' ||
      value === 'in-review' ||
      value === 'review' ||
      value === 'done' ||
      value === 'completed'
    ) {
      return 'pending_acceptance';
    }
    if (value === 'cancelled' || value === 'canceled') return 'cancelled';
  }
  return null;
}

function deriveTitle(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return 'AI 委派任务';
  const first = line.split(/[，。；;,.!?！？]/)[0]?.trim() ?? '';
  const candidate = first || line;
  return candidate.length > 40 ? candidate.slice(0, 40) : candidate;
}

const FRONTEND_PATTERN =
  /(前端|页面|界面|样式|布局|组件|交互|动效|动画|响应式|vue|react|css|html|ui|ux|浏览器|移动端|android|ios|小程序)/i;
const BACKEND_PATTERN =
  /(后端|接口|api|服务端|数据库|sql|表结构|迁移|部署|脚本|node(?:\.?js)?|fastify|性能优化|索引|缓存|队列|日志|鉴权|认证|权限)/i;
const DEVELOPMENT_PATTERN =
  /(开发|实现|修复|重构|功能|需求|代码|bug|缺陷|测试|联调|集成|上线|发布|改造|迁移)/i;
const GENERAL_PATTERN = /(整理|调研|方案|计划|文档|总结|分析|对比|评估|写作|翻译|梳理|规划|流程)/i;

interface AssigneeContext {
  frontend: boolean;
  backend: boolean;
  development: boolean;
  general: boolean;
}

function scoreAssignee(option: BridgeAssignee, lowerText: string, context: AssigneeContext): number {
  const label = `${option.name} ${option.capability}`.toLowerCase();
  let score = 0;
  const name = option.name.trim().toLowerCase();
  if (name && lowerText.includes(name)) score += 100;
  if (context.frontend && label.includes('前端')) score += 60;
  if (context.backend && /(后端|node|服务端)/i.test(label)) score += 60;
  if (context.development && option.type === 'squad') score += 55;
  if (context.development && option.type === 'agent') score += 25;
  if (context.general && /(mika|协调|工作流|chief|统筹|助理)/i.test(label)) score += 60;
  if (context.frontend && context.backend && option.type === 'squad') score += 40;
  return score;
}

function pickSuggestedAssignee(
  assignees: BridgeAssignee[],
  text: string,
): { assignee: BridgeAssignee | null; confidence: 'high' | 'low' } {
  if (assignees.length === 0) return { assignee: null, confidence: 'low' };
  if (assignees.length === 1) return { assignee: assignees[0] ?? null, confidence: 'high' };
  const lowerText = text.toLowerCase();
  const context: AssigneeContext = {
    frontend: FRONTEND_PATTERN.test(text),
    backend: BACKEND_PATTERN.test(text),
    development: DEVELOPMENT_PATTERN.test(text),
    general: GENERAL_PATTERN.test(text),
  };
  const scored = assignees
    .map((option) => ({ option, score: scoreAssignee(option, lowerText, context) }))
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score <= 0) return { assignee: null, confidence: 'low' };
  const second = scored[1];
  if (second && second.score === top.score) return { assignee: null, confidence: 'low' };
  const margin = top.score - (second?.score ?? 0);
  return {
    assignee: top.option,
    confidence: top.score >= 50 && margin >= 20 ? 'high' : 'low',
  };
}

export interface PreviewAiDelegationInput {
  source_task_id?: string;
  title?: string;
  text?: string;
}

export async function previewAiDelegation(
  db: Db,
  bridge: MulticaBridge,
  input: PreviewAiDelegationInput,
): Promise<AiDelegationPreview> {
  let task: TaskRow | undefined;
  if (input.source_task_id) {
    task = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(input.source_task_id);
    if (!task) throw AppError.notFound('源任务');
    if (task.cancelled_at) throw AppError.badRequest('源任务已取消，无法委派');
  }
  const inputTitle = input.title?.trim() ?? '';
  const inputText = input.text?.trim() ?? '';
  if (!task && !inputTitle && !inputText) {
    throw AppError.badRequest('请填写要委派的内容');
  }
  const title = inputTitle || (task?.title.trim() ?? '') || deriveTitle(inputText);
  const description = inputText || (task?.description.trim() ?? '');
  const expectedDeliverable = deriveExpectedDeliverable(title, description);
  const suggestionText = [title, description, task?.title ?? '', task?.description ?? '']
    .filter(Boolean)
    .join('\n');

  const [projectsResult, assigneesResult] = await Promise.allSettled([
    bridge.listProjects(),
    bridge.listAssignees(),
  ]);
  const projects: BridgeProject[] = projectsResult.status === 'fulfilled' ? projectsResult.value : [];
  const assignees: BridgeAssignee[] =
    assigneesResult.status === 'fulfilled' ? assigneesResult.value : [];
  const available = projectsResult.status === 'fulfilled' && assigneesResult.status === 'fulfilled';
  let errorText: string | null = null;
  if (projectsResult.status === 'rejected') errorText = errorMessage(projectsResult.reason);
  else if (assigneesResult.status === 'rejected') errorText = errorMessage(assigneesResult.reason);

  let suggestedProjectId: string | null = null;
  if (bridge.defaultProjectId && projects.some((project) => project.id === bridge.defaultProjectId)) {
    suggestedProjectId = bridge.defaultProjectId;
  } else if (projects.length === 1) {
    suggestedProjectId = projects[0]?.id ?? null;
  }

  const defaultAssigneeOption = bridge.defaultAssigneeId
    ? (assignees.find((item) => item.id === bridge.defaultAssigneeId) ?? null)
    : null;
  const defaultAssigneeId = defaultAssigneeOption?.id ?? null;
  const defaultAssigneeType = defaultAssigneeOption?.type ?? bridge.defaultAssigneeType;

  const picked = pickSuggestedAssignee(assignees, suggestionText);
  const suggestedAssignee = picked.assignee;
  const suggestedAssigneeId = suggestedAssignee?.id ?? defaultAssigneeId;
  const suggestedAssigneeType = suggestedAssignee?.type ?? (defaultAssigneeId ? defaultAssigneeType : null);
  const confidence = picked.confidence;

  const requiresChoice =
    !available ||
    !suggestedProjectId ||
    !suggestedAssigneeId ||
    confidence === 'low' ||
    projects.length === 0 ||
    assignees.length === 0;

  return {
    title,
    description,
    expected_deliverable: expectedDeliverable,
    project_options: projects,
    assignee_options: assignees,
    suggested_project_id: suggestedProjectId,
    suggested_assignee_id: suggestedAssigneeId,
    suggested_assignee_type: suggestedAssigneeType ?? null,
    assignee_confidence: confidence,
    requires_choice: requiresChoice,
    bridge: {
      mode: bridge.mode,
      available,
      error: errorText,
      default_project_id: bridge.defaultProjectId,
      default_assignee_id: bridge.defaultAssigneeId,
      default_assignee_type: bridge.defaultAssigneeType,
    },
  };
}

export interface CreateAiDelegationInput {
  request_id?: string;
  source_task_id?: string | null;
  title: string;
  description?: string;
  expected_deliverable?: string;
  project_id?: string | null;
  assignee_id?: string | null;
  assignee_type?: AssigneeType | null;
  attachments?: FeatureRequestAttachmentInput[];
}

export interface CreateAiDelegationResult {
  delegation: AiDelegation;
  created: boolean;
}

async function requireRowById(db: Db, id: string): Promise<AiDelegationRow> {
  const row = await db.prepare<AiDelegationRow>('SELECT * FROM ai_delegations WHERE id = ?').get(id);
  if (!row) throw AppError.notFound('AI 委派');
  return row;
}

async function withAttachments(db: Db, delegation: AiDelegation): Promise<AiDelegation> {
  return { ...delegation, attachments: await listAiDelegationAttachments(db, delegation.id) };
}

async function withAttachmentsBatch(db: Db, delegations: AiDelegation[]): Promise<AiDelegation[]> {
  const grouped = await listAiDelegationAttachmentsByDelegation(
    db,
    delegations.map((item) => item.id),
  );
  return delegations.map((item) => ({ ...item, attachments: grouped.get(item.id) ?? [] }));
}

async function requireAccessibleRow(db: Db, id: string): Promise<AiDelegationRow> {
  const row = await requireRowById(db, id);
  if (row.accessible !== 1) throw AppError.notFound('AI 委派');
  return row;
}

type RemoteIssueLike = Pick<BridgeRemoteIssue, 'id' | 'identifier' | 'url'> &
  Partial<Pick<BridgeRemoteIssue, 'status' | 'statusCategory' | 'updatedAt'>>;

async function applyCreatedRemoteIssue(
  db: Db,
  id: string,
  issue: RemoteIssueLike,
  now: Date,
): Promise<void> {
  const stamp = now.toISOString();
  await db
    .prepare(
      `UPDATE ai_delegations SET
         remote_issue_id = @remote_issue_id,
         remote_issue_identifier = @remote_issue_identifier,
         remote_issue_url = @remote_issue_url,
         remote_status = @remote_status,
         remote_status_category = @remote_status_category,
         remote_updated_at = COALESCE(@remote_updated_at, remote_updated_at),
         status = CASE WHEN archived_at IS NOT NULL THEN 'archived' ELSE @status END,
         error = NULL,
         accessible = 1,
         dispatched_at = COALESCE(dispatched_at, @dispatched_at),
         dispatch_lock_until = NULL,
         updated_at = @updated_at
       WHERE id = @id AND remote_issue_id IS NULL`,
    )
    .run({
      id,
      remote_issue_id: issue.id,
      remote_issue_identifier: issue.identifier,
      remote_issue_url: issue.url,
      remote_status: issue.status || null,
      remote_status_category: issue.statusCategory || issue.status || null,
      remote_updated_at: issue.updatedAt ?? null,
      status: mapRemoteIssueStatus(issue.status, issue.statusCategory) ?? 'awaiting_pickup',
      dispatched_at: stamp,
      updated_at: stamp,
    });
}

async function markDispatchFailure(db: Db, id: string, message: string, now: Date): Promise<void> {
  const stamp = now.toISOString();
  await db
    .prepare(
      `UPDATE ai_delegations SET status = CASE WHEN archived_at IS NOT NULL THEN 'archived' ELSE 'failed' END,
         error = @error, dispatch_lock_until = NULL, updated_at = @updated_at
       WHERE id = @id`,
    )
    .run({ id, error: clip(message, ERROR_MAX) || '提交失败', updated_at: stamp });
}

/**
 * 提交委派到 Multica：先按委派 ID 标记对账，再抢锁创建，创建异常时再次对账。
 * 重复点击、超时重试与乱序回调都不会重复创建远端 issue。
 */
export async function dispatchAiDelegation(
  db: Db,
  bridge: MulticaBridge,
  row: AiDelegationRow,
  dataDir: string,
  now: Date = new Date(),
): Promise<AiDelegationRow> {
  if (row.remote_issue_id) return row;

  if (row.attempts > 0) {
    try {
      const found = await bridge.findIssueByMarker(row.id);
      if (found) {
        await applyCreatedRemoteIssue(db, row.id, found, now);
        return requireRowById(db, row.id);
      }
    } catch (error) {
      await markDispatchFailure(db, row.id, `无法核对上次提交结果：${errorMessage(error)}`, now);
      return requireRowById(db, row.id);
    }
  }

  const stamp = now.toISOString();
  const lockUntil = new Date(now.getTime() + DISPATCH_LOCK_MS).toISOString();
  const claimed = await db
    .prepare(
      `UPDATE ai_delegations SET dispatch_lock_until = @lock_until, attempts = attempts + 1, error = NULL,
         status = CASE WHEN status = 'failed' THEN 'awaiting_pickup' ELSE status END, updated_at = @updated_at
       WHERE id = @id AND remote_issue_id IS NULL AND (dispatch_lock_until IS NULL OR dispatch_lock_until <= @now)`,
    )
    .run({ id: row.id, lock_until: lockUntil, updated_at: stamp, now: stamp });
  if (claimed.changes === 0) {
    const fresh = await requireRowById(db, row.id);
    if (fresh.remote_issue_id) return fresh;
    throw AppError.conflict('该委派正在提交中，请稍后重试', { delegation_id: row.id });
  }

  const claimedRow = await requireRowById(db, row.id);
  const projectId = claimedRow.project_id ?? bridge.defaultProjectId;
  const assigneeId = claimedRow.assignee_id ?? bridge.defaultAssigneeId;
  if (!projectId || !assigneeId) {
    await markDispatchFailure(db, row.id, '缺少目标项目或执行人配置，无法提交到 Multica', now);
    return requireRowById(db, row.id);
  }
  let assigneeType = claimedRow.assignee_type;
  if (!assigneeType) {
    if (assigneeId === bridge.defaultAssigneeId && bridge.defaultAssigneeType) {
      assigneeType = bridge.defaultAssigneeType;
    } else {
      // 历史迁移记录没有 assignee_type，真实桥接的默认执行人类型为空，需要反查执行人列表
      let assignees: BridgeAssignee[];
      try {
        assignees = await bridge.listAssignees();
      } catch (error) {
        await markDispatchFailure(db, row.id, `无法获取执行人列表：${errorMessage(error)}`, now);
        return requireRowById(db, row.id);
      }
      const match = assignees.find((item) => item.id === assigneeId);
      if (!match) {
        await markDispatchFailure(db, row.id, '执行人不存在或已不可用，无法提交到 Multica', now);
        return requireRowById(db, row.id);
      }
      assigneeType = match.type;
    }
  }
  if (
    claimedRow.project_id !== projectId ||
    claimedRow.assignee_id !== assigneeId ||
    claimedRow.assignee_type !== assigneeType
  ) {
    // 回填解析出的项目/执行人，后续重试与详情不再依赖桥接默认配置
    await db
      .prepare(
        `UPDATE ai_delegations SET project_id = @project_id, assignee_id = @assignee_id, assignee_type = @assignee_type
         WHERE id = @id`,
      )
      .run({ id: row.id, project_id: projectId, assignee_id: assigneeId, assignee_type: assigneeType });
  }

  try {
    const attachments = await loadAiDelegationAttachmentPayloads(db, dataDir, claimedRow.id);
    const created = await bridge.createIssue({
      title: claimedRow.title,
      description: buildDelegationDescription({
        delegationId: claimedRow.id,
        requestId: claimedRow.request_id,
        title: claimedRow.title,
        description: claimedRow.description,
        expectedDeliverable: claimedRow.expected_deliverable,
      }),
      projectId,
      assigneeId,
      assigneeType,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    await applyCreatedRemoteIssue(db, row.id, created, now);
    return requireRowById(db, row.id);
  } catch (error) {
    try {
      const found = await bridge.findIssueByMarker(row.id);
      if (found) {
        await applyCreatedRemoteIssue(db, row.id, found, now);
        return requireRowById(db, row.id);
      }
    } catch {
      // 对账失败时保留下方原始提交错误
    }
    await markDispatchFailure(db, row.id, errorMessage(error), now);
    return requireRowById(db, row.id);
  }
}

export async function createAiDelegation(
  db: Db,
  bridge: MulticaBridge,
  input: CreateAiDelegationInput,
  dataDir: string,
  now: Date = new Date(),
): Promise<CreateAiDelegationResult> {
  const requestId = input.request_id ?? randomUUID();
  const existing = await db
    .prepare<AiDelegationRow>('SELECT * FROM ai_delegations WHERE request_id = ?')
    .get(requestId);
  if (existing) {
    return { delegation: await withAttachments(db, mapAiDelegation(existing)), created: false };
  }

  const attachments = decodeAttachments(input.attachments);

  const sourceTaskId = input.source_task_id ?? null;
  if (sourceTaskId) {
    const task = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(sourceTaskId);
    if (!task) throw AppError.notFound('源任务');
    if (task.cancelled_at) throw AppError.badRequest('源任务已取消，无法委派');
    const active = await db
      .prepare<{ id: string }>(
        `SELECT id FROM ai_delegations
         WHERE source_task_id = @source_task_id
           AND status IN ('awaiting_pickup', 'running', 'needs_user', 'pending_acceptance')
           AND accessible = 1 AND archived_at IS NULL AND returned_to_self_at IS NULL
         LIMIT 1`,
      )
      .get({ source_task_id: sourceTaskId });
    if (active) throw AppError.conflict('该任务已有进行中的 AI 委派', { delegation_id: active.id });
  }

  const projectId = input.project_id ?? bridge.defaultProjectId;
  if (!projectId) throw AppError.badRequest('请选择目标项目');
  const assigneeId = input.assignee_id ?? bridge.defaultAssigneeId;
  if (!assigneeId) throw AppError.badRequest('请选择执行人');

  let assigneeType: AssigneeType;
  if (input.assignee_type) {
    assigneeType = input.assignee_type;
  } else if (assigneeId === bridge.defaultAssigneeId && bridge.defaultAssigneeType) {
    assigneeType = bridge.defaultAssigneeType;
  } else {
    let assignees: BridgeAssignee[];
    try {
      assignees = await bridge.listAssignees();
    } catch (error) {
      throw toAppError(error, '无法获取执行人列表');
    }
    const match = assignees.find((item) => item.id === assigneeId);
    if (!match) throw AppError.badRequest('执行人不存在或已不可用');
    assigneeType = match.type;
  }

  const description = input.description?.trim() ?? '';
  const expectedDeliverable =
    input.expected_deliverable?.trim() || deriveExpectedDeliverable(input.title, description);
  const id = randomUUID();
  const stamp = now.toISOString();
  const inserted = await withTransaction(db, async (tx) => {
    const result = await tx
      .prepare(
        `INSERT INTO ai_delegations
           (id, request_id, source_task_id, title, description, expected_deliverable, project_id, assignee_id, assignee_type,
            status, result_refs, attempts, accessible, created_at, updated_at)
         VALUES
           (@id, @request_id, @source_task_id, @title, @description, @expected_deliverable, @project_id, @assignee_id, @assignee_type,
            'awaiting_pickup', '[]', 0, 1, @created_at, @updated_at)
         ON CONFLICT(request_id) DO NOTHING`,
      )
      .run({
        id,
        request_id: requestId,
        source_task_id: sourceTaskId,
        title: input.title,
        description,
        expected_deliverable: expectedDeliverable,
        project_id: projectId,
        assignee_id: assigneeId,
        assignee_type: assigneeType,
        created_at: stamp,
        updated_at: stamp,
      });
    if (result.changes > 0) {
      await saveAiDelegationAttachments(tx, dataDir, id, attachments);
    }
    return result;
  });
  if (inserted.changes === 0) {
    const raced = await db
      .prepare<AiDelegationRow>('SELECT * FROM ai_delegations WHERE request_id = ?')
      .get(requestId);
    if (!raced) throw new AppError('INTERNAL_ERROR', 500, '创建 AI 委派失败');
    return { delegation: await withAttachments(db, mapAiDelegation(raced)), created: false };
  }
  const row = await requireRowById(db, id);
  const finalRow = await dispatchAiDelegation(db, bridge, row, dataDir, now);
  return { delegation: await withAttachments(db, mapAiDelegation(finalRow)), created: true };
}

export async function retryAiDelegation(
  db: Db,
  bridge: MulticaBridge,
  id: string,
  dataDir: string,
  now: Date = new Date(),
): Promise<AiDelegation> {
  const row = await requireAccessibleRow(db, id);
  if (row.archived_at) throw AppError.conflict('已归档的委派不能重试');
  if (row.returned_to_self_at) throw AppError.conflict('已收回任务的委派不能重试');
  if (row.status !== 'failed') throw AppError.conflict('只有失败的委派可以重试');
  if (row.remote_issue_id) {
    await syncDelegations(db, bridge, { ids: [id] }, now);
  } else {
    await dispatchAiDelegation(db, bridge, row, dataDir, now);
  }
  return withAttachments(db, mapAiDelegation(await requireRowById(db, id)));
}

export async function returnAiDelegationToSelf(
  db: Db,
  id: string,
  now: Date = new Date(),
): Promise<AiDelegation> {
  const row = await requireAccessibleRow(db, id);
  if (row.archived_at) throw AppError.conflict('已归档的委派不能收回任务');
  if (row.status !== 'failed' && row.status !== 'cancelled') {
    throw AppError.conflict('只有失败或已取消的委派可以收回任务');
  }
  const stamp = now.toISOString();
  await db
    .prepare(
      `UPDATE ai_delegations SET returned_to_self_at = @returned_to_self_at, updated_at = @updated_at
       WHERE id = @id AND returned_to_self_at IS NULL`,
    )
    .run({ id, returned_to_self_at: stamp, updated_at: stamp });
  return withAttachments(db, mapAiDelegation(await requireRowById(db, id)));
}

export async function archiveAiDelegation(
  db: Db,
  id: string,
  input: { complete_source_task?: boolean },
  now: Date = new Date(),
): Promise<AiDelegation> {
  const row = await requireAccessibleRow(db, id);
  const stamp = now.toISOString();
  if (!row.archived_at) {
    await db
      .prepare(
        `UPDATE ai_delegations SET status = 'archived', archived_at = @archived_at, dispatch_lock_until = NULL,
           updated_at = @updated_at
         WHERE id = @id AND archived_at IS NULL`,
      )
      .run({ id, archived_at: stamp, updated_at: stamp });
  }
  if (input.complete_source_task && row.source_task_id) {
    await db
      .prepare(
        `UPDATE tasks SET status = 'done', completed_at = COALESCE(completed_at, @completed_at), updated_at = @updated_at
         WHERE id = @id AND status = 'todo' AND cancelled_at IS NULL`,
      )
      .run({ id: row.source_task_id, completed_at: stamp, updated_at: stamp });
  }
  return withAttachments(db, mapAiDelegation(await requireRowById(db, id)));
}

function mapFeedbackRow(row: AiDelegationFeedbackRow): AiDelegationFeedback {
  return {
    id: row.id,
    delegation_id: row.delegation_id,
    content: row.content,
    remote_comment_id: row.remote_comment_id,
    created_at: row.created_at,
  };
}

export interface FeedbackInput {
  content: string;
  request_id?: string;
}

export interface FeedbackResult {
  feedback: AiDelegationFeedback;
  created: boolean;
}

export async function addAiDelegationFeedback(
  db: Db,
  bridge: MulticaBridge,
  id: string,
  input: FeedbackInput,
  now: Date = new Date(),
): Promise<FeedbackResult> {
  const row = await requireAccessibleRow(db, id);
  if (row.archived_at) throw AppError.conflict('已归档的委派不能继续反馈');
  if (!row.remote_issue_id) throw AppError.conflict('委派尚未提交到 Multica，暂时无法反馈');

  const content = input.content.trim();
  const requestId =
    input.request_id ?? `auto-${createHash('sha256').update(`${id}\n${content}`).digest('hex').slice(0, 32)}`;
  const existing = await db
    .prepare<AiDelegationFeedbackRow>(
      'SELECT * FROM ai_delegation_feedback WHERE delegation_id = ? AND request_id = ?',
    )
    .get(id, requestId);
  if (existing) return { feedback: mapFeedbackRow(existing), created: false };

  const idempotencyKey = `delegation-feedback-${createHash('sha256')
    .update(`${id}:${requestId}`)
    .digest('hex')
    .slice(0, 40)}`;
  let remote: { id: string | null };
  try {
    remote = await bridge.addComment(row.remote_issue_id, content, idempotencyKey);
  } catch (error) {
    throw toAppError(error, '发送反馈失败');
  }

  const feedbackId = randomUUID();
  const stamp = now.toISOString();
  const inserted = await db
    .prepare(
      `INSERT INTO ai_delegation_feedback (id, delegation_id, request_id, content, remote_comment_id, created_at)
       VALUES (@id, @delegation_id, @request_id, @content, @remote_comment_id, @created_at)
       ON CONFLICT(delegation_id, request_id) DO NOTHING`,
    )
    .run({
      id: feedbackId,
      delegation_id: id,
      request_id: requestId,
      content,
      remote_comment_id: remote.id,
      created_at: stamp,
    });
  if (inserted.changes === 0) {
    const raced = await db
      .prepare<AiDelegationFeedbackRow>(
        'SELECT * FROM ai_delegation_feedback WHERE delegation_id = ? AND request_id = ?',
      )
      .get(id, requestId);
    if (raced) return { feedback: mapFeedbackRow(raced), created: false };
  }
  await db
    .prepare('UPDATE ai_delegations SET updated_at = @updated_at WHERE id = @id')
    .run({ id, updated_at: stamp });
  return {
    feedback: {
      id: feedbackId,
      delegation_id: id,
      content,
      remote_comment_id: remote.id,
      created_at: stamp,
    },
    created: true,
  };
}

async function markSyncError(
  db: Db,
  id: string,
  message: string,
  options: { markInaccessible: boolean },
  now: Date,
): Promise<number> {
  const clipped = clip(message, ERROR_MAX) || '同步失败';
  if (options.markInaccessible) {
    const updated = await db
      .prepare(
        `UPDATE ai_delegations SET accessible = 0, last_sync_error = @error, updated_at = @updated_at
         WHERE id = @id AND archived_at IS NULL AND returned_to_self_at IS NULL`,
      )
      .run({ id, error: clipped, updated_at: now.toISOString() });
    return updated.changes;
  }
  const updated = await db
    .prepare(
      `UPDATE ai_delegations SET last_sync_error = @error
       WHERE id = @id AND archived_at IS NULL AND returned_to_self_at IS NULL`,
    )
    .run({ id, error: clipped });
  return updated.changes;
}

/** 从 Multica 同步委派状态与结果；显式 ids 也会尝试按标记对账尚未落库的远端 issue */
export async function syncDelegations(
  db: Db,
  bridge: MulticaBridge,
  input: { ids?: string[] } = {},
  now: Date = new Date(),
): Promise<AiDelegationSyncResult> {
  // 每次同步先幂等并入历史提需求记录：只读写本地库，不新建远端工单、不触发执行
  await syncLegacyFeatureRequests(db);
  const result: AiDelegationSyncResult = { synced: 0, changed: 0, skipped: 0, offline: false, errors: [] };
  const ids = input.ids;
  const rows =
    ids && ids.length > 0
      ? await db
          .prepare<AiDelegationRow>(
            `SELECT * FROM ai_delegations WHERE accessible = 1 AND id IN (${ids.map(() => '?').join(',')})`,
          )
          .all(...ids)
      : await db
          .prepare<AiDelegationRow>(
            `SELECT * FROM ai_delegations WHERE accessible = 1 AND archived_at IS NULL AND returned_to_self_at IS NULL
             AND (remote_issue_id IS NOT NULL OR status = 'failed')
             ORDER BY updated_at DESC, id ASC`,
          )
          .all();

  for (const row of rows) {
    if (row.archived_at) {
      result.skipped += 1;
      continue;
    }

    let current = row;
    if (!current.remote_issue_id) {
      try {
        const found = await bridge.findIssueByMarker(current.id);
        if (!found) {
          result.skipped += 1;
          continue;
        }
        await applyCreatedRemoteIssue(db, current.id, found, now);
        current = await requireRowById(db, current.id);
      } catch (error) {
        const message = errorMessage(error);
        const updated = await markSyncError(db, current.id, message, { markInaccessible: false }, now);
        result.skipped += 1;
        if (updated === 0) continue;
        if (isOfflineError(error)) result.offline = true;
        result.errors.push({ id: current.id, message });
        continue;
      }
    }
    if (!current.remote_issue_id) {
      result.skipped += 1;
      continue;
    }

    let issue: BridgeRemoteIssue;
    try {
      issue = await bridge.getIssue(current.remote_issue_id);
    } catch (error) {
      const message = errorMessage(error);
      const inaccessible = isBridgeAccessError(error);
      const updated = await markSyncError(db, current.id, message, { markInaccessible: inaccessible }, now);
      // 在途同步期间记录已被归档或收回：不写入错误/不可访问状态，按跳过统计
      if (updated === 0) {
        result.skipped += 1;
        continue;
      }
      if (inaccessible) {
        result.changed += 1;
      } else if (isOfflineError(error)) {
        result.offline = true;
      }
      result.errors.push({ id: current.id, message });
      continue;
    }

    // 远端时间戳早于本地已记录值：忽略乱序响应，避免旧状态覆盖新状态
    if (current.remote_updated_at && issue.updatedAt && issue.updatedAt < current.remote_updated_at) {
      result.skipped += 1;
      continue;
    }

    let comments: BridgeComment[];
    try {
      comments = await bridge.listComments(issue.id);
    } catch (error) {
      const message = errorMessage(error);
      const updated = await markSyncError(db, current.id, message, { markInaccessible: false }, now);
      if (updated === 0) {
        result.skipped += 1;
        continue;
      }
      if (isOfflineError(error)) result.offline = true;
      result.errors.push({ id: current.id, message });
      continue;
    }

    const feedbackRows = await db
      .prepare<{ remote_comment_id: string | null }>(
        'SELECT remote_comment_id FROM ai_delegation_feedback WHERE delegation_id = ?',
      )
      .all(current.id);
    const excluded = new Set(
      feedbackRows
        .map((item) => item.remote_comment_id)
        .filter((commentId): commentId is string => Boolean(commentId)),
    );
    const visible = comments.filter((comment) => !excluded.has(comment.id));
    const latest = visible.length > 0 ? visible[visible.length - 1] : undefined;
    const latestProgress = latest ? clipNullable(latest.content, STATUS_PROGRESS_MAX) : null;

    const mapped = mapRemoteIssueStatus(issue.status, issue.statusCategory);
    const nextStatus: AiDelegationStatus =
      mapped ?? (current.status === 'failed' ? 'awaiting_pickup' : current.status);

    const refs: AiDelegationResultRef[] = [];
    const seenUrls = new Set<string>();
    const issueRefUrl = issue.url || current.remote_issue_url || '';
    if (issueRefUrl) {
      refs.push({
        type: 'issue',
        url: issueRefUrl,
        title: `${issue.identifier} ${issue.title}`.trim() || issue.identifier,
      });
      seenUrls.add(issueRefUrl);
    }
    for (const comment of visible) {
      for (const attachment of comment.attachments) {
        if (!attachment.url || seenUrls.has(attachment.url)) continue;
        seenUrls.add(attachment.url);
        refs.push({ type: 'attachment', url: attachment.url, title: attachment.filename });
      }
    }
    const refsJson = JSON.stringify(refs);
    const blockingReason = nextStatus === 'needs_user' ? latestProgress : null;
    const resultSummary = nextStatus === 'pending_acceptance' ? latestProgress : null;
    const nextRemoteUpdatedAt = issue.updatedAt ?? current.remote_updated_at;
    const nextRemoteStatus = issue.status || current.remote_status;
    const nextRemoteCategory = issue.statusCategory || current.remote_status_category;
    const nextIdentifier = issue.identifier || current.remote_issue_identifier;
    const nextUrl = issue.url || current.remote_issue_url;

    const changed =
      nextStatus !== current.status ||
      nextIdentifier !== current.remote_issue_identifier ||
      nextUrl !== current.remote_issue_url ||
      nextRemoteStatus !== current.remote_status ||
      nextRemoteCategory !== current.remote_status_category ||
      nextRemoteUpdatedAt !== current.remote_updated_at ||
      latestProgress !== current.latest_progress ||
      blockingReason !== current.blocking_reason ||
      resultSummary !== current.result_summary ||
      refsJson !== current.result_refs ||
      current.last_sync_error !== null ||
      current.accessible !== 1;

    const stamp = now.toISOString();
    const updated = await db
      .prepare(
        `UPDATE ai_delegations SET
           status = @status,
           remote_issue_id = @remote_issue_id,
           remote_issue_identifier = @remote_issue_identifier,
           remote_issue_url = @remote_issue_url,
           remote_status = @remote_status,
           remote_status_category = @remote_status_category,
           remote_updated_at = @remote_updated_at,
           last_synced_at = @last_synced_at,
           last_sync_error = NULL,
           latest_progress = @latest_progress,
           blocking_reason = @blocking_reason,
           result_summary = @result_summary,
           result_refs = @result_refs,
           error = CASE WHEN @status = 'failed' THEN error ELSE NULL END,
           accessible = 1,
           updated_at = CASE WHEN @changed = 1 THEN @updated_at ELSE updated_at END
         WHERE id = @id AND archived_at IS NULL AND returned_to_self_at IS NULL`,
      )
      .run({
        id: current.id,
        status: nextStatus,
        remote_issue_id: issue.id,
        remote_issue_identifier: nextIdentifier,
        remote_issue_url: nextUrl,
        remote_status: nextRemoteStatus,
        remote_status_category: nextRemoteCategory,
        remote_updated_at: nextRemoteUpdatedAt,
        last_synced_at: stamp,
        latest_progress: latestProgress,
        blocking_reason: blockingReason,
        result_summary: resultSummary,
        result_refs: refsJson,
        changed: changed ? 1 : 0,
        updated_at: stamp,
      });
    // 在途同步期间记录已被归档或收回：不覆盖其状态，按跳过统计
    if (updated.changes === 0) {
      result.skipped += 1;
      continue;
    }
    result.synced += 1;
    if (changed) result.changed += 1;
  }
  return result;
}

export async function getAiDelegationStatusCounts(db: Db): Promise<AiDelegationStatusCounts> {
  // 与列表口径一致：已归档行（archived_at 非空）只计入 archived，不再计入活跃状态
  const rows = await db
    .prepare<{ status: AiDelegationStatus; total: number }>(
      `SELECT CASE WHEN archived_at IS NOT NULL OR status = 'archived' THEN 'archived' ELSE status END AS status,
              COUNT(*) AS total
       FROM ai_delegations WHERE accessible = 1
       GROUP BY 1`,
    )
    .all();
  const counts: AiDelegationStatusCounts = { ...EMPTY_COUNTS };
  for (const row of rows) counts[row.status] = Number(row.total);
  return counts;
}

export async function getAiDelegationSummary(db: Db): Promise<AiDelegationSummary> {
  const counts = await getAiDelegationStatusCounts(db);
  return {
    needs_user: counts.needs_user,
    pending_acceptance: counts.pending_acceptance,
    running: counts.running,
    awaiting_pickup: counts.awaiting_pickup,
    failed: counts.failed,
    cancelled: counts.cancelled,
    total:
      counts.awaiting_pickup +
      counts.running +
      counts.needs_user +
      counts.pending_acceptance +
      counts.failed +
      counts.cancelled,
  };
}

export interface AiDelegationListInput {
  status?: AiDelegationStatus;
  source_task_id?: string;
  include_archived?: boolean;
  limit: number;
  offset: number;
}

export interface AiDelegationListResult {
  items: AiDelegation[];
  total: number;
  counts: AiDelegationStatusCounts;
}

export async function listAiDelegations(db: Db, input: AiDelegationListInput): Promise<AiDelegationListResult> {
  const where = ['accessible = 1'];
  const params: Record<string, string | number> = {};
  if (input.status) {
    if (input.status === 'archived') {
      where.push("(archived_at IS NOT NULL OR status = 'archived')");
    } else {
      where.push('status = @status');
      params.status = input.status;
    }
  }
  if (input.source_task_id) {
    where.push('source_task_id = @source_task_id');
    params.source_task_id = input.source_task_id;
  }
  if (input.status !== 'archived' && !input.include_archived) {
    where.push('archived_at IS NULL');
    if (!input.status) where.push("status <> 'archived'");
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const hasFilterParams = Object.keys(params).length > 0;
  const totalQuery = db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM ai_delegations ${whereSql}`);
  const totalRow = hasFilterParams ? await totalQuery.get(params) : await totalQuery.get();
  const rows = await db
    .prepare<AiDelegationRow>(
      `SELECT * FROM ai_delegations ${whereSql}
       ORDER BY updated_at DESC, created_at DESC, id ASC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: input.limit, offset: input.offset });
  return {
    items: await withAttachmentsBatch(
      db,
      rows.map(mapAiDelegation),
    ),
    total: Number(totalRow?.total ?? 0),
    counts: await getAiDelegationStatusCounts(db),
  };
}

export async function getAiDelegationDetail(db: Db, id: string): Promise<AiDelegation> {
  const row = await requireAccessibleRow(db, id);
  const feedbackRows = await db
    .prepare<AiDelegationFeedbackRow>(
      'SELECT * FROM ai_delegation_feedback WHERE delegation_id = ? ORDER BY created_at ASC, id ASC',
    )
    .all(id);
  return {
    ...mapAiDelegation(row),
    feedbacks: feedbackRows.map(mapFeedbackRow),
    attachments: await listAiDelegationAttachments(db, id),
  };
}

/** 首页展示：需要我处理 → 待验收 → 执行中 → 待领取 → 失败 → 取消 */
export async function listDashboardDelegations(db: Db): Promise<AiDelegation[]> {
  const rows = await db
    .prepare<AiDelegationRow>(
      `SELECT * FROM ai_delegations WHERE accessible = 1 AND archived_at IS NULL AND status <> 'archived'
       ORDER BY CASE status
         WHEN 'needs_user' THEN 0
         WHEN 'pending_acceptance' THEN 1
         WHEN 'running' THEN 2
         WHEN 'awaiting_pickup' THEN 3
         WHEN 'failed' THEN 4
         WHEN 'cancelled' THEN 5
         ELSE 6 END, updated_at DESC, id ASC LIMIT 20`,
    )
    .all();
  return withAttachmentsBatch(
    db,
    rows.map(mapAiDelegation),
  );
}
