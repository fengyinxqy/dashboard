import {
  FEATURE_REQUEST_ATTACHMENT_MIME_TYPES,
  FEATURE_REQUEST_MAX_ATTACHMENT_BYTES,
  FEATURE_REQUEST_MAX_ATTACHMENTS,
  type FeatureRequestAttachmentInput,
  type FeatureRequestAttachmentMimeType,
} from '@dashboard/shared';
import { computed, onScopeDispose, ref } from 'vue';

export interface PendingImageItem {
  id: string;
  file: File;
  filename: string;
  mimeType: FeatureRequestAttachmentMimeType;
  size: number;
  previewUrl: string;
}

export interface AddImagesResult {
  added: PendingImageItem[];
  warnings: string[];
}

export interface ClipboardImageExtraction {
  files: File[];
  hasPlainText: boolean;
  unsupportedImageCount: number;
}

const MIME_TO_EXT: Record<FeatureRequestAttachmentMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const ALLOWED_MIME_SET = new Set<string>(FEATURE_REQUEST_ATTACHMENT_MIME_TYPES);
const GENERIC_CLIPBOARD_NAMES = new Set(['image.png', 'image.jpg', 'image.jpeg', 'image.webp', 'image.gif', 'blob']);

export function normalizeImageMimeType(rawType: string | undefined | null): FeatureRequestAttachmentMimeType | null {
  const normalized = (rawType ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_MIME_SET.has(normalized)) {
    return normalized as FeatureRequestAttachmentMimeType;
  }
  return null;
}

export function normalizeAttachmentFilename(
  rawName: string | undefined | null,
  mimeType: FeatureRequestAttachmentMimeType,
  seq: number,
): string {
  const ext = MIME_TO_EXT[mimeType];
  const cleaned = (rawName ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ');

  if (!cleaned || GENERIC_CLIPBOARD_NAMES.has(cleaned.toLowerCase())) {
    return `screenshot-${seq}.${ext}`;
  }

  const hasExt = /\.[a-z0-9]{2,5}$/i.test(cleaned);
  const candidate = hasExt ? cleaned : `${cleaned}.${ext}`;
  if (candidate.length <= 200) return candidate;

  const suffix = `.${ext}`;
  const stem = candidate.slice(0, 200 - suffix.length);
  return `${stem}${suffix}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${Number(mb.toFixed(2))} MB`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function fileToBase64(file: File): Promise<string> {
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('读取图片数据失败'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('读取图片数据失败'));
    reader.readAsDataURL(file);
  });
}

export function extractImagesFromClipboard(
  clipboardData: DataTransfer | null | undefined,
): ClipboardImageExtraction {
  if (!clipboardData) {
    return { files: [], hasPlainText: false, unsupportedImageCount: 0 };
  }

  const plainText = typeof clipboardData.getData === 'function' ? clipboardData.getData('text/plain') : '';
  const hasPlainText = plainText.trim().length > 0;
  const files: File[] = [];
  let unsupportedImageCount = 0;

  const items = clipboardData.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (!file) continue;
      const mime = file.type || item.type || '';
      if (!mime.toLowerCase().startsWith('image/')) continue;
      if (normalizeImageMimeType(mime)) {
        files.push(file);
      } else {
        unsupportedImageCount += 1;
      }
    }
    return { files, hasPlainText, unsupportedImageCount };
  }

  const rawFiles = clipboardData.files;
  if (rawFiles && rawFiles.length > 0) {
    for (let i = 0; i < rawFiles.length; i += 1) {
      const file = rawFiles[i];
      if (!file) continue;
      if (!file.type.toLowerCase().startsWith('image/')) continue;
      if (normalizeImageMimeType(file.type)) {
        files.push(file);
      } else {
        unsupportedImageCount += 1;
      }
    }
  }

  return { files, hasPlainText, unsupportedImageCount };
}

