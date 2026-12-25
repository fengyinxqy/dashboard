<script setup lang="ts">
import { AlertCircle, ArrowRight, CalendarDays, RefreshCw, Sparkles } from 'lucide-vue-next';
import { NButton, NSelect, NSkeleton, NTag } from 'naive-ui';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import {
  addUtcDays,
  type AnnualHeatmapGrid,
  describeDayState,
  formatDurationMinutes,
  getWeekdayCn,
  type HeatmapCell,
  type HeatmapMetric,
  isLeapYear,
} from '@/utils/insights';

const props = defineProps<{
  year: number;
  availableYears: number[];
  metric: HeatmapMetric;
  grid: AnnualHeatmapGrid;
  selectedDate: string;
  selectedCell: HeatmapCell | null;
  loading: boolean;
  error: string | null;
  serverToday: string;
}>();

const emit = defineEmits<{
  'update:year': [year: number];
  'update:metric': [metric: HeatmapMetric];
  'select-date': [date: string];
  'open-day': [date: string];
  retry: [];
}>();

const metricOptions: Array<{ key: HeatmapMetric; label: string }> = [
  { key: 'overall', label: '综合' },
  { key: 'focus', label: '专注' },
  { key: 'tasks', label: '任务' },
  { key: 'habits', label: '习惯' },
];

const yearSelectOptions = computed(() => {
  const currentYear = Number(props.serverToday.slice(0, 4));
  return props.availableYears.map((y) => {
    const tags: string[] = [];
    if (y === currentYear) tags.push('当前');
    if (isLeapYear(y)) tags.push('闰年·含 2/29');
    return {
      value: y,
      label: tags.length > 0 ? `${y} 年（${tags.join(' · ')}）` : `${y} 年`,
    };
  });
});

const selectedDayMeta = computed(() => {
  const cell = props.selectedCell;
  if (!cell || !cell.date || !cell.dayState) return null;
  return {
    date: cell.date,
    weekday: getWeekdayCn(cell.date),
    stateInfo: describeDayState(cell.dayState),
    dayState: cell.dayState,
    isLeapDay: cell.isLeapDay,
    fact: cell.fact,
  };
});

const scrollContainerRef = ref<HTMLElement | null>(null);

const activeFocusDate = computed<string>(() => {
  if (props.grid.dayMap.has(props.selectedDate)) return props.selectedDate;
  return `${props.year}-01-01`;
});

function scrollCellIntoHorizontalView(date: string, behavior: ScrollBehavior = 'auto'): void {
  const container = scrollContainerRef.value;
  if (!container || container.scrollWidth <= container.clientWidth) return;
  const btn = container.querySelector<HTMLElement>(`[data-date="${date}"]`);
  if (!btn) return;
  const containerRect = container.getBoundingClientRect();
  const btnRect = btn.getBoundingClientRect();
  if (btnRect.width === 0 || containerRect.width === 0) return;
  const padding = 28;
  if (btnRect.left < containerRect.left + padding) {
    const delta = btnRect.left - (containerRect.left + padding);
    container.scrollTo({ left: Math.max(0, container.scrollLeft + delta), behavior });
  } else if (btnRect.right > containerRect.right - padding) {
    const delta = btnRect.right - (containerRect.right - padding);
    container.scrollTo({ left: container.scrollLeft + delta, behavior });
  }
}

watch(
  () => [props.loading, props.year, props.selectedDate] as const,
  ([isLoading, , date]) => {
    if (isLoading || !date) return;
    void nextTick(() => {
      scrollCellIntoHorizontalView(date);
    });
  },
);

onMounted(() => {
  if (!props.loading && props.selectedDate) {
    void nextTick(() => {
      scrollCellIntoHorizontalView(props.selectedDate);
    });
  }
});

function handleCellClick(cell: HeatmapCell): void {
  if (cell.pad || !cell.date) return;
  if (props.selectedDate === cell.date) {
    emit('open-day', cell.date);
  } else {
    emit('select-date', cell.date);
  }
}

