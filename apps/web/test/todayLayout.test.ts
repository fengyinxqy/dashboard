import { createPinia, setActivePinia } from 'pinia';
import { effectScope, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTodayGridInteraction } from '@/composables/useTodayGridInteraction';
import { useTodayLayoutStore } from '@/stores/todayLayout';
import {
  clampWidgetItem,
  DEFAULT_TODAY_LAYOUT,
  getDefaultTodayLayout,
  isDefaultTodayLayout,
  moveWidgetInLayout,
  nudgeWidgetInLayout,
  rectsCollide,
  resizeWidgetInLayout,
  sanitizeTodayLayout,
  serializeTodayLayout,
  TODAY_GRID_COLS,
  TODAY_LAYOUT_STORAGE_KEY,
  TODAY_WIDGET_CONSTRAINTS,
  TODAY_WIDGET_IDS,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

function assertValidLayout(items: readonly TodayWidgetLayoutItem[]): void {
  expect(items).toHaveLength(TODAY_WIDGET_IDS.length);
  const seen = new Set<string>();
  for (const item of items) {
    expect(seen.has(item.id)).toBe(false);
    seen.add(item.id);
    const c = TODAY_WIDGET_CONSTRAINTS[item.id];
    expect(item.w).toBeGreaterThanOrEqual(c.minW);
    expect(item.w).toBeLessThanOrEqual(c.maxW);
    expect(item.h).toBeGreaterThanOrEqual(c.minH);
    expect(item.h).toBeLessThanOrEqual(c.maxH);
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

describe('todayLayout engine', () => {
  it('provides a valid non-overlapping 7/5 default layout aligned at row 16', () => {
    const def = getDefaultTodayLayout();
    assertValidLayout(def);
    expect(isDefaultTodayLayout(def)).toBe(true);

    const byId = new Map(def.map((it) => [it.id, it]));
    expect(byId.get('tasks')).toEqual({ id: 'tasks', x: 0, y: 0, w: 7, h: 10 });
    expect(byId.get('links')).toEqual({ id: 'links', x: 0, y: 10, w: 7, h: 6 });
    expect(byId.get('focus')).toEqual({ id: 'focus', x: 7, y: 0, w: 5, h: 5 });
    expect(byId.get('timeline')).toEqual({ id: 'timeline', x: 7, y: 5, w: 5, h: 6 });
    expect(byId.get('notes')).toEqual({ id: 'notes', x: 7, y: 11, w: 5, h: 5 });
  });

  it('enforces per-module min/max width and height constraints', () => {
    const clampedTasks = clampWidgetItem({ id: 'tasks', x: -3, y: -5, w: 1, h: 1 });
    expect(clampedTasks).toEqual({
      id: 'tasks',
      x: 0,
      y: 0,
      w: TODAY_WIDGET_CONSTRAINTS.tasks.minW,
      h: TODAY_WIDGET_CONSTRAINTS.tasks.minH,
    });

    const clampedLinks = clampWidgetItem({ id: 'links', x: 10, y: 2, w: 5, h: 2 });
    expect(clampedLinks).toEqual({
      id: 'links',
      x: 7,
      y: 2,
      w: 5,
      h: TODAY_WIDGET_CONSTRAINTS.links.minH,
    });

    const clampedFocus = clampWidgetItem({ id: 'focus', x: 0, y: 0, w: 20, h: 30 });
    expect(clampedFocus).toEqual({
      id: 'focus',
      x: 0,
      y: 0,
      w: TODAY_GRID_COLS,
      h: TODAY_WIDGET_CONSTRAINTS.focus.maxH,
    });
  });

  it('moves widgets smoothly upward, downward over shorter cards, and across columns without overlap', () => {
    const start = getDefaultTodayLayout();

    // Drag links (y=10, h=6) up to top of left column -> swaps above tasks
    const linksToTop = moveWidgetInLayout(start, 'links', 0, 0);
    assertValidLayout(linksToTop);
    const links1 = linksToTop.find((it) => it.id === 'links')!;
    const tasks1 = linksToTop.find((it) => it.id === 'tasks')!;
    expect(links1.y).toBe(0);
    expect(tasks1.y).toBe(links1.h);

    // Drag tasks (y=0, h=10) downward past links midpoint -> links rises to y=0, tasks sits below
    const tasksDown = moveWidgetInLayout(start, 'tasks', 0, 4);
    assertValidLayout(tasksDown);
    const links2 = tasksDown.find((it) => it.id === 'links')!;
    const tasks2 = tasksDown.find((it) => it.id === 'tasks')!;
    expect(links2.y).toBe(0);
    expect(tasks2.y).toBe(links2.h);

    // Drag focus (x=7, y=0, w=5) into left column (x=0, y=0)
    const focusLeft = moveWidgetInLayout(start, 'focus', 0, 0);
    assertValidLayout(focusLeft);
    const focus3 = focusLeft.find((it) => it.id === 'focus')!;
    const timeline3 = focusLeft.find((it) => it.id === 'timeline')!;
    expect(focus3.x).toBe(0);
    expect(focus3.y).toBe(0);
    expect(timeline3.y).toBe(0); // right column compacts upward
  });

  it('shares horizontal width weight with adjacent column when neighbor remains >= minW, and pushes down below minW', () => {
    const start = getDefaultTodayLayout();

    // Expand tasks right from w=7 to w=8 -> right column neighbors (focus & timeline, minW=4) smoothly shrink 5 -> 4
    const res8 = resizeWidgetInLayout(start, 'tasks', { x: 0, y: 0, w: 8, h: 10 }, 'e');
    assertValidLayout(res8.items);
    const tasks8 = res8.items.find((it) => it.id === 'tasks')!;
    const focus8 = res8.items.find((it) => it.id === 'focus')!;
    const timeline8 = res8.items.find((it) => it.id === 'timeline')!;
    expect(tasks8).toMatchObject({ x: 0, y: 0, w: 8, h: 10 });
    expect(focus8).toMatchObject({ x: 8, y: 0, w: 4, h: 5 });
    expect(timeline8).toMatchObject({ x: 8, y: 5, w: 4, h: 6 });

    // Expand tasks further to w=9 -> right neighbors would become w=3 (< minW 4), so keep their minW and push down
    const res9 = resizeWidgetInLayout(start, 'tasks', { x: 0, y: 0, w: 9, h: 10 }, 'e');
    assertValidLayout(res9.items);
    const tasks9 = res9.items.find((it) => it.id === 'tasks')!;
    const focus9 = res9.items.find((it) => it.id === 'focus')!;
    expect(tasks9).toMatchObject({ x: 0, y: 0, w: 9, h: 10 });
    expect(focus9.w).toBeGreaterThanOrEqual(TODAY_WIDGET_CONSTRAINTS.focus.minW);
    expect(focus9.y).toBeGreaterThanOrEqual(tasks9.h);

    // Expand focus left edge from x=7,w=5 to x=6,w=6 -> tasks shrinks 7 -> 6 for clean 6:6 split
    const res6 = resizeWidgetInLayout(start, 'focus', { x: 6, y: 0, w: 6, h: 5 }, 'w');
    assertValidLayout(res6.items);
    const tasks6 = res6.items.find((it) => it.id === 'tasks')!;
    const focus6 = res6.items.find((it) => it.id === 'focus')!;
    expect(tasks6).toMatchObject({ x: 0, y: 0, w: 6 });
    expect(focus6).toMatchObject({ x: 6, y: 0, w: 6 });
  });

  it('reports min/max resize limit flags accurately', () => {
    const start = getDefaultTodayLayout();
    const resMin = resizeWidgetInLayout(start, 'focus', { x: 7, y: 0, w: 2, h: 2 }, 'se');
    assertValidLayout(resMin.items);
    expect(resMin.limits.hitMinW).toBe(true);
    expect(resMin.limits.hitMinH).toBe(true);
    expect(resMin.limits.hitMaxW).toBe(false);

    const resHeightOnly = resizeWidgetInLayout(start, 'focus', { x: 7, y: 0, w: 4, h: 7 }, 's');
    expect(resHeightOnly.limits.hitMinW).toBe(false);
    expect(resHeightOnly.limits.hitMinH).toBe(false);
  });

  it('supports keyboard nudging cleanly without overlap', () => {
    const start = getDefaultTodayLayout();
    const movedUp = nudgeWidgetInLayout(start, 'links', 0, -1);
    assertValidLayout(movedUp);
    expect(movedUp.find((it) => it.id === 'links')!.y).toBe(0);
  });

  it('sanitizes corrupted, incomplete, duplicate, or overlapping persisted layouts', () => {
    expect(sanitizeTodayLayout(null)).toEqual(DEFAULT_TODAY_LAYOUT);
    expect(sanitizeTodayLayout({ version: 999, items: [] })).toEqual(DEFAULT_TODAY_LAYOUT);

    const dirty = {
      version: 1,
      items: [
        { id: 'tasks', x: 0, y: 0, w: 2, h: 1 }, // violates minW/minH
        { id: 'tasks', x: 5, y: 5, w: 6, h: 6 }, // duplicate
        { id: 'unknown_widget', x: 0, y: 0, w: 6, h: 6 }, // unknown
        { id: 'focus', x: 0, y: 0, w: 6, h: 5 }, // overlaps tasks
      ],
    };

    const cleaned = sanitizeTodayLayout(dirty);
    assertValidLayout(cleaned);
    const tasks = cleaned.find((it) => it.id === 'tasks')!;
    expect(tasks.w).toBe(TODAY_WIDGET_CONSTRAINTS.tasks.minW);
    expect(tasks.h).toBe(TODAY_WIDGET_CONSTRAINTS.tasks.minH);
  });
});

describe('useTodayLayoutStore persistence & useTodayGridInteraction', () => {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();

  beforeEach(() => {
    storage.clear();
    listeners.clear();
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
      scrollY: 0,
      innerHeight: 900,
      scrollBy: vi.fn(),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
      requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn(),
      getSelection: vi.fn(() => ({ removeAllRanges: vi.fn() })),
    });

    vi.stubGlobal('document', {
      documentElement: {
        classList: {
          add: vi.fn(),
          remove: vi.fn(),
        },
        scrollHeight: 1600,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function dispatchWindow(type: string, event: unknown): void {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      fn(event);
    }
  }

  it('persists layout changes to localStorage and restores them in a fresh store instance', () => {
    const store1 = useTodayLayoutStore();
    expect(store1.isCustomized).toBe(false);

    store1.resizeWidget('tasks', { x: 0, y: 0, w: 8, h: 8 }, 'se');
    expect(store1.isCustomized).toBe(true);
    expect(storage.has(TODAY_LAYOUT_STORAGE_KEY)).toBe(true);

    // Re-hydrate in a fresh Pinia instance
    setActivePinia(createPinia());
    const store2 = useTodayLayoutStore();
    expect(store2.isCustomized).toBe(true);
    expect(store2.getItem('tasks')).toMatchObject({ w: 8, h: 8 });
    assertValidLayout(store2.items);

    store2.resetLayout();
    expect(store2.isCustomized).toBe(false);
    expect(storage.get(TODAY_LAYOUT_STORAGE_KEY)).toBe(serializeTodayLayout(DEFAULT_TODAY_LAYOUT));
  });

  it('supports pointer drag commit and Escape cancellation in useTodayGridInteraction', () => {
    const items = ref(getDefaultTodayLayout());
    const onCommit = vi.fn((next: TodayWidgetLayoutItem[]) => {
      items.value = next;
    });
    const gridEl = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 1184, // (1184 + 16) / 12 = 100px per column step
        height: 1008,
        right: 1184,
        bottom: 1008,
      }),
    } as unknown as HTMLElement;
    const gridRef = ref<HTMLElement | null>(gridEl);

    const scope = effectScope();
    const interaction = scope.run(() =>
      useTodayGridInteraction({
        gridRef,
        items,
        onCommit,
      }),
    )!;

    // 1. Drag links (y=10) upward by 640px (10 rows) and release -> commits
    interaction.startDrag('links', {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 700,
      preventDefault: vi.fn(),
      currentTarget: null,
    } as unknown as PointerEvent);

    expect(interaction.interactionMode.value).toBe('drag');
    expect(interaction.activeId.value).toBe('links');

    dispatchWindow('pointermove', { pointerId: 1, clientX: 100, clientY: 60 });
    expect(interaction.activePlaceholder.value?.y).toBe(0);

    dispatchWindow('pointerup', { pointerId: 1, clientX: 100, clientY: 60 });
    expect(interaction.interactionMode.value).toBe('idle');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(items.value.find((it) => it.id === 'links')?.y).toBe(0);
    assertValidLayout(items.value);

    // 2. Start resize and press Escape -> cancels without calling onCommit again
    interaction.startResize('tasks', 'e', {
      button: 0,
      pointerId: 2,
      clientX: 700,
      clientY: 400,
      preventDefault: vi.fn(),
      currentTarget: null,
    } as unknown as PointerEvent);

    dispatchWindow('pointermove', { pointerId: 2, clientX: 900, clientY: 400 });
    expect(interaction.activePlaceholder.value?.w).toBe(9);

    dispatchWindow('keydown', { key: 'Escape', preventDefault: vi.fn() });
    expect(interaction.interactionMode.value).toBe('idle');
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(items.value.find((it) => it.id === 'tasks')?.w).toBe(7);

    scope.stop();
  });
});
