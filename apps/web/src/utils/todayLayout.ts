import type { LayoutItem } from 'grid-layout-plus';

export type TodayWidgetId = 'tasks' | 'links' | 'focus' | 'timeline' | 'notes';

export interface TodayWidgetConstraints {
  id: TodayWidgetId;
  title: string;
  /** 24 列网格中的最小宽度权重（列数） */
  minW: number;
  /** 24 列网格中的最大宽度权重（列数） */
  maxW: number;
  /** 最小高度（行高单元数） */
  minH: number;
  /** 最大高度（行高单元数） */
  maxH: number;
  /** 对应的最小高度像素值（px） */
  minHeightPx: number;
}

export interface TodayWidgetLayoutItem extends LayoutItem {
  i: TodayWidgetId;
  x: number;
  y: number;
  w: number;
  h: number;
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
}

export interface TodayLayoutSnapshotV2 {
  version: 2;
  cols: number;
  rowHeight: number;
  items: Array<{
    i: TodayWidgetId;
    x: number;
    y: number;
    w: number;
    h: number;
  }>;
}

/** 细粒度 24 列网格 + 20px 行高 + 14px 间距（垂直步进 34px，水平步进 1/24 ≈ 4.2%） */
export const TODAY_GRID_COLS = 24;
export const TODAY_GRID_ROW_HEIGHT = 20;
export const TODAY_GRID_MARGIN = 14;
export const TODAY_LAYOUT_VERSION = 2 as const;
export const TODAY_LAYOUT_STORAGE_KEY = 'daily-cockpit-today-layout-v2';
export const LEGACY_TODAY_LAYOUT_STORAGE_KEY = 'daily-cockpit-today-layout-v1';

export function rowsToPx(rows: number): number {
  const safeRows = Math.max(1, Math.round(rows));
  return safeRows * TODAY_GRID_ROW_HEIGHT + (safeRows - 1) * TODAY_GRID_MARGIN;
}

export interface TodayWidgetFrameCss {
  left: string;
  top: string;
  width: string;
  height: string;
}

/**
 * 计算 24 列工作台网格的确定性容器高度（与 grid-layout-plus containerHeight 保持一致），
 * 用于骨架态与首帧渲染时即锁定容器高度与滚动条占位，避免首帧高度塌陷引发宽度二次重算。
 */
export function computeTodayGridHeightPx(
  items: readonly Pick<TodayWidgetLayoutItem, 'y' | 'h'>[],
): number {
  const maxBottom = items.reduce(
    (acc, item) => Math.max(acc, Math.max(0, Math.round(item.y)) + Math.max(1, Math.round(item.h))),
    0,
  );
  return maxBottom * (TODAY_GRID_ROW_HEIGHT + TODAY_GRID_MARGIN) + TODAY_GRID_MARGIN;
}

/**
 * 按 24 列布局坐标生成与 grid-layout-plus 像素对齐的纯 CSS 几何位置，
 * 用于慢速加载骨架占位与 GridLayout 初始化完成前的首帧零抖动定位。
 */
export function computeWidgetFrameCss(
  item: Pick<TodayWidgetLayoutItem, 'x' | 'y' | 'w' | 'h'>,
): TodayWidgetFrameCss {
  const safeX = Math.max(0, Math.round(item.x));
  const safeY = Math.max(0, Math.round(item.y));
  const safeW = Math.max(1, Math.min(TODAY_GRID_COLS, Math.round(item.w)));
  const safeH = Math.max(1, Math.round(item.h));
  const totalHorizontalMargins = TODAY_GRID_MARGIN * (TODAY_GRID_COLS + 1);
  const colWidthExpr = `((100% - ${totalHorizontalMargins}px) / ${TODAY_GRID_COLS})`;
  const leftOffsetPx = (safeX + 1) * TODAY_GRID_MARGIN;
  const widthGapPx = Math.max(0, safeW - 1) * TODAY_GRID_MARGIN;
  const topPx = safeY * TODAY_GRID_ROW_HEIGHT + (safeY + 1) * TODAY_GRID_MARGIN;
  const heightPx = rowsToPx(safeH);

  return {
    left: safeX === 0 ? `${leftOffsetPx}px` : `calc(${colWidthExpr} * ${safeX} + ${leftOffsetPx}px)`,
    top: `${topPx}px`,
    width: `calc(${colWidthExpr} * ${safeW} + ${widthGapPx}px)`,
    height: `${heightPx}px`,
  };
}

export const TODAY_WIDGET_IDS: readonly TodayWidgetId[] = [
  'tasks',
  'focus',
  'timeline',
  'links',
  'notes',
] as const;

