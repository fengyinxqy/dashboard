import type { Event } from '@dashboard/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeMovedEventRange,
  useTimelineEventDrag,
} from '@/composables/useTimelineEventDrag';
import { minutesToTime, timeToMinutes } from '@/utils/date';
import { isPastEvent } from '@/utils/eventEdit';

type Listener = (event: unknown) => void;

function createMockWindow() {
  const listeners = new Map<string, Set<Listener>>();

  const addEventListener = vi.fn((type: string, fn: Listener) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(fn);
  });

  const removeEventListener = vi.fn((type: string, fn: Listener) => {
    listeners.get(type)?.delete(fn);
  });

  const dispatch = (type: string, event: unknown) => {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      fn(event);
    }
  };

  return {
    addEventListener,
    removeEventListener,
    dispatch,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame: vi.fn(),
    getSelection: vi.fn(() => ({ removeAllRanges: vi.fn() })),
  };
}

function createColumnAndButton(top = 100) {
  const columnEl = {
    getBoundingClientRect: () => ({
      top,
      left: 0,
      right: 140,
      bottom: top + 16 * 48,
      width: 140,
      height: 16 * 48,
    }),
  } as unknown as HTMLElement;

  const captured = new Set<number>();
  const buttonEl = {
    closest: vi.fn(() => columnEl),
    parentElement: columnEl,
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  } as unknown as HTMLElement;

  return { columnEl, buttonEl };
}

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'ev-1',
    title: '吃饭',
    date: '2026-12-25',
    start_time: '18:00',
    end_time: '19:00',
    all_day: false,
    color: '#2563EB',
    note: '',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
    ...overrides,
  };
}

function createPointerEvent(
  overrides: Partial<{
    button: number;
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    currentTarget: unknown;
  }> = {},
) {
  return {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 60,
    clientY: 640,
    currentTarget: null,
    ...overrides,
  } as unknown as PointerEvent;
}

describe('computeMovedEventRange', () => {
  it('snaps to 15-minute intervals and strictly preserves duration', () => {
    const res = computeMovedEventRange({
      originalStartMinutes: timeToMinutes('18:00'),
      originalEndMinutes: timeToMinutes('19:00'),
      deltaMinutes: -45,
      gridMinMinutes: 7 * 60,
      gridMaxMinutes: 23 * 60,
      stepMinutes: 15,
    });

    expect(minutesToTime(res.startMinutes)).toBe('17:15');
    expect(minutesToTime(res.endMinutes)).toBe('18:15');
    expect(res.durationMinutes).toBe(60);
  });

  it('clamps to top and bottom grid bounds without shrinking duration', () => {
    const topClamped = computeMovedEventRange({
      originalStartMinutes: timeToMinutes('09:00'),
      originalEndMinutes: timeToMinutes('11:00'),
      deltaMinutes: -300,
      gridMinMinutes: 7 * 60,
      gridMaxMinutes: 23 * 60,
    });
    expect(minutesToTime(topClamped.startMinutes)).toBe('07:00');
    expect(minutesToTime(topClamped.endMinutes)).toBe('09:00');
    expect(topClamped.durationMinutes).toBe(120);

    const bottomClamped = computeMovedEventRange({
      originalStartMinutes: timeToMinutes('18:00'),
      originalEndMinutes: timeToMinutes('20:00'),
      deltaMinutes: 400,
      gridMinMinutes: 7 * 60,
      gridMaxMinutes: 23 * 60,
    });
    expect(minutesToTime(bottomClamped.startMinutes)).toBe('21:00');
    expect(minutesToTime(bottomClamped.endMinutes)).toBe('23:00');
    expect(bottomClamped.durationMinutes).toBe(120);
  });

  it('preserves non-15-minute duration and returns unchanged when dragged back to origin', () => {
    const unchanged = computeMovedEventRange({
      originalStartMinutes: timeToMinutes('09:10'),
      originalEndMinutes: timeToMinutes('10:00'),
      deltaMinutes: 3,
      gridMinMinutes: 7 * 60,
      gridMaxMinutes: 23 * 60,
      stepMinutes: 15,
    });
    expect(minutesToTime(unchanged.startMinutes)).toBe('09:10');
    expect(minutesToTime(unchanged.endMinutes)).toBe('10:00');
    expect(unchanged.durationMinutes).toBe(50);

    const moved = computeMovedEventRange({
      originalStartMinutes: timeToMinutes('09:10'),
      originalEndMinutes: timeToMinutes('10:00'),
      deltaMinutes: 20,
      gridMinMinutes: 7 * 60,
      gridMaxMinutes: 23 * 60,
      stepMinutes: 15,
    });
    expect(minutesToTime(moved.startMinutes)).toBe('09:30');
    expect(minutesToTime(moved.endMinutes)).toBe('10:20');
    expect(moved.durationMinutes).toBe(50);
  });
});

