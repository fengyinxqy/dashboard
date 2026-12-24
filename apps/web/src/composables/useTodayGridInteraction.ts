import { computed, getCurrentScope, onScopeDispose, readonly, ref, type Ref } from 'vue';
import {
  cloneLayout,
  computeWidgetWeightPercent,
  getGridRowCount,
  moveWidgetInLayout,
  type ResizeDirection,
  type ResizeLimitState,
  resizeWidgetInLayout,
  sortLayoutReadingOrder,
  TODAY_GRID_COLS,
  TODAY_GRID_GAP,
  TODAY_GRID_ROW_HEIGHT,
  TODAY_WIDGET_CONSTRAINTS,
  type TodayWidgetId,
  type TodayWidgetLayoutItem,
} from '@/utils/todayLayout';

export interface UseTodayGridInteractionOptions {
  gridRef: Ref<HTMLElement | null>;
  items: Ref<readonly TodayWidgetLayoutItem[]>;
  onCommit: (items: TodayWidgetLayoutItem[]) => void;
  onAnnounce?: (message: string) => void;
}

interface ActiveSession {
  mode: 'drag' | 'resize';
  id: TodayWidgetId;
  direction: ResizeDirection | null;
  pointerId: number;
  handleEl: HTMLElement | null;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  startScrollY: number;
  colStep: number;
  rowStep: number;
  snapshotItems: TodayWidgetLayoutItem[];
  startItem: TodayWidgetLayoutItem;
  domOrderIds: TodayWidgetId[];
}

const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_MAX_STEP = 14;
const CURSOR_CLASS_MAP: Record<string, string> = {
  drag: 'today-layout-cursor-grabbing',
  e: 'today-layout-cursor-ew',
  w: 'today-layout-cursor-ew',
  s: 'today-layout-cursor-ns',
  se: 'today-layout-cursor-nwse',
  sw: 'today-layout-cursor-nesw',
};