export const TODAY_WIDGET_CONSTRAINTS: Record<TodayWidgetId, TodayWidgetConstraints> = {
  tasks: {
    id: 'tasks',
    title: '今日任务与习惯',
    minW: 7,
    maxW: TODAY_GRID_COLS,
    minH: 8,
    maxH: 36,
    minHeightPx: rowsToPx(8),
  },
  links: {
    id: 'links',
    title: '高频快捷导航',
    minW: 6,
    maxW: TODAY_GRID_COLS,
    minH: 6,
    maxH: 28,
    minHeightPx: rowsToPx(6),
  },
  focus: {
    id: 'focus',
    title: '专注番茄钟',
    minW: 6,
    maxW: TODAY_GRID_COLS,
    minH: 9,
    maxH: 20,
    minHeightPx: rowsToPx(9),
  },
  timeline: {
    id: 'timeline',
    title: '今日日程时间线',
    minW: 6,
    maxW: TODAY_GRID_COLS,
    minH: 8,
    maxH: 32,
    minHeightPx: rowsToPx(8),
  },
  notes: {
    id: 'notes',
    title: '闪念收集箱',
    minW: 6,
    maxW: TODAY_GRID_COLS,
    minH: 8,
    maxH: 28,
    minHeightPx: rowsToPx(8),
  },
};

function makeWidgetItem(
  id: TodayWidgetId,
  x: number,
  y: number,
  w: number,
  h: number,
): TodayWidgetLayoutItem {
  const c = TODAY_WIDGET_CONSTRAINTS[id];
  return {
    i: id,
    x,
    y,
    w,
    h,
    minW: c.minW,
    maxW: c.maxW,
    minH: c.minH,
    maxH: c.maxH,
  };
}

/**
 * 默认布局保持原有 7:5（即 14:10 / 24 列）视觉比例，
 * 左右两列总高度均对齐至第 29 行（972px）。
 */
export const DEFAULT_TODAY_LAYOUT: readonly TodayWidgetLayoutItem[] = [
  makeWidgetItem('tasks', 0, 0, 14, 18),
  makeWidgetItem('focus', 14, 0, 10, 9),
  makeWidgetItem('timeline', 14, 9, 10, 11),
  makeWidgetItem('links', 0, 18, 14, 11),
  makeWidgetItem('notes', 14, 20, 10, 9),
] as const;

export function cloneLayout(items: readonly TodayWidgetLayoutItem[]): TodayWidgetLayoutItem[] {
  return items.map((item) => ({ ...item }));
}

export function getDefaultTodayLayout(): TodayWidgetLayoutItem[] {
  return cloneLayout(DEFAULT_TODAY_LAYOUT);
}

function clampInt(value: number, min: number, max: number): number {
  const rounded = Number.isFinite(value) ? Math.round(value) : min;
  return Math.max(min, Math.min(max, rounded));
}

export function isTodayWidgetId(value: unknown): value is TodayWidgetId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(TODAY_WIDGET_CONSTRAINTS, value)
  );
}

export function clampWidgetItem(
  item: Pick<TodayWidgetLayoutItem, 'i' | 'x' | 'y' | 'w' | 'h'>,
): TodayWidgetLayoutItem {
  const c = TODAY_WIDGET_CONSTRAINTS[item.i];
  const w = clampInt(item.w, c.minW, Math.min(TODAY_GRID_COLS, c.maxW));
  const h = clampInt(item.h, c.minH, c.maxH);
  const x = clampInt(item.x, 0, TODAY_GRID_COLS - w);
  const y = Math.max(0, Number.isFinite(item.y) ? Math.round(item.y) : 0);
  return makeWidgetItem(item.i, x, y, w, h);
}

export function rectsCollide(
  a: Pick<TodayWidgetLayoutItem, 'i' | 'x' | 'y' | 'w' | 'h'>,
  b: Pick<TodayWidgetLayoutItem, 'i' | 'x' | 'y' | 'w' | 'h'>,
): boolean {
  if (a.i === b.i) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function sortLayoutReadingOrder(
  items: readonly TodayWidgetLayoutItem[],
): TodayWidgetLayoutItem[] {
  return cloneLayout(items).sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return TODAY_WIDGET_IDS.indexOf(a.i) - TODAY_WIDGET_IDS.indexOf(b.i);
  });
}

export function computeWidgetWeightPercent(w: number): number {
  return Math.round((w / TODAY_GRID_COLS) * 100);
}

export function compactLayout(items: readonly TodayWidgetLayoutItem[]): TodayWidgetLayoutItem[] {
  const sorted = sortLayoutReadingOrder(items).map(clampWidgetItem);
  const placed: TodayWidgetLayoutItem[] = [];

  for (const current of sorted) {
    const item = { ...current };
    while (item.y > 0) {
      const candidate = { ...item, y: item.y - 1 };
      if (placed.some((other) => rectsCollide(candidate, other))) {
        break;
      }
      item.y -= 1;
    }

    while (placed.some((other) => rectsCollide(item, other))) {
      item.y += 1;
    }

    placed.push(item);
  }

  return sortLayoutReadingOrder(placed);
}

/**
 * 将 v1（12 列 × 64px 步进）持久化布局平滑迁移到 v2（24 列 × 34px 步进）。
 */
