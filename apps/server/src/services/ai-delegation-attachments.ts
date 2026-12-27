import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AiDelegationAttachment, FeatureRequestAttachmentMimeType } from '@dashboard/shared';
import type { Db } from '../db';
import {
  mapAiDelegationAttachment,
  type AiDelegationAttachmentRow,
  type FeatureRequestAttachmentRow,
} from '../db/mappers';
import { nowIso } from '../dates';
import {
  EXT_BY_MIME,
  readFeatureRequestAttachmentBytes,
  type DecodedAttachment,
} from './feature-request-attachments';

export function aiDelegationAttachmentDir(dataDir: string, delegationId: string): string {
  return path.join(dataDir, 'attachments', 'ai-delegations', delegationId);
}

export function aiDelegationAttachmentPath(
  dataDir: string,
  delegationId: string,
  attachmentId: string,
  mimeType: string,
): string {
  const ext = EXT_BY_MIME[mimeType as FeatureRequestAttachmentMimeType] ?? 'bin';
  return path.join(aiDelegationAttachmentDir(dataDir, delegationId), `${attachmentId}.${ext}`);
}

export async function saveAiDelegationAttachments(
  db: Db,
  dataDir: string,
  delegationId: string,
  attachments: DecodedAttachment[],
): Promise<void> {
  if (attachments.length === 0) return;
  const dir = aiDelegationAttachmentDir(dataDir, delegationId);
  const now = nowIso();
  const insert = db.prepare(
    `INSERT INTO ai_delegation_attachments (id, delegation_id, filename, mime_type, size, sort_order, created_at, data)
     VALUES (@id, @delegation_id, @filename, @mime_type, @size, @sort_order, @created_at, @data)`,
  );
  try {
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index]!;
      writeFileSync(
        aiDelegationAttachmentPath(dataDir, delegationId, attachment.id, attachment.mimeType),
        attachment.bytes,
      );
      await insert.run({
        id: attachment.id,
        delegation_id: delegationId,
        filename: attachment.filename,
        mime_type: attachment.mimeType,
        size: attachment.bytes.length,
        sort_order: index,
        created_at: now,
        data: attachment.bytes,
      });
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function listAiDelegationAttachmentRows(
  db: Db,
  delegationId: string,
): Promise<AiDelegationAttachmentRow[]> {
  // 不查询 data 列，避免列表/详情接口把图片二进制一并读出
  return db
    .prepare<AiDelegationAttachmentRow>(
      `SELECT id, delegation_id, filename, mime_type, size, sort_order, created_at
       FROM ai_delegation_attachments WHERE delegation_id = ? ORDER BY sort_order ASC, id ASC`,
    )
    .all(delegationId);
}

export async function listAiDelegationAttachments(
  db: Db,
  delegationId: string,
): Promise<AiDelegationAttachment[]> {
  return (await listAiDelegationAttachmentRows(db, delegationId)).map(mapAiDelegationAttachment);
}

/** 批量查询多个委派的附件元数据，避免列表接口逐条查询 */
export async function listAiDelegationAttachmentsByDelegation(
  db: Db,
  delegationIds: string[],
): Promise<Map<string, AiDelegationAttachment[]>> {
  const grouped = new Map<string, AiDelegationAttachment[]>();
  if (delegationIds.length === 0) return grouped;
  const placeholders = delegationIds.map(() => '?').join(',');
  const rows = await db
    .prepare<AiDelegationAttachmentRow>(
      `SELECT id, delegation_id, filename, mime_type, size, sort_order, created_at
       FROM ai_delegation_attachments WHERE delegation_id IN (${placeholders})
       ORDER BY delegation_id ASC, sort_order ASC, id ASC`,
    )
    .all(...delegationIds);
  for (const row of rows) {
    const list = grouped.get(row.delegation_id) ?? [];
    list.push(mapAiDelegationAttachment(row));
    grouped.set(row.delegation_id, list);
  }
  return grouped;
}

function asBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return null;
}

async function readLegacyAttachmentBytes(
  db: Db,
  dataDir: string,
  row: AiDelegationAttachmentRow,
): Promise<Buffer | null> {
  const legacy = await db
    .prepare<FeatureRequestAttachmentRow>(
      'SELECT id, request_id, filename, mime_type, size, sort_order, created_at FROM feature_request_attachments WHERE id = ?',
    )
    .get(row.id);
  if (!legacy) return null;
  return readFeatureRequestAttachmentBytes(db, dataDir, legacy);
}

/**
 * 读取委派附件二进制：优先 AI 委派目录，其次数据库副本，最后回退到迁移前的历史提需求附件。
 */
export async function readAiDelegationAttachmentBytes(
  db: Db,
  dataDir: string,
  row: AiDelegationAttachmentRow,
): Promise<Buffer | null> {
  const filePath = aiDelegationAttachmentPath(dataDir, row.delegation_id, row.id, row.mime_type);
  if (existsSync(filePath)) {
    try {
      return readFileSync(filePath);
    } catch {
      // 读取失败时继续尝试数据库副本与历史附件
    }
  }
  const blob = await db
    .prepare<{ data: unknown }>('SELECT data FROM ai_delegation_attachments WHERE id = ?')
    .get(row.id);
  let bytes = asBuffer(blob?.data);
  if (!bytes) {
    bytes = await readLegacyAttachmentBytes(db, dataDir, row);
  }
  if (!bytes) return null;
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, bytes);
  } catch {
    // 回填失败不影响直接使用内存中的内容
  }
  return bytes;
}

export interface AiDelegationAttachmentContent {
  bytes: Buffer;
  filename: string;
  mimeType: string;
}

export async function resolveAiDelegationAttachment(
  db: Db,
  dataDir: string,
  delegationId: string,
  attachmentId: string,
): Promise<AiDelegationAttachmentContent | null> {
  const delegation = await db
    .prepare<{ accessible: number }>('SELECT accessible FROM ai_delegations WHERE id = ?')
    .get(delegationId);
  if (!delegation || delegation.accessible !== 1) return null;
  const row = await db
    .prepare<AiDelegationAttachmentRow>(
      `SELECT id, delegation_id, filename, mime_type, size, sort_order, created_at
       FROM ai_delegation_attachments WHERE id = ? AND delegation_id = ?`,
    )
    .get(attachmentId, delegationId);
  if (!row) return null;
  const bytes = await readAiDelegationAttachmentBytes(db, dataDir, row);
  if (!bytes) return null;
  return { bytes, filename: row.filename, mimeType: row.mime_type };
}

export interface DelegationAttachmentPayload {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

/** 下发前读取全部附件二进制；缺失内容时显式报错，避免远端工单静默丢图 */
export async function loadAiDelegationAttachmentPayloads(
  db: Db,
  dataDir: string,
  delegationId: string,
): Promise<DelegationAttachmentPayload[]> {
  const rows = await listAiDelegationAttachmentRows(db, delegationId);
  const payloads: DelegationAttachmentPayload[] = [];
  for (const row of rows) {
    const bytes = await readAiDelegationAttachmentBytes(db, dataDir, row);
    if (!bytes) {
      throw new Error(`读取附件失败（${row.filename}）：附件内容缺失`);
    }
    payloads.push({ filename: row.filename, mimeType: row.mime_type, bytes });
  }
  return payloads;
}
