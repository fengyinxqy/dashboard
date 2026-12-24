export type TodayWidgetId = 'tasks' | 'links' | 'focus' | 'timeline' | 'notes';

export type ResizeDirection = 'e' | 'w' | 's' | 'se' | 'sw';

export interface TodayWidgetConstraints {
  id: TodayWidgetId;
  title: string;
  /** 12 列网格中的最小宽度权重（列数） */
  minW: number;
  /** 12 列网格中的最大宽度权重（列数） */
  maxW: number;
  /** 最小高度（行高单元数） */
  minH: number;
  /** 最大高度（行高单元数） */
  maxH: number;
  /** CSS 最小宽度参考值（px） */
  minWidthPx: number;
  /** 对应的最小高度像素值（px） */
  minHeightPx: number;
}

export interface TodayWidgetLayoutItem {
  id: TodayWidgetId;
  /** 起始列（0 ~ TODAY_GRID_COLS - w） */
  x: number;
  /** 起始行（>= 0） */
  y: number;
  /** 宽度权重（占 12 列的列数） */
  w: number;
  /** 高度权重（行单元数） */
  h: number;
}

export interface TodayLayoutSnapshot {
  version: 1;
  items: TodayWidgetLayoutItem[];
}

export interface ResizeLimitState {
  hitMinW: boolean;
  hitMaxW: boolean;
  hitMinH: boolean;
  hitMaxH: boolean;
}

export interface ResizeResult {
  items: TodayWidgetLayoutItem[];
  limits: ResizeLimitState;
}

export const TODAY_GRID_COLS = 12;
export const TODAY_GRID_ROW_HEIGHT = 48;
export const TODAY_GRID_GAP = 16;
export const TODAY_LAYOUT_VERSION = 1 as const;
export const TODAY_LAYOUT_STORAGE_KEY = 'daily-cockpit-today-layout-v1';

export function rowsToPx(rows: number): number {
  const safeRows = Math.max(1, Math.round(rows));
  return safeRows * TODAY_GRID_ROW_HEIGHT + (safeRows - 1) * TODAY_GRID_GAP;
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
    minW: 4,
    maxW: 12,
    minH: 5,
    maxH: 18,
    minWidthPx: 320,
    minHeightPx: rowsToPx(5),
  },
  links: {
    id: 'links',
    title: '高频快捷导航',
    minW: 4,
    maxW: 12,
    minH: 4,
    maxH: 14,
    minWidthPx: 300,
    minHeightPx: rowsToPx(4),
  },
  focus: {
    id: 'focus',
    title: '专注番茄钟',
    minW: 4,
    maxW: 12,
    minH: 5,
    maxH: 10,
    minWidthPx: 280,
    minHeightPx: rowsToPx(5),
  },
  timeline: {
    id: 'timeline',
    title: '今日日程时间线',
    minW: 4,
    maxW: 12,
    minH: 5,
    maxH: 16,
    minWidthPx: 280,
    minHeightPx: rowsToPx(5),
  },
  notes: {
    id: 'notes',
    title: '闪念收集箱',
    minW: 4,
    maxW: 12,
    minH: 5,
    maxH: 14,
    minWidthPx: 300,
    minHeightPx: rowsToPx(5),
  },
};

/**
 * 默认布局保持原有 12 列 Bento Grid（左 7/12、右 5/12）视觉结构，
 * 左右两列总高度均对齐至第 16 行（1008px）。
 */
export const DEFAULT_TODAY_LAYOUT: readonly TodayWidgetLayoutItem[] = [
  { id: 'tasks', x: 0, y: 0, w: 7, h: 10 },
  { id: 'focus', x: 7, y: 0, w: 5, h: 5 },
  { id: 'timeline', x: 7, y: 5, w: 5, h: 6 },
  { id: 'links', x: 0, y: 10, w: 7, h: 6 },
  { id: 'notes', x: 7, y: 11, w: 5, h: 5 },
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
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TODAY_WIDGET_CONSTRAINTS, value);
}

export function clampWidgetItem(item: TodayWidgetLayoutItem): TodayWidgetLayoutItem {
  const c = TODAY_WIDGET_CONSTRAINTS[item.id];
  const w = clampInt(item.w, c.minW, Math.min(TODAY_GRID_COLS, c.maxW));
  const h = clampInt(item.h, c.minH, c.maxH);
  const x = clampInt(item.x, 0, TODAY_GRID_COLS - w);
  const y = Math.max(0, Number.isFinite(item.y) ? Math.round(item.y) : 0);
  return { id: item.id, x, y, w, h };
}

