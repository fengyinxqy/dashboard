import {
  FEATURE_REQUEST_TITLE_MAX_LENGTH,
  featureRequestCreateSchema,
} from '@dashboard/shared';
import { describe, expect, it } from 'vitest';
import {
  formatFeatureRequestTitleCount,
  formatTitleForAriaLabel,
  getFeatureRequestTitleLength,
  normalizeFeatureRequestTitle,
  validateFeatureRequestTitle,
} from '@/utils/featureRequestTitle';

describe('featureRequestTitle helpers', () => {
  it('rejects empty, whitespace-only, and newline-only titles consistently with shared schema', () => {
    for (const raw of ['', '   ', '\n\n\t  ', '\r\n  \r\n']) {
      const res = validateFeatureRequestTitle(raw);
      expect(res.valid).toBe(false);
      expect(res.error).toBe('请先填写需求标题');
      expect(featureRequestCreateSchema.safeParse({ title: raw }).success).toBe(false);
    }
  });

  it('preserves internal line breaks while trimming leading/trailing whitespace and normalizing CRLF', () => {
    const raw = '  需求标题第一行\r\n第二行补充场景\n  ';
    const normalized = normalizeFeatureRequestTitle(raw);
    expect(normalized).toBe('需求标题第一行\n第二行补充场景');

    const res = validateFeatureRequestTitle(raw);
    expect(res).toEqual({
      valid: true,
      value: '需求标题第一行\n第二行补充场景',
      error: '',
    });

    const parsed = featureRequestCreateSchema.safeParse({ title: res.value });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.title).toBe('需求标题第一行\n第二行补充场景');
    }
  });

  it('enforces the 200-character limit consistently across counter, frontend validation, and shared schema', () => {
    const exact200Multiline = `${'需'.repeat(99)}\n${'求'.repeat(100)}`;
    expect(getFeatureRequestTitleLength(exact200Multiline)).toBe(FEATURE_REQUEST_TITLE_MAX_LENGTH);
    expect(formatFeatureRequestTitleCount(exact200Multiline)).toBe('200 / 200');
    expect(validateFeatureRequestTitle(exact200Multiline).valid).toBe(true);
    expect(featureRequestCreateSchema.safeParse({ title: exact200Multiline }).success).toBe(true);

    const over200 = `${'需'.repeat(100)}\n${'求'.repeat(100)}`;
    expect(getFeatureRequestTitleLength(over200)).toBe(201);
    expect(formatFeatureRequestTitleCount(over200)).toBe('201 / 200');
    const overRes = validateFeatureRequestTitle(over200);
    expect(overRes.valid).toBe(false);
    expect(overRes.error).toBe('需求标题不能超过 200 字');
    expect(featureRequestCreateSchema.safeParse({ title: over200 }).success).toBe(false);
  });

  it('counts surrogate-pair emojis by UTF-16 length to match native maxlength and Zod max(200)', () => {
    const exact100Emojis = '🔥'.repeat(100);
    expect(getFeatureRequestTitleLength(exact100Emojis)).toBe(200);
    expect(formatFeatureRequestTitleCount(exact100Emojis)).toBe('200 / 200');
    expect(validateFeatureRequestTitle(exact100Emojis).valid).toBe(true);
    expect(featureRequestCreateSchema.safeParse({ title: exact100Emojis }).success).toBe(true);

    const over101Emojis = '🔥'.repeat(101);
    expect(getFeatureRequestTitleLength(over101Emojis)).toBe(202);
    expect(formatFeatureRequestTitleCount(over101Emojis)).toBe('202 / 200');
    expect(validateFeatureRequestTitle(over101Emojis).valid).toBe(false);
    expect(featureRequestCreateSchema.safeParse({ title: over101Emojis }).success).toBe(false);
  });

  it('collapses multiline titles into clean single-line aria-label text', () => {
    expect(formatTitleForAriaLabel('第一行\n\n  第二行\t第三行 ')).toBe('第一行 第二行 第三行');
  });
});
