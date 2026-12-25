import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTodayLayoutStore } from '@/stores/todayLayout';
import {
  clampWidgetItem,
  computeTodayGridHeightPx,
  computeWidgetFrameCss,
  DEFAULT_TODAY_LAYOUT,
  getDefaultTodayLayout,
  isDefaultTodayLayout,
  LEGACY_TODAY_LAYOUT_STORAGE_KEY,
  migrateV1Layout,
  rectsCollide,
  sanitizeTodayLayout,
  serializeTodayLayout,
  TODAY_GRID_COLS,
  TODAY_GRID_MARGIN,
  TODAY_GRID_ROW_HEIGHT,
  TODAY_LAYOUT_STORAGE_KEY,
  TODAY_WIDGET_CONSTRAINTS,
  TODAY_WIDGET_IDS,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

function assertValidLayout(items: readonly TodayWidgetLayoutItem[]): void {
  expect(items).toHaveLength(TODAY_WIDGET_IDS.length);
  const seen = new Set<string>();
  for (const item of items) {
    expect(seen.has(item.i)).toBe(false);
    seen.add(item.i);
    const c = TODAY_WIDGET_CONSTRAINTS[item.i];
    expect(item.w).toBeGreaterThanOrEqual(c.minW);
    expect(item.w).toBeLessThanOrEqual(c.maxW);
    expect(item.h).toBeGreaterThanOrEqual(c.minH);
    expect(item.h).toBeLessThanOrEqual(c.maxH);
    expect(item.minW).toBe(c.minW);
    expect(item.minH).toBe(c.minH);
    expect(item.x).toBeGreaterThanOrEqual(0);
    expect(item.x + item.w).toBeLessThanOrEqual(TODAY_GRID_COLS);
    expect(item.y).toBeGreaterThanOrEqual(0);
  }
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      expect(rectsCollide(items[i]!, items[j]!)).toBe(false);
    }
  }
}

describe('todayLayout fine-grain 24-col model', () => {
  it('provides a valid non-overlapping 14:10 (7:5) default layout aligned at row 29', () => {
    const def = getDefaultTodayLayout();
    assertValidLayout(def);
    expect(isDefaultTodayLayout(def)).toBe(true);

    const byId = new Map(def.map((it) => [it.i, it]));
    expect(byId.get('tasks')).toMatchObject({ i: 'tasks', x: 0, y: 0, w: 14, h: 18 });
    expect(byId.get('links')).toMatchObject({ i: 'links', x: 0, y: 18, w: 14, h: 11 });
    expect(byId.get('focus')).toMatchObject({ i: 'focus', x: 14, y: 0, w: 10, h: 9 });
    expect(byId.get('timeline')).toMatchObject({ i: 'timeline', x: 14, y: 9, w: 10, h: 11 });
    expect(byId.get('notes')).toMatchObject({ i: 'notes', x: 14, y: 20, w: 10, h: 9 });
  });

  it('enforces per-module min/max width and height constraints', () => {
    const clampedTasks = clampWidgetItem({ i: 'tasks', x: -3, y: -5, w: 2, h: 2 });
    expect(clampedTasks).toMatchObject({
      i: 'tasks',
      x: 0,
      y: 0,
      w: TODAY_WIDGET_CONSTRAINTS.tasks.minW,
      h: TODAY_WIDGET_CONSTRAINTS.tasks.minH,
    });

    const clampedLinks = clampWidgetItem({ i: 'links', x: 22, y: 2, w: 8, h: 2 });
    expect(clampedLinks).toMatchObject({
      i: 'links',
      x: 16,
      y: 2,
      w: 8,
      h: TODAY_WIDGET_CONSTRAINTS.links.minH,
    });

    const clampedFocus = clampWidgetItem({ i: 'focus', x: 0, y: 0, w: 40, h: 99 });
    expect(clampedFocus).toMatchObject({
      i: 'focus',
      x: 0,
      y: 0,
      w: TODAY_GRID_COLS,
      h: TODAY_WIDGET_CONSTRAINTS.focus.maxH,
    });
  });

  it('migrates legacy v1 (12-col) persisted layouts cleanly into 24-col v2', () => {
    const v1 = {
      version: 1,
      items: [
        { id: 'focus', x: 0, y: 0, w: 6, h: 5 },
        { id: 'tasks', x: 6, y: 0, w: 6, h: 10 },
        { id: 'timeline', x: 0, y: 5, w: 6, h: 6 },
        { id: 'links', x: 6, y: 10, w: 6, h: 6 },
        { id: 'notes', x: 0, y: 11, w: 6, h: 5 },
      ],
    };

    const migrated = migrateV1Layout(v1);
    assertValidLayout(migrated);
    expect(migrated.find((it) => it.i === 'focus')).toMatchObject({ x: 0, y: 0, w: 12 });
    expect(migrated.find((it) => it.i === 'tasks')).toMatchObject({ x: 12, y: 0, w: 12 });
  });

  it('sanitizes corrupted, incomplete, duplicate, or overlapping persisted layouts', () => {
    expect(sanitizeTodayLayout(null)).toEqual(DEFAULT_TODAY_LAYOUT);
    expect(sanitizeTodayLayout({ version: 999, items: [] })).toEqual(DEFAULT_TODAY_LAYOUT);

    const dirty = {
      version: 2,
      items: [
        { i: 'tasks', x: 0, y: 0, w: 2, h: 1 },
        { i: 'tasks', x: 10, y: 10, w: 12, h: 12 },
        { i: 'unknown_widget', x: 0, y: 0, w: 10, h: 10 },
        { i: 'focus', x: 0, y: 0, w: 10, h: 9 },
      ],
    };

    const cleaned = sanitizeTodayLayout(dirty);
    assertValidLayout(cleaned);
    const tasks = cleaned.find((it) => it.i === 'tasks')!;
    expect(tasks.w).toBe(TODAY_WIDGET_CONSTRAINTS.tasks.minW);
    expect(tasks.h).toBe(TODAY_WIDGET_CONSTRAINTS.tasks.minH);
  });

  it('computes deterministic container height and initial CSS frame geometry matching grid-layout-plus', () => {
    const def = getDefaultTodayLayout();
    expect(computeTodayGridHeightPx(def)).toBe(
      29 * (TODAY_GRID_ROW_HEIGHT + TODAY_GRID_MARGIN) + TODAY_GRID_MARGIN,
    );

    const byId = new Map(def.map((it) => [it.i, it]));
    const tasksCss = computeWidgetFrameCss(byId.get('tasks')!);
    expect(tasksCss).toEqual({
      left: '14px',
      top: '14px',
      width: 'calc(((100% - 350px) / 24) * 14 + 182px)',
      height: '598px',
    });

    const focusCss = computeWidgetFrameCss(byId.get('focus')!);
    expect(focusCss).toEqual({
      left: 'calc(((100% - 350px) / 24) * 14 + 210px)',
      top: '14px',
      width: 'calc(((100% - 350px) / 24) * 10 + 126px)',
      height: '292px',
    });

    const timelineCss = computeWidgetFrameCss(byId.get('timeline')!);
    expect(timelineCss.top).toBe('320px');
    expect(timelineCss.height).toBe('360px');

    const notesCss = computeWidgetFrameCss(byId.get('notes')!);
    expect(notesCss.top).toBe('694px');
    expect(notesCss.height).toBe('292px');
  });
});

