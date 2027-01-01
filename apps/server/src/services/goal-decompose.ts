import { randomUUID } from 'node:crypto';
import {
  DECOMPOSE_DEFAULT_TASK_MINUTES,
  GOAL_CUSTOM_VALUE_MAX,
  INSIGHTS_OFFSET_MINUTES,
  dateSchema,
  goalDecompositionDraftSchema,
  resolveGoalPeriod,
  validateDeadlineInPeriod,
  type GoalDecomposeApplyInput,
  type GoalDecomposeApplyResponse,
  type GoalDecomposePreviewInput,
  type GoalDecomposePreviewResponse,
  type GoalDecompositionDraft,
  type GoalPriority,
  type GoalProgressMode,
  type GoalPeriodType,
} from '@dashboard/shared';
import { withTransaction, type Db } from '../db';
import { mapTask, parseJsonColumn, type TaskRow } from '../db/mappers';
import { addDays, compareDates, daysBetween } from '../dates';
import { AppError } from '../errors';
import { getGoalDetail } from './goals';
import { describeWeeklyAiChannelError, type WeeklyAiChannel } from './insights/weekly-report';
import { localDateFromMs, mondayOf } from './insights/time';

const OFFSET_MINUTES = INSIGHTS_OFFSET_MINUTES;
const AI_TIMEOUT_MS = 20_000;
const MAX_AI_TEXT_LENGTH = 24_000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isoAt(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function shortTitle(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) ?? text.trim();
  const cleaned = firstLine.replace(/^(目标|计划|我想|我要)[:：\s]*/u, '').trim() || firstLine;
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}` : cleaned;
}

function clipTitle(text: string, max = 120): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max);
}

function stripBulletPrefix(line: string): string {
  return line
    .replace(/^\s*(?:[-*•·]|第?\d+[.、)）:：]|\d+\))\s*/u, '')
    .trim();
}

function parseEstimateMinutes(segment: string): number | null {
  const hourMatch = segment.match(/(\d+(?:\.\d+)?)\s*(?:个)?\s*(?:小时|h|hr|hours?)/i);
  if (hourMatch) {
    const value = Math.round(Number(hourMatch[1]) * 60);
    if (Number.isFinite(value) && value > 0) return clampMinutes(value);
  }
  const minuteMatch = segment.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min|mins|minutes?)/i);
  if (minuteMatch) {
    const value = Math.round(Number(minuteMatch[1]));
    if (Number.isFinite(value) && value > 0) return clampMinutes(value);
  }
  const dayMatch = segment.match(/(\d+(?:\.\d+)?)\s*天/);
  if (dayMatch) {
    const value = Math.round(Number(dayMatch[1]) * 120);
    if (Number.isFinite(value) && value > 0) return clampMinutes(value);
  }
  return null;
}

function clampMinutes(value: number): number {
  return Math.min(1440, Math.max(5, Math.round(value)));
}

function isDelegatableLine(segment: string): boolean {
  return /(委派|委托|外包|交给|交由|请人|找人|助理|助手|delegate)/i.test(segment);
}

function splitGoalText(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  const rawSegments: string[] = [];
  for (const line of lines) {
    const cleaned = stripBulletPrefix(line);
    if (!cleaned) continue;
    // 如果整行带有明确估时，保留整行；否则按句号/分号拆分
    if (parseEstimateMinutes(cleaned) !== null) {
      rawSegments.push(cleaned);
      continue;
    }
    const parts = cleaned.split(/[。；;]+/u).map((part) => part.trim()).filter((part) => part.length > 0);
    if (parts.length === 0) rawSegments.push(cleaned);
    else rawSegments.push(...parts);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const segment of rawSegments) {
    const key = segment.replace(/\s+/g, '');
    if (seen.has(key)) continue;
    // 忽略纯标题式开头（例如“想在三个月内提升英语”），过短也跳过
    if (segment.length < 4) continue;
    seen.add(key);
    result.push(segment);
    if (result.length >= 8) break;
  }
  return result;
}

interface ResolvedDecomposePeriod {
  period_type: GoalPeriodType;
  period_start: string;
  period_end: string;
  deadline: string | null;
  priority: GoalPriority;
  week_start: string;
  week_end: string;
}

function resolveDecomposePeriod(input: GoalDecomposePreviewInput, today: string): ResolvedDecomposePeriod {
  const weekStartInput = input.week_start ?? mondayOf(today);
  const isMonday = new Date(`${weekStartInput}T00:00:00Z`).getUTCDay() === 1;
  if (!isMonday) throw AppError.badRequest('week_start 必须为周一');
  const weekEnd = addDays(weekStartInput, 6);
  const periodType: GoalPeriodType = input.period_type ?? 'month';
  let periodStart = input.period_start;
  if (!periodStart) {
    const [year, month] = today.split('-').map(Number) as [number, number];
    if (periodType === 'year') periodStart = `${year}-01-01`;
    else if (periodType === 'quarter') {
      const quarterMonth = Math.floor((month - 1) / 3) * 3 + 1;
      periodStart = `${year}-${pad2(quarterMonth)}-01`;
    } else if (periodType === 'month') periodStart = `${year}-${pad2(month)}-01`;
    else periodStart = today;
  }
  let periodEnd = input.period_end ?? null;
  if (periodType === 'custom' && !periodEnd) {
    periodEnd = addDays(periodStart, 89);
  }
  const resolved = resolveGoalPeriod({
    period_type: periodType,
    period_start: periodStart,
    period_end: periodEnd,
  });
  if (!resolved.ok) throw AppError.badRequest(resolved.error ?? '目标周期无效');
  const deadline = input.deadline !== undefined ? input.deadline : null;
  const deadlineError = validateDeadlineInPeriod({
    period_start: resolved.period_start,
    period_end: resolved.period_end,
    deadline,
  });
  if (deadlineError) throw AppError.badRequest(deadlineError);
  return {
    period_type: periodType,
    period_start: resolved.period_start,
    period_end: resolved.period_end,
    deadline,
    priority: input.priority ?? 'medium',
    week_start: weekStartInput,
    week_end: weekEnd,
  };
}

function detectCustomMetric(text: string): { target: number; unit: string } | null {
  const match = text.match(
    /(?:完成|达到|累计|实现|共|目标(?:是|为)?)\s*(\d+(?:\.\d+)?)\s*(篇|章|次|单|个|件|本|小时|公里|页|套|节)/u,
  );
  if (!match) return null;
  const target = Number(match[1]);
  // 复用共享契约的数值上限，超出范围的数值不进入 custom_value 模式，避免本地草稿无法确认
  if (!Number.isFinite(target) || target <= 0 || target > GOAL_CUSTOM_VALUE_MAX) return null;
  return { target, unit: match[2] ?? '' };
}

/** 复用共享日期契约：只接受合法日历日期，模型/文本中的非法日期不进入草稿 */
function parseDraftDate(value: string): string | null {
  const parsed = dateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function buildLocalDraft(
  input: GoalDecomposePreviewInput,
  period: ResolvedDecomposePeriod,
  today: string,
): GoalDecompositionDraft {
  const title = clipTitle(shortTitle(input.text), 120);
  const segments = splitGoalText(input.text);
  const customMetric = detectCustomMetric(input.text);
  const progressMode: GoalProgressMode = customMetric ? 'custom_value' : 'task_completion';

  const rawTaskTitles: string[] = [];
  if (segments.length === 0) {
    rawTaskTitles.push(
      `明确「${title}」的范围与验收标准`,
      `推进「${title}」的关键行动`,
      `复盘「${title}」结果并沉淀经验`,
    );
  } else if (segments.length === 1) {
    rawTaskTitles.push(
      `明确「${title}」的范围与验收标准`,
      segments[0]!,
      `复盘「${title}」结果并沉淀经验`,
    );
  } else {
    for (const segment of segments) rawTaskTitles.push(segment);
  }
  // 至少 1 个任务，最多 12 个
  const limitedTitles = rawTaskTitles.slice(0, 12);
  const totalDays = Math.max(1, daysBetween(period.period_start, period.period_end) + 1);
  const lastDueBoundary = period.deadline ?? period.period_end;

  const tasks: GoalDecompositionDraft['tasks'] = [];
  for (let index = 0; index < limitedTitles.length; index += 1) {
    const segment = limitedTitles[index]!;
    const tempId = `t${index + 1}`;
    const explicitMinutes = parseEstimateMinutes(segment);
    const estimated = clampMinutes(explicitMinutes ?? DECOMPOSE_DEFAULT_TASK_MINUTES);
    const delegatable = isDelegatableLine(segment);
    let dueDate: string | null;
    const explicitDate = segment.match(/(20\d{2}-\d{2}-\d{2})/);
    const validExplicitDate = explicitDate?.[1] ? parseDraftDate(explicitDate[1]) : null;
    if (validExplicitDate) {
      dueDate = validExplicitDate < period.period_start
        ? period.period_start
        : validExplicitDate > lastDueBoundary
          ? lastDueBoundary
          : validExplicitDate;
    } else {
      const offset = Math.round(((index + 1) / limitedTitles.length) * (totalDays - 1));
      dueDate = addDays(period.period_start, offset);
      if (compareDates(dueDate, lastDueBoundary) > 0) dueDate = lastDueBoundary;
    }
    const cleanTitle = clipTitle(stripBulletPrefix(segment).replace(/\s*[（(]?\d+(?:\.\d+)?\s*(?:分钟|小时|min|h)[)）]?\s*$/i, '').trim() || segment);
    const ordering = /(然后|接着|之后|再|随后|依赖|先.{0,12}(?:再|然后)|复盘|总结|验收|发布)/u.test(segment);
    tasks.push({
      temp_id: tempId,
      title: cleanTitle,
      description: '',
      estimated_minutes: estimated,
      priority: period.priority,
      due_date: dueDate,
      depends_on: [],
      delegatable,
      delegate_hint: delegatable ? '可交给助手或他人执行，请在应用后手动创建 AI 委派' : null,
      first_week: false,
    });
    if (index > 0 && ordering) {
      tasks[index]!.depends_on = [tasks[index - 1]!.temp_id];
    }
  }
  // 至少体现一处先后依赖，方便用户编辑
  if (tasks.length >= 2 && tasks.every((task) => task.depends_on.length === 0)) {
    tasks[1]!.depends_on = [tasks[0]!.temp_id];
  }

  // 里程碑：启动 / 推进 / 收尾
  const milestoneCount = 3;
  const milestoneTitles = ['阶段一：启动与规划', '阶段二：核心推进', '阶段三：收尾与复盘'];
  const milestones: GoalDecompositionDraft['milestones'] = [];
  for (let index = 0; index < milestoneCount; index += 1) {
    let due = addDays(period.period_start, Math.round(((index + 1) / milestoneCount) * (totalDays - 1)));
    if (compareDates(due, lastDueBoundary) > 0) due = lastDueBoundary;
    if (compareDates(due, period.period_start) < 0) due = period.period_start;
    milestones.push({
      temp_id: `m${index + 1}`,
      title: milestoneTitles[index]!,
      due_date: due,
      sort_order: index,
    });
  }

  // 首周计划：优先无依赖任务，安排在本周可用日期
  const todayOffset = Math.min(Math.max(daysBetween(period.week_start, today), 0), 6);
  const rootTasks = tasks.filter((task) => task.depends_on.length === 0);
  const orderedForFirstWeek = [...rootTasks, ...tasks.filter((task) => task.depends_on.length > 0)].slice(0, 4);
  const firstWeekItems: GoalDecompositionDraft['first_week_plan']['items'] = [];
  for (let index = 0; index < orderedForFirstWeek.length; index += 1) {
    const task = orderedForFirstWeek[index]!;
    const dayOffset = Math.min(6, todayOffset + Math.floor(index / 2));
    const date = addDays(period.week_start, dayOffset);
    task.first_week = true;
    firstWeekItems.push({
      temp_id: task.temp_id,
      date,
      suggested_minutes: Math.min(240, task.estimated_minutes),
    });
  }
  const totalMinutes = firstWeekItems.reduce((sum, item) => sum + item.suggested_minutes, 0);

  return {
    goal: {
      title,
      description: input.text.trim(),
      period_type: period.period_type,
      period_start: period.period_start,
      period_end: period.period_end,
      deadline: period.deadline,
      priority: period.priority,
      progress_mode: progressMode,
      custom_value: customMetric ? 0 : null,
      custom_target: customMetric ? customMetric.target : null,
      custom_unit: customMetric?.unit ?? '',
    },
    milestones,
    tasks,
    first_week_plan: {
      week_start: period.week_start,
      week_end: period.week_end,
      items: firstWeekItems,
      total_minutes: totalMinutes,
      note: '本地规则生成的首周安排，可在应用前编辑任务日期与时长。',
    },
  };
}

function buildDecomposeSystemPrompt(period: ResolvedDecomposePeriod, today: string): string {
  return [
    '你是个人目标拆解助手。请把用户的目标描述拆解为可编辑的里程碑、任务、估时、依赖与首周计划。',
    '只返回一个 JSON 对象，不要包含解释文字或 Markdown 代码块。',
    'JSON 结构必须严格符合：',
    '{',
    '  "goal": {"title": string, "description": string, "period_type": "year|quarter|month|custom", "period_start": "YYYY-MM-DD", "period_end": "YYYY-MM-DD", "deadline": "YYYY-MM-DD"|null, "priority": "low|medium|high", "progress_mode": "task_completion|custom_value", "custom_value": number|null, "custom_target": number|null, "custom_unit": string},',
    '  "milestones": [{"temp_id": "m1", "title": string, "due_date": "YYYY-MM-DD"|null, "sort_order": number}],',
    '  "tasks": [{"temp_id": "t1", "title": string, "description": string, "estimated_minutes": number, "priority": "low|medium|high", "due_date": "YYYY-MM-DD"|null, "depends_on": ["t0"], "delegatable": boolean, "delegate_hint": string|null, "first_week": boolean}],',
    '  "first_week_plan": {"week_start": "YYYY-MM-DD", "week_end": "YYYY-MM-DD", "items": [{"temp_id": "t1", "date": "YYYY-MM-DD", "suggested_minutes": number}], "total_minutes": number, "note": string}',
    '}',
    '约束：',
    `- 今天：${today}；目标周期固定为 ${period.period_type}，${period.period_start} 至 ${period.period_end}，deadline=${period.deadline ?? 'null'}，priority=${period.priority}。`,
    `- 首周计划固定为 ${period.week_start} 至 ${period.week_end}，items 的 date 必须位于该区间内且只能引用 tasks 中存在的 temp_id。`,
    '- temp_id 只使用字母、数字、下划线和连字符，任务之间不能有循环依赖；milestones 2-5 个，tasks 3-10 个。',
    '- estimated_minutes 为 5-1440 的整数；可按委派内容标记 delegatable 与 delegate_hint（只做标记，不真正派单）。',
    '- 如果目标是可量化的累计数值，可使用 progress_mode=custom_value 并给出 custom_target 与 custom_unit。',
  ].join('\n');
}

function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractCompletionDraft(raw: unknown): unknown {
  if (typeof raw === 'string') return parseJsonText(raw);
  if (raw === null || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.choices) && record.choices.length > 0) {
    const first = record.choices[0];
    if (typeof first === 'object' && first !== null) {
      const message = (first as Record<string, unknown>).message;
      if (typeof message === 'object' && message !== null) {
        const content = (message as Record<string, unknown>).content;
        if (typeof content === 'string') return parseJsonText(content);
        if (Array.isArray(content)) {
          const parts: string[] = [];
          for (const part of content) {
            if (typeof part === 'string') parts.push(part);
            else if (typeof part === 'object' && part !== null) {
              const text = (part as Record<string, unknown>).text;
              if (typeof text === 'string') parts.push(text);
            }
          }
          return parseJsonText(parts.join(''));
        }
      }
    }
  }
  if (Array.isArray(record.content)) {
    const parts: string[] = [];
    for (const block of record.content) {
      if (typeof block === 'object' && block !== null) {
        const item = block as Record<string, unknown>;
        if (typeof item.text === 'string') parts.push(item.text);
      }
    }
    if (parts.length > 0) return parseJsonText(parts.join(''));
  }
  if (typeof record.output_text === 'string') return parseJsonText(record.output_text);
  // 直接返回草稿对象（测试替身或兼容端点）
  return raw;
}

/**
 * 周期被用户覆盖后，把模型给出的日期迁移到目标周期内。
 * 落在目标周期内的日期原样保留；落在模型自身周期内的按相对位置等比映射；
 * 两者都不在（例如模型给出了与自身周期无关的年份）则无法合理修正，返回 null 触发降级。
 */
function remapDraftDate(
  value: string | null,
  source: { start: string; end: string },
  target: { start: string; end: string },
): { ok: true; date: string | null } | { ok: false } {
  if (value === null) return { ok: true, date: null };
  if (compareDates(value, target.start) >= 0 && compareDates(value, target.end) <= 0) {
    return { ok: true, date: value };
  }
  if (compareDates(value, source.start) < 0 || compareDates(value, source.end) > 0) {
    return { ok: false };
  }
  const sourceSpan = daysBetween(source.start, source.end);
  const targetSpan = daysBetween(target.start, target.end);
  const position = sourceSpan <= 0 ? 0 : daysBetween(source.start, value) / sourceSpan;
  const offset = Math.round(position * Math.max(targetSpan, 0));
  let date = addDays(target.start, offset);
  if (compareDates(date, target.start) < 0) date = target.start;
  if (compareDates(date, target.end) > 0) date = target.end;
  return { ok: true, date };
}

function normalizeAiDraft(
  candidate: unknown,
  period: ResolvedDecomposePeriod,
): { ok: true; draft: GoalDecompositionDraft } | { ok: false; issues: string[] } {
  const parsed = goalDecompositionDraftSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 3).map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}：${issue.message}` : issue.message;
    });
    return { ok: false, issues };
  }
  // 强制用户输入的周期/优先级/首周边界覆盖模型输出
  const draft = parsed.data;
  const sourcePeriod = { start: draft.goal.period_start, end: draft.goal.period_end };
  const targetPeriod = { start: period.period_start, end: period.period_end };
  const issues: string[] = [];

  const tasks: GoalDecompositionDraft['tasks'] = [];
  for (const task of draft.tasks) {
    const remapped = remapDraftDate(task.due_date, sourcePeriod, targetPeriod);
    if (!remapped.ok) {
      issues.push(`任务「${task.title}」的截止日期 ${task.due_date} 超出可迁移范围`);
      continue;
    }
    tasks.push({ ...task, due_date: remapped.date });
  }
  const milestones: GoalDecompositionDraft['milestones'] = [];
  for (const milestone of draft.milestones) {
    const remapped = remapDraftDate(milestone.due_date, sourcePeriod, targetPeriod);
    if (!remapped.ok) {
      issues.push(`里程碑「${milestone.title}」的日期 ${milestone.due_date} 超出可迁移范围`);
      continue;
    }
    milestones.push({ ...milestone, due_date: remapped.date });
  }
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, 3) };

  const items = draft.first_week_plan.items.filter(
    (item) => compareDates(item.date, period.week_start) >= 0 && compareDates(item.date, period.week_end) <= 0,
  );
  // 首周标记必须与最终首周条目一致，避免任务被标为首周却没有任何安排（或反之）
  const firstWeekIds = new Set(items.map((item) => item.temp_id));
  const syncedTasks = tasks.map((task) => ({ ...task, first_week: firstWeekIds.has(task.temp_id) }));

  const forced = {
    ...draft,
    goal: {
      ...draft.goal,
      period_type: period.period_type,
      period_start: period.period_start,
      period_end: period.period_end,
      deadline: period.deadline,
      priority: period.priority,
    },
    milestones,
    tasks: syncedTasks,
    first_week_plan: {
      ...draft.first_week_plan,
      week_start: period.week_start,
      week_end: period.week_end,
      items,
      total_minutes: items.reduce((sum, item) => sum + item.suggested_minutes, 0),
    },
  };
  const reparsed = goalDecompositionDraftSchema.safeParse(forced);
  if (!reparsed.success) {
    return {
      ok: false,
      issues: reparsed.error.issues.slice(0, 3).map((issue) => issue.message),
    };
  }
  return { ok: true, draft: reparsed.data };
}