export function rectsCollide(a: TodayWidgetLayoutItem, b: TodayWidgetLayoutItem): boolean {
  if (a.id === b.id) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function sortLayoutReadingOrder(
  items: readonly TodayWidgetLayoutItem[],
): TodayWidgetLayoutItem[] {
  return cloneLayout(items).sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return TODAY_WIDGET_IDS.indexOf(a.id) - TODAY_WIDGET_IDS.indexOf(b.id);
  });
}

export function getGridRowCount(items: readonly TodayWidgetLayoutItem[]): number {
  let maxRow = 1;
  for (const item of items) {
    maxRow = Math.max(maxRow, item.y + item.h);
  }
  return maxRow;
}

export function computeWidgetWeightPercent(w: number): number {
  return Math.round((w / TODAY_GRID_COLS) * 100);
}

/**
 * 垂直紧凑排列：在保持列位置和相对上下顺序的前提下，消除多余空行，且保证无重叠。
 */
export function compactLayout(
  items: readonly TodayWidgetLayoutItem[],
  pinnedId?: TodayWidgetId,
): TodayWidgetLayoutItem[] {
  const sorted = sortLayoutReadingOrder(items).map(clampWidgetItem);
  const placed: TodayWidgetLayoutItem[] = [];

  for (const current of sorted) {
    const item = { ...current };
    if (item.id !== pinnedId) {
      while (item.y > 0) {
        const candidate = { ...item, y: item.y - 1 };
        if (placed.some((other) => rectsCollide(candidate, other))) {
          break;
        }
        item.y -= 1;
      }
    }

    while (placed.some((other) => rectsCollide(item, other))) {
      item.y += 1;
    }

    placed.push(item);
  }

  return sortLayoutReadingOrder(placed);
}

/**
 * 冲突消解：固定 primaryId 的目标位置，将与其重叠的模块按顺序向下推开，再做整体垂直紧凑。
 */
function resolveCollisionsFromAnchor(
  items: readonly TodayWidgetLayoutItem[],
  anchor: TodayWidgetLayoutItem,
): TodayWidgetLayoutItem[] {
  const clampedAnchor = clampWidgetItem(anchor);
  const byId = new Map<TodayWidgetId, TodayWidgetLayoutItem>();
  for (const item of items) {
    byId.set(item.id, item.id === clampedAnchor.id ? { ...clampedAnchor } : clampWidgetItem(item));
  }

  // BFS 级联下推：确保锚点及其推动的所有模块均无重叠
  const queue: TodayWidgetId[] = [clampedAnchor.id];
  let guard = 0;
  while (queue.length > 0 && guard < 128) {
    guard += 1;
    const moverId = queue.shift()!;
    const mover = byId.get(moverId)!;
    const others = sortLayoutReadingOrder([...byId.values()]).filter((it) => it.id !== moverId);

    for (const candidate of others) {
      const target = byId.get(candidate.id)!;
      if (target.id === clampedAnchor.id) continue;
      if (rectsCollide(mover, target)) {
        const nextY = mover.y + mover.h;
        if (target.y < nextY) {
          target.y = nextY;
          queue.push(target.id);
        }
      }
    }
  }

  // 紧凑化：先固定锚点尽量紧凑其他项，再整体紧凑消除上方空洞
  const compactedWithAnchor = compactLayout([...byId.values()], clampedAnchor.id);
  return compactLayout(compactedWithAnchor);
}

/**
 * 将指定模块移动到目标 (targetX, targetY)，支持跨列、向上插入及向下越过较矮模块交换位置。
 */
export function moveWidgetInLayout(
  items: readonly TodayWidgetLayoutItem[],
  id: TodayWidgetId,
  targetX: number,
  targetY: number,
): TodayWidgetLayoutItem[] {
  const working = cloneLayout(items);
  const existing = working.find((it) => it.id === id);
  if (!existing) return working;

  const anchor = clampWidgetItem({
    ...existing,
    x: targetX,
    y: targetY,
  });

  const movingDown = anchor.y > existing.y;

  if (movingDown) {
    // 向下拖动较高模块越过下方较矮模块时，允许被越过的模块先顺滑上移，避免“推下去又弹回”
    const crossed = working
      .filter((other) => {
        if (other.id === id) return false;
        const horizontalOverlap = anchor.x < other.x + other.w && anchor.x + anchor.w > other.x;
        if (!horizontalOverlap) return false;
        const wasBelow = other.y >= existing.y + existing.h;
        const midpoint = other.y + other.h / 2;
        return wasBelow && anchor.y + anchor.h > midpoint;
      })
      .sort((a, b) => a.y - b.y);

    if (crossed.length > 0) {
      let nextTopY = existing.y;
      for (const item of crossed) {
        item.y = nextTopY;
        nextTopY += item.h;
      }
      anchor.y = Math.max(anchor.y, nextTopY);
    }
  }

  return resolveCollisionsFromAnchor(working, anchor);
}

