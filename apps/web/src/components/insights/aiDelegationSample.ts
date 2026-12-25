import type { InsightsAiDelegationsResponse } from '@dashboard/shared';

// 固定样例：与 docs/insights/sample-ledger.json 同一组 ARIE-40 账本数据（today=2026-12-25，period=this_week）。
// 仅用于展示模块预览、联调与契约一致核对；不代表生产数据，切勿写入生产库。
// 生成方式：按 sample-ledger.json 建库后调用 getInsightsAiDelegations(db, { period: 'this_week' }, { today: '2026-12-25' })。

export const aiDelegationsThisWeekSample: InsightsAiDelegationsResponse = {
  "meta": {
    "today": "2026-12-25",
    "timezone": "Asia/Shanghai",
    "offset_minutes": 480
  },
  "coverage_start": "2026-12-14",
  "coverage_end": "2026-12-25",
  "period": {
    "key": "this_week",
    "label": "本周（自然周，周一至周日）",
    "start": "2026-12-21",
    "effective_end": "2026-12-25",
    "calendar_end": "2026-12-27",
    "status": "in_progress",
    "recorded_days": 5,
    "coverage": {
      "start": "2026-12-21",
      "end": "2026-12-25",
      "total_days": 5,
      "recorded_days": [
        "2026-12-21",
        "2026-12-22",
        "2026-12-23",
        "2026-12-24",
        "2026-12-25"
      ],
      "unrecorded_days": [],
      "before_coverage_days": [],
      "future_days": [
        "2026-12-26",
        "2026-12-27"
      ],
      "day_states": {
        "2026-12-21": "recorded",
        "2026-12-22": "recorded",
        "2026-12-23": "recorded",
        "2026-12-24": "recorded",
        "2026-12-25": "recorded"
      }
    },
    "unknown_reason": null
  },
  "events": {
    "delegated": {
      "count": 6,
      "ids": [
        "A2",
        "A3",
        "A4",
        "A5",
        "A6",
        "A9"
      ],
      "timestamp_available": true,
      "unavailable_reason": null
    },
    "first_delivered": {
      "count": null,
      "ids": [],
      "timestamp_available": false,
      "unavailable_reason": "first_delivery_timestamp_missing"
    },
    "pending_acceptance": {
      "count": null,
      "ids": [],
      "timestamp_available": false,
      "unavailable_reason": "pending_acceptance_timestamp_missing"
    },
    "archived": {
      "count": 4,
      "ids": [
        "A1",
        "A2",
        "A3",
        "A4"
      ],
      "timestamp_available": true,
      "unavailable_reason": null
    },
    "returned": {
      "count": 1,
      "ids": [
        "A6"
      ],
      "timestamp_available": true,
      "unavailable_reason": null
    }
  },
  "cycle": {
    "samples": [
      16,
      20,
      22,
      24
    ],
    "sample_count": 4,
    "median_minutes": 21,
    "skipped_ids": [],
    "unknown_reason": null,
    "basis": "dispatched_to_archived"
  },
  "current_status": {
    "as_of": "2026-12-25",
    "accessible_count": 8,
    "by_status": {
      "awaiting_pickup": 0,
      "running": 0,
      "needs_user": 0,
      "pending_acceptance": 1,
      "archived": 5,
      "failed": 1,
      "cancelled": 1
    },
    "pending_acceptance": [
      {
        "id": "A5",
        "request_id": "req-A5",
        "title": "评审材料初稿",
        "status": "pending_acceptance",
        "attempts": 1,
        "retried": false,
        "created_at": "2026-12-24T07:59:00Z",
        "dispatched_at": "2026-12-24T08:00:00Z",
        "archived_at": null,
        "returned_to_self_at": null,
        "returned": false,
        "event_dates": {
          "delegated": "2026-12-24",
          "dispatched": "2026-12-24",
          "archived": null,
          "returned": null,
          "first_delivered": null,
          "pending_acceptance": null
        },
        "cycle_minutes": null,
        "cycle_unavailable_reason": "not_archived",
        "cycle_basis": null
      }
    ],
    "failed_not_returned": [
      {
        "id": "A9",
        "request_id": "req-A9",
        "title": "失败但未收回委派",
        "status": "failed",
        "attempts": 1,
        "retried": false,
        "created_at": "2026-12-22T01:59:00Z",
        "dispatched_at": "2026-12-22T02:00:00Z",
        "archived_at": null,
        "returned_to_self_at": null,
        "returned": false,
        "event_dates": {
          "delegated": "2026-12-22",
          "dispatched": "2026-12-22",
          "archived": null,
          "returned": null,
          "first_delivered": null,
          "pending_acceptance": null
        },
        "cycle_minutes": null,
        "cycle_unavailable_reason": "not_archived",
        "cycle_basis": null
      }
    ],
    "cancelled_not_returned": [],
    "returned": [
      {
        "id": "A6",
        "request_id": "req-A6",
        "title": "旧版迁移评估",
        "status": "cancelled",
        "attempts": 1,
        "retried": false,
        "created_at": "2026-12-23T00:55:00Z",
        "dispatched_at": "2026-12-23T01:00:00Z",
        "archived_at": null,
        "returned_to_self_at": "2026-12-23T10:00:00Z",
        "returned": true,
        "event_dates": {
          "delegated": "2026-12-23",
          "dispatched": "2026-12-23",
          "archived": null,
          "returned": "2026-12-23",
          "first_delivered": null,
          "pending_acceptance": null
        },
        "cycle_minutes": null,
        "cycle_unavailable_reason": "not_archived",
        "cycle_basis": null
      }
    ]
  },
  "items": [
    {
      "id": "A4",
      "request_id": "req-A4",
      "title": "补充测试用例（委派）",
      "status": "archived",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-23T01:00:00Z",
      "dispatched_at": "2026-12-24T06:00:00Z",
      "archived_at": "2026-12-24T06:24:00Z",
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-23",
        "dispatched": "2026-12-24",
        "archived": "2026-12-24",
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": 24,
      "cycle_unavailable_reason": null,
      "cycle_basis": "dispatched_to_archived"
    },
    {
      "id": "A5",
      "request_id": "req-A5",
      "title": "评审材料初稿",
      "status": "pending_acceptance",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-24T07:59:00Z",
      "dispatched_at": "2026-12-24T08:00:00Z",
      "archived_at": null,
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-24",
        "dispatched": "2026-12-24",
        "archived": null,
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": null,
      "cycle_unavailable_reason": "not_archived",
      "cycle_basis": null
    },
    {
      "id": "A3",
      "request_id": "req-A3",
      "title": "整理用户反馈（重试）",
      "status": "archived",
      "attempts": 2,
      "retried": true,
      "created_at": "2026-12-22T10:00:00Z",
      "dispatched_at": "2026-12-23T03:00:00Z",
      "archived_at": "2026-12-23T03:16:00Z",
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-22",
        "dispatched": "2026-12-23",
        "archived": "2026-12-23",
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": 16,
      "cycle_unavailable_reason": null,
      "cycle_basis": "dispatched_to_archived"
    },
    {
      "id": "A6",
      "request_id": "req-A6",
      "title": "旧版迁移评估",
      "status": "cancelled",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-23T00:55:00Z",
      "dispatched_at": "2026-12-23T01:00:00Z",
      "archived_at": null,
      "returned_to_self_at": "2026-12-23T10:00:00Z",
      "returned": true,
      "event_dates": {
        "delegated": "2026-12-23",
        "dispatched": "2026-12-23",
        "archived": null,
        "returned": "2026-12-23",
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": null,
      "cycle_unavailable_reason": "not_archived",
      "cycle_basis": null
    },
    {
      "id": "A2",
      "request_id": "req-A2",
      "title": "实现统计接口（委派）",
      "status": "archived",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-22T01:59:00Z",
      "dispatched_at": "2026-12-22T02:00:00Z",
      "archived_at": "2026-12-22T02:22:00Z",
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-22",
        "dispatched": "2026-12-22",
        "archived": "2026-12-22",
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": 22,
      "cycle_unavailable_reason": null,
      "cycle_basis": "dispatched_to_archived"
    },
    {
      "id": "A9",
      "request_id": "req-A9",
      "title": "失败但未收回委派",
      "status": "failed",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-22T01:59:00Z",
      "dispatched_at": "2026-12-22T02:00:00Z",
      "archived_at": null,
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-22",
        "dispatched": "2026-12-22",
        "archived": null,
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": null,
      "cycle_unavailable_reason": "not_archived",
      "cycle_basis": null
    },
    {
      "id": "A1",
      "request_id": "req-A1",
      "title": "准备发布说明",
      "status": "archived",
      "attempts": 1,
      "retried": false,
      "created_at": "2026-12-20T15:49:00Z",
      "dispatched_at": "2026-12-20T15:50:00Z",
      "archived_at": "2026-12-20T16:10:00Z",
      "returned_to_self_at": null,
      "returned": false,
      "event_dates": {
        "delegated": "2026-12-20",
        "dispatched": "2026-12-20",
        "archived": "2026-12-21",
        "returned": null,
        "first_delivered": null,
        "pending_acceptance": null
      },
      "cycle_minutes": 20,
      "cycle_unavailable_reason": null,
      "cycle_basis": "dispatched_to_archived"
    }
  ],
  "policy": {
    "ai_time_excluded_from_personal_focus": true,
    "retry_dedup_key": "request_id",
    "event_date_basis": "event_local_date",
    "cycle_basis": "dispatched_to_archived",
    "missing_timestamps_not_estimated": true,
    "inaccessible_filtered_before_aggregation": true
  }
};