async function runAiCompletion(
  channel: WeeklyAiChannel,
  system: string,
  user: string,
): Promise<unknown> {
  if (typeof channel.complete !== 'function') {
    throw new Error('ai_complete_unsupported');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      channel.complete({ system, user }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('goal_decompose_ai_timeout')), AI_TIMEOUT_MS);
        if (typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function previewGoalDecomposition(
  db: Db,
  input: GoalDecomposePreviewInput,
  options: { nowMs?: number; channel?: WeeklyAiChannel | null; channelError?: unknown } = {},
): Promise<GoalDecomposePreviewResponse> {
  void db;
  const nowMs = options.nowMs ?? Date.now();
  const today = localDateFromMs(nowMs, OFFSET_MINUTES);
  const period = resolveDecomposePeriod(input, today);
  const channel = options.channel ?? null;
  const useAi = input.use_ai !== false;
  const localDraft = buildLocalDraft(input, period, today);

  if (!useAi) {
    return {
      method: 'local',
      ai: { requested: false, status: 'not_requested', message: null },
      draft: localDraft,
      warnings: ['本地规则拆解基于文本行与关键字生成，请在应用前编辑确认。'],
    };
  }
  // 通道解析（授权/密文解密）失败不能把整次预览打成 500，按 AI 不可用安全回退
  if (options.channelError !== undefined) {
    return {
      method: 'fallback',
      ai: {
        requested: true,
        status: 'fallback',
        message: `${describeWeeklyAiChannelError(options.channelError, AI_TIMEOUT_MS)}已回退本地规则拆解。`,
      },
      draft: localDraft,
      warnings: ['AI 通道解析失败，已回退本地规则拆解，请在应用前编辑确认。'],
    };
  }
  if (!channel) {
    return {
      method: 'local',
      ai: {
        requested: true,
        status: 'no_authorization',
        message: '未配置可用的 AI 模型授权，已使用本地规则拆解。',
      },
      draft: localDraft,
      warnings: ['未使用 AI，本地规则拆解基于文本行与关键字生成，请在应用前编辑确认。'],
    };
  }

  const system = buildDecomposeSystemPrompt(period, today);
  const user = `用户目标描述：\n${input.text.trim().slice(0, 5000)}`;
  try {
    const raw = await runAiCompletion(channel, system, user);
    const candidate = extractCompletionDraft(raw);
    if (candidate === null) {
      return {
        method: 'fallback',
        ai: { requested: true, status: 'fallback', message: 'AI 返回内容无法解析为 JSON，已回退本地规则拆解。' },
        draft: localDraft,
        warnings: ['AI 返回内容无法解析，已回退本地规则拆解，请在应用前编辑确认。'],
      };
    }
    const normalized = normalizeAiDraft(candidate, period);
    if (!normalized.ok) {
      return {
        method: 'fallback',
        ai: {
          requested: true,
          status: 'fallback',
          message: `AI 返回的拆解草稿未通过校验（${normalized.issues.join('；')}），已回退本地规则拆解。`,
        },
        draft: localDraft,
        warnings: ['AI 返回的拆解草稿未通过校验，已回退本地规则拆解，请在应用前编辑确认。'],
      };
    }
    return {
      method: 'ai',
      ai: { requested: true, status: 'used', message: '已使用 AI 生成拆解草稿，可编辑后应用。' },
      draft: normalized.draft,
      warnings: ['AI 草稿仅作为建议，不会自动创建任务或派单，请检查后应用。'],
    };
  } catch (error) {
    const message =
      error instanceof Error && error.message === 'ai_complete_unsupported'
        ? '当前 AI 配置不支持文本拆解，已回退本地规则拆解。'
        : error instanceof Error && error.message === 'goal_decompose_ai_timeout'
          ? 'AI 拆解超时，已回退本地规则拆解。'
          : `${describeWeeklyAiChannelError(error, AI_TIMEOUT_MS)}已回退本地规则拆解。`;
    return {
      method: 'fallback',
      ai: { requested: true, status: 'fallback', message },
      draft: localDraft,
      warnings: ['AI 拆解失败，已回退本地规则拆解，请在应用前编辑确认。'],
    };
  }
}

interface DecompositionApplicationRow {
  id: string;
  idempotency_key: string | null;
  result_json: string;
  created_at: string;
}

function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint|duplicate key/i.test(message);
}

export async function applyGoalDecomposition(
  db: Db,
  input: GoalDecomposeApplyInput,
  nowMs: number = Date.now(),
): Promise<GoalDecomposeApplyResponse> {
  const key = input.idempotency_key ?? null;
  if (key) {
    const existing = await db
      .prepare<DecompositionApplicationRow>('SELECT * FROM goal_decomposition_applications WHERE idempotency_key = ?')
      .get(key);
    if (existing) {
      const stored = parseJsonColumn<GoalDecomposeApplyResponse>(
        existing.result_json,
        {} as GoalDecomposeApplyResponse,
      );
      return { ...stored, deduplicated: true };
    }
  }
  const draft = input.draft;
  const period = resolveGoalPeriod({
    period_type: draft.goal.period_type,
    period_start: draft.goal.period_start,
    period_end: draft.goal.period_end,
  });
  if (!period.ok) throw AppError.badRequest(period.error ?? '目标周期无效');
  const deadlineError = validateDeadlineInPeriod({
    period_start: period.period_start,
    period_end: period.period_end,
    deadline: draft.goal.deadline,
  });
  if (deadlineError) throw AppError.badRequest(deadlineError);
  if (draft.goal.progress_mode === 'custom_value' && (draft.goal.custom_target === null || draft.goal.custom_target <= 0)) {
    throw AppError.badRequest('自定义数值进度需要填写大于 0 的目标值 custom_target');
  }
  const stamp = isoAt(nowMs);
  const goalId = randomUUID();

  try {
    return await withTransaction(db, async (tx) => {
      if (key) {
        const duplicate = await tx
          .prepare<DecompositionApplicationRow>('SELECT * FROM goal_decomposition_applications WHERE idempotency_key = ?')
          .get(key);
        if (duplicate) {
          const stored = parseJsonColumn<GoalDecomposeApplyResponse>(
            duplicate.result_json,
            {} as GoalDecomposeApplyResponse,
          );
          return { ...stored, deduplicated: true };
        }
      }
      const progressMode: GoalProgressMode = draft.goal.progress_mode;
      const customValue = progressMode === 'custom_value' ? draft.goal.custom_value ?? 0 : null;
      const customTarget = progressMode === 'custom_value' ? draft.goal.custom_target ?? null : null;
      const customUnit = progressMode === 'custom_value' ? draft.goal.custom_unit ?? '' : '';
      await tx
        .prepare(
          `INSERT INTO goals (id, title, description, period_type, period_start, period_end, deadline, priority, status,
             progress_mode, custom_value, custom_target, custom_unit, completed_at, completed_early, paused_at, archived_at, created_at, updated_at)
           VALUES (@id, @title, @description, @period_type, @period_start, @period_end, @deadline, @priority, 'active',
             @progress_mode, @custom_value, @custom_target, @custom_unit, NULL, 0, NULL, NULL, @created_at, @updated_at)`,
        )
        .run({
          id: goalId,
          title: draft.goal.title,
          description: draft.goal.description ?? '',
          period_type: draft.goal.period_type,
          period_start: period.period_start,
          period_end: period.period_end,
          deadline: draft.goal.deadline,
          priority: draft.goal.priority,
          progress_mode: progressMode,
          custom_value: customValue,
          custom_target: customTarget,
          custom_unit: customUnit,
          created_at: stamp,
          updated_at: stamp,
        });

      for (const milestone of draft.milestones) {
        const milestoneId = randomUUID();
        await tx
          .prepare(
            `INSERT INTO goal_milestones (id, goal_id, title, due_date, status, sort_order, completed_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', ?, NULL, ?, ?)`,
          )
          .run(milestoneId, goalId, milestone.title, milestone.due_date, milestone.sort_order, stamp, stamp);
      }

      const tempToTaskId = new Map<string, string>();
      const createdTasks: Array<{
        temp_id: string;
        id: string;
        dependsOnTemp: string[];
      }> = [];
      for (const [index, task] of draft.tasks.entries()) {
        const taskId = randomUUID();
        const linkId = randomUUID();
        tempToTaskId.set(task.temp_id, taskId);
        await tx
          .prepare(
            `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, estimated_minutes,
               completed_at, cancelled_at, source_note_id, source_event_id, created_at, updated_at)
             VALUES (@id, @title, @description, 'todo', @priority, 0, @due_date, @sort_order, @estimated_minutes,
               NULL, NULL, NULL, NULL, @created_at, @updated_at)`,
          )
          .run({
            id: taskId,
            title: task.title,
            description: task.description ?? '',
            priority: task.priority,
            due_date: task.due_date,
            sort_order: index,
            estimated_minutes: task.estimated_minutes,
            created_at: stamp,
            updated_at: stamp,
          });
        await tx
          .prepare('INSERT INTO goal_links (id, goal_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(linkId, goalId, 'task', taskId, stamp);
        createdTasks.push({
          temp_id: task.temp_id,
          id: taskId,
          dependsOnTemp: task.depends_on,
        });
      }

      const dependencyPairs: Array<{ task_id: string; depends_on_task_id: string }> = [];
      for (const task of createdTasks) {
        // 依赖边按 (task, depends_on) 去重，保证响应与库中实际写入的边一一对应
        const seenDeps = new Set<string>();
        const uniqueDeps: string[] = [];
        for (const depTempId of task.dependsOnTemp) {
          if (seenDeps.has(depTempId)) continue;
          seenDeps.add(depTempId);
          uniqueDeps.push(depTempId);
        }
        task.dependsOnTemp = uniqueDeps;
        for (const depTempId of uniqueDeps) {
          const depTaskId = tempToTaskId.get(depTempId);
          if (!depTaskId) throw AppError.badRequest(`任务依赖不存在：${depTempId}`);
          await tx
            .prepare(
              'INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)',
            )
            .run(task.id, depTaskId, stamp);
          dependencyPairs.push({ task_id: task.id, depends_on_task_id: depTaskId });
        }
      }

      const resultTasks: GoalDecomposeApplyResponse['tasks'] = [];
      for (const created of createdTasks) {
        const row = await tx.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(created.id);
        if (!row) throw new AppError('INTERNAL_ERROR', 500, '创建任务失败');
        const mapped = mapTask(row);
        resultTasks.push({
          ...mapped,
          temp_id: created.temp_id,
          depends_on_task_ids: created.dependsOnTemp
            .map((temp) => tempToTaskId.get(temp))
            .filter((value): value is string => Boolean(value)),
        });
      }

      const goal = await getGoalDetail(tx, goalId);
      const result: GoalDecomposeApplyResponse = {
        goal,
        milestones: goal.milestones,
        tasks: resultTasks,
        dependencies: dependencyPairs,
        first_week_plan: draft.first_week_plan,
        delegatable_task_ids: draft.tasks
          .filter((task) => task.delegatable)
          .map((task) => tempToTaskId.get(task.temp_id))
          .filter((value): value is string => Boolean(value)),
        deduplicated: false,
      };
      if (key) {
        await tx
          .prepare(
            'INSERT INTO goal_decomposition_applications (id, idempotency_key, result_json, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(randomUUID(), key, JSON.stringify(result), stamp);
      }
      return result;
    });
  } catch (error) {
    if (isUniqueViolation(error) && key) {
      const existing = await db
        .prepare<DecompositionApplicationRow>('SELECT * FROM goal_decomposition_applications WHERE idempotency_key = ?')
        .get(key);
      if (existing) {
        const stored = parseJsonColumn<GoalDecomposeApplyResponse>(
          existing.result_json,
          {} as GoalDecomposeApplyResponse,
        );
        return { ...stored, deduplicated: true };
      }
    }
    throw error;
  }
}
