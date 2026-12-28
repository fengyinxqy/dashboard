import type { Event } from '@dashboard/shared';
import { timeToMinutes } from '@/utils/date';

export interface TimelineVerticalMetrics {
  topPx: number;
  heightPx: number;
}

export interface TimelineLayoutOptions {
  /** First visible hour on the grid (e.g. 7 for 07:00) */
  startHour: number;
  /** Last visible hour row inclusive (e.g. 22 means grid ends at 23:00) */
  endHour: number;
  /** Pixel height per hour */
  hourHeight: number;
  /** Minimum rendered block height in pixels */
  minHeightPx: number;
  /** Left padding inside the timeline column in pixels */
  insetLeftPx: number;
  /** Right padding inside the timeline column in pixels */
  insetRightPx: number;
  /** Horizontal gap between side-by-side overlapping blocks in pixels (default 4) */
  columnGapPx?: number;
}

export interface PositionedTimelineEvent {
  event: Event;
  startMinutes: number;
  endMinutes: number;
  column: number;
  totalColumns: number;
  colSpan: number;
  isOverlapped: boolean;
  topPx: number;
  heightPx: number;
  leftCss: string;
  widthCss: string;
}

export function computeEventVerticalMetrics(
  startMinutes: number,
  endMinutes: number,
  startHour: number,
  endHour: number,
  hourHeight: number,
  minHeightPx: number,
): TimelineVerticalMetrics {
  const minBase = startHour * 60;
  const maxBase = (endHour + 1) * 60;
  const clampedStart = Math.max(minBase, Math.min(maxBase - 15, startMinutes));
  const clampedEnd = Math.max(clampedStart + 15, Math.min(maxBase, endMinutes));
  const topPx = ((clampedStart - minBase) / 60) * hourHeight;
  const rawHeight = ((clampedEnd - clampedStart) / 60) * hourHeight - 2;
  const heightPx = Math.max(minHeightPx, rawHeight);
  return { topPx, heightPx };
}

interface InternalItem {
  event: Event;
  startMinutes: number;
  endMinutes: number;
  topPx: number;
  heightPx: number;
  collisionStartPx: number;
  collisionEndPx: number;
  column: number;
}

const VISUAL_CLEARANCE_PX = 1;
const COLLISION_EPSILON = 1e-6;

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd - COLLISION_EPSILON && bStart < aEnd - COLLISION_EPSILON;
}

function buildHorizontalCss(
  column: number,
  colSpan: number,
  totalColumns: number,
  insetLeftPx: number,
  insetRightPx: number,
  baseGapPx: number,
): { leftCss: string; widthCss: string } {
  if (totalColumns <= 1) {
    return {
      leftCss: `${insetLeftPx}px`,
      widthCss: `calc(100% - ${insetLeftPx + insetRightPx}px)`,
    };
  }

  const gapPx = totalColumns >= 3 ? Math.min(baseGapPx, 2) : baseGapPx;
  const totalReservedPx = insetLeftPx + insetRightPx + (totalColumns - 1) * gapPx;
  const colUnit = `((100% - ${totalReservedPx}px) / ${totalColumns})`;

  const leftCss =
    column === 0
      ? `${insetLeftPx}px`
      : `calc(${insetLeftPx}px + ${column} * (${colUnit} + ${gapPx}px))`;

  const widthCss =
    colSpan <= 1
      ? `calc(${colUnit})`
      : `calc(${colSpan} * ${colUnit} + ${(colSpan - 1) * gapPx}px)`;

  return { leftCss, widthCss };
}

/**
 * Computes non-occluding side-by-side layout for timed events on a single day column.
 *
 * Events are grouped into connected overlap clusters, assigned to the lowest available
 * column greedily, and expanded across adjacent empty columns when space allows.
 */