describe('useTodayLayoutStore persistence', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    setActivePinia(createPinia());

    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('syncs in-place GridLayout mutations to localStorage and restores in a fresh store', () => {
    const store1 = useTodayLayoutStore();
    expect(store1.isCustomized).toBe(false);

    const updated = store1.items.map((it) => {
      if (it.i === 'focus') return { ...it, x: 0, y: 0, w: 12, h: 10 };
      if (it.i === 'tasks') return { ...it, x: 12, y: 0, w: 12, h: 18 };
      if (it.i === 'timeline') return { ...it, x: 0, y: 10, w: 12, h: 11 };
      if (it.i === 'links') return { ...it, x: 12, y: 18, w: 12, h: 11 };
      if (it.i === 'notes') return { ...it, x: 0, y: 21, w: 12, h: 9 };
      return it;
    });
    store1.syncFromGridLayout(updated);

    expect(store1.isCustomized).toBe(true);
    expect(storage.has(TODAY_LAYOUT_STORAGE_KEY)).toBe(true);

    setActivePinia(createPinia());
    const store2 = useTodayLayoutStore();
    expect(store2.isCustomized).toBe(true);
    expect(store2.getItem('focus')).toMatchObject({ x: 0, y: 0, w: 12, h: 10 });
    assertValidLayout(store2.items);

    store2.resetLayout();
    expect(store2.isCustomized).toBe(false);
    expect(storage.get(TODAY_LAYOUT_STORAGE_KEY)).toBe(serializeTodayLayout(DEFAULT_TODAY_LAYOUT));
  });

  it('automatically migrates legacy v1 localStorage key into v2 on initial load', () => {
    storage.set(
      LEGACY_TODAY_LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        items: [
          { id: 'links', x: 0, y: 0, w: 7, h: 6 },
          { id: 'tasks', x: 0, y: 6, w: 7, h: 10 },
          { id: 'focus', x: 7, y: 0, w: 5, h: 5 },
          { id: 'timeline', x: 7, y: 5, w: 5, h: 6 },
          { id: 'notes', x: 7, y: 11, w: 5, h: 5 },
        ],
      }),
    );

    const store = useTodayLayoutStore();
    assertValidLayout(store.items);
    expect(store.getItem('links')?.y).toBe(0);
    expect(storage.has(TODAY_LAYOUT_STORAGE_KEY)).toBe(true);
  });
});
