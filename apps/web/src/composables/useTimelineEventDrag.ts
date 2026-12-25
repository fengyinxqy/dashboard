import type { Event } from '@dashboard/shared';
import { getCurrentScope, onScopeDispose, readonly, ref, type Ref } from 'vue';
import { formatDurationLabel } from '@/composables/useTimelineDragSelect';
import { minutesToTime, timeToMinutes } from '@/utils/date';
import { computeEventVerticalMetrics } from '@/utils/timelineLayout';

export interface TimelineEventDragResult {
  event: Event;
  originalStartTime: string;
  originalEndTime: string;
  startMinutes: number;
  endMinutes: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  changed: boolean;
}

export interface ActiveEventDrag extends TimelineEventDragResult {
  durationLabel: string;
  topPx: number;
  heightPx: number;
  originalTopPx: number;
  originalHeightPx: number;
}

export interface UseTimelineEventDragOptions {
  /** First visible hour (e.g. 7 for 07:00) */
  startHour: number;
  /** Last visible hour row inclusive (e.g. 22 means grid ends at 23:00) */
  endHour: number;
  /** Pixel height of one hour row */
  hourHeight: number;
  /** Minimum rendered block height in pixels */
  minHeightPx: number;
  /** Snap granularity in minutes (default 15) */
  stepMinutes?: number;
  /** Minimum vertical movement in px before mouse/pen drag activates (default 5) */
  dragThresholdPx?: number;
  /** Hold duration in ms before touch drag activates (default 280) */
  touchHoldMs?: number;
  /** Optional scroll container ref for smooth edge auto-scrolling during drag */
  scrollContainer?: Ref<HTMLElement | null>;
  /** Optional predicate returning true when an event should not be draggable right now */
  isEventDisabled?: (event: Event) => boolean;
  /** Called when the user drops an actively dragged event */
  onDrop: (result: TimelineEventDragResult) => void | Promise<void>;
}

const DAY_MIN_MINUTES = 0;
const DAY_MAX_MINUTES = 23 * 60 + 59;
const AUTO_SCROLL_EDGE_PX = 32;
const AUTO_SCROLL_MAX_SPEED = 10;
const TOUCH_MOVE_CANCEL_PX = 8;

/**
 * Computes the snapped start/end minutes for a vertically dragged event while
 * strictly preserving its original duration and clamping within valid day/grid bounds.
 */
export function computeMovedEventRange(params: {
  originalStartMinutes: number;
  originalEndMinutes: number;
  deltaMinutes: number;
  gridMinMinutes: number;
  gridMaxMinutes: number;
  stepMinutes?: number;
}): { startMinutes: number; endMinutes: number; durationMinutes: number } {
  const step = params.stepMinutes ?? 15;
  const durationMinutes = Math.max(1, params.originalEndMinutes - params.originalStartMinutes);

  const minAllowedStart = Math.max(
    DAY_MIN_MINUTES,
    Math.min(params.gridMinMinutes, params.originalStartMinutes),
  );
  const maxAllowedEnd = Math.min(
    DAY_MAX_MINUTES,
    Math.max(params.gridMaxMinutes, params.originalEndMinutes),
  );
  const maxAllowedStart = Math.max(minAllowedStart, maxAllowedEnd - durationMinutes);

  const rawStart = params.originalStartMinutes + params.deltaMinutes;
  const candidateStart =
    Math.abs(params.deltaMinutes) < step / 2
      ? params.originalStartMinutes
      : Math.round(rawStart / step) * step;

  const startMinutes = Math.max(minAllowedStart, Math.min(maxAllowedStart, candidateStart));
  const endMinutes = startMinutes + durationMinutes;

  return {
    startMinutes,
    endMinutes,
    durationMinutes,
  };
}

interface EventDragSession {
  pointerId: number;
  pointerType: string;
  event: Event;
  columnEl: HTMLElement;
  captureEl: HTMLElement;
  startClientX: number;
  startClientY: number;
  lastClientY: number;
  initialPointerColY: number;
  originalStartMinutes: number;
  originalEndMinutes: number;
  originalStartTime: string;
  originalEndTime: string;
  originalTopPx: number;
  originalHeightPx: number;
  active: boolean;
}

