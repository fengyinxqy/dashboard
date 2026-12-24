import { FEATURE_REQUEST_TITLE_MAX_LENGTH } from '@dashboard/shared';

export type FeatureRequestTitleValidationResult =
  | { valid: true; value: string; error: '' }
  | { valid: false; value: string; error: string };

/** 将换行符统一为 LF，与浏览器 <textarea> 值语义保持一致 */
export function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, '\n');
}

/** 归一化待提交的需求标题：保留内容内换行，仅去除首尾空白 */
export function normalizeFeatureRequestTitle(raw: string): string {
  return normalizeLineEndings(raw).trim();
}

/** 计算与原生 textarea maxlength 及后端 Zod .max(200) 一致的字符数（UTF-16 长度） */
export function getFeatureRequestTitleLength(raw: string): number {
  return normalizeLineEndings(raw).length;
}

/** 格式化字数统计，与 200 字符上限校验口径保持一致 */
export function formatFeatureRequestTitleCount(raw: string): string {
  return `${getFeatureRequestTitleLength(raw)} / ${FEATURE_REQUEST_TITLE_MAX_LENGTH}`;
}

/** 校验需求标题：非空且不超过 200 字符，与 @dashboard/shared titleSchema 一致 */
export function validateFeatureRequestTitle(raw: string): FeatureRequestTitleValidationResult {
  const value = normalizeFeatureRequestTitle(raw);
  if (!value) {
    return { valid: false, value, error: '请先填写需求标题' };
  }
  if (value.length > FEATURE_REQUEST_TITLE_MAX_LENGTH) {
    return {
      valid: false,
      value,
      error: `需求标题不能超过 ${FEATURE_REQUEST_TITLE_MAX_LENGTH} 字`,
    };
  }
  return { valid: true, value, error: '' };
}

/** 用于 aria-label 等单行可访问文本，将换行与连续空白折叠为单空格 */
export function formatTitleForAriaLabel(title: string): string {
  return title.replace(/\s+/g, ' ').trim();
}
