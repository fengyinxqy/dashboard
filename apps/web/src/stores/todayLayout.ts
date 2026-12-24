import type { Layout } from 'grid-layout-plus';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  clampWidgetItem,
  getDefaultTodayLayout,
  isDefaultTodayLayout,
  isTodayWidgetId,
  LEGACY_TODAY_LAYOUT_STORAGE_KEY,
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
    const rawV2 = window.localStorage.getItem(TODAY_LAYOUT_STORAGE_KEY);
    if (rawV2) {
      return sanitizeTodayLayout(JSON.parse(rawV2));
    }
    const rawV1 = window.localStorage.getItem(LEGACY_TODAY_LAYOUT_STORAGE_KEY);
    if (rawV1) {
      const migrated = sanitizeTodayLayout(JSON.parse(rawV1));
      savePersistedLayout(migrated);
      return migrated;
    }
    return getDefaultTodayLayout();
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

  const orderedItems = computed(() => sortLayoutReadingOrder(items.value));
  const isCustomized = computed(() => !isDefaultTodayLayout(items.value));

  function getItem(id: TodayWidgetId): TodayWidgetLayoutItem | undefined {
    return items.value.find((it) => it.i === id);
  }

  /**
   * 同步并持久化来自 GridLayout 的最新布局（不打乱现有数组顺序，保证拖拽动画顺滑不断裂）。
   */
  function syncFromGridLayout(nextLayout?: Layout): void {
    if (nextLayout && nextLayout !== items.value) {
      const byId = new Map<TodayWidgetId, TodayWidgetLayoutItem>();
      for (const raw of nextLayout) {
        if (!isTodayWidgetId(raw.i)) continue;
        byId.set(
          raw.i,
          clampWidgetItem({
            i: raw.i,
            x: raw.x,
            y: raw.y,
            w: raw.w,
            h: raw.h,
          }),
        );
      }

      if (byId.size !== items.value.length) {
        items.value = sanitizeTodayLayout({ version: 2, items: [...byId.values()] });
      } else {
        for (const cur of items.value) {
          const next = byId.get(cur.i);
          if (next) {
            cur.x = next.x;
            cur.y = next.y;
            cur.w = next.w;
            cur.h = next.h;
          }
        }
      }
    } else {
      for (const cur of items.value) {
        const clamped = clampWidgetItem(cur);
        cur.x = clamped.x;
        cur.y = clamped.y;
        cur.w = clamped.w;
        cur.h = clamped.h;
      }
    }
    savePersistedLayout(items.value);
  }

  function resetLayout(): void {
    items.value = getDefaultTodayLayout();
    savePersistedLayout(items.value);
  }

  return {
    items,
    orderedItems,
    isCustomized,
    getItem,
    syncFromGridLayout,
    resetLayout,
  };
});