/**
 * 调整模块大小（宽度权重 w 与高度 h）。
 * 水平扩宽时若紧邻的同排模块在压缩后仍满足自身 minW，则优先平滑共享列宽权重（例如 7:5 -> 8:4）；
 * 若邻接模块已触及 minW，则保持邻居最小宽度并触发标准垂直下推。
 */
export function resizeWidgetInLayout(
  items: readonly TodayWidgetLayoutItem[],
  id: TodayWidgetId,
  proposed: { x?: number; y?: number; w: number; h: number },
  direction: ResizeDirection = 'se',
): ResizeResult {
  const working = cloneLayout(items);
  const existing = working.find((it) => it.id === id);
  if (!existing) {
    return {
      items: working,
      limits: { hitMinW: false, hitMaxW: false, hitMinH: false, hitMaxH: false },
    };
  }

  const c = TODAY_WIDGET_CONSTRAINTS[id];
  const rawX = proposed.x ?? existing.x;
  const rawY = proposed.y ?? existing.y;
  const maxAllowedW = Math.min(TODAY_GRID_COLS, c.maxW);

  const affectsWidth = direction !== 's';
  const affectsHeight = direction === 's' || direction === 'se' || direction === 'sw';

  let nextW = Math.round(proposed.w);
  let nextH = Math.round(proposed.h);
  let nextX = Math.round(rawX);
  const nextY = Math.max(0, Math.round(rawY));

  const hitMinW =
    affectsWidth && (proposed.w < c.minW || (proposed.w <= c.minW && proposed.w < existing.w));
  const hitMaxW =
    affectsWidth &&
    (proposed.w > maxAllowedW || (proposed.w >= maxAllowedW && proposed.w > existing.w));
  const hitMinH =
    affectsHeight && (proposed.h < c.minH || (proposed.h <= c.minH && proposed.h < existing.h));
  const hitMaxH =
    affectsHeight && (proposed.h > c.maxH || (proposed.h >= c.maxH && proposed.h > existing.h));

  nextW = clampInt(nextW, c.minW, maxAllowedW);
  nextH = clampInt(nextH, c.minH, c.maxH);

  // 向左调整宽度（w / sw）时保持右边缘固定，确保达 minW 时右边缘不漂移
  if (direction === 'w' || direction === 'sw') {
    const fixedRight = existing.x + existing.w;
    nextX = fixedRight - nextW;
    if (nextX < 0) {
      nextX = 0;
      nextW = clampInt(fixedRight, c.minW, maxAllowedW);
    }
  } else {
    nextX = clampInt(nextX, 0, TODAY_GRID_COLS - nextW);
  }

  const anchor = clampWidgetItem({ id, x: nextX, y: nextY, w: nextW, h: nextH });

  const oldLeft = existing.x;
  const oldRight = existing.x + existing.w;
  const newLeft = anchor.x;
  const newRight = anchor.x + anchor.w;

  // 水平向右扩宽：尝试平滑压缩紧邻右侧的模块权重
  if ((direction === 'e' || direction === 'se') && newRight > oldRight) {
    const rightNeighbors = working.filter((other) => {
      if (other.id === id) return false;
      const verticalOverlap = anchor.y < other.y + other.h && anchor.y + anchor.h > other.y;
      return verticalOverlap && other.x >= oldRight && other.x < newRight;
    });

    if (rightNeighbors.length > 0) {
      const canShrinkAll = rightNeighbors.every((other) => {
        const otherRight = other.x + other.w;
        const shrunkW = otherRight - newRight;
        return shrunkW >= TODAY_WIDGET_CONSTRAINTS[other.id].minW;
      });

      if (canShrinkAll) {
        for (const other of rightNeighbors) {
          const otherRight = other.x + other.w;
          other.x = newRight;
          other.w = otherRight - newRight;
        }
      }
    }
  }

  // 水平向左扩宽：尝试平滑压缩紧邻左侧的模块权重
  if ((direction === 'w' || direction === 'sw') && newLeft < oldLeft) {
    const leftNeighbors = working.filter((other) => {
      if (other.id === id) return false;
      const verticalOverlap = anchor.y < other.y + other.h && anchor.y + anchor.h > other.y;
      const otherRight = other.x + other.w;
      return verticalOverlap && otherRight <= oldLeft && otherRight > newLeft;
    });

    if (leftNeighbors.length > 0) {
      const canShrinkAll = leftNeighbors.every((other) => {
        const shrunkW = newLeft - other.x;
        return shrunkW >= TODAY_WIDGET_CONSTRAINTS[other.id].minW;
      });

      if (canShrinkAll) {
        for (const other of leftNeighbors) {
          other.w = newLeft - other.x;
        }
      }
    }
  }

  return {
    items: resolveCollisionsFromAnchor(working, anchor),
    limits: {
      hitMinW,
      hitMaxW,
      hitMinH,
      hitMaxH,
    },
  };
}