export function useTimelineEventDrag(options: UseTimelineEventDragOptions) {
  const stepMinutes = options.stepMinutes ?? 15;
  const dragThresholdPx = options.dragThresholdPx ?? 5;
  const touchHoldMs = options.touchHoldMs ?? 280;
  const gridMinMinutes = options.startHour * 60;
  const gridMaxMinutes = (options.endHour + 1) * 60;

  const activeDrag = ref<ActiveEventDrag | null>(null);
  const isDragging = ref(false);

  let session: EventDragSession | null = null;
  let touchHoldTimer: number | null = null;
  let autoScrollRaf: number | null = null;
  let suppressNextClick = false;
  let suppressResetTimer: number | null = null;
  let waitPointerUpCleanup: (() => void) | null = null;
  let touchMoveBlockerAttached = false;

  function buildActiveDrag(
    s: EventDragSession,
    startMinutes: number,
    endMinutes: number,
    durationMinutes: number,
  ): ActiveEventDrag {
    const startTime = minutesToTime(startMinutes);
    const endTime = minutesToTime(endMinutes);
    const { topPx, heightPx } = computeEventVerticalMetrics(
      startMinutes,
      endMinutes,
      options.startHour,
      options.endHour,
      options.hourHeight,
      options.minHeightPx,
    );
    return {
      event: s.event,
      originalStartTime: s.originalStartTime,
      originalEndTime: s.originalEndTime,
      startMinutes,
      endMinutes,
      startTime,
      endTime,
      durationMinutes,
      durationLabel: formatDurationLabel(durationMinutes),
      changed: startTime !== s.originalStartTime || endTime !== s.originalEndTime,
      topPx,
      heightPx,
      originalTopPx: s.originalTopPx,
      originalHeightPx: s.originalHeightPx,
    };
  }

  function updateDragFromClientY(clientY: number): void {
    if (!session) return;
    const rect = session.columnEl.getBoundingClientRect();
    const currentPointerColY = clientY - rect.top;
    const deltaY = currentPointerColY - session.initialPointerColY;
    const deltaMinutes = (deltaY / options.hourHeight) * 60;

    const { startMinutes, endMinutes, durationMinutes } = computeMovedEventRange({
      originalStartMinutes: session.originalStartMinutes,
      originalEndMinutes: session.originalEndMinutes,
      deltaMinutes,
      gridMinMinutes,
      gridMaxMinutes,
      stepMinutes,
    });

    activeDrag.value = buildActiveDrag(session, startMinutes, endMinutes, durationMinutes);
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
          updateDragFromClientY(session.lastClientY);
        }
      }
    }
    autoScrollRaf = window.requestAnimationFrame(stepAutoScroll);
  }

  function activateDrag(): void {
    if (!session || session.active) return;
    if (options.isEventDisabled?.(session.event)) {
      cleanupSession();
      return;
    }
    session.active = true;
    isDragging.value = true;
    window.getSelection()?.removeAllRanges();
    try {
      session.captureEl.setPointerCapture?.(session.pointerId);
    } catch {
      // Ignore capture errors if pointer is no longer active or element detached
    }
    if (session.pointerType === 'touch') {
      attachTouchMoveBlocker();
    }
    updateDragFromClientY(session.lastClientY);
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
        if (session.captureEl.hasPointerCapture?.(session.pointerId)) {
          session.captureEl.releasePointerCapture(session.pointerId);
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
    activeDrag.value = null;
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
    if (options.isEventDisabled?.(session.event)) {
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

    updateDragFromClientY(event.clientY);
  }

  function handleWindowPointerUp(event: PointerEvent): void {
    if (!session || event.pointerId !== session.pointerId) return;
    const completed: TimelineEventDragResult | null =
      session.active && activeDrag.value
        ? {
            event: activeDrag.value.event,
            originalStartTime: activeDrag.value.originalStartTime,
            originalEndTime: activeDrag.value.originalEndTime,
            startMinutes: activeDrag.value.startMinutes,
            endMinutes: activeDrag.value.endMinutes,
            startTime: activeDrag.value.startTime,
            endTime: activeDrag.value.endTime,
            durationMinutes: activeDrag.value.durationMinutes,
            changed: activeDrag.value.changed,
          }
        : null;

    cleanupSession();

    if (completed) {
      suppressNextClick = true;
      scheduleSuppressReset();
      if (!options.isEventDisabled?.(completed.event)) {
        void options.onDrop(completed);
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

  function handleEventPointerDown(
    pointerEvent: PointerEvent,
    calendarEvent: Event,
    explicitColumnEl?: HTMLElement | null,
  ): void {
    if (pointerEvent.button !== 0) return;
    if (calendarEvent.all_day || !calendarEvent.start_time || !calendarEvent.end_time) return;
    if (options.isEventDisabled?.(calendarEvent)) return;

    const captureEl = pointerEvent.currentTarget as HTMLElement | null;
    const columnEl =
      explicitColumnEl ??
      captureEl?.closest<HTMLElement>('[data-timeline-column]') ??
      captureEl?.parentElement ??
      null;
    if (!columnEl || !captureEl) return;

    clearWaitPointerUp();
    if (suppressResetTimer !== null) {
      window.clearTimeout(suppressResetTimer);
      suppressResetTimer = null;
    }
    suppressNextClick = false;
    if (session) {
      cleanupSession();
    }

    const originalStartMinutes = timeToMinutes(calendarEvent.start_time);
    const originalEndMinutes = Math.max(
      originalStartMinutes + 1,
      timeToMinutes(calendarEvent.end_time),
    );
    const originalMetrics = computeEventVerticalMetrics(
      originalStartMinutes,
      originalEndMinutes,
      options.startHour,
      options.endHour,
      options.hourHeight,
      options.minHeightPx,
    );
    const colRect = columnEl.getBoundingClientRect();

    session = {
      pointerId: pointerEvent.pointerId,
      pointerType: pointerEvent.pointerType,
      event: calendarEvent,
      columnEl,
      captureEl,
      startClientX: pointerEvent.clientX,
      startClientY: pointerEvent.clientY,
      lastClientY: pointerEvent.clientY,
      initialPointerColY: pointerEvent.clientY - colRect.top,
      originalStartMinutes,
      originalEndMinutes,
      originalStartTime: calendarEvent.start_time,
      originalEndTime: calendarEvent.end_time,
      originalTopPx: originalMetrics.topPx,
      originalHeightPx: originalMetrics.heightPx,
      active: false,
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    window.addEventListener('keydown', handleWindowKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('contextmenu', handleWindowContextMenu);

    if (pointerEvent.pointerType === 'touch') {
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
    activeDrag: readonly(activeDrag),
    isDragging: readonly(isDragging),
    handleEventPointerDown,
    shouldIgnoreClick,
    cancelDrag: () => cancelDrag(false),
  };
}
