import {
  FEATURE_REQUEST_MAX_ATTACHMENT_BYTES,
  FEATURE_REQUEST_MAX_ATTACHMENTS,
  featureRequestAttachmentInputSchema,
} from '@dashboard/shared';
import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractImagesFromClipboard,
  fileToBase64,
  formatFileSize,
  normalizeAttachmentFilename,
  normalizeImageMimeType,
  usePastedImages,
} from '@/composables/usePastedImages';

function makeImageFile(name: string, type: string, content: Uint8Array | string = 'hello-png'): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return new File([bytes], name, { type });
}

function makeClipboardEvent(options: {
  files?: File[];
  plainText?: string;
  useFilesFallback?: boolean;
}) {
  const preventDefault = vi.fn();
  const files = options.files ?? [];
  const items = options.useFilesFallback
    ? []
    : files.map((file) => ({
        kind: 'file',
        type: file.type,
        getAsFile: () => file,
      }));

  const event = {
    preventDefault,
    clipboardData: {
      items,
      files: options.useFilesFallback ? files : [],
      getData: (type: string) => (type === 'text/plain' ? (options.plainText ?? '') : ''),
    },
  } as unknown as ClipboardEvent;

  return { event, preventDefault };
}

describe('usePastedImages helpers', () => {
  it('normalizes supported image MIME types and rejects unsupported ones', () => {
    expect(normalizeImageMimeType('image/png')).toBe('image/png');
    expect(normalizeImageMimeType('IMAGE/JPG')).toBe('image/jpeg');
    expect(normalizeImageMimeType('image/jpeg')).toBe('image/jpeg');
    expect(normalizeImageMimeType('image/webp')).toBe('image/webp');
    expect(normalizeImageMimeType('image/gif')).toBe('image/gif');
    expect(normalizeImageMimeType('image/svg+xml')).toBeNull();
    expect(normalizeImageMimeType('application/pdf')).toBeNull();
    expect(normalizeImageMimeType('')).toBeNull();
  });

  it('normalizes generic clipboard filenames and sanitizes special characters', () => {
    expect(normalizeAttachmentFilename('image.png', 'image/png', 1)).toBe('screenshot-1.png');
    expect(normalizeAttachmentFilename('', 'image/webp', 2)).toBe('screenshot-2.webp');
    expect(normalizeAttachmentFilename('bug:截图/1.png', 'image/png', 3)).toBe('bug_截图_1.png');
    expect(normalizeAttachmentFilename('photo', 'image/jpeg', 4)).toBe('photo.jpg');
  });

  it('formats file sizes cleanly', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });

  it('extracts image files and detects plain text presence from clipboard', () => {
    const png = makeImageFile('image.png', 'image/png');
    const svg = makeImageFile('icon.svg', 'image/svg+xml');
    const { event } = makeClipboardEvent({ files: [png, svg], plainText: '附带文字' });
    const extracted = extractImagesFromClipboard(event.clipboardData);

    expect(extracted.files).toHaveLength(1);
    expect(extracted.files[0]).toBe(png);
    expect(extracted.unsupportedImageCount).toBe(1);
    expect(extracted.hasPlainText).toBe(true);
  });

  it('encodes file bytes to raw base64 without data URL prefix', async () => {
    const file = makeImageFile('demo.png', 'image/png', 'abc');
    const base64 = await fileToBase64(file);
    expect(base64).toBe('YWJj');
  });
});

