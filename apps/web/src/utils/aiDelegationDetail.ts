import type {
  AiDelegation,
  AiDelegationResultRef,
  AiDelegationStatus,
} from '@dashboard/shared';
import { formatRelativeTime, pad2 } from '@/utils/date';

export interface SafeDeliverableRef extends AiDelegationResultRef {
  safeUrl: string;
}

export interface BlockingNotice {
  title: string;
  summary: string;
  detailLine: string | null;
}

const RAW_COMMENT_PATTERNS: readonly RegExp[] = [
  /^#{1,6}\s/,
  /\*\*|__/,
  /\[[^\]]+\]\([^)]+\)/,
  /`/,
  /^\s*>\s/,
  /^\s*[-*+]\s/,
  /\|.+\|/,
  /https?:\/\//i,
];

const MAX_INLINE_BLOCKING_LEN = 100;

export function normalizeExternalUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function formatSyncTimestamp(iso: string | null | undefined): string {
  if (!iso) return '尚未同步';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '尚未同步';
  const relative = formatRelativeTime(iso);
  const hhmm = `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
  return `${relative}（${hhmm}）`;
}

export function getDelegationStatusGuidance(
  status: AiDelegationStatus,
  hasRemoteLink: boolean,
): string {
  switch (status) {
    case 'pending_acceptance':
      return hasRemoteLink
        ? '远端已提交交付结果，请前往 Multica 查看完整正文与讨论后再确认验收。'
        : '远端已提交交付结果，但当前缺少 Multica 原单链接，可点击「刷新同步」重新获取。';
    case 'running':
      return hasRemoteLink
        ? 'AI 正在 Multica 原单中持续执行，最新进展与完整回复请前往原单查看。'
        : 'AI 正在执行中，当前缺少 Multica 原单链接，可点击「刷新同步」尝试获取原单入口。';
    case 'awaiting_pickup':
      return hasRemoteLink
        ? '任务已同步至 Multica，正在等待执行者领取，可前往原单查看分配情况。'
        : '任务等待领取中，暂未获取到 Multica 原单链接，可点击「刷新同步」重试。';
    case 'needs_user':
      return hasRemoteLink
        ? '任务当前已阻塞，需要您在 Multica 原单中确认信息或补充说明后继续。'
        : '任务当前已阻塞，等待您确认或补充说明；暂缺少原单链接，请先「刷新同步」或在 Multica 中核对。';
    case 'failed':
      return hasRemoteLink
        ? '本次委派执行失败，请查看下方失败原因，或前往原单核对后选择重试提交或转回自己处理。'
        : '本次委派提交失败且尚未生成 Multica 原单链接，请查看下方失败原因后重试提交或转回自己处理。';
    case 'cancelled':
      return hasRemoteLink
        ? '远端原单已取消，可前往 Multica 原单核对记录，或直接本地归档 / 转回自己处理。'
        : '任务已取消，当前无可用 Multica 原单链接，可直接本地归档或转回自己处理。';
    case 'archived':
      return hasRemoteLink
        ? '该委派已在本地工作台归档，如需回顾完整讨论与交付正文，可前往 Multica 原单查看。'
        : '该委派已在本地工作台归档，当前未关联可用的 Multica 原单链接。';
  }
}

export function getMissingRemoteLinkHint(
  detail: Pick<AiDelegation, 'status' | 'remote_issue_identifier'>,
): string {
  if (detail.status === 'failed') {
    return '尚未生成 Multica 原单链接，暂无法跳转；请先排查下方失败原因并点击「安全重试提交」。';
  }
  if (detail.remote_issue_identifier) {
    return `已记录原单编号 ${detail.remote_issue_identifier}，但缺少有效 Multica 链接，已禁用无效跳转。请点击「刷新同步」重新获取。`;
  }
  return '暂缺少 Multica 原单链接，无法直接跳转。可点击「刷新同步」尝试重新获取原单地址。';
}

export function isRawRemoteCommentOrTruncated(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.length > MAX_INLINE_BLOCKING_LEN) return true;
  if (/[\r\n]/.test(trimmed)) return true;
  if (/(\.\.\.|…)$/.test(trimmed)) return true;
  return RAW_COMMENT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function getBlockingNotice(
  detail: Pick<AiDelegation, 'status' | 'blocking_reason'>,
  hasRemoteLink: boolean,
): BlockingNotice | null {
  const trimmedReason = detail.blocking_reason?.trim() ?? '';
  if (detail.status !== 'needs_user' && !trimmedReason) {
    return null;
  }

  const canShowShortReason = Boolean(trimmedReason) && !isRawRemoteCommentOrTruncated(trimmedReason);

  if (canShowShortReason) {
    return {
      title: '需要您处理 / 任务已阻塞',
      detailLine: trimmedReason,
      summary: hasRemoteLink
        ? '请前往 Multica 原单查看完整上下文并回复确认，也可在下方直接发送补充意见。'
        : '当前缺少 Multica 原单链接，请先点击「刷新同步」或在 Multica 中核对后处理。',
    };
  }

  return {
    title: '需要您处理 / 任务已阻塞',
    detailLine: null,
    summary: hasRemoteLink
      ? '远端原单包含待确认事项或阻塞说明，请点击上方「去 Multica 查看详情」阅读完整正文并回复。'
      : '该任务处于阻塞状态，等待您确认或补充信息；当前缺少原单链接，请先「刷新同步」或在 Multica 中核对。',
  };
}

export function getDeliverableRefs(
  refs: readonly AiDelegationResultRef[] | null | undefined,
  remoteIssueUrl: string | null,
): SafeDeliverableRef[] {
  if (!refs || refs.length === 0) return [];
  const seen = new Set<string>();
  const result: SafeDeliverableRef[] = [];

  for (const item of refs) {
    if (item.type === 'comment') continue;
    const safeUrl = normalizeExternalUrl(item.url);
    if (!safeUrl) continue;
    if (item.type === 'issue' && remoteIssueUrl && safeUrl === remoteIssueUrl) {
      continue;
    }
    if (seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    result.push({
      ...item,
      safeUrl,
    });
  }

  return result;
}