export function migrateV1Layout(raw: unknown): TodayWidgetLayoutItem[] {
  if (!raw || typeof raw !== 'object') {
    return getDefaultTodayLayout();
  }
  const record = raw as { version?: unknown; items?: unknown };
  if (record.version !== 1 || !Array.isArray(record.items)) {
    return getDefaultTodayLayout();
  }

  const ROW_SCALE = 64 / (TODAY_GRID_ROW_HEIGHT + TODAY_GRID_MARGIN);
  const migrated: TodayWidgetLayoutItem[] = [];
  const seen = new Set<TodayWidgetId>();

  for (const entry of record.items) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Record<string, unknown>;
    const rawId = candidate.id ?? candidate.i;
    if (!isTodayWidgetId(rawId) || seen.has(rawId)) continue;
    const x = Number(candidate.x);
    const y = Number(candidate.y);
    const w = Number(candidate.w);
    const h = Number(candidate.h);
    if (![x, y, w, h].every((n) => Number.isFinite(n))) continue;

    seen.add(rawId);
    migrated.push(
      clampWidgetItem({
        i: rawId,
        x: Math.round(x * 2),
        y: Math.round(y * ROW_SCALE),
        w: Math.round(w * 2),
        h: Math.round(h * ROW_SCALE),
      }),
    );
  }

  if (migrated.length === 0) {
    return getDefaultTodayLayout();
  }

  let bottomY = migrated.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  for (const def of DEFAULT_TODAY_LAYOUT) {
    if (!seen.has(def.i)) {
      migrated.push(clampWidgetItem({ ...def, y: bottomY }));
      bottomY += def.h;
    }
  }

  return compactLayout(migrated);
}

/**
 * 校验并清洗持久化布局数据（支持 v2 规范及 v1 自动迁移）。
 */
export function sanitizeTodayLayout(raw: unknown): TodayWidgetLayoutItem[] {
  if (!raw || typeof raw !== 'object') {
    return getDefaultTodayLayout();
  }

  const record = raw as { version?: unknown; items?: unknown };
  if (record.version === 1) {
    return migrateV1Layout(raw);
  }

  const rawItems = Array.isArray(record.items)
    ? record.items
    : Array.isArray(raw)
      ? raw
      : null;

  if (!rawItems) {
    return getDefaultTodayLayout();
  }

  if (record.version !== undefined && record.version !== TODAY_LAYOUT_VERSION) {
    return getDefaultTodayLayout();
  }

  const parsedMap = new Map<TodayWidgetId, TodayWidgetLayoutItem>();

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as Record<string, unknown>;
    const rawId = candidate.i ?? candidate.id;
    if (!isTodayWidgetId(rawId) || parsedMap.has(rawId)) continue;

    const x = typeof candidate.x === 'number' ? candidate.x : Number(candidate.x);
    const y = typeof candidate.y === 'number' ? candidate.y : Number(candidate.y);
    const w = typeof candidate.w === 'number' ? candidate.w : Number(candidate.w);
    const h = typeof candidate.h === 'number' ? candidate.h : Number(candidate.h);
    if (![x, y, w, h].every((n) => Number.isFinite(n))) continue;

    parsedMap.set(rawId, clampWidgetItem({ i: rawId, x, y, w, h }));
  }

  if (parsedMap.size === 0) {
    return getDefaultTodayLayout();
  }

  const baseItems = [...parsedMap.values()];
  let bottomY = baseItems.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  for (const def of DEFAULT_TODAY_LAYOUT) {
    if (!parsedMap.has(def.i)) {
      baseItems.push(clampWidgetItem({ ...def, y: bottomY }));
      bottomY += def.h;
    }
  }

  return compactLayout(baseItems);
}

export function serializeTodayLayout(items: readonly TodayWidgetLayoutItem[]): string {
  const snapshot: TodayLayoutSnapshotV2 = {
    version: TODAY_LAYOUT_VERSION,
    cols: TODAY_GRID_COLS,
    rowHeight: TODAY_GRID_ROW_HEIGHT,
    items: sortLayoutReadingOrder(items).map((item) => {
      const clamped = clampWidgetItem(item);
      return {
        i: clamped.i,
        x: clamped.x,
        y: clamped.y,
        w: clamped.w,
        h: clamped.h,
      };
    }),
  };
  return JSON.stringify(snapshot);
}

export function isDefaultTodayLayout(items: readonly TodayWidgetLayoutItem[]): boolean {
  const currentMap = new Map(items.map((it) => [it.i, it]));
  if (currentMap.size !== DEFAULT_TODAY_LAYOUT.length) return false;
  return DEFAULT_TODAY_LAYOUT.every((def) => {
    const cur = currentMap.get(def.i);
    return (
      cur !== undefined &&
      cur.x === def.x &&
      cur.y === def.y &&
      cur.w === def.w &&
      cur.h === def.h
    );
  });
}