function handleCellKeydown(e: KeyboardEvent, cell: HeatmapCell): void {
  if (cell.pad || !cell.date) return;
  const minDate = `${props.year}-01-01`;
  const maxDate = `${props.year}-12-31`;
  let nextDate: string | null = null;

  switch (e.key) {
    case 'ArrowUp':
      nextDate = addUtcDays(cell.date, -1);
      break;
    case 'ArrowDown':
      nextDate = addUtcDays(cell.date, 1);
      break;
    case 'ArrowLeft':
      nextDate = addUtcDays(cell.date, -7);
      break;
    case 'ArrowRight':
      nextDate = addUtcDays(cell.date, 7);
      break;
    case 'Home':
      nextDate = minDate;
      break;
    case 'End':
      nextDate = maxDate;
      break;
    case 'Enter':
    case ' ':
      e.preventDefault();
      emit('open-day', cell.date);
      return;
    default:
      return;
  }

  e.preventDefault();
  if (nextDate < minDate) nextDate = minDate;
  if (nextDate > maxDate) nextDate = maxDate;
  emit('select-date', nextDate);

  void nextTick(() => {
    scrollCellIntoHorizontalView(nextDate);
    const target = scrollContainerRef.value?.querySelector<HTMLButtonElement>(
      `[data-date="${nextDate}"]`,
    );
    target?.focus();
  });
}

function handleJumpLeapDay(): void {
  if (!props.grid.leapDayDate) return;
  emit('open-day', props.grid.leapDayDate);
}
</script>