function createLocalId(seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pending-img-${Date.now()}-${seq}`;
}

export function usePastedImages(options?: { maxCount?: number; maxBytes?: number }) {
  const maxCount = options?.maxCount ?? FEATURE_REQUEST_MAX_ATTACHMENTS;
  const maxBytes = options?.maxBytes ?? FEATURE_REQUEST_MAX_ATTACHMENT_BYTES;

  const images = ref<PendingImageItem[]>([]);
  let seq = 0;

  const remainingSlots = computed(() => Math.max(0, maxCount - images.value.length));
  const canAddMore = computed(() => remainingSlots.value > 0);

  function addFiles(inputFiles: Iterable<File> | ArrayLike<File>): AddImagesResult {
    const fileList = Array.from(inputFiles);
    const added: PendingImageItem[] = [];
    const warnings: string[] = [];
    let skippedByLimit = 0;
    let skippedByType = 0;
    let skippedBySize = 0;
    let skippedEmpty = 0;

    for (const file of fileList) {
      const mimeType = normalizeImageMimeType(file.type);
      if (!mimeType) {
        skippedByType += 1;
        continue;
      }
      if (file.size <= 0) {
        skippedEmpty += 1;
        continue;
      }
      if (file.size > maxBytes) {
        skippedBySize += 1;
        continue;
      }
      if (images.value.length + added.length >= maxCount) {
        skippedByLimit += 1;
        continue;
      }

      seq += 1;
      const filename = normalizeAttachmentFilename(file.name, mimeType, seq);
      const previewUrl = URL.createObjectURL(file);
      added.push({
        id: createLocalId(seq),
        file,
        filename,
        mimeType,
        size: file.size,
        previewUrl,
      });
    }

    if (added.length > 0) {
      images.value = [...images.value, ...added];
    }

    if (skippedByType > 0) {
      warnings.push('仅支持 PNG、JPG、WebP、GIF 格式的图片');
    }
    if (skippedEmpty > 0) {
      warnings.push('已忽略内容为空的图片文件');
    }
    if (skippedBySize > 0) {
      warnings.push(`单张图片不能超过 ${formatFileSize(maxBytes)}，已跳过超大图片`);
    }
    if (skippedByLimit > 0) {
      warnings.push(`最多支持附带 ${maxCount} 张图片，已跳过超出部分`);
    }

    return { added, warnings };
  }

  function handlePaste(event: ClipboardEvent): AddImagesResult {
    const { files, hasPlainText, unsupportedImageCount } = extractImagesFromClipboard(
      event.clipboardData,
    );

    if (files.length === 0 && unsupportedImageCount === 0) {
      return { added: [], warnings: [] };
    }

    if (!hasPlainText) {
      event.preventDefault();
    }

    const result = addFiles(files);
    if (unsupportedImageCount > 0 && !result.warnings.includes('仅支持 PNG、JPG、WebP、GIF 格式的图片')) {
      result.warnings.unshift('仅支持 PNG、JPG、WebP、GIF 格式的图片');
    }
    return result;
  }

  function removeImage(id: string): void {
    const target = images.value.find((item) => item.id === id);
    if (!target) return;
    URL.revokeObjectURL(target.previewUrl);
    images.value = images.value.filter((item) => item.id !== id);
  }

  function clearImages(): void {
    for (const item of images.value) {
      URL.revokeObjectURL(item.previewUrl);
    }
    images.value = [];
  }

  async function toAttachmentInputs(): Promise<FeatureRequestAttachmentInput[]> {
    if (images.value.length === 0) return [];
    const results: FeatureRequestAttachmentInput[] = [];
    for (const item of images.value) {
      const dataBase64 = await fileToBase64(item.file);
      results.push({
        filename: item.filename,
        mime_type: item.mimeType,
        data_base64: dataBase64,
      });
    }
    return results;
  }

  onScopeDispose(() => {
    clearImages();
  });

  return {
    images,
    maxCount,
    maxBytes,
    remainingSlots,
    canAddMore,
    addFiles,
    handlePaste,
    removeImage,
    clearImages,
    toAttachmentInputs,
  };
}
