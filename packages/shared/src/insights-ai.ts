import type { AiDelegationStatus } from './schemas';
import type {
  InsightsCoverage,
  InsightsPeriodKey,
  InsightsUnknownReason,
} from './insights';

// ---------- AI 委派效率响应契约（ARIE-46） ----------
//
// 口径遵循 docs/insights/v1.2-metrics-dictionary.md 3.4 与 docs/insights/v1.2-ai-delegation-contract.md：
// - 不可访问（accessible != 1）的委派及其反馈在加载阶段过滤，不计数、不暴露 ID。
// - 事件按事件时间戳的本地业务日（Asia/Shanghai）归属窗口；跨周交付归归档日。
// - 重试/多次派发按 request_id 去重，同一委派只计一次，attempts 仅作重试元数据。
// - 首次交付、待验收无可靠历史时间戳（数据审计 G10/G11），不估算、不回溯；
//   待验收只在 current_status 中作为当前状态出现。
// - 交付周期仅用 archived_at - dispatched_at（派发→归档）代理，缺失或倒挂的样本跳过。
// - AI 用时独立统计，绝不与个人专注时长相加。

export type InsightsAiEventUnavailableReason =
  | 'first_delivery_timestamp_missing'
  | 'pending_acceptance_timestamp_missing';

/** 窗口内事件桶：ids 仅含 accessible=1 的委派 ID，已排序；无可靠时间戳时不估算 */
export interface InsightsAiEventBucket {
  count: number | null;
  ids: string[];
  timestamp_available: boolean;
  unavailable_reason: InsightsAiEventUnavailableReason | null;
}

export type InsightsAiCycleUnavailableReason =
  | 'not_archived'
  | 'missing_dispatched_at'
  | 'missing_archived_at'
  | 'invalid_timestamps';

export interface InsightsAiDelegationEventDates {
  delegated: string | null;
  dispatched: string | null;
  archived: string | null;
  returned: string | null;
  /** G10：无首次交付时间戳，固定为 null，不以 dispatched_at 替代 */
  first_delivered: null;
  /** G10/G11：无待验收进入时间戳，固定为 null */
  pending_acceptance: null;
}

/** 可访问委派明细；当前状态与事件日期严格分离 */
export interface InsightsAiDelegationItem {
  id: string;
  request_id: string;
  title: string;
  status: AiDelegationStatus;
  attempts: number;
  retried: boolean;
  created_at: string;
  dispatched_at: string | null;
  archived_at: string | null;
  returned_to_self_at: string | null;
  returned: boolean;
  event_dates: InsightsAiDelegationEventDates;
  cycle_minutes: number | null;
  cycle_unavailable_reason: InsightsAiCycleUnavailableReason | null;
  cycle_basis: 'dispatched_to_archived' | null;
}

/** 查询时点全库快照（不随周期变化）；仅含 accessible=1 的记录 */
export interface InsightsAiCurrentStatus {
  as_of: string;
  accessible_count: number;
  by_status: Record<AiDelegationStatus, number>;
  /** status='pending_acceptance' AND archived_at IS NULL，按 updated_at DESC, id ASC */
  pending_acceptance: InsightsAiDelegationItem[];
  /** status='failed' 且未归还，按 updated_at DESC, id ASC */
  failed_not_returned: InsightsAiDelegationItem[];
  /** status='cancelled' 且未归还，按 updated_at DESC, id ASC */
  cancelled_not_returned: InsightsAiDelegationItem[];
  /** returned_to_self_at 非空（可与 failed/cancelled 重叠），按 returned_to_self_at DESC, id ASC */
  returned: InsightsAiDelegationItem[];
}

export interface InsightsAiCycle {
  samples: number[];
  sample_count: number | null;
  median_minutes: number | null;
  /** 窗口内已归档但缺可靠时间戳而跳过周期计算的委派 ID */
  skipped_ids: string[];
  unknown_reason: InsightsUnknownReason | null;
  basis: 'dispatched_to_archived';
}

export interface InsightsAiPolicy {
  ai_time_excluded_from_personal_focus: true;
  retry_dedup_key: 'request_id';
  event_date_basis: 'event_local_date';
  cycle_basis: 'dispatched_to_archived';
  missing_timestamps_not_estimated: true;
  inaccessible_filtered_before_aggregation: true;
}

export interface InsightsAiDelegationsPeriod {
  key: InsightsPeriodKey;
  label: string;
  start: string;
  effective_end: string;
  calendar_end: string;
  status: 'in_progress' | 'completed';
  recorded_days: number;
  coverage: InsightsCoverage;
  unknown_reason: InsightsUnknownReason | null;
}

export interface InsightsAiDelegationsResponse {
  meta: {
    today: string;
    timezone: string;
    offset_minutes: number;
  };
  coverage_start: string | null;
  coverage_end: string | null;
  period: InsightsAiDelegationsPeriod;
  events: {
    delegated: InsightsAiEventBucket;
    first_delivered: InsightsAiEventBucket;
    pending_acceptance: InsightsAiEventBucket;
    archived: InsightsAiEventBucket;
    returned: InsightsAiEventBucket;
  };
  cycle: InsightsAiCycle;
  current_status: InsightsAiCurrentStatus;
  /** 窗口内存在任一可靠事件（委派/归档/退回）的可访问委派明细，按最近事件日期倒序、id 升序 */
  items: InsightsAiDelegationItem[];
  policy: InsightsAiPolicy;
}
