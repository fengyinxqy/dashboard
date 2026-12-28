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

  it('separates adjacent short events whose min-height visual boxes would overlap (e.g. 10:00-10:15 & 10:20-11:45)', () => {
    const events = [
      makeEvent('drop-off', '08:45', '09:00', { title: '送老婆上班' }),
      makeEvent('hospital', '09:00', '10:00', { title: '去医院' }),
      makeEvent('breakfast', '10:00', '10:15', { title: '吃早饭' }),
      makeEvent('resume', '10:20', '11:45', { title: '投简历' }),
    ];

    const todayOpts = {
      startHour: 8,
      endHour: 22,
      hourHeight: 52,
      minHeightPx: 24,
      insetLeftPx: 48,
      insetRightPx: 2,
      columnGapPx: 4,
    };

    const laidOut = computeTimelineOverlapLayout(events, todayOpts);
    const byId = new Map(laidOut.map((item) => [item.event.id, item]));

    // 08:45-09:00 (24px min-height) visually reaches into 09:00-10:00 -> split into 2 columns
    expect(byId.get('drop-off')).toMatchObject({ column: 0, totalColumns: 2, colSpan: 1, isOverlapped: true });
    expect(byId.get('hospital')).toMatchObject({ column: 1, totalColumns: 2, colSpan: 1, isOverlapped: true });

    // 09:00-10:00 ends cleanly 2px above 10:00-10:15 -> independent cluster
    // 10:00-10:15 (24px min-height) visually reaches into 10:20-11:45 -> split into 2 columns
    expect(byId.get('breakfast')).toMatchObject({ column: 0, totalColumns: 2, colSpan: 1, isOverlapped: true });
    expect(byId.get('resume')).toMatchObject({ column: 1, totalColumns: 2, colSpan: 1, isOverlapped: true });

    // CalendarView metrics (48px/h, 22px minHeight) also avoid visual occlusion
    const calLaidOut = computeTimelineOverlapLayout(events, DEFAULT_OPTS);
    const calById = new Map(calLaidOut.map((item) => [item.event.id, item]));
    expect(calById.get('breakfast')).toMatchObject({ column: 0, totalColumns: 2, isOverlapped: true });
    expect(calById.get('resume')).toMatchObject({ column: 1, totalColumns: 2, isOverlapped: true });
  });

  it('keeps back-to-back 30-minute events full width when proportional height meets minHeightPx', () => {
    const events = [
      makeEvent('m1', '09:00', '09:30'),
      makeEvent('m2', '09:30', '10:00'),
    ];

    const todayOpts = {
      startHour: 8,
      endHour: 22,
      hourHeight: 52,
      minHeightPx: 24,
      insetLeftPx: 48,
      insetRightPx: 2,
      columnGapPx: 4,
    };

    const laidOut = computeTimelineOverlapLayout(events, todayOpts);
    expect(laidOut[0]).toMatchObject({ column: 0, totalColumns: 1, isOverlapped: false });
    expect(laidOut[1]).toMatchObject({ column: 0, totalColumns: 1, isOverlapped: false });
  });

  it('reuses freed column below a min-height short event and prevents colSpan from occluding visual neighbors', () => {
    const events = [
      makeEvent('breakfast', '10:00', '10:15'),
      makeEvent('resume', '10:20', '11:45'),
      makeEvent('call', '10:30', '11:00'),
    ];

    const todayOpts = {
      startHour: 8,
      endHour: 22,
      hourHeight: 52,
      minHeightPx: 24,
      insetLeftPx: 48,
      insetRightPx: 2,
      columnGapPx: 4,
    };

    const laidOut = computeTimelineOverlapLayout(events, todayOpts);
    const byId = new Map(laidOut.map((item) => [item.event.id, item]));

    // 10:00-10:15 occupies y=[104, 128]; 10:30-11:00 starts at y=130 -> reuses col 0 cleanly
    expect(byId.get('breakfast')).toMatchObject({ column: 0, totalColumns: 2, colSpan: 1 });
    expect(byId.get('resume')).toMatchObject({ column: 1, totalColumns: 2, colSpan: 1 });
    expect(byId.get('call')).toMatchObject({ column: 0, totalColumns: 2, colSpan: 1 });

    // No two events sharing a column may overlap visually
    for (let i = 0; i < laidOut.length; i++) {
      for (let j = i + 1; j < laidOut.length; j++) {
        const a = laidOut[i]!;
        const b = laidOut[j]!;
        const colsOverlap = a.column < b.column + b.colSpan && b.column < a.column + a.colSpan;
        if (!colsOverlap) continue;
        const aBottom = a.topPx + a.heightPx;
        const bBottom = b.topPx + b.heightPx;
        expect(a.topPx >= bBottom || b.topPx >= aBottom).toBe(true);
      }
    }
  });

  it('separates events clamped to the same grid boundary', () => {
    const events = [
      makeEvent('early1', '06:00', '06:30'),
      makeEvent('early2', '06:30', '07:00'),
    ];

    const laidOut = computeTimelineOverlapLayout(events, {
      ...DEFAULT_OPTS,
      startHour: 8,
    });
    expect(laidOut).toHaveLength(2);
    expect(laidOut[0]!.totalColumns).toBe(2);
    expect(laidOut[1]!.totalColumns).toBe(2);
    expect(laidOut[0]!.column).not.toBe(laidOut[1]!.column);
  });
});
