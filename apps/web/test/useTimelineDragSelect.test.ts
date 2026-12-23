import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPastDate } from '@/utils/date';
import { useTimelineDragSelect } from '@/composables/useTimelineDragSelect';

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

function createColumnEl(top = 100) {
  const captured = new Set<number>();
  return {
    getBoundingClientRect: () => ({
      top,
      left: 0,
      right: 120,
      bottom: top + 16 * 48,
      width: 120,
      height: 16 * 48,
    }),
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: vi.fn((id: number) => captured.has(id)),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
  } as unknown as HTMLElement;
}

function createPointerEvent(
  overrides: Partial<{
    button: number;
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    target: unknown;
    currentTarget: unknown;
  }> = {},
) {
  return {
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 40,
    clientY: 196, // top(100) + 2 hours (96px) => 09:00 when startHour=7, hourHeight=48
    target: { closest: () => null },
    currentTarget: null,
    ...overrides,
  } as unknown as PointerEvent;
}

describe('isPastDate', () => {
  it('identifies dates strictly before today as past dates', () => {
    expect(isPastDate('2026-12-22', '2026-12-23')).toBe(true);
    expect(isPastDate('2025-01-01', '2026-12-23')).toBe(true);
    expect(isPastDate('2026-12-23', '2026-12-23')).toBe(false);
    expect(isPastDate('2026-12-24', '2026-12-23')).toBe(false);
    expect(isPastDate('', '2026-12-23')).toBe(false);
  });
});

describe('useTimelineDragSelect with isDateDisabled', () => {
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

  it('completely ignores mouse drag on a disabled (past) date', () => {
    const onSelect = vi.fn();
    const { selection, isDragging, handleColumnPointerDown, shouldIgnoreClick } =
      useTimelineDragSelect({
        startHour: 7,
        endHour: 22,
        hourHeight: 48,
        isDateDisabled: (date) => isPastDate(date, '2026-12-23'),
        onSelect,
      });

    const columnEl = createColumnEl(100);
    handleColumnPointerDown(
      createPointerEvent({ currentTarget: columnEl, clientY: 196 }),
      '2026-12-22',
    );

    expect(mockWin.addEventListener).not.toHaveBeenCalled();

    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(false);
    expect(selection.value).toBeNull();

    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 244 }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(shouldIgnoreClick()).toBe(false);
  });

  it('completely ignores touch hold drag on a disabled (past) date', () => {
    const onSelect = vi.fn();
    const { selection, isDragging, handleColumnPointerDown } = useTimelineDragSelect({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      touchHoldMs: 280,
      isDateDisabled: (date) => isPastDate(date, '2026-12-23'),
      onSelect,
    });

    const columnEl = createColumnEl(100);
    handleColumnPointerDown(
      createPointerEvent({ pointerType: 'touch', currentTarget: columnEl, clientY: 196 }),
      '2026-12-22',
    );

    vi.advanceTimersByTime(400);
    expect(isDragging.value).toBe(false);
    expect(selection.value).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('allows drag selection on today and future dates', () => {
    const onSelect = vi.fn();
    const { selection, isDragging, handleColumnPointerDown } = useTimelineDragSelect({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      isDateDisabled: (date) => isPastDate(date, '2026-12-23'),
      onSelect,
    });

    const columnEl = createColumnEl(100);
    handleColumnPointerDown(
      createPointerEvent({ currentTarget: columnEl, clientY: 196 }),
      '2026-12-23',
    );

    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(true);
    expect(selection.value).toMatchObject({
      date: '2026-12-23',
      startTime: '09:00',
      endTime: '10:00',
    });

    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(false);
    expect(selection.value).toBeNull();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-12-23',
        startTime: '09:00',
        endTime: '10:00',
      }),
    );
  });

  it('cancels active drag without calling onSelect if the date becomes disabled mid-drag', () => {
    let today = '2026-12-23';
    const onSelect = vi.fn();
    const { selection, isDragging, handleColumnPointerDown } = useTimelineDragSelect({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      isDateDisabled: (date) => isPastDate(date, today),
      onSelect,
    });

    const columnEl = createColumnEl(100);
    handleColumnPointerDown(
      createPointerEvent({ currentTarget: columnEl, clientY: 196 }),
      '2026-12-23',
    );
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(true);

    // Simulate midnight rollover before next pointermove
    today = '2026-12-24';
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 292 }));
    expect(isDragging.value).toBe(false);
    expect(selection.value).toBeNull();

    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 292 }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not invoke onSelect on pointerup if the date became disabled right before release', () => {
    let today = '2026-12-23';
    const onSelect = vi.fn();
    const { isDragging, handleColumnPointerDown } = useTimelineDragSelect({
      startHour: 7,
      endHour: 22,
      hourHeight: 48,
      isDateDisabled: (date) => isPastDate(date, today),
      onSelect,
    });

    const columnEl = createColumnEl(100);
    handleColumnPointerDown(
      createPointerEvent({ currentTarget: columnEl, clientY: 196 }),
      '2026-12-23',
    );
    mockWin.dispatch('pointermove', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(true);

    today = '2026-12-24';
    mockWin.dispatch('pointerup', createPointerEvent({ clientY: 244 }));
    expect(isDragging.value).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