export function useTodayGridInteraction(options: UseTodayGridInteractionOptions) {
  const activeId = ref<TodayWidgetId | null>(null);
  const interactionMode = ref<'idle' | 'drag' | 'resize'>('idle');
  const activeResizeDirection = ref<ResizeDirection | null>(null);
  const previewItems = ref<TodayWidgetLayoutItem[] | null>(null);
  const limitState = ref<ResizeLimitState | null>(null);
  const dragDeltaX = ref(0);
  const dragDeltaY = ref(0);

  let session: ActiveSession | null = null;
  let autoScrollRaf: number | null = null;
  let activeCursorClass: string | null = null;

  const displayItems = computed<TodayWidgetLayoutItem[]>(() => {
    if (!session || !previewItems.value) {
      return sortLayoutReadingOrder(options.items.value);
    }

    const byId = new Map(previewItems.value.map((it) => [it.id, it]));
    return session.domOrderIds
      .map((id) => {
        if (session?.mode === 'drag' && id === session.id) {
          // 拖拽过程中保持源卡片停留在起始网格槽，通过 translate3d 平滑跟随指针
          return session.startItem;
        }
        return byId.get(id);
      })
      .filter((it): it is TodayWidgetLayoutItem => Boolean(it));
  });

  const activePlaceholder = computed<TodayWidgetLayoutItem | null>(() => {
    if (!session || !previewItems.value) return null;
    return previewItems.value.find((it) => it.id === session!.id) ?? null;
  });

  const activeDragTransform = computed(() => {
    if (interactionMode.value !== 'drag') return '';
    return `translate3d(${Math.round(dragDeltaX.value)}px, ${Math.round(dragDeltaY.value)}px, 0) scale(1.01)`;
  });

  const activeGridRows = computed(() => {
    const baseRows = getGridRowCount(options.items.value);
    if (!previewItems.value) return baseRows;
    const previewRows = getGridRowCount(previewItems.value);
    return Math.max(baseRows, previewRows + (interactionMode.value === 'drag' ? 1 : 0));
  });

  function setRootCursor(className: string | null): void {
    if (typeof document === 'undefined') return;
    if (activeCursorClass) {
      document.documentElement.classList.remove(activeCursorClass);
      activeCursorClass = null;
    }
    if (className) {
      document.documentElement.classList.add(className);
      activeCursorClass = className;
    }
  }

  function stopAutoScroll(): void {
    if (autoScrollRaf !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = null;
    }
  }

  function updateFromPointer(clientX: number, clientY: number): void {
    if (!session) return;
    session.lastClientX = clientX;
    session.lastClientY = clientY;

    const scrollDeltaY = typeof window !== 'undefined' ? window.scrollY - session.startScrollY : 0;
    const dx = clientX - session.startClientX;
    const dy = clientY - session.startClientY + scrollDeltaY;

    if (session.mode === 'drag') {
      dragDeltaX.value = dx;
      dragDeltaY.value = dy;
      const targetX = session.startItem.x + Math.round(dx / session.colStep);
      const targetY = Math.max(0, session.startItem.y + Math.round(dy / session.rowStep));
      previewItems.value = moveWidgetInLayout(session.snapshotItems, session.id, targetX, targetY);
      return;
    }

    const dir = session.direction ?? 'se';
    const rawDeltaCols = dx / session.colStep;
    const rawDeltaRows = dy / session.rowStep;

    let proposedW = session.startItem.w;
    let proposedH = session.startItem.h;
    let proposedX = session.startItem.x;

    if (dir === 'e' || dir === 'se') {
      const effectiveCols = dir === 'se' && Math.abs(dx) < 8 ? 0 : rawDeltaCols;
      proposedW = session.startItem.w + effectiveCols;
    } else if (dir === 'w' || dir === 'sw') {
      const effectiveCols = dir === 'sw' && Math.abs(dx) < 8 ? 0 : rawDeltaCols;
      proposedW = session.startItem.w - effectiveCols;
      proposedX = session.startItem.x + effectiveCols;
    }

    if (dir === 's' || dir === 'se' || dir === 'sw') {
      const effectiveRows = (dir === 'se' || dir === 'sw') && Math.abs(dy) < 8 ? 0 : rawDeltaRows;
      proposedH = session.startItem.h + effectiveRows;
    }

    const result = resizeWidgetInLayout(
      session.snapshotItems,
      session.id,
      {
        x: proposedX,
        y: session.startItem.y,
        w: proposedW,
        h: proposedH,
      },
      dir,
    );
    previewItems.value = result.items;
    limitState.value = result.limits;
  }

  function stepAutoScroll(): void {
    if (!session || typeof window === 'undefined') {
      autoScrollRaf = null;
      return;
    }

    const y = session.lastClientY;
    const vh = window.innerHeight;
    let step = 0;

    if (y < AUTO_SCROLL_EDGE_PX && window.scrollY > 0) {
      const ratio = Math.min(1.5, (AUTO_SCROLL_EDGE_PX - y) / AUTO_SCROLL_EDGE_PX);
      step = -Math.max(3, Math.round(ratio * AUTO_SCROLL_MAX_STEP));
    } else if (y > vh - AUTO_SCROLL_EDGE_PX) {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
      if (window.scrollY < maxScroll) {
        const ratio = Math.min(1.5, (y - (vh - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
        step = Math.max(3, Math.round(ratio * AUTO_SCROLL_MAX_STEP));
      }
    }

    if (step !== 0) {
      const prevY = window.scrollY;
      window.scrollBy(0, step);
      if (window.scrollY !== prevY) {
        updateFromPointer(session.lastClientX, session.lastClientY);
      }
    }

    autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
  }

  function cleanup(): void {
    stopAutoScroll();
    setRootCursor(null);

    if (session?.handleEl) {
      try {
        if (session.handleEl.hasPointerCapture?.(session.pointerId)) {
          session.handleEl.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Ignore capture release error on detached handle
      }
    }

    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
      window.removeEventListener('keydown', handleWindowKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
    }

    session = null;
    activeId.value = null;
    interactionMode.value = 'idle';
    activeResizeDirection.value = null;
    previewItems.value = null;
    limitState.value = null;
    dragDeltaX.value = 0;
    dragDeltaY.value = 0;
  }

  function handleWindowPointerMove(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    updateFromPointer(event.clientX, event.clientY);
  }

  function handleWindowPointerUp(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    const finalItems = previewItems.value ? cloneLayout(previewItems.value) : null;
    const finishedId = session.id;
    const finishedMode = session.mode;
    cleanup();

    if (finalItems) {
      options.onCommit(finalItems);
      const item = finalItems.find((it) => it.id === finishedId);
      if (item && options.onAnnounce) {
        const title = TODAY_WIDGET_CONSTRAINTS[finishedId].title;
        const pct = computeWidgetWeightPercent(item.w);
        options.onAnnounce(
          finishedMode === 'drag'
            ? `已移动「${title}」至第 ${item.y + 1} 行、第 ${item.x + 1} 列`
            : `已调整「${title}」大小为 ${item.w}/${TODAY_GRID_COLS} (${pct}%) 宽、${item.h} 行高`,
        );
      }
    }
  }

  function handleWindowPointerCancel(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    cleanup();
  }

  function handleWindowKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && session) {
      event.preventDefault();
      const title = TODAY_WIDGET_CONSTRAINTS[session.id].title;
      cleanup();
      options.onAnnounce?.(`已取消「${title}」的布局调整`);
    }
  }

  function handleWindowBlur(): void {
    if (session) {
      cleanup();
    }
  }

  function startSession(
    mode: 'drag' | 'resize',
    id: TodayWidgetId,
    event: PointerEvent,
    direction: ResizeDirection | null,
  ): void {
    if (event.button !== 0) return;
    if (session) return;

    const gridEl = options.gridRef.value;
    if (!gridEl) return;

    const snapshot = sortLayoutReadingOrder(options.items.value);
    const startItem = snapshot.find((it) => it.id === id);
    if (!startItem) return;

    const gridRect = gridEl.getBoundingClientRect();
    if (gridRect.width <= 0) return;

    const colStep = (gridRect.width + TODAY_GRID_GAP) / TODAY_GRID_COLS;
    const rowStep = TODAY_GRID_ROW_HEIGHT + TODAY_GRID_GAP;

    event.preventDefault();
    window.getSelection()?.removeAllRanges();

    const handleEl = (event.currentTarget as HTMLElement | null) ?? null;
    try {
      handleEl?.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore capture failure
    }

    session = {
      mode,
      id,
      direction,
      pointerId: event.pointerId,
      handleEl,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      startScrollY: typeof window !== 'undefined' ? window.scrollY : 0,
      colStep,
      rowStep,
      snapshotItems: snapshot,
      startItem: { ...startItem },
      domOrderIds: snapshot.map((it) => it.id),
    };

    activeId.value = id;
    interactionMode.value = mode;
    activeResizeDirection.value = direction;
    previewItems.value = cloneLayout(snapshot);
    limitState.value = null;
    dragDeltaX.value = 0;
    dragDeltaY.value = 0;

    setRootCursor(mode === 'drag' ? CURSOR_CLASS_MAP.drag : CURSOR_CLASS_MAP[direction ?? 'se'] ?? null);

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('keydown', handleWindowKeyDown);
    window.addEventListener('blur', handleWindowBlur);

    autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
  }

  function startDrag(id: TodayWidgetId, event: PointerEvent): void {
    startSession('drag', id, event, null);
  }

  function startResize(id: TodayWidgetId, direction: ResizeDirection, event: PointerEvent): void {
    startSession('resize', id, event, direction);
  }

  function cancelInteraction(): void {
    if (session) {
      cleanup();
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      cleanup();
    });
  }

  return {
    displayItems,
    activeId: readonly(activeId),
    interactionMode: readonly(interactionMode),
    activeResizeDirection: readonly(activeResizeDirection),
    activePlaceholder,
    activeDragTransform,
    activeGridRows,
    limitState: readonly(limitState),
    startDrag,
    startResize,
    cancelInteraction,
  };
}
