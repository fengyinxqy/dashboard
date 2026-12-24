import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  getDefaultTodayLayout,
  getGridRowCount,
  isDefaultTodayLayout,
  moveWidgetInLayout,
  nudgeWidgetInLayout,
  type ResizeDirection,
  type ResizeResult,
  resizeWidgetInLayout,
  sanitizeTodayLayout,
  serializeTodayLayout,
  sortLayoutReadingOrder,
  TODAY_LAYOUT_STORAGE_KEY,
  type TodayWidgetId,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

function loadPersistedLayout(): TodayWidgetLayoutItem[] {
  if (typeof window === 'undefined') {
    return getDefaultTodayLayout();
  }
  try {
    const raw = window.localStorage.getItem(TODAY_LAYOUT_STORAGE_KEY);
    if (!raw) return getDefaultTodayLayout();
    return sanitizeTodayLayout(JSON.parse(raw));
  } catch {
    return getDefaultTodayLayout();
  }
}

function savePersistedLayout(items: readonly TodayWidgetLayoutItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TODAY_LAYOUT_STORAGE_KEY, serializeTodayLayout(items));
  } catch {
    // 忽略隐私模式或配额超限导致的存储异常，保持内存状态可用
  }
}

export const useTodayLayoutStore = defineStore('todayLayout', () => {
  const items = ref<TodayWidgetLayoutItem[]>(loadPersistedLayout());
  const editMode = ref(false);

  const orderedItems = computed(() => sortLayoutReadingOrder(items.value));
  const totalRows = computed(() => getGridRowCount(items.value));
  const isCustomized = computed(() => !isDefaultTodayLayout(items.value));

  function getItem(id: TodayWidgetId): TodayWidgetLayoutItem | undefined {
    return items.value.find((it) => it.id === id);
  }

  function commitLayout(next: TodayWidgetLayoutItem[]): void {
    items.value = sortLayoutReadingOrder(next);
    savePersistedLayout(items.value);
  }

  function moveWidget(id: TodayWidgetId, x: number, y: number): TodayWidgetLayoutItem[] {
    const next = moveWidgetInLayout(items.value, id, x, y);
    commitLayout(next);
    return next;
  }

  function resizeWidget(
    id: TodayWidgetId,
    proposed: { x?: number; y?: number; w: number; h: number },
    direction: ResizeDirection = 'se',
  ): ResizeResult {
    const result = resizeWidgetInLayout(items.value, id, proposed, direction);
    commitLayout(result.items);
    return result;
  }

  function nudgeWidget(id: TodayWidgetId, dx: number, dy: number): TodayWidgetLayoutItem[] {
    const next = nudgeWidgetInLayout(items.value, id, dx, dy);
    commitLayout(next);
    return next;
  }

  function resizeWidgetByDelta(
    id: TodayWidgetId,
    dw: number,
    dh: number,
  ): ResizeResult | null {
    const current = getItem(id);
    if (!current) return null;
    const direction: ResizeDirection = dw !== 0 && dh !== 0 ? 'se' : dw !== 0 ? 'e' : 's';
    return resizeWidget(
      id,
      {
        x: current.x,
        y: current.y,
        w: current.w + dw,
        h: current.h + dh,
      },
      direction,
    );
  }

  function resetLayout(): void {
    commitLayout(getDefaultTodayLayout());
  }

  function setEditMode(active: boolean): void {
    editMode.value = active;
  }

  function toggleEditMode(): void {
    editMode.value = !editMode.value;
  }

  return {
    items,
    orderedItems,
    totalRows,
    editMode,
    isCustomized,
    getItem,
    commitLayout,
    moveWidget,
    resizeWidget,
    nudgeWidget,
    resizeWidgetByDelta,
    resetLayout,
    setEditMode,
    toggleEditMode,
  };
});
