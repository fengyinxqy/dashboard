import {
  Bookmark,
  BookMarked,
  BookOpen,
  Code2,
  Compass,
  Globe,
  MessageSquareText,
  PlayCircle,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-vue-next';
import type { Component } from 'vue';

export interface LinkIconOption {
  value: string;
  label: string;
  component: Component;
}

export const LINK_ICON_OPTIONS: readonly LinkIconOption[] = [
  { value: 'code', label: '代码 / 仓库', component: Code2 },
  { value: 'book-open', label: '文档 / 百科', component: BookOpen },
  { value: 'terminal', label: '技术社区 / 终端', component: Terminal },
  { value: 'search', label: '搜索 / 检索', component: Search },
  { value: 'sparkles', label: 'AI / 灵感', component: Sparkles },
  { value: 'message-square', label: '问答 / 讨论', component: MessageSquareText },
  { value: 'play-circle', label: '视频 / 影音', component: PlayCircle },
  { value: 'book-marked', label: '阅读 / 书架', component: BookMarked },
  { value: 'globe', label: '网页 / 站点', component: Globe },
  { value: 'compass', label: '导航 / 发现', component: Compass },
  { value: 'wrench', label: '效率工具', component: Wrench },
  { value: 'bookmark', label: '常用收藏', component: Bookmark },
] as const;

const ICON_COMPONENT_MAP = new Map<string, Component>(
  LINK_ICON_OPTIONS.map((option) => [option.value, option.component]),
);

export function getLinkIconComponent(icon?: string | null): Component | null {
  const key = icon?.trim().toLowerCase();
  if (!key) return null;
  return ICON_COMPONENT_MAP.get(key) ?? null;
}

/**
 * 若 icon 不是内置图标 key，且是简短文本/emoji（非 URL），允许直接作为徽章字符渲染；
 * 其余情况返回 null，由调用方回退到标题首字徽章。
 */
export function getCustomLinkIconText(icon?: string | null): string | null {
  const trimmed = icon?.trim();
  if (!trimmed) return null;
  if (ICON_COMPONENT_MAP.has(trimmed.toLowerCase())) return null;
  if (/^https?:\/\//i.test(trimmed)) return null;
  const chars = Array.from(trimmed);
  if (chars.length <= 2) return trimmed;
  return null;
}