describe('useTimelineEventDrag', () => {
  let mockWin: ReturnType<typeof createMockWindow>;

  beforeEach(() => {
    vi.useFakeTimers();
    mockWin = createMockWindow();
    vi.stubGlobal('window', mockWin);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('treats clicks with movement under threshold as normal clicks (no drag)', () => {
    const onDrop = vi.fn();
    const { isDragging, activeDrag, handleEventPointerDown, shouldIgnoreClick } =
      useTimelineEventDrag({
        startHour: 7,
        endHour: 22,
        hourHeight: 48,
        minHeightPx: 22,
        onDrop,
      });

    const { buttonEl } = createColumnAndButton(100);
    const ev = makeEvent();

    handleEventPointerDown(createPointerEvent({ currentTarget: buttonEl, clientY: 640 }), ev);
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 643 }));
    expect(isDragging.value).toBe(false);
    expect(activeDrag.value).toBeNull();

    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 643 }));
    expect(onDrop).not.toHaveBeenCalled();
    expect(shouldIgnoreClick()).toBe(false);
  });

  it('drags vertically, preserves duration, calls onDrop, and suppresses immediate click', () => {
    const onDrop = vi.fn();
    const { isDragging, activeDrag, handleEventPointerDown, shouldIgnoreClick } =
      useTimelineEventDrag({
        startHour: 7,
        endHour: 22,
        hourHeight: 48,
        minHeightPx: 22,
        onDrop,
      });

    const { buttonEl } = createColumnAndButton(100);
    const ev = makeEvent({ start_time: '18:00', end_time: '19:30' });

    handleEventPointerDown(createPointerEvent({ currentTarget: buttonEl, clientY: 640 }), ev);
    // Move up by 72px = 1.5 hours (hourHeight = 48) => 16:30 - 18:00
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 568 }));

    expect(isDragging.value).toBe(true);
    expect(activeDrag.value).toMatchObject({
      startTime: '16:30',
      endTime: '18:00',
      durationMinutes: 90,
      changed: true,
    });

    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 568 }));
    expect(isDragging.value).toBe(false);
    expect(activeDrag.value).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        startTime: '16:30',
        endTime: '18:00',
        durationMinutes: 90,
        changed: true,
      }),
    );
    expect(shouldIgnoreClick()).toBe(true);
    expect(shouldIgnoreClick()).toBe(false);
  });

  it('cancels active drag on Escape without calling onDrop', () => {
    const onDrop = vi.fn();
    const { isDragging, activeDrag, handleEventPointerDown, shouldIgnoreClick } =
      useTimelineEventDrag({
        startHour: 7,
        endHour: 22,
        hourHeight: 48,
        minHeightPx: 22,
        onDrop,
      });

    const { buttonEl } = createColumnAndButton(100);
    const ev = makeEvent();

    handleEventPointerDown(createPointerEvent({ currentTarget: buttonEl, clientY: 640 }), ev);
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 592 }));
    expect(isDragging.value).toBe(true);

    const preventDefault = vi.fn();
    mockWin.dispatch('keydown', { key: 'Escape', preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(isDragging.value).toBe(false);
    expect(activeDrag.value).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
    expect(shouldIgnoreClick()).toBe(true);
  });

  it('activates on touch hold and ignores disabled or all-day events', () => {
    const onDrop = vi.fn();
    const { isDragging, handleEventPointerDown } = useTimelineEventDrag({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      minHeightPx: 22,
      touchHoldMs: 280,
      isEventDisabled: (e) => e.id === 'disabled-ev',
      onDrop,
    });

    const { buttonEl } = createColumnAndButton(100);

    // Disabled event ignored
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 640 }),
      makeEvent({ id: 'disabled-ev' }),
    );
    expect(mockWin.addEventListener).not.toHaveBeenCalled();

    // All-day event ignored
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 640 }),
      makeEvent({ id: 'allday', all_day: true, start_time: null, end_time: null }),
    );
    expect(mockWin.addEventListener).not.toHaveBeenCalled();

    // Touch hold activates drag
    handleEventPointerDown(
      createPointerEvent({ pointerType: 'touch', currentTarget: buttonEl, clientY: 640 }),
      makeEvent({ id: 'touch-ev' }),
    );
    vi.advanceTimersByTime(300);
    expect(isDragging.value).toBe(true);

    mockWin.dispatch('pointermove', createPointerEvent({ pointerType: 'touch', clientY: 688 }));
    mockWin.dispatch('pointerup', createPointerEvent({ pointerType: 'touch', clientY: 688 }));
    expect(onDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        startTime: '19:00',
        endTime: '20:00',
        durationMinutes: 60,
        changed: true,
      }),
    );
  });

  it('blocks dragging past-date events (mouse and touch) while allowing click to edit note/color', () => {
    const onDrop = vi.fn();
    const today = '2026-12-25';
    const { isDragging, activeDrag, handleEventPointerDown, shouldIgnoreClick } =
      useTimelineEventDrag({
        startHour: 7,
        endHour: 22,
        hourHeight: 48,
        minHeightPx: 22,
        touchHoldMs: 280,
        isEventDisabled: (e) => isPastEvent(e, today),
        onDrop,
      });

    const { buttonEl } = createColumnAndButton(100);
    const yesterdayEv = makeEvent({ id: 'past-ev', date: '2026-12-24' });

    // Mouse drag attempt on yesterday's event is ignored and does not suppress click
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 640 }),
      yesterdayEv,
    );
    expect(mockWin.addEventListener).not.toHaveBeenCalled();
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 592 }));
    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 592 }));
    expect(isDragging.value).toBe(false);
    expect(activeDrag.value).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
    expect(shouldIgnoreClick()).toBe(false);

    // Touch hold attempt on yesterday's event is also ignored
    handleEventPointerDown(
      createPointerEvent({ pointerType: 'touch', currentTarget: buttonEl, clientY: 640 }),
      yesterdayEv,
    );
    vi.advanceTimersByTime(400);
    expect(isDragging.value).toBe(false);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('allows dragging today (even already-ended) and tomorrow events, and cancels on midnight rollover', () => {
    let today = '2026-12-25';
    const onDrop = vi.fn();
    const { isDragging, handleEventPointerDown } = useTimelineEventDrag({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      minHeightPx: 22,
      isEventDisabled: (e) => isPastEvent(e, today),
      onDrop,
    });

    const { buttonEl } = createColumnAndButton(100);

    // Today's already-ended morning event (08:00-09:00) can still be dragged
    const todayEnded = makeEvent({
      id: 'today-ended',
      date: '2026-12-25',
      start_time: '08:00',
      end_time: '09:00',
    });
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 148 }),
      todayEnded,
    );
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 196 }));
    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 196 }));
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenLastCalledWith(
      expect.objectContaining({
        startTime: '09:00',
        endTime: '10:00',
        changed: true,
      }),
    );

    // Tomorrow's event can be dragged
    const tomorrowEv = makeEvent({
      id: 'tomorrow-ev',
      date: '2026-12-26',
      start_time: '14:00',
      end_time: '15:00',
    });
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 436 }),
      tomorrowEv,
    );
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 484 }));
    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 484 }));
    expect(onDrop).toHaveBeenCalledTimes(2);

    // Midnight rollover mid-drag cancels active drag without calling onDrop
    handleEventPointerDown(
      createPointerEvent({ currentTarget: buttonEl, clientY: 148 }),
      todayEnded,
    );
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 196 }));
    expect(isDragging.value).toBe(true);
    today = '2026-12-26';
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(false);
    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 244 }));
    expect(onDrop).toHaveBeenCalledTimes(2);
  });
});