describe('usePastedImages composable', () => {
  let createObjectUrlSpy: ReturnType<typeof vi.fn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.fn>;
  let nextUrlIdx = 0;

  beforeEach(() => {
    nextUrlIdx = 0;
    createObjectUrlSpy = vi.fn(() => `blob:mock-${++nextUrlIdx}`);
    revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('pastes screenshot image, prevents default when no plain text, and serializes valid attachment input', async () => {
    const scope = effectScope();
    const state = scope.run(() => usePastedImages())!;

    const png = makeImageFile('image.png', 'image/png', 'png-data');
    const { event, preventDefault } = makeClipboardEvent({ files: [png] });

    const res = state.handlePaste(event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(res.added).toHaveLength(1);
    expect(res.warnings).toEqual([]);
    expect(state.images.value).toHaveLength(1);
    expect(state.images.value[0]).toMatchObject({
      filename: 'screenshot-1.png',
      mimeType: 'image/png',
      previewUrl: 'blob:mock-1',
    });

    const inputs = await state.toAttachmentInputs();
    expect(inputs).toHaveLength(1);
    expect(featureRequestAttachmentInputSchema.parse(inputs[0])).toEqual({
      filename: 'screenshot-1.png',
      mime_type: 'image/png',
      data_base64: btoa('png-data'),
    });

    scope.stop();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-1');
  });

  it('keeps default paste behavior for plain text and mixed text+image clipboard content', () => {
    const scope = effectScope();
    const state = scope.run(() => usePastedImages())!;

    const textOnly = makeClipboardEvent({ plainText: '普通文本' });
    const r1 = state.handlePaste(textOnly.event);
    expect(textOnly.preventDefault).not.toHaveBeenCalled();
    expect(r1.added).toHaveLength(0);
    expect(r1.warnings).toEqual([]);

    const mixed = makeClipboardEvent({
      files: [makeImageFile('shot.webp', 'image/webp')],
      plainText: '文字和图片一起复制',
    });
    const r2 = state.handlePaste(mixed.event);
    expect(mixed.preventDefault).not.toHaveBeenCalled();
    expect(r2.added).toHaveLength(1);
    expect(state.images.value).toHaveLength(1);

    scope.stop();
  });

  it('enforces max count, max file size, and supported MIME types with clear warnings', () => {
    const scope = effectScope();
    const state = scope.run(() =>
      usePastedImages({
        maxCount: FEATURE_REQUEST_MAX_ATTACHMENTS,
        maxBytes: FEATURE_REQUEST_MAX_ATTACHMENT_BYTES,
      }),
    )!;

    const oversized = makeImageFile(
      'huge.png',
      'image/png',
      new Uint8Array(FEATURE_REQUEST_MAX_ATTACHMENT_BYTES + 1),
    );
    const badMime = makeImageFile('vector.svg', 'image/svg+xml', '<svg/>');
    const empty = makeImageFile('empty.png', 'image/png', new Uint8Array(0));
    const validFiles = Array.from({ length: FEATURE_REQUEST_MAX_ATTACHMENTS + 2 }, (_, idx) =>
      makeImageFile(`shot-${idx + 1}.png`, 'image/png', `data-${idx}`),
    );

    const res = state.addFiles([oversized, badMime, empty, ...validFiles]);
    expect(res.added).toHaveLength(FEATURE_REQUEST_MAX_ATTACHMENTS);
    expect(state.images.value).toHaveLength(FEATURE_REQUEST_MAX_ATTACHMENTS);
    expect(state.canAddMore.value).toBe(false);
    expect(res.warnings).toEqual([
      '仅支持 PNG、JPG、WebP、GIF 格式的图片',
      '已忽略内容为空的图片文件',
      '单张图片不能超过 5 MB，已跳过超大图片',
      `最多支持附带 ${FEATURE_REQUEST_MAX_ATTACHMENTS} 张图片，已跳过超出部分`,
    ]);

    const firstId = state.images.value[0]!.id;
    const firstUrl = state.images.value[0]!.previewUrl;
    state.removeImage(firstId);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith(firstUrl);
    expect(state.images.value).toHaveLength(FEATURE_REQUEST_MAX_ATTACHMENTS - 1);
    expect(state.canAddMore.value).toBe(true);

    scope.stop();
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(FEATURE_REQUEST_MAX_ATTACHMENTS);
  });
});
