import type { HabitWithStats } from '@dashboard/shared';
import type { Db } from '../db';
import { mapHabit, type HabitRow } from '../db/mappers';
import { addDays, todayLocal } from '../dates';

export function loadHabitDates(db: Db, habitId: string): Set<string> {
  const rows = db.prepare('SELECT date FROM habit_checkins WHERE habit_id = ?').all(habitId) as { date: string }[];
  return new Set(rows.map((r) => r.date));
}

/** 连续打卡天数：从今天向前累计；今天未打卡则截至昨天计算 */
export function computeStreak(dates: Set<string>, today: string): number {
  let cursor = dates.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (dates.has(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

export interface HabitListOptions {
  from: string;
  to: string;
  includeArchived: boolean;
  today?: string;
}

export function listHabitsWithStats(db: Db, options: HabitListOptions): HabitWithStats[] {
  const today = options.today ?? todayLocal();
  const habits = db
    .prepare(`SELECT * FROM habits ${options.includeArchived ? '' : 'WHERE archived = 0'} ORDER BY sort_order ASC, created_at ASC`)
    .all() as unknown as HabitRow[];
  if (habits.length === 0) return [];

  const ids = habits.map((h) => h.id);
  const placeholders = ids.map(() => '?').join(',');
  const checkinRows = db
    .prepare(`SELECT habit_id, date FROM habit_checkins WHERE habit_id IN (${placeholders}) ORDER BY date ASC`)
    .all(...ids) as { habit_id: string; date: string }[];

  const datesByHabit = new Map<string, Set<string>>();
  const rangeByHabit = new Map<string, string[]>();
  for (const row of checkinRows) {
    let dates = datesByHabit.get(row.habit_id);
    if (!dates) {
      dates = new Set();
      datesByHabit.set(row.habit_id, dates);
    }
    dates.add(row.date);
    if (row.date >= options.from && row.date <= options.to) {
      const list = rangeByHabit.get(row.habit_id) ?? [];
      list.push(row.date);
      rangeByHabit.set(row.habit_id, list);
    }
  }

  return habits.map((row) => {
    const dates = datesByHabit.get(row.id) ?? new Set<string>();
    return {
      ...mapHabit(row),
      checkins: rangeByHabit.get(row.id) ?? [],
      streak: computeStreak(dates, today),
      checked_today: dates.has(today),
    };
  });
}
