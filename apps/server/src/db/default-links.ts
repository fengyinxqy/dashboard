import type { Db } from './types';
import { nowIso } from '../dates';

export interface DefaultLinkSeed {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly icon: string;
  readonly description: string;
  readonly aliases?: readonly string[];
}

export interface DefaultLinkGroupSeed {
  readonly id: string;
  readonly name: string;
  readonly links: readonly DefaultLinkSeed[];
}

export const DEFAULT_QUICK_LINK_GROUPS: readonly DefaultLinkGroupSeed[] = [
  {
    id: 'a7e1c200-0001-4000-8000-000000000001',
    name: '开发效率',
    links: [
      {
        id: 'a7e1c200-0002-4000-8000-000000000001',
        title: 'GitHub',
        url: 'https://github.com',
        icon: 'code',
        description: '代码托管与开源协作',
      },
      {
        id: 'a7e1c200-0002-4000-8000-000000000002',
        title: 'MDN Web Docs',
        url: 'https://developer.mozilla.org/zh-CN/',
        icon: 'book-open',
        description: 'Web 技术与前端权威文档',
        aliases: ['https://developer.mozilla.org'],
      },
      {
        id: 'a7e1c200-0002-4000-8000-000000000003',
        title: '掘金',
        url: 'https://juejin.cn',
        icon: 'terminal',
        description: '开发者技术社区与专栏',
      },
    ],
  },
  {
    id: 'a7e1c200-0001-4000-8000-000000000002',
    name: '搜索与 AI',
    links: [
      {
        id: 'a7e1c200-0002-4000-8000-000000000004',
        title: '百度',
        url: 'https://www.baidu.com',
        icon: 'search',
        description: '中文网页与日常信息检索',
      },
      {
        id: 'a7e1c200-0002-4000-8000-000000000005',
        title: 'DeepSeek',
        url: 'https://chat.deepseek.com',
        icon: 'sparkles',
        description: 'AI 对话与代码问答助手',
      },
    ],
  },
  {
    id: 'a7e1c200-0001-4000-8000-000000000003',
    name: '资讯与影音',
    links: [
      {
        id: 'a7e1c200-0002-4000-8000-000000000006',
        title: '知乎',
        url: 'https://www.zhihu.com',
        icon: 'message-square',
        description: '高质量问答与深度讨论',
      },
      {
        id: 'a7e1c200-0002-4000-8000-000000000007',
        title: 'Bilibili',
        url: 'https://www.bilibili.com',
        icon: 'play-circle',
        description: '视频学习、教程与娱乐',
      },
      {
        id: 'a7e1c200-0002-4000-8000-000000000008',
        title: '微信读书',
        url: 'https://weread.qq.com',
        icon: 'book-marked',
        description: '在线电子书与笔记阅读',
      },
    ],
  },
] as const;

export const DEFAULT_QUICK_LINK_COUNT = DEFAULT_QUICK_LINK_GROUPS.reduce(
  (sum, group) => sum + group.links.length,
  0,
);

export function normalizeLinkUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${port}${pathname}${parsed.search}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

interface ExistingGroupRow {
  id: string;
  name: string;
  sort_order: number;
}

interface ExistingLinkRow {
  id: string;
  group_id: string | null;
  url: string;
  sort_order: number;
}

/**
 * 增量预置高频快捷导航：
 * - 新库直接预置完整分组与 8 个高频入口；
 * - 已有数据的老库升级时，按标准化 URL 去重，仅补齐缺失项，不修改、不覆盖用户既有分组与书签；
 * - 若用户已存在同名分组则复用该分组并顺延 sort_order；若某预置分组下所有入口均已存在则不创建空分组。
 */
export async function seedDefaultQuickLinks(db: Db): Promise<void> {
  const existingGroups = await db
    .prepare<ExistingGroupRow>(
      'SELECT id, name, sort_order FROM link_groups ORDER BY sort_order ASC, created_at ASC',
    )
    .all();
  const existingLinks = await db
    .prepare<ExistingLinkRow>('SELECT id, group_id, url, sort_order FROM links')
    .all();

  const groupById = new Map<string, ExistingGroupRow>();
  const groupByName = new Map<string, ExistingGroupRow>();
  let nextGroupSortOrder = 0;

  for (const group of existingGroups) {
    groupById.set(group.id, group);
    const key = group.name.trim();
    if (!groupByName.has(key)) {
      groupByName.set(key, group);
    }
    if (group.sort_order + 1 > nextGroupSortOrder) {
      nextGroupSortOrder = group.sort_order + 1;
    }
  }

  const existingLinkIds = new Set<string>();
  const existingLinkUrls = new Set<string>();
  const nextLinkSortByGroup = new Map<string, number>();

  for (const link of existingLinks) {
    existingLinkIds.add(link.id);
    existingLinkUrls.add(normalizeLinkUrl(link.url));
    if (link.group_id) {
      const currentNext = nextLinkSortByGroup.get(link.group_id) ?? 0;
      if (link.sort_order + 1 > currentNext) {
        nextLinkSortByGroup.set(link.group_id, link.sort_order + 1);
      }
    }
  }

  const insertGroup = db.prepare(
    `INSERT INTO link_groups (id, name, sort_order, created_at, updated_at)
     VALUES (@id, @name, @sort_order, @created_at, @updated_at)`,
  );
  const insertLink = db.prepare(
    `INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at)
     VALUES (@id, @group_id, @title, @url, @icon, @description, @sort_order, @created_at, @updated_at)`,
  );

  const now = nowIso();

  for (const presetGroup of DEFAULT_QUICK_LINK_GROUPS) {
    const pendingLinks = presetGroup.links.filter((item) => {
      if (existingLinkIds.has(item.id)) return false;
      const candidateUrls = [item.url, ...(item.aliases ?? [])];
      return !candidateUrls.some((url) => existingLinkUrls.has(normalizeLinkUrl(url)));
    });

    if (pendingLinks.length === 0) continue;

    const matchedGroup = groupById.get(presetGroup.id) ?? groupByName.get(presetGroup.name.trim());
    let targetGroupId: string;

    if (matchedGroup) {
      targetGroupId = matchedGroup.id;
    } else {
      targetGroupId = presetGroup.id;
      await insertGroup.run({
        id: targetGroupId,
        name: presetGroup.name,
        sort_order: nextGroupSortOrder,
        created_at: now,
        updated_at: now,
      });
      const created: ExistingGroupRow = {
        id: targetGroupId,
        name: presetGroup.name,
        sort_order: nextGroupSortOrder,
      };
      groupById.set(targetGroupId, created);
      groupByName.set(presetGroup.name.trim(), created);
      nextGroupSortOrder += 1;
    }

    let nextSortOrder = nextLinkSortByGroup.get(targetGroupId) ?? 0;

    for (const item of pendingLinks) {
      await insertLink.run({
        id: item.id,
        group_id: targetGroupId,
        title: item.title,
        url: item.url,
        icon: item.icon,
        description: item.description,
        sort_order: nextSortOrder,
        created_at: now,
        updated_at: now,
      });
      existingLinkIds.add(item.id);
      existingLinkUrls.add(normalizeLinkUrl(item.url));
      nextSortOrder += 1;
    }

    nextLinkSortByGroup.set(targetGroupId, nextSortOrder);
  }
}