<template>
  <section class="surface-card heatmap-card" aria-label="年度活跃热力图">
    <div class="card-header">
      <div class="card-title-wrap">
        <h2 class="card-title">
          <CalendarDays :size="15" class="title-icon" aria-hidden="true" />
          {{ year }} 年度活跃热力图
        </h2>
        <NTag size="small" :bordered="false" round>
          独立年份 {{ year }} · 不随上方筛选联动
        </NTag>
      </div>

      <div class="card-tools">
        <NButton
          v-if="grid.isLeapYear && grid.leapDayDate"
          size="small"
          secondary
          type="warning"
          @click="handleJumpLeapDay"
        >
          <template #icon><Sparkles :size="13" /></template>
          查看 {{ year }}-02-29 闰日
        </NButton>

        <NSelect
          :value="year"
          :options="yearSelectOptions"
          size="small"
          class="year-select"
          aria-label="选择年度热力图年份"
          @update:value="(v: number) => emit('update:year', v)"
        />

        <div class="segmented-control" role="group" aria-label="热力图指标切换">
          <button
            v-for="opt in metricOptions"
            :key="opt.key"
            type="button"
            class="segmented-btn"
            :class="{ active: metric === opt.key }"
            :aria-pressed="metric === opt.key"
            @click="emit('update:metric', opt.key)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>
    </div>

    <!-- Isolated error state -->
    <div v-if="error" class="heatmap-error" role="alert">
      <AlertCircle :size="18" class="err-icon" aria-hidden="true" />
      <div class="err-body">
        <div class="err-title">{{ year }} 年热力图数据加载失败</div>
        <div class="err-desc">{{ error }}</div>
      </div>
      <NButton size="small" type="primary" secondary @click="emit('retry')">
        <template #icon><RefreshCw :size="13" /></template>
        重试
      </NButton>
    </div>

    <!-- Loading skeleton (prevents stale year residue during year switch) -->
    <div v-else-if="loading" class="heatmap-loading" aria-busy="true">
      <NSkeleton height="118px" :sharp="false" />
      <NSkeleton text style="width: 60%; margin-top: 10px" />
    </div>

    <!-- Calendar Grid -->
    <template v-else>
      <div class="hm-touch-hint">
        左右滑动查看全年 · 点按选中日期，再次点按查看明细（键盘方向键可移动，回车打开明细）
      </div>
      <div ref="scrollContainerRef" class="heatmap-scroll">
        <div
          class="heatmap-inner"
          :style="{ '--hm-weeks-count': String(grid.weeksCount) }"
        >
          <div class="hm-months" aria-hidden="true">
            <span />
            <span
              v-for="(label, idx) in grid.monthLabels"
              :key="idx"
              class="hm-month-cell"
            >
              {{ label }}
            </span>
          </div>

          <div class="hm-body">
            <div class="hm-weekdays" aria-hidden="true">
              <span>一</span>
              <span />
              <span>三</span>
              <span />
              <span>五</span>
              <span />
              <span>日</span>
            </div>

            <div class="hm-weeks" role="grid" :aria-label="`${year} 年每日活跃格子`">
              <div
                v-for="(week, wIdx) in grid.weeks"
                :key="wIdx"
                class="hm-col"
                role="row"
              >
                <template v-for="(cell, rIdx) in week" :key="cell.date ?? `pad-${wIdx}-${rIdx}`">
                  <span
                    v-if="cell.pad"
                    class="hm-cell"
                    data-state="pad"
                    aria-hidden="true"
                  />
                  <button
                    v-else
                    type="button"
                    class="hm-cell"
                    :class="{
                      selected: cell.date === selectedDate,
                      'is-leap-day': cell.isLeapDay,
                    }"
                    :tabindex="cell.date === activeFocusDate ? 0 : -1"
                    :data-state="cell.visualState"
                    :data-date="cell.date"
                    :title="cell.ariaLabel"
                    :aria-label="cell.ariaLabel"
                    :aria-pressed="cell.date === selectedDate"
                    @click="handleCellClick(cell)"
                    @keydown="handleCellKeydown($event, cell)"
                  />
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Legend + Year Stats -->
      <div class="hm-legend-row tabular-nums">
        <span class="hm-summary-hint">
          {{ year }} 全年 {{ grid.totalDays }} 天：已记录 {{ grid.counts.recorded }} 天（活跃
          {{ grid.counts.active }} · 零值 {{ grid.counts.zero }}）· 缺失
          {{ grid.counts.missing }} · 未来 {{ grid.counts.future }}
        </span>

        <div class="hm-legend-items" aria-label="热力图图例">
          <span class="legend-pair">
            <span class="legend-swatch swatch-future" />
            未来
          </span>
          <span class="legend-pair">
            <span class="legend-swatch swatch-missing" />
            缺失
          </span>
          <span class="legend-pair">
            <span class="legend-swatch swatch-zero" />
            0
          </span>
          <span class="legend-pair">
            低
            <span class="legend-swatch swatch-l1" />
            <span class="legend-swatch swatch-l2" />
            <span class="legend-swatch swatch-l3" />
            <span class="legend-swatch swatch-l4" />
            高
          </span>
        </div>
      </div>

      <!-- Zero-Hover Selected Day Inspection Strip -->
      <div v-if="selectedDayMeta" class="hm-selected-bar">
        <div class="hm-selected-info">
          <span class="hm-selected-date tabular-nums">
            已选：{{ selectedDayMeta.date }}（{{ selectedDayMeta.weekday }}）
          </span>
          <NTag
            v-if="selectedDayMeta.isLeapDay"
            size="small"
            type="warning"
            :bordered="false"
            round
          >
            闰日
          </NTag>

          <div class="hm-selected-metrics tabular-nums">
            <template v-if="selectedDayMeta.dayState === 'future'">
              <NTag size="small" :bordered="false" round>未来日期 · 不参与分母</NTag>
            </template>
            <template
              v-else-if="
                selectedDayMeta.dayState === 'before_coverage' ||
                selectedDayMeta.dayState === 'unrecorded'
              "
            >
              <NTag size="small" type="warning" :bordered="false" round>
                {{ selectedDayMeta.stateInfo.label }} · 未知（不记作 0）
              </NTag>
            </template>
            <template v-else-if="selectedDayMeta.fact">
              <span>
                完成任务
                <strong>{{ selectedDayMeta.fact.tasks_completed ?? 0 }}</strong>/{{
                  selectedDayMeta.fact.tasks_planned ?? 0
                }}
              </span>
              <span>
                个人专注
                <strong>{{ formatDurationMinutes(selectedDayMeta.fact.focus_minutes_total) }}</strong>
              </span>
              <span>
                习惯打卡
                <strong>{{ selectedDayMeta.fact.habit_checkins_raw ?? 0 }} 次</strong>
              </span>
            </template>
          </div>
        </div>

        <NButton
          size="small"
          type="primary"
          secondary
          class="open-day-btn"
          @click="emit('open-day', selectedDayMeta.date)"
        >
          查看当日明细
          <template #icon><ArrowRight :size="13" /></template>
        </NButton>
      </div>
    </template>
  </section>
</template>

<style scoped>
.heatmap-card {
  padding: var(--card-pad-y) var(--card-pad-x);
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.card-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.title-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.card-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.year-select {
  width: 196px;
}

.heatmap-loading {
  padding: 6px 0;
}

.heatmap-error {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.25);
}

.err-icon {
  color: var(--danger);
  flex-shrink: 0;
}

.err-body {
  flex: 1;
  min-width: 0;
}

.err-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.err-desc {
  font-size: 12px;
  color: var(--text-secondary);
}

.hm-touch-hint {
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 6px;
}

.heatmap-scroll {
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-x pan-y;
}

.heatmap-inner {
  min-width: calc(30px + var(--hm-weeks-count, 53) * 13px + 8px);
  padding: 2px 8px 8px 0;
}

