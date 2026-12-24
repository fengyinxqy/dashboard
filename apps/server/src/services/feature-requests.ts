import { existsSync } from 'node:fs';
import type { FeatureRequest } from '@dashboard/shared';
import type { Db } from '../db';
import { mapFeatureRequest, type FeatureRequestRow } from '../db/mappers';
import { nowIso } from '../dates';
import { AppError } from '../errors';
import type { IssueDispatcher } from './multica-dispatcher';
import {
  deleteFeatureRequestAttachmentFiles,
  featureRequestAttachmentPath,
  listFeatureRequestAttachmentRows,
  listFeatureRequestAttachments,
} from './feature-request-attachments';

const MAX_ERROR_LENGTH = 1000;

export class FeatureRequestService {
  constructor(
    private readonly db: Db,
    private readonly dispatcher: IssueDispatcher | null,
    private readonly dataDir: string,
  ) {}

  get(id: string): FeatureRequest {
    return this.entity(this.requireRow(id));
  }

  entity(row: FeatureRequestRow): FeatureRequest {
    return { ...mapFeatureRequest(row), attachments: listFeatureRequestAttachments(this.db, row.id) };
  }

  /** 尝试自动领取：创建 Multica issue 并把结果落库。失败时保留记录并标记 failed，便于重试。 */
  async dispatch(id: string): Promise<FeatureRequest> {
    const row = this.requireRow(id);
    if (row.status === 'claimed') return this.entity(row);

    this.db
      .prepare('UPDATE feature_requests SET status = ?, attempts = attempts + 1, error = NULL, updated_at = ? WHERE id = ?')
      .run('pending', nowIso(), id);

    try {
      if (!this.dispatcher) {
        throw new Error('未配置自动领取：缺少 Multica CLI 或项目配置');
      }
      const attachmentPaths = listFeatureRequestAttachmentRows(this.db, row.id)
        .map((attachment) =>
          featureRequestAttachmentPath(this.dataDir, attachment.request_id, attachment.id, attachment.mime_type),
        )
        .filter((filePath) => existsSync(filePath));
      const result = await this.dispatcher.dispatch({
        requestId: row.id,
        title: row.title,
        description: row.description,
        ...(attachmentPaths.length > 0 ? { attachments: attachmentPaths } : {}),
      });
      const claimedAt = nowIso();
      this.db
        .prepare(
          `UPDATE feature_requests
           SET status = 'claimed', issue_id = ?, issue_identifier = ?, error = NULL, claimed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(result.issueId, result.issueIdentifier, claimedAt, claimedAt, id);
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const message = raw.length > MAX_ERROR_LENGTH ? `${raw.slice(0, MAX_ERROR_LENGTH)}…` : raw;
      this.db
        .prepare("UPDATE feature_requests SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
        .run(message, nowIso(), id);
    }

    return this.entity(this.requireRow(id));
  }

  remove(id: string): void {
    const result = this.db.prepare('DELETE FROM feature_requests WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('需求');
    deleteFeatureRequestAttachmentFiles(this.dataDir, id);
  }

  private requireRow(id: string): FeatureRequestRow {
    const row = this.db.prepare('SELECT * FROM feature_requests WHERE id = ?').get(id) as unknown as
      | FeatureRequestRow
      | undefined;
    if (!row) throw AppError.notFound('需求');
    return row;
  }
}