export function computeTimelineOverlapLayout(
  events: Event[],
  options: TimelineLayoutOptions,
): PositionedTimelineEvent[] {
  const baseGapPx = options.columnGapPx ?? 4;

  const minBase = options.startHour * 60;
  const maxBase = (options.endHour + 1) * 60;

  const normalized: InternalItem[] = [];
  for (const ev of events) {
    if (ev.all_day || !ev.start_time || !ev.end_time) continue;
    const startMinutes = timeToMinutes(ev.start_time);
    const rawEnd = timeToMinutes(ev.end_time);
    const endMinutes = Math.max(startMinutes + 1, rawEnd);
    const { topPx, heightPx } = computeEventVerticalMetrics(
      startMinutes,
      endMinutes,
      options.startHour,
      options.endHour,
      options.hourHeight,
      options.minHeightPx,
    );
    const clampedStart = Math.max(minBase, Math.min(maxBase - 15, startMinutes));
    const clampedTrueEnd = Math.max(clampedStart, Math.min(maxBase, endMinutes));
    const trueEndPx = ((clampedTrueEnd - minBase) / 60) * options.hourHeight;
    const collisionStartPx = topPx;
    const collisionEndPx = Math.max(trueEndPx, topPx + heightPx + VISUAL_CLEARANCE_PX);

    normalized.push({
      event: ev,
      startMinutes,
      endMinutes,
      topPx,
      heightPx,
      collisionStartPx,
      collisionEndPx,
      column: 0,
    });
  }

  if (normalized.length === 0) return [];

  normalized.sort((a, b) => {
    if (Math.abs(a.collisionStartPx - b.collisionStartPx) > COLLISION_EPSILON) {
      return a.collisionStartPx - b.collisionStartPx;
    }
    if (a.startMinutes !== b.startMinutes) return a.startMinutes - b.startMinutes;
    if (Math.abs(a.collisionEndPx - b.collisionEndPx) > COLLISION_EPSILON) {
      return b.collisionEndPx - a.collisionEndPx;
    }
    if (a.endMinutes !== b.endMinutes) return b.endMinutes - a.endMinutes;
    return a.event.id.localeCompare(b.event.id);
  });

  // Partition into connected overlap clusters using both true time span and rendered visual bounds
  const clusters: InternalItem[][] = [];
  let currentCluster: InternalItem[] = [];
  let clusterMaxEndPx = -1;

  for (const item of normalized) {
    if (currentCluster.length === 0 || item.collisionStartPx < clusterMaxEndPx - COLLISION_EPSILON) {
      currentCluster.push(item);
      clusterMaxEndPx = Math.max(clusterMaxEndPx, item.collisionEndPx);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterMaxEndPx = item.collisionEndPx;
    }
  }
  if (currentCluster.length > 0) {
    clusters.push(currentCluster);
  }

  const results: PositionedTimelineEvent[] = [];

  for (const cluster of clusters) {
    const colEndPx: number[] = [];
    const cols: InternalItem[][] = [];

    for (const item of cluster) {
      let assignedCol = -1;
      for (let c = 0; c < colEndPx.length; c++) {
        if (colEndPx[c]! <= item.collisionStartPx + COLLISION_EPSILON) {
          assignedCol = c;
          break;
        }
      }
      if (assignedCol === -1) {
        assignedCol = colEndPx.length;
        colEndPx.push(item.collisionEndPx);
        cols.push([item]);
      } else {
        colEndPx[assignedCol] = item.collisionEndPx;
        cols[assignedCol]!.push(item);
      }
      item.column = assignedCol;
    }

    const totalColumns = cols.length;

    for (const item of cluster) {
      // Expand horizontally into immediately following columns if unoccupied during this event's visual span
      let colSpan = 1;
      for (let nextCol = item.column + 1; nextCol < totalColumns; nextCol++) {
        const hasCollision = cols[nextCol]!.some((other) =>
          intervalsOverlap(
            item.collisionStartPx,
            item.collisionEndPx,
            other.collisionStartPx,
            other.collisionEndPx,
          ),
        );
        if (hasCollision) break;
        colSpan++;
      }

      const { leftCss, widthCss } = buildHorizontalCss(
        item.column,
        colSpan,
        totalColumns,
        options.insetLeftPx,
        options.insetRightPx,
        baseGapPx,
      );

      results.push({
        event: item.event,
        startMinutes: item.startMinutes,
        endMinutes: item.endMinutes,
        column: item.column,
        totalColumns,
        colSpan,
        isOverlapped: totalColumns > 1,
        topPx: item.topPx,
        heightPx: item.heightPx,
        leftCss,
        widthCss,
      });
    }
  }

  return results;
}
