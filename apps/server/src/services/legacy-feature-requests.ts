import type { Db } from '../db/types';
import { withTransaction } from '../db/types';
import { deriveExpectedDeliverable } from './delegation-text';

/** 旧提需求状态映射：claimed → awaiting_pickup，failed/pending → failed（可重试） */
interface LegacyFeatureRequestRow {
  id: string;
  title: string;
  description: string;
  status: 'pending' | 'claimed' | 'failed';
  issue_id: string | null;
  issue_identifier: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  claimed_at: string | null;
}

export interface LegacyFeatureRequestSyncResult {
  total: number;
  migrated: number;
  deduplicated: number;
  skipped: number;
  attachments: number;
}

const PENDING_FALLBACK_ERROR = '历史提需求记录未完成领取';

function mapLegacyStatus(row: LegacyFeatureRequestRow): {
  status: 'awaiting_pickup' | 'failed';
  error: string | null;
  remoteIssueId: string | null;
  remoteIssueIdentifier: string | null;
} {
  if (row.status === 'claimed' && row.issue_id) {
    return {
      status: 'awaiting_pickup',
      error: null,
      remoteIssueId: row.issue_id,
      remoteIssueIdentifier: row.issue_identifier,
    };
  }
  if (row.status === 'claimed') {
    return {
      status: 'failed',
      error: row.error ?? '历史提需求记录缺少远端工单信息',
      remoteIssueId: null,
      remoteIssueIdentifier: null,
    };
  }
  return {
    status: 'failed',
    error: row.error ?? PENDING_FALLBACK_ERROR,
    remoteIssueId: null,
    remoteIssueIdentifier: null,
  };
}

/**
 * 把旧「提需求」历史工单并入 AI 任务中心：
 * - 仅读写本地库，不调用 Multica 接口，不新建远端工单、不触发执行；
 * - 按原工单（需求）ID 去重：已存在同 id / request_id，或已存在相同 remote_issue_id 的委派时不新增记录；
 * - 已存在的委派保留原有状态、访问权限（accessible）与附件，只补齐缺失的历史附件；
 * - 重复执行幂等：每次运行只会补齐未迁移的记录与尚未复制的附件。
 */
export async function syncLegacyFeatureRequests(db: Db): Promise<LegacyFeatureRequestSyncResult> {
  return withTransaction(db, async (tx) => {
    const result: LegacyFeatureRequestSyncResult = {
      total: 0,
      migrated: 0,
      deduplicated: 0,
      skipped: 0,
      attachments: 0,
    };
    const rows = await tx
      .prepare<LegacyFeatureRequestRow>(
        `SELECT id, title, description, status, issue_id, issue_identifier, error, attempts, created_at, updated_at, claimed_at
         FROM feature_requests ORDER BY created_at ASC, id ASC`,
      )
      .all();
    result.total = rows.length;

    for (const row of rows) {
      const existing = await tx
        .prepare<{ id: string }>('SELECT id FROM ai_delegations WHERE id = @id OR request_id = @id LIMIT 1')
        .get({ id: row.id });
      let targetId: string | null = null;
      if (existing) {
        result.skipped += 1;
        targetId = existing.id;
      } else if (row.issue_id) {
        const byIssue = await tx
          .prepare<{ id: string }>('SELECT id FROM ai_delegations WHERE remote_issue_id = @issue_id LIMIT 1')
          .get({ issue_id: row.issue_id });
        if (byIssue) {
          result.deduplicated += 1;
          targetId = byIssue.id;
        }
      }

      if (!targetId) {
        const mapped = mapLegacyStatus(row);
        await tx
          .prepare(
            `INSERT INTO ai_delegations
               (id, request_id, source_task_id, title, description, expected_deliverable,
                project_id, assignee_id, assignee_type, status,
                remote_issue_id, remote_issue_identifier, remote_issue_url,
                result_refs, error, attempts, accessible, dispatched_at, created_at, updated_at)
             VALUES
               (@id, @request_id, NULL, @title, @description, @expected_deliverable,
                NULL, NULL, NULL, @status,
                @remote_issue_id, @remote_issue_identifier, NULL,
                '[]', @error, @attempts, 1, @dispatched_at, @created_at, @updated_at)`,
          )
          .run({
            id: row.id,
            request_id: row.id,
            title: row.title,
            description: row.description,
            expected_deliverable: deriveExpectedDeliverable(row.title, row.description),
            status: mapped.status,
            remote_issue_id: mapped.remoteIssueId,
            remote_issue_identifier: mapped.remoteIssueIdentifier,
            error: mapped.error,
            attempts: row.attempts,
            dispatched_at: row.claimed_at,
            created_at: row.created_at,
            updated_at: row.updated_at,
          });
        targetId = row.id;
        result.migrated += 1;
      }

      const copied = await tx
        .prepare(
          `INSERT OR IGNORE INTO ai_delegation_attachments
             (id, delegation_id, filename, mime_type, size, sort_order, created_at, data)
           SELECT id, @delegation_id, filename, mime_type, size, sort_order, created_at, data
           FROM feature_request_attachments WHERE request_id = @request_id`,
        )
        .run({ delegation_id: targetId, request_id: row.id });
      result.attachments += copied.changes;
    }

    return result;
  });
}