/**
 * 键盘微调位置（方向键每次移动 1 列或与相邻模块交换位置）。
 */
export function nudgeWidgetInLayout(
  items: readonly TodayWidgetLayoutItem[],
  id: TodayWidgetId,
  dx: number,
  dy: number,
): TodayWidgetLayoutItem[] {
  const current = items.find((it) => it.id === id);
  if (!current) return cloneLayout(items);

  if (dx !== 0) {
    const nextX = clampInt(current.x + dx, 0, TODAY_GRID_COLS - current.w);
    if (nextX === current.x) return cloneLayout(items);
    return moveWidgetInLayout(items, id, nextX, current.y);
  }

  if (dy !== 0) {
    const sameBand = sortLayoutReadingOrder(items).filter((other) => {
      if (other.id === id) return false;
      return current.x < other.x + other.w && current.x + current.w > other.x;
    });

    if (dy < 0) {
      const above = [...sameBand].reverse().find((other) => other.y < current.y);
      if (above) {
        return moveWidgetInLayout(items, id, current.x, above.y);
      }
      if (current.y > 0) {
        return moveWidgetInLayout(items, id, current.x, Math.max(0, current.y - 1));
      }
      return cloneLayout(items);
    }

    const below = sameBand.find((other) => other.y >= current.y + current.h);
    if (below) {
      return moveWidgetInLayout(items, id, current.x, below.y + Math.ceil(below.h / 2));
    }
    return cloneLayout(items);
  }

  return cloneLayout(items);
}

/**
 * 校验并清洗持久化布局数据：补齐缺失模块、去除未知/重复模块、强制裁剪最小/最大宽高并消解重叠。
 */
export function sanitizeTodayLayout(raw: unknown): TodayWidgetLayoutItem[] {
  if (!raw || typeof raw !== 'object') {
    return getDefaultTodayLayout();
  }

  const record = raw as { version?: unknown; items?: unknown };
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
    if (!isTodayWidgetId(candidate.id) || parsedMap.has(candidate.id)) continue;

    const x = typeof candidate.x === 'number' ? candidate.x : Number(candidate.x);
    const y = typeof candidate.y === 'number' ? candidate.y : Number(candidate.y);
    const w = typeof candidate.w === 'number' ? candidate.w : Number(candidate.w);
    const h = typeof candidate.h === 'number' ? candidate.h : Number(candidate.h);
    if (![x, y, w, h].every((n) => Number.isFinite(n))) continue;

    parsedMap.set(candidate.id, clampWidgetItem({ id: candidate.id, x, y, w, h }));
  }

  if (parsedMap.size === 0) {
    return getDefaultTodayLayout();
  }

  // 补齐缺失模块，追加到底部避免打乱已有排布
  const baseItems = [...parsedMap.values()];
  let bottomY = baseItems.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  for (const def of DEFAULT_TODAY_LAYOUT) {
    if (!parsedMap.has(def.id)) {
      baseItems.push(clampWidgetItem({ ...def, y: bottomY }));
      bottomY += def.h;
    }
  }

  return compactLayout(baseItems);
}

export function serializeTodayLayout(items: readonly TodayWidgetLayoutItem[]): string {
  const snapshot: TodayLayoutSnapshot = {
    version: TODAY_LAYOUT_VERSION,
    items: sortLayoutReadingOrder(items).map(clampWidgetItem),
  };
  return JSON.stringify(snapshot);
}

export function isDefaultTodayLayout(items: readonly TodayWidgetLayoutItem[]): boolean {
  const currentMap = new Map(items.map((it) => [it.id, it]));
  if (currentMap.size !== DEFAULT_TODAY_LAYOUT.length) return false;
  return DEFAULT_TODAY_LAYOUT.every((def) => {
    const cur = currentMap.get(def.id);
    return cur !== undefined && cur.x === def.x && cur.y === def.y && cur.w === def.w && cur.h === def.h;
  });
}
