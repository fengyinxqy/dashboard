import type { Event } from '@dashboard/shared';
import { describe, expect, it } from 'vitest';
import { computeTimelineOverlapLayout } from '@/utils/timelineLayout';

function makeEvent(
  id: string,
  start_time: string | null,
  end_time: string | null,
  overrides: Partial<Event> = {},
): Event {
  return {
    id,
    title: `Event ${id}`,
    date: '2026-12-25',
    start_time,
    end_time,
    all_day: false,
    color: '#2563EB',
    note: '',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
    ...overrides,
  };
}

const DEFAULT_OPTS = {
  startHour: 7,
  endHour: 22,
  hourHeight: 48,
  minHeightPx: 22,
  insetLeftPx: 3,
  insetRightPx: 3,
  columnGapPx: 4,
};

describe('computeTimelineOverlapLayout', () => {
  it('renders non-overlapping and back-to-back events at full width', () => {
    const events = [
      makeEvent('a', '18:00', '19:00'),
      makeEvent('b', '19:00', '21:00'),
      makeEvent('allday', null, null, { all_day: true }),
    ];

    const laidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    expect(laidOut).toHaveLength(2);
    expect(laidOut[0]).toMatchObject({
      column: 0,
      totalColumns: 1,
      colSpan: 1,
      isOverlapped: false,
      leftCss: '3px',
      widthCss: 'calc(100% - 6px)',
    });
    expect(laidOut[1]).toMatchObject({
      column: 0,
      totalColumns: 1,
      colSpan: 1,
      isOverlapped: false,
      leftCss: '3px',
      widthCss: 'calc(100% - 6px)',
    });
  });

  it('splits partially overlapping events side-by-side (e.g. 16:30-18:30 & 18:00-19:00)', () => {
    const events = [
      makeEvent('dinner', '18:00', '19:00', { title: '吃饭' }),
      makeEvent('review', '16:30', '18:30', { title: '需求评审' }),
    ];

    const laidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    expect(laidOut).toHaveLength(2);

    const review = laidOut.find((item) => item.event.id === 'review')!;
    const dinner = laidOut.find((item) => item.event.id === 'dinner')!;

    expect(review.column).toBe(0);
    expect(review.totalColumns).toBe(2);
    expect(review.colSpan).toBe(1);
    expect(review.isOverlapped).toBe(true);
    expect(review.leftCss).toBe('3px');

    expect(dinner.column).toBe(1);
    expect(dinner.totalColumns).toBe(2);
    expect(dinner.colSpan).toBe(1);
    expect(dinner.isOverlapped).toBe(true);
    expect(dinner.leftCss).not.toBe(review.leftCss);
    expect(dinner.widthCss).toBe(review.widthCss);
  });

  it('places longer event in column 0 when two events start at the exact same time', () => {
    const events = [
      makeEvent('short', '18:00', '18:30'),
      makeEvent('long', '18:00', '19:30'),
    ];

    const laidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    const longItem = laidOut.find((item) => item.event.id === 'long')!;
    const shortItem = laidOut.find((item) => item.event.id === 'short')!;

    expect(longItem.column).toBe(0);
    expect(shortItem.column).toBe(1);
    expect(longItem.totalColumns).toBe(2);
    expect(shortItem.totalColumns).toBe(2);
  });

  it('reuses freed columns in staircase overlaps and keeps non-overlapping neighbors full width', () => {
    const events = [
      makeEvent('work', '09:45', '17:30'),
      makeEvent('overlap', '16:30', '18:30'),
      makeEvent('dinner', '18:00', '19:00'),
      makeEvent('walk', '19:00', '21:00'),
    ];

    const laidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    const byId = new Map(laidOut.map((item) => [item.event.id, item]));

    expect(byId.get('work')).toMatchObject({ column: 0, totalColumns: 2, isOverlapped: true });
    expect(byId.get('overlap')).toMatchObject({ column: 1, totalColumns: 2, isOverlapped: true });
    // 18:00-19:00 starts after 09:45-17:30 ends, so it reuses col 0 instead of spawning a 3rd column
    expect(byId.get('dinner')).toMatchObject({ column: 0, totalColumns: 2, isOverlapped: true });
    // 19:00-21:00 touches 18:00-19:00 without overlapping, so it gets full width
    expect(byId.get('walk')).toMatchObject({ column: 0, totalColumns: 1, isOverlapped: false });
  });

  it('expands events into unoccupied adjacent columns within a 3-column cluster', () => {
    const events = [
      makeEvent('a', '10:00', '15:00'),
      makeEvent('b', '10:00', '11:00'),
      makeEvent('c', '12:00', '13:00'),
      makeEvent('d', '12:00', '13:30'),
    ];

    const laidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    const byId = new Map(laidOut.map((item) => [item.event.id, item]));

    expect(byId.get('a')).toMatchObject({ column: 0, totalColumns: 3, colSpan: 1 });
    // 'b' sits in col 1 and has no collision in col 2 during 10:00-11:00 -> expands to colSpan 2
    expect(byId.get('b')).toMatchObject({ column: 1, totalColumns: 3, colSpan: 2 });
    expect(byId.get('d')).toMatchObject({ column: 1, totalColumns: 3, colSpan: 1 });
    expect(byId.get('c')).toMatchObject({ column: 2, totalColumns: 3, colSpan: 1 });
  });
});
