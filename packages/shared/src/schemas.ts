import { z } from 'zod';

// ---------- 基础校验 ----------

function isValidCalendarDate(value: string): boolean {
  const parts = value.split('-').map(Number);
  if (parts.length !== 3) return false;
  const [y, m, d] = parts;
  if (!y || !m || !d) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式需为 YYYY-MM-DD')
  .refine(isValidCalendarDate, '不是有效的日历日期');

export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式需为 HH:mm');

export const datetimeSchema = z.string().datetime({ offset: true });

export const idSchema = z.string().min(1).max(64);

export const TITLE_MAX_LENGTH = 200;
export const FEATURE_REQUEST_TITLE_MAX_LENGTH = TITLE_MAX_LENGTH;

export const titleSchema = z
  .string()
  .trim()
  .min(1, '标题不能为空')
  .max(TITLE_MAX_LENGTH, `标题不能超过 ${TITLE_MAX_LENGTH} 字`);

export const boolQuerySchema = z.enum(['true', 'false']).transform((v) => v === 'true');

export const urlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, '链接仅支持 http/https 协议');

const limitSchema = z.coerce.number().int().min(1).max(500).default(200);
const offsetSchema = z.coerce.number().int().min(0).default(0);

// ---------- 枚举 ----------

export const taskStatusSchema = z.enum(['todo', 'done']);
export const taskPrioritySchema = z.enum(['low', 'medium', 'high']);
export const featureRequestStatusSchema = z.enum(['pending', 'claimed', 'failed']);
export const focusModeSchema = z.enum(['focus', 'break']);
export const focusStatusSchema = z.enum(['completed', 'abandoned']);

// ---------- 实体（响应 / 导出通用） ----------

