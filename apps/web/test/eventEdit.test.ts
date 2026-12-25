import type { Event } from '@dashboard/shared';
import { describe, expect, it } from 'vitest';
import { formatLocalDate } from '@/utils/date';
import {
  buildEventUpdatePayload,
  canDragEvent,
  hasLockedEventFieldChanges,
  isPastEvent,
} from '@/utils/eventEdit';

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'ev-1',
    title: '需求评审',
    date: '2026-12-25',
    start_time: '09:00',
    end_time: '10:00',
    all_day: false,
    color: '#2563EB',
    note: '原始备注',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
    ...overrides,
  };
}

describe('eventEdit past-date rules', () => {
  const today = '2026-12-25';

  it('classifies yesterday as past, while today (including already-ended) and tomorrow remain editable', () => {
    const yesterday = makeEvent({ date: '2026-12-24', start_time: '18:00', end_time: '19:00' });
    const todayEnded = makeEvent({ date: '2026-12-25', start_time: '08:00', end_time: '09:00' });
    const tomorrow = makeEvent({ date: '2026-12-26', start_time: '09:00', end_time: '10:00' });

    expect(isPastEvent(yesterday, today)).toBe(true);
    expect(isPastEvent(todayEnded, today)).toBe(false);
    expect(isPastEvent(tomorrow, today)).toBe(false);

    expect(canDragEvent(yesterday, today)).toBe(false);
    expect(canDragEvent(todayEnded, today)).toBe(true);
    expect(canDragEvent(tomorrow, today)).toBe(true);
  });

  it('disallows dragging for all-day events regardless of date', () => {
    const todayAllDay = makeEvent({
      date: today,
      all_day: true,
      start_time: null,
      end_time: null,
    });
    expect(isPastEvent(todayAllDay, today)).toBe(false);
    expect(canDragEvent(todayAllDay, today)).toBe(false);
  });

  it('sends only color and note in update payload for past events even if draft has other edits', () => {
    const pastEv = makeEvent({ date: '2026-12-24' });
    const payload = buildEventUpdatePayload(
      pastEv,
      {
        title: '被篡改的标题',
        date: '2026-12-25',
        all_day: true,
        start_time: '14:00',
        end_time: '15:00',
        color: '#059669',
        note: '补充复盘备注',
      },
      today,
    );

    expect(payload).toEqual({
      color: '#059669',
      note: '补充复盘备注',
    });
    expect(Object.keys(payload).sort()).toEqual(['color', 'note']);
  });

  it('sends full payload for today (including already-ended) and tomorrow events', () => {
    const todayEnded = makeEvent({ date: '2026-12-25', start_time: '08:00', end_time: '09:00' });
    expect(
      buildEventUpdatePayload(
        todayEnded,
        {
          title: '  更新后的今日日程  ',
          date: '2026-12-25',
          all_day: false,
          start_time: '10:00',
          end_time: '11:30',
          color: '#D97706',
          note: '调整了时间',
        },
        today,
      ),
    ).toEqual({
      title: '更新后的今日日程',
      date: '2026-12-25',
      all_day: false,
      start_time: '10:00',
      end_time: '11:30',
      color: '#D97706',
      note: '调整了时间',
    });

    const tomorrowAllDay = makeEvent({ date: '2026-12-26' });
    expect(
      buildEventUpdatePayload(
        tomorrowAllDay,
        {
          title: '明天出差',
          date: '2026-12-26',
          all_day: true,
          start_time: '09:00',
          end_time: '10:00',
          color: '#7C3AED',
          note: '高铁',
        },
        today,
      ),
    ).toEqual({
      title: '明天出差',
      date: '2026-12-26',
      all_day: true,
      start_time: null,
      end_time: null,
      color: '#7C3AED',
      note: '高铁',
    });
  });

  it('detects locked field edits accurately for both timed and all-day events', () => {
    const timedEv = makeEvent({ date: '2026-12-24', start_time: '09:00', end_time: '10:00' });
    expect(
      hasLockedEventFieldChanges(timedEv, {
        title: ' 需求评审 ',
        date: '2026-12-24',
        all_day: false,
        start_time: '09:00',
        end_time: '10:00',
      }),
    ).toBe(false);
    expect(
      hasLockedEventFieldChanges(timedEv, {
        title: '改了标题',
        date: '2026-12-24',
        all_day: false,
        start_time: '09:00',
        end_time: '10:00',
      }),
    ).toBe(true);
    expect(
      hasLockedEventFieldChanges(timedEv, {
        title: '需求评审',
        date: '2026-12-24',
        all_day: false,
        start_time: '09:30',
        end_time: '10:30',
      }),
    ).toBe(true);

    const allDayEv = makeEvent({
      date: '2026-12-24',
      all_day: true,
      start_time: null,
      end_time: null,
    });
    // Form initializes default fallback times for all-day events; should NOT count as locked change
    expect(
      hasLockedEventFieldChanges(allDayEv, {
        title: '需求评审',
        date: '2026-12-24',
        all_day: true,
        start_time: '09:00',
        end_time: '10:00',
      }),
    ).toBe(false);
    expect(
      hasLockedEventFieldChanges(allDayEv, {
        title: '需求评审',
        date: '2026-12-24',
        all_day: false,
        start_time: '09:00',
        end_time: '10:00',
      }),
    ).toBe(true);
  });

  it('follows local date boundary around midnight', () => {
    const localAfterMidnight = formatLocalDate(new Date(2026, 11, 25, 0, 15, 0));
    expect(localAfterMidnight).toBe('2026-12-25');
    expect(isPastEvent({ date: '2026-12-24' }, localAfterMidnight)).toBe(true);
    expect(isPastEvent({ date: '2026-12-25' }, localAfterMidnight)).toBe(false);
    expect(isPastEvent({ date: '2026-12-26' }, localAfterMidnight)).toBe(false);
  });
});
