import { getCurrentScope, onScopeDispose, readonly, ref, type Ref } from 'vue';
import { minutesToTime } from '@/utils/date';

export interface TimelineDragResult {
  date: string;
  startMinutes: number;
  endMinutes: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

export interface ActiveTimelineSelection extends TimelineDragResult {
  durationLabel: string;
  topPx: number;
  heightPx: number;
}

export interface UseTimelineDragSelectOptions {
  /** First visible hour (e.g. 7 for 07:00) */
  startHour: number;
  /** Last visible hour row (inclusive, e.g. 22 means grid ends at 23:00) */
  endHour: number;
  /** Height of one hour row in pixels */
  hourHeight: number;
  /** Snap granularity in minutes (default 15) */
  stepMinutes?: number;
  /** Minimum vertical movement in px before mouse/pen drag activates (default 5) */
  dragThresholdPx?: number;
  /** Hold duration in ms before touch drag activates (default 280) */
  touchHoldMs?: number;
  /** Optional scroll container ref for smooth edge auto-scrolling during drag */
  scrollContainer?: Ref<HTMLElement | null>;
  /** Optional predicate returning true when a date column should reject drag selection */
  isDateDisabled?: (date: string) => boolean;
  /** Called when the user releases a completed drag selection */
  onSelect: (result: TimelineDragResult) => void;
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"]';
const AUTO_SCROLL_EDGE_PX = 32;
const AUTO_SCROLL_MAX_SPEED = 10;
const TOUCH_MOVE_CANCEL_PX = 8;

export function formatDurationLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe}m`;
  const hours = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem === 0 ? `${hours}h` : `${hours}h ${rem}m`;
}

export function yOffsetToRawMinutes(
  relativeY: number,
  startHour: number,
  endHour: number,
  hourHeight: number,
): number {
  const minMinutes = startHour * 60;
  const maxMinutes = (endHour + 1) * 60;
  const raw = minMinutes + (relativeY / hourHeight) * 60;
  return Math.max(minMinutes, Math.min(maxMinutes, raw));
}

export function computeDragRange(
  anchorRawMinutes: number,
  currentRawMinutes: number,
  minMinutes: number,
  maxMinutes: number,
  stepMinutes = 15,
): { startMinutes: number; endMinutes: number } {
  const clampedAnchor = Math.max(minMinutes, Math.min(maxMinutes, anchorRawMinutes));
  const clampedCurrent = Math.max(minMinutes, Math.min(maxMinutes, currentRawMinutes));

  const anchorSlotStart = Math.max(
    minMinutes,
    Math.min(maxMinutes - stepMinutes, Math.floor(clampedAnchor / stepMinutes) * stepMinutes),
  );
  const anchorSlotEnd = Math.min(maxMinutes, anchorSlotStart + stepMinutes);

  const snappedCurrent = Math.max(
    minMinutes,
    Math.min(maxMinutes, Math.round(clampedCurrent / stepMinutes) * stepMinutes),
  );

  if (clampedCurrent >= anchorSlotStart) {
    return {
      startMinutes: anchorSlotStart,
      endMinutes: Math.min(maxMinutes, Math.max(anchorSlotEnd, snappedCurrent)),
    };
  }

  return {
    startMinutes: Math.max(minMinutes, Math.min(anchorSlotStart, snappedCurrent)),
    endMinutes: anchorSlotEnd,
  };
}

interface DragSession {
  pointerId: number;
  pointerType: string;
  date: string;
  columnEl: HTMLElement;
  startClientX: number;
  startClientY: number;
  lastClientY: number;
  anchorRawMinutes: number;
  active: boolean;
}

export function useTimelineDragSelect(options: UseTimelineDragSelectOptions) {
  const stepMinutes = options.stepMinutes ?? 15;
  const dragThresholdPx = options.dragThresholdPx ?? 5;
  const touchHoldMs = options.touchHoldMs ?? 280;
  const minMinutes = options.startHour * 60;
  const maxMinutes = (options.endHour + 1) * 60;

  const selection = ref<ActiveTimelineSelection | null>(null);
  const isDragging = ref(false);

  let session: DragSession | null = null;
  let touchHoldTimer: number | null = null;
  let autoScrollRaf: number | null = null;
  let suppressNextClick = false;
  let suppressResetTimer: number | null = null;
  let waitPointerUpCleanup: (() => void) | null = null;
  let touchMoveBlockerAttached = false;

  function buildSelection(date: string, startMinutes: number, endMinutes: number): ActiveTimelineSelection {
    const durationMinutes = Math.max(stepMinutes, endMinutes - startMinutes);
    return {
      date,
      startMinutes,
      endMinutes,
      startTime: minutesToTime(startMinutes),
      endTime: minutesToTime(endMinutes),
      durationMinutes,
      durationLabel: formatDurationLabel(durationMinutes),
      topPx: ((startMinutes - minMinutes) / 60) * options.hourHeight,
      heightPx: ((endMinutes - startMinutes) / 60) * options.hourHeight,
    };
  }

  function updateSelectionFromClientY(clientY: number): void {
    if (!session) return;
    const rect = session.columnEl.getBoundingClientRect();
    const currentRaw = yOffsetToRawMinutes(
      clientY - rect.top,
      options.startHour,
      options.endHour,
      options.hourHeight,
    );
    const { startMinutes, endMinutes } = computeDragRange(
      session.anchorRawMinutes,
      currentRaw,
      minMinutes,
      maxMinutes,
      stepMinutes,
    );
    selection.value = buildSelection(session.date, startMinutes, endMinutes);
  }

  function clearTouchHoldTimer(): void {
    if (touchHoldTimer !== null) {
      window.clearTimeout(touchHoldTimer);
      touchHoldTimer = null;
    }
  }

  function stopAutoScroll(): void {
    if (autoScrollRaf !== null) {
      window.cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = null;
    }
  }

  function scheduleSuppressReset(): void {
    if (suppressResetTimer !== null) {
      window.clearTimeout(suppressResetTimer);
    }
    suppressResetTimer = window.setTimeout(() => {
      suppressNextClick = false;
      suppressResetTimer = null;
    }, 0);
  }

  function clearWaitPointerUp(): void {
    if (waitPointerUpCleanup) {
      waitPointerUpCleanup();
      waitPointerUpCleanup = null;
    }
  }

  function handleTouchMoveBlock(event: TouchEvent): void {
    if (session?.active) {
      event.preventDefault();
    }
  }

  function attachTouchMoveBlocker(): void {
    if (touchMoveBlockerAttached) return;
    window.addEventListener('touchmove', handleTouchMoveBlock, { passive: false });
    touchMoveBlockerAttached = true;
  }

  function detachTouchMoveBlocker(): void {
    if (!touchMoveBlockerAttached) return;
    window.removeEventListener('touchmove', handleTouchMoveBlock);
    touchMoveBlockerAttached = false;
  }

  function stepAutoScroll(): void {
    if (!session?.active) {
      autoScrollRaf = null;
      return;
    }
    const container = options.scrollContainer?.value;
    if (container) {
      const rect = container.getBoundingClientRect();
      const y = session.lastClientY;
      let delta = 0;

      if (y < rect.top + AUTO_SCROLL_EDGE_PX && container.scrollTop > 0) {
        const ratio = Math.min(1.5, (rect.top + AUTO_SCROLL_EDGE_PX - y) / AUTO_SCROLL_EDGE_PX);
        delta = -Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_SPEED));
      } else if (
        y > rect.bottom - AUTO_SCROLL_EDGE_PX &&
        container.scrollTop + container.clientHeight < container.scrollHeight
      ) {
        const ratio = Math.min(1.5, (y - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
        delta = Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_SPEED));
      }

      if (delta !== 0) {
        const prevTop = container.scrollTop;
        container.scrollTop += delta;
        if (container.scrollTop !== prevTop) {
          updateSelectionFromClientY(session.lastClientY);
        }
      }
    }
    autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
  }

  function activateDrag(): void {
    if (!session || session.active) return;
    if (options.isDateDisabled?.(session.date)) {
      cleanupSession();
      return;
    }
    session.active = true;
    isDragging.value = true;
    window.getSelection()?.removeAllRanges();
    try {
      session.columnEl.setPointerCapture?.(session.pointerId);
    } catch {
      // Ignore capture errors if pointer is no longer active or element detached
    }
    if (session.pointerType === 'touch') {
      attachTouchMoveBlocker();
    }
    updateSelectionFromClientY(session.lastClientY);
    if (options.scrollContainer) {
      stopAutoScroll();
      autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
    }
  }

  function cleanupSession(): void {
    clearTouchHoldTimer();
    stopAutoScroll();
    detachTouchMoveBlocker();
    if (session) {
      try {
        if (session.columnEl.hasPointerCapture?.(session.pointerId)) {
          session.columnEl.releasePointerCapture(session.pointerId);
        }
      } catch {
        // Ignore release errors
      }
    }
    window.removeEventListener('pointermove', handleWindowPointerMove);
    window.removeEventListener('pointerup', handleWindowPointerUp);
    window.removeEventListener('pointercancel', handleWindowPointerCancel);
    window.removeEventListener('keydown', handleWindowKeyDown);
    window.removeEventListener('blur', handleWindowBlur);
    window.removeEventListener('contextmenu', handleWindowContextMenu);
    session = null;
    isDragging.value = false;
    selection.value = null;
  }

  function cancelDrag(waitForPointerUp = false): void {
    const wasActive = Boolean(session?.active);
    const activePointerId = session?.pointerId;
    cleanupSession();

    if (wasActive) {
      suppressNextClick = true;
      if (waitForPointerUp && activePointerId !== undefined) {
        clearWaitPointerUp();
        const onUp = (ev: PointerEvent) => {
          if (ev.pointerId !== activePointerId) return;
          clearWaitPointerUp();
          scheduleSuppressReset();
        };
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
        waitPointerUpCleanup = () => {
          window.removeEventListener('pointerup', onUp, true);
          window.removeEventListener('pointercancel', onUp, true);
        };
      } else {
        scheduleSuppressReset();
      }
    }
  }

  function handleWindowPointerMove(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    if (options.isDateDisabled?.(session.date)) {
      cancelDrag(false);
      return;
    }
    session.lastClientY = event.clientY;

    if (!session.active) {
      const dy = Math.abs(event.clientY - session.startClientY);
      const dx = Math.abs(event.clientX - session.startClientX);

      if (session.pointerType === 'touch') {
        if (dy >= TOUCH_MOVE_CANCEL_PX || dx >= TOUCH_MOVE_CANCEL_PX) {
          cleanupSession();
        }
        return;
      }

      if (dy >= dragThresholdPx) {
        activateDrag();
      }
      return;
    }

    updateSelectionFromClientY(event.clientY);
  }

  function handleWindowPointerUp(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    const completed = session.active && selection.value
      ? {
          date: selection.value.date,
          startMinutes: selection.value.startMinutes,
          endMinutes: selection.value.endMinutes,
          startTime: selection.value.startTime,
          endTime: selection.value.endTime,
          durationMinutes: selection.value.durationMinutes,
        }
      : null;

    cleanupSession();

    if (completed) {
      suppressNextClick = true;
      scheduleSuppressReset();
      if (!options.isDateDisabled?.(completed.date)) {
        options.onSelect(completed);
      }
    }
  }

  function handleWindowPointerCancel(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    cancelDrag(false);
  }

  function handleWindowKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && session) {
      event.preventDefault();
      cancelDrag(true);
    }
  }

  function handleWindowBlur(): void {
    if (session) {
      cancelDrag(false);
    }
  }

  function handleWindowContextMenu(event: MouseEvent): void {
    if (session?.active) {
      event.preventDefault();
      cancelDrag(false);
    }
  }

  function handleColumnPointerDown(event: PointerEvent, date: string): void {
    if (event.button !== 0) return;
    if (options.isDateDisabled?.(date)) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;

    const columnEl = event.currentTarget as HTMLElement | null;
    if (!columnEl) return;

    clearWaitPointerUp();
    if (suppressResetTimer !== null) {
      window.clearTimeout(suppressResetTimer);
      suppressResetTimer = null;
    }
    suppressNextClick = false;
    if (session) {
      cleanupSession();
    }

    const rect = columnEl.getBoundingClientRect();
    const anchorRawMinutes = yOffsetToRawMinutes(
      event.clientY - rect.top,
      options.startHour,
      options.endHour,
      options.hourHeight,
    );

    session = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      date,
      columnEl,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientY: event.clientY,
      anchorRawMinutes,
      active: false,
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('keydown', handleWindowKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('contextmenu', handleWindowContextMenu);

    if (event.pointerType === 'touch') {
      touchHoldTimer = window.setTimeout(() => {
        touchHoldTimer = null;
        activateDrag();
      }, touchHoldMs);
    }
  }

  function shouldIgnoreClick(): boolean {
    if (!suppressNextClick) return false;
    suppressNextClick = false;
    return true;
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      clearWaitPointerUp();
      if (suppressResetTimer !== null) {
        window.clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
      cleanupSession();
    });
  }

  return {
    selection: readonly(selection),
    isDragging: readonly(isDragging),
    handleColumnPointerDown,
    shouldIgnoreClick,
    cancelDrag: () => cancelDrag(false),
  };
}