export const taskEntitySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  is_today_focus: z.boolean(),
  due_date: dateSchema.nullable(),
  sort_order: z.number().int(),
  completed_at: datetimeSchema.nullable(),
  source_note_id: z.string().nullable(),
  source_event_id: z.string().nullable().default(null),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const habitEntitySchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  target_days_per_week: z.number().int(),
  archived: z.boolean(),
  sort_order: z.number().int(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const habitCheckinEntitySchema = z.object({
  habit_id: z.string(),
  date: dateSchema,
  created_at: datetimeSchema,
});

export const focusSessionEntitySchema = z.object({
  id: z.string(),
  task_id: z.string().nullable(),
  mode: focusModeSchema,
  planned_minutes: z.number().int(),
  actual_minutes: z.number().int().nullable(),
  status: focusStatusSchema,
  started_at: datetimeSchema,
  ended_at: datetimeSchema.nullable(),
  created_at: datetimeSchema,
});

export const noteEntitySchema = z.object({
  id: z.string(),
  title: z.string(),
  content: z.string(),
  tags: z.array(z.string()),
  pinned: z.boolean(),
  archived: z.boolean(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const eventEntitySchema = z.object({
  id: z.string(),
  title: z.string(),
  date: dateSchema,
  start_time: timeSchema.nullable(),
  end_time: timeSchema.nullable(),
  all_day: z.boolean(),
  color: z.string(),
  note: z.string(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const countdownEntitySchema = z.object({
  id: z.string(),
  title: z.string(),
  target_date: dateSchema,
  pinned: z.boolean(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const linkGroupEntitySchema = z.object({
  id: z.string(),
  name: z.string(),
  sort_order: z.number().int(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const linkEntitySchema = z.object({
  id: z.string(),
  group_id: z.string().nullable(),
  title: z.string(),
  url: z.string(),
  icon: z.string(),
  description: z.string(),
  sort_order: z.number().int(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
});

export const featureRequestAttachmentMimeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const FEATURE_REQUEST_ATTACHMENT_MIME_TYPES = featureRequestAttachmentMimeSchema.options;
export const FEATURE_REQUEST_MAX_ATTACHMENTS = 5;
export const FEATURE_REQUEST_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const featureRequestAttachmentInputSchema = z
  .object({
    filename: z.string().trim().min(1, '文件名不能为空').max(200, '文件名不能超过 200 字符'),
    mime_type: featureRequestAttachmentMimeSchema,
    /** 纯 Base64 字符串（不含 data:...;base64, 前缀），5MB 原始文件约 6.99MB Base64 */
    data_base64: z.string().min(1, '图片数据不能为空').max(7_200_000, '单张图片不能超过 5MB'),
  })
  .strict();

export const featureRequestAttachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mime_type: z.string(),
  size: z.number().int().nonnegative(),
  url: z.string(),
});

export const featureRequestEntitySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: featureRequestStatusSchema,
  issue_id: z.string().nullable(),
  issue_identifier: z.string().nullable(),
  error: z.string().nullable(),
  attempts: z.number().int(),
  created_at: datetimeSchema,
  updated_at: datetimeSchema,
  claimed_at: datetimeSchema.nullable(),
  attachments: z.array(featureRequestAttachmentSchema).optional(),
});

export type Task = z.infer<typeof taskEntitySchema>;
export type FeatureRequest = z.infer<typeof featureRequestEntitySchema>;
export type FeatureRequestStatus = z.infer<typeof featureRequestStatusSchema>;
export type FeatureRequestAttachmentMimeType = z.infer<typeof featureRequestAttachmentMimeSchema>;
export type FeatureRequestAttachmentInput = z.infer<typeof featureRequestAttachmentInputSchema>;
export type FeatureRequestAttachment = z.infer<typeof featureRequestAttachmentSchema>;
export type Habit = z.infer<typeof habitEntitySchema>;
export type HabitCheckin = z.infer<typeof habitCheckinEntitySchema>;
export type FocusSession = z.infer<typeof focusSessionEntitySchema>;
export type Note = z.infer<typeof noteEntitySchema>;
export type Event = z.infer<typeof eventEntitySchema>;
export type Countdown = z.infer<typeof countdownEntitySchema>;
export type LinkGroup = z.infer<typeof linkGroupEntitySchema>;
export type Link = z.infer<typeof linkEntitySchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export interface HabitWithStats extends Habit {
  checkins: string[];
  streak: number;
  checked_today: boolean;
}

export interface CountdownWithDays extends Countdown {
  days_remaining: number;
}

export interface LinkGroupWithLinks extends LinkGroup {
  links: Link[];
}

export interface DashboardToday {
  date: string;
  date_start: string;
  date_end: string;
  focus_tasks: Task[];
  today_tasks: Task[];
  today_completed: Task[];
  habits: HabitWithStats[];
  events: Event[];
  countdowns: CountdownWithDays[];
  recent_notes: Note[];
  link_groups: LinkGroupWithLinks[];
  ungrouped_links: Link[];
  focus_summary: { completed_sessions: number; focus_minutes: number };
}

export interface SearchResult {
  tasks: Task[];
  notes: Note[];
  events: Event[];
  links: Link[];
  habits: Habit[];
}

export interface HabitCheckinResult {
  habit_id: string;
  date: string;
  checked: boolean;
  streak: number;
}

// ---------- 任务 ----------

export const taskCreateSchema = z
  .object({
    title: titleSchema,
    description: z.string().max(20000).optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    is_today_focus: z.boolean().optional(),
    due_date: dateSchema.nullable().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const taskUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    description: z.string().max(20000).optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    is_today_focus: z.boolean().optional(),
    due_date: dateSchema.nullable().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const taskListQuerySchema = z
  .object({
    scope: z.enum(['today', 'all', 'todo', 'done']).default('all'),
    date: dateSchema.optional(),
    priority: taskPrioritySchema.optional(),
    is_today_focus: boolQuerySchema.optional(),
    due_from: dateSchema.optional(),
    due_to: dateSchema.optional(),
    q: z.string().trim().max(100).optional(),
    sort: z.enum(['due_date', 'priority', 'created_at', 'sort_order']).default('created_at'),
    order: z.enum(['asc', 'desc']).default('desc'),
    limit: limitSchema,
    offset: offsetSchema,
  })
  .strict();

// ---------- 习惯与打卡 ----------

export const habitCreateSchema = z
  .object({
    name: z.string().trim().min(1, '习惯名称不能为空').max(100),
    icon: z.string().max(32).optional(),
    color: z.string().max(32).optional(),
    target_days_per_week: z.number().int().min(1).max(7).optional(),
    archived: z.boolean().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const habitUpdateSchema = z
  .object({
    name: z.string().trim().min(1, '习惯名称不能为空').max(100).optional(),
    icon: z.string().max(32).optional(),
    color: z.string().max(32).optional(),
    target_days_per_week: z.number().int().min(1).max(7).optional(),
    archived: z.boolean().optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const habitListQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    include_archived: boolQuerySchema.optional(),
  })
  .strict();

// ---------- 专注计时 ----------

export const focusSessionCreateSchema = z
  .object({
    task_id: idSchema.nullable().optional(),
    mode: focusModeSchema.default('focus'),
    planned_minutes: z.number().int().min(1).max(600),
    actual_minutes: z.number().int().min(0).max(600).nullable().optional(),
    status: focusStatusSchema.default('completed'),
    started_at: datetimeSchema,
    ended_at: datetimeSchema.nullable().optional(),
  })
  .strict();

export const focusSessionListQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    task_id: idSchema.optional(),
    mode: focusModeSchema.optional(),
    limit: limitSchema,
    offset: offsetSchema,
  })
  .strict();

// ---------- 闪念与便签 ----------

export const noteCreateSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    content: z.string().max(100_000).optional(),
    tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .strict();

export const noteUpdateSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    content: z.string().max(100_000).optional(),
    tags: z.array(z.string().trim().min(1).max(30)).max(20).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .strict();

export const noteListQuerySchema = z
  .object({
    tag: z.string().trim().min(1).max(30).optional(),
    pinned: boolQuerySchema.optional(),
    archived: boolQuerySchema.optional(),
    q: z.string().trim().max(100).optional(),
    limit: limitSchema,
    offset: offsetSchema,
  })
  .strict();

export const convertNoteBodySchema = z
  .object({
    title: titleSchema.optional(),
    priority: taskPrioritySchema.optional(),
    due_date: dateSchema.nullable().optional(),
    archive_note: z.boolean().optional(),
  })
  .strict();

// ---------- 日程与倒计时 ----------

export const eventCreateSchema = z
  .object({
    title: titleSchema,
    date: dateSchema,
    start_time: timeSchema.nullable().optional(),
    end_time: timeSchema.nullable().optional(),
    all_day: z.boolean().optional(),
    color: z.string().trim().max(32).optional(),
    note: z.string().max(2000).optional(),
    sync_to_task: z.boolean().optional(),
  })
  .strict();

export const eventUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    date: dateSchema.optional(),
    start_time: timeSchema.nullable().optional(),
    end_time: timeSchema.nullable().optional(),
    all_day: z.boolean().optional(),
    color: z.string().trim().max(32).optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();

export const eventListQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
  })
  .strict();

export const countdownCreateSchema = z
  .object({
    title: titleSchema,
    target_date: dateSchema,
    pinned: z.boolean().optional(),
  })
  .strict();

export const countdownUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    target_date: dateSchema.optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

export const countdownListQuerySchema = z
  .object({
    pinned: boolQuerySchema.optional(),
  })
  .strict();

// ---------- 高频导航 ----------

export const linkGroupCreateSchema = z
  .object({
    name: z.string().trim().min(1, '分组名称不能为空').max(100),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const linkGroupUpdateSchema = z
  .object({
    name: z.string().trim().min(1, '分组名称不能为空').max(100).optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const linkGroupListQuerySchema = z
  .object({
    with_links: boolQuerySchema.optional(),
  })
  .strict();

export const linkGroupReorderSchema = z
  .object({
    ids: z
      .array(idSchema)
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, '存在重复的 id'),
  })
  .strict();

export const linkCreateSchema = z
  .object({
    group_id: idSchema.nullable().optional(),
    title: titleSchema,
    url: urlSchema,
    icon: z.string().max(500).optional(),
    description: z.string().max(500).optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const linkUpdateSchema = z
  .object({
    group_id: idSchema.nullable().optional(),
    title: titleSchema.optional(),
    url: urlSchema.optional(),
    icon: z.string().max(500).optional(),
    description: z.string().max(500).optional(),
    sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();

export const linkListQuerySchema = z
  .object({
    group_id: z.string().max(64).optional(),
    limit: limitSchema,
    offset: offsetSchema,
  })
  .strict();

export const linkReorderSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: idSchema,
            group_id: idSchema.nullable().optional(),
            sort_order: z.number().int().min(-1_000_000).max(1_000_000),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();

// ---------- 提需求（页面提交并自动领取） ----------

export const featureRequestCreateSchema = z
  .object({
    title: titleSchema,
    description: z.string().max(20000).optional(),
    attachments: z
      .array(featureRequestAttachmentInputSchema)
      .max(FEATURE_REQUEST_MAX_ATTACHMENTS, `最多支持附带 ${FEATURE_REQUEST_MAX_ATTACHMENTS} 张图片`)
      .optional(),
  })
  .strict();

export const featureRequestListQuerySchema = z
  .object({
    status: featureRequestStatusSchema.optional(),
    limit: limitSchema,
    offset: offsetSchema,
  })
  .strict();

// ---------- 搜索 / 仪表盘 / 健康检查 ----------

export const searchQuerySchema = z
  .object({
    q: z.string().trim().max(100).default(''),
    limit: z.coerce.number().int().min(1).max(20).default(5),
  })
  .strict();

export const dashboardQuerySchema = z
  .object({
    date: dateSchema.optional(),
  })
  .strict();

export const idParamSchema = z.object({ id: idSchema }).strict();
export const habitDateParamSchema = z.object({ id: idSchema, date: dateSchema }).strict();

/** 附件 ID 只允许本服务生成的 UUID/短 ID 字符，防止路径拼接被注入 */
export const featureRequestAttachmentParamSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '需求 ID 格式非法'),
    attachmentId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, '附件 ID 格式非法'),
  })
  .strict();

// ---------- 导出 / 导入 ----------

export const exportPayloadSchema = z
  .object({
    version: z.literal(1),
    exported_at: datetimeSchema,
    data: z
      .object({
        tasks: z.array(taskEntitySchema),
        habits: z.array(habitEntitySchema),
        habit_checkins: z.array(habitCheckinEntitySchema),
        focus_sessions: z.array(focusSessionEntitySchema),
        notes: z.array(noteEntitySchema),
        events: z.array(eventEntitySchema),
        countdowns: z.array(countdownEntitySchema),
        link_groups: z.array(linkGroupEntitySchema),
        links: z.array(linkEntitySchema),
      })
      .strict(),
  })
  .strict();

export type ExportPayload = z.infer<typeof exportPayloadSchema>;

export const importQuerySchema = z
  .object({
    mode: z.enum(['merge', 'replace']).default('merge'),
  })
  .strict();
