import type { Event } from '@dashboard/shared';
import type { EventUpdateInput } from '@/api/endpoints';
import { formatLocalDate, isPastDate } from '@/utils/date';

export interface EventEditDraft {
  title: string;
  date: string;
  all_day: boolean;
  start_time: string | null;
  end_time: string | null;
  color: string;
  note: string;
}

/**
 * 判断日程是否属于“今天之前”的历史日程（按工作台本地日期规则，严格比较 YYYY-MM-DD < today）。
 * 今天已结束的日程（date === today）不属于历史日程，仍可正常完整编辑。
 */
export function isPastEvent(
  event: Pick<Event, 'date'>,
  todayYmd: string = formatLocalDate(),
): boolean {
  return isPastDate(event.date, todayYmd);
}

/**
 * 判断时间线日程是否允许上下拖拽调整时间。
 * 全天日程及今天之前的历史日程不可拖拽；今天（含已结束）与未来日程允许拖拽。
 */
export function canDragEvent(
  event: Pick<Event, 'date' | 'all_day' | 'start_time' | 'end_time'>,
  todayYmd: string = formatLocalDate(),
): boolean {
  if (event.all_day || !event.start_time || !event.end_time) return false;
  return !isPastEvent(event, todayYmd);
}

/**
 * 检查编辑草稿中是否修改了历史日程被锁定的字段（标题、日期、全天开关、起止时间）。
 */
export function hasLockedEventFieldChanges(
  event: Pick<Event, 'title' | 'date' | 'all_day' | 'start_time' | 'end_time'>,
  draft: Pick<EventEditDraft, 'title' | 'date' | 'all_day' | 'start_time' | 'end_time'>,
): boolean {
  if (draft.title.trim() !== event.title) return true;
  if (draft.date !== event.date) return true;
  if (draft.all_day !== event.all_day) return true;
  if (!draft.all_day) {
    if (draft.start_time !== event.start_time) return true;
    if (draft.end_time !== event.end_time) return true;
  }
  return false;
}

/**
 * 构造 PATCH /api/events/:id 的提交载荷：
 * - 今天之前的日程仅发送 { color, note }，绝不携带已锁定的标题、日期或时间字段；
 * - 今天与未来的日程发送完整可编辑字段。
 */
export function buildEventUpdatePayload(
  event: Pick<Event, 'date'>,
  draft: EventEditDraft,
  todayYmd: string = formatLocalDate(),
): EventUpdateInput {
  if (isPastEvent(event, todayYmd)) {
    return {
      color: draft.color,
      note: draft.note,
    };
  }
  return {
    title: draft.title.trim(),
    date: draft.date,
    all_day: draft.all_day,
    start_time: draft.all_day ? null : draft.start_time,
    end_time: draft.all_day ? null : draft.end_time,
    color: draft.color,
    note: draft.note,
  };
}