.hm-months {
  display: grid;
  grid-template-columns: 26px repeat(var(--hm-weeks-count, 53), minmax(10px, 1fr));
  gap: 3px;
  margin-bottom: 4px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.hm-month-cell {
  white-space: nowrap;
  overflow: visible;
}

.hm-body {
  display: grid;
  grid-template-columns: 26px 1fr;
  gap: 4px;
  align-items: start;
}

.hm-weekdays {
  display: grid;
  grid-template-rows: repeat(7, 11px);
  gap: 3px;
  font-size: 10px;
  color: var(--text-muted);
  line-height: 11px;
}

.hm-weeks {
  display: grid;
  grid-template-columns: repeat(var(--hm-weeks-count, 53), minmax(10px, 1fr));
  gap: 3px;
}

.hm-col {
  display: grid;
  grid-template-rows: repeat(7, 11px);
  gap: 3px;
}

.hm-cell {
  width: 100%;
  height: 11px;
  min-width: 10px;
  border-radius: 2.5px;
  border: 1px solid transparent;
  padding: 0;
  cursor: pointer;
  background: var(--hm-zero);
  transition:
    transform 0.1s ease,
    box-shadow 0.1s ease;
}

.hm-cell[data-state='zero'] {
  background: var(--hm-zero);
  border-color: var(--hm-zero-border);
}

.hm-cell[data-state='l1'] {
  background: var(--hm-l1);
}

.hm-cell[data-state='l2'] {
  background: var(--hm-l2);
}

.hm-cell[data-state='l3'] {
  background: var(--hm-l3);
}

.hm-cell[data-state='l4'] {
  background: var(--hm-l4);
}

.hm-cell[data-state='missing'] {
  background: var(--hm-missing-bg);
  border-color: var(--border-subtle);
}

.hm-cell[data-state='future'] {
  background: transparent;
  border: 1px dashed var(--hm-future-border);
}

.hm-cell[data-state='pad'] {
  visibility: hidden;
  pointer-events: none;
}

.hm-cell:not([data-state='pad']):hover {
  transform: scale(1.22);
  z-index: 2;
  position: relative;
}

.hm-cell.selected {
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 3.5px var(--accent);
  z-index: 3;
  position: relative;
}

.hm-cell.is-leap-day {
  box-shadow: inset 0 0 0 1.5px var(--warning);
}

.hm-cell.is-leap-day.selected {
  box-shadow:
    inset 0 0 0 1.5px var(--warning),
    0 0 0 2px var(--bg-surface),
    0 0 0 3.5px var(--accent);
}

.hm-legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.hm-summary-hint {
  min-width: 0;
}

.hm-legend-items {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.legend-pair {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.legend-swatch {
  width: 11px;
  height: 11px;
  border-radius: 2.5px;
  display: inline-block;
  border: 1px solid transparent;
}

.swatch-future {
  background: transparent;
  border: 1px dashed var(--hm-future-border);
}

.swatch-missing {
  background: var(--hm-missing-bg);
  border-color: var(--border-subtle);
}

.swatch-zero {
  background: var(--hm-zero);
  border-color: var(--hm-zero-border);
}

.swatch-l1 {
  background: var(--hm-l1);
}

.swatch-l2 {
  background: var(--hm-l2);
}

.swatch-l3 {
  background: var(--hm-l3);
}

.swatch-l4 {
  background: var(--hm-l4);
}

.hm-selected-bar {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.hm-selected-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  font-size: 12.5px;
  min-width: 0;
}

.hm-selected-date {
  font-weight: 700;
  color: var(--text-primary);
}

.hm-selected-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  color: var(--text-secondary);
  font-size: 12px;
}

@media (max-width: 767px) {
  .year-select {
    width: 100%;
  }

  .card-tools {
    width: 100%;
  }

  .card-tools .segmented-control {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
  }

  .heatmap-inner {
    min-width: calc(30px + var(--hm-weeks-count, 53) * 16px + 8px);
  }

  .hm-months {
    grid-template-columns: 26px repeat(var(--hm-weeks-count, 53), minmax(13px, 1fr));
  }

  .hm-weekdays {
    grid-template-rows: repeat(7, 14px);
    line-height: 14px;
  }

  .hm-weeks {
    grid-template-columns: repeat(var(--hm-weeks-count, 53), minmax(13px, 1fr));
  }

  .hm-col {
    grid-template-rows: repeat(7, 14px);
  }

  .hm-cell {
    height: 14px;
    min-width: 13px;
    border-radius: 3px;
  }

  .hm-selected-bar {
    flex-direction: column;
    align-items: stretch;
  }

  .open-day-btn {
    width: 100%;
  }
}
</style>
