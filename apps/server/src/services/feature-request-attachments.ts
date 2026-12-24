import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  FEATURE_REQUEST_MAX_ATTACHMENT_BYTES,
  type FeatureRequestAttachment,
  type FeatureRequestAttachmentInput,
  type FeatureRequestAttachmentMimeType,
} from '@dashboard/shared';
import type { Db } from '../db';
import { mapFeatureRequestAttachment, type FeatureRequestAttachmentRow } from '../db/mappers';
import { nowIso } from '../dates';
import { AppError } from '../errors';

const EXT_BY_MIME: Record<FeatureRequestAttachmentMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** 纯 Base64（无 data: 前缀、无空白），大字符串下避免使用重复分组正则导致栈溢出 */
function isValidBase64(value: string): boolean {
  return value.length > 0 && value.length % 4 === 0 && BASE64_PATTERN.test(value);
}

const MAGIC_MATCHERS: Record<FeatureRequestAttachmentMimeType, (bytes: Buffer) => boolean> = {
  'image/png': (bytes) =>
    bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/webp': (bytes) =>
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP',
  'image/gif': (bytes) => {
    const header = bytes.length >= 6 ? bytes.subarray(0, 6).toString('ascii') : '';
    return header === 'GIF87a' || header === 'GIF89a';
  },
};

export interface DecodedAttachment {
  id: string;
  filename: string;
  mimeType: FeatureRequestAttachmentMimeType;
  bytes: Buffer;
}

/** 在写入任何数据前统一校验并解码 Base64，避免请求中途失败留下半成品 */
export function decodeAttachments(inputs: FeatureRequestAttachmentInput[] | undefined): DecodedAttachment[] {
  return (inputs ?? []).map((input, index) => {
    const label = input.filename.trim() || `第 ${index + 1} 张图片`;
    if (!isValidBase64(input.data_base64)) {
      throw AppError.badRequest(`图片「${label}」的 Base64 数据不合法`);
    }
    const bytes = Buffer.from(input.data_base64, 'base64');
    if (bytes.length === 0) {
      throw AppError.badRequest(`图片「${label}」内容为空`);
    }
    if (bytes.length > FEATURE_REQUEST_MAX_ATTACHMENT_BYTES) {
      throw AppError.badRequest(`图片「${label}」超过单张 5MB 上限`);
    }
    if (!MAGIC_MATCHERS[input.mime_type](bytes)) {
      throw AppError.badRequest(`图片「${label}」内容与声明的类型 ${input.mime_type} 不一致`);
    }
    return {
      id: randomUUID(),
      filename: input.filename,
      mimeType: input.mime_type,
      bytes,
    };
  });
}

export function featureRequestAttachmentDir(dataDir: string, requestId: string): string {
  return path.join(dataDir, 'attachments', 'feature-requests', requestId);
}

export function featureRequestAttachmentPath(
  dataDir: string,
  requestId: string,
  attachmentId: string,
  mimeType: string,
): string {
  const ext = EXT_BY_MIME[mimeType as FeatureRequestAttachmentMimeType] ?? 'bin';
  return path.join(featureRequestAttachmentDir(dataDir, requestId), `${attachmentId}.${ext}`);
}

export async function saveFeatureRequestAttachments(
  db: Db,
  dataDir: string,
  requestId: string,
  attachments: DecodedAttachment[],
): Promise<void> {
  if (attachments.length === 0) return;
  const dir = featureRequestAttachmentDir(dataDir, requestId);
  const now = nowIso();
  const insert = db.prepare(
    `INSERT INTO feature_request_attachments (id, request_id, filename, mime_type, size, sort_order, created_at)
     VALUES (@id, @request_id, @filename, @mime_type, @size, @sort_order, @created_at)`,
  );
  try {
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index]!;
      writeFileSync(featureRequestAttachmentPath(dataDir, requestId, attachment.id, attachment.mimeType), attachment.bytes);
      await insert.run({
        id: attachment.id,
        request_id: requestId,
        filename: attachment.filename,
        mime_type: attachment.mimeType,
        size: attachment.bytes.length,
        sort_order: index,
        created_at: now,
      });
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function listFeatureRequestAttachmentRows(
  db: Db,
  requestId: string,
): Promise<FeatureRequestAttachmentRow[]> {
  return db
    .prepare<FeatureRequestAttachmentRow>(
      'SELECT * FROM feature_request_attachments WHERE request_id = ? ORDER BY sort_order ASC, id ASC',
    )
    .all(requestId);
}

export async function listFeatureRequestAttachments(
  db: Db,
  requestId: string,
): Promise<FeatureRequestAttachment[]> {
  return (await listFeatureRequestAttachmentRows(db, requestId)).map(mapFeatureRequestAttachment);
}

export interface FeatureRequestAttachmentFile {
  filePath: string;
  filename: string;
  mimeType: string;
}

export async function resolveFeatureRequestAttachmentFile(
  db: Db,
  dataDir: string,
  requestId: string,
  attachmentId: string,
): Promise<FeatureRequestAttachmentFile | null> {
  const row = await db
    .prepare<FeatureRequestAttachmentRow>(
      'SELECT * FROM feature_request_attachments WHERE id = ? AND request_id = ?',
    )
    .get(attachmentId, requestId);
  if (!row) return null;
  const filePath = featureRequestAttachmentPath(dataDir, row.request_id, row.id, row.mime_type);
  if (!existsSync(filePath)) return null;
  return { filePath, filename: row.filename, mimeType: row.mime_type };
}

export function deleteFeatureRequestAttachmentFiles(dataDir: string, requestId: string): void {
  rmSync(featureRequestAttachmentDir(dataDir, requestId), { recursive: true, force: true });
}
