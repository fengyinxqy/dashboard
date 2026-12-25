<script setup lang="ts">
import type { InsightsTimeExecutionDay, InsightsTimeExecutionTrend } from '@dashboard/shared';
import { Calendar, Info } from 'lucide-vue-next';
import { NButton, NTag } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import { formatDuration, getDayStateLabel } from './formatters';

const props = defineProps<{
  days: InsightsTimeExecutionDay[];
  trend: InsightsTimeExecutionTrend;
  selectedDate?: string | null;
  unrecordedCount: number;
  beforeCoverageCount: number;
}>();

const emit = defineEmits<{
  'select-date': [date: string];
}>();

const activeDate = ref<string | null>(props.selectedDate ?? null);

watch(
  () => props.selectedDate,
  (val) => {
    if (val) activeDate.value = val;
  },
);

const visibleDays = computed(() => {
  // 最多在柱图中同屏展示最近 14 天，避免 30 天以上极窄柱子难以点按
  if (props.days.length <= 14) return props.days;
  return props.days.slice(-14);
});

const hiddenLeadingCount = computed(() => Math.max(0, props.days.length - visibleDays.value.length));

const recordedVisibleDays = computed(() =>
  visibleDays.value.filter((d) => d.state === 'recorded'),
);

const maxMinutes = computed(() => {
  const peak = recordedVisibleDays.value.reduce((acc, day) => {
    return Math.max(acc, day.planned_minutes_total ?? 0, day.focus_minutes_total ?? 0);
  }, 0);
  return Math.max(60, peak);
});

watch(
  visibleDays,
  (list) => {
    if (activeDate.value && list.some((d) => d.date === activeDate.value)) return;
    const latestRecorded = [...list].reverse().find((d) => d.state === 'recorded');
    activeDate.value = latestRecorded?.date ?? list[list.length - 1]?.date ?? null;
  },
  { immediate: true },
);

const activeDay = computed<InsightsTimeExecutionDay | null>(() => {
  if (!activeDate.value) return null;
  return props.days.find((d) => d.date === activeDate.value) ?? null;
});

function barHeightPx(minutes: number | null): number {
  if (minutes === null || minutes <= 0) return 3;
  return Math.max(6, Math.round((minutes / maxMinutes.value) * 116));
}

function handleTapDay(day: InsightsTimeExecutionDay): void {
  activeDate.value = day.date;
}

function handleOpenDay(date: string): void {
  emit('select-date', date);
}
</script>

<template>
  <section class="sub-panel" aria-label="每日计划与有效专注趋势">
    <header class="sub-panel-head">
      <div class="head-left">
        <h3 class="sub-panel-title">每日趋势 · 计划 vs 个人有效专注</h3>
        <NTag v-if="!trend.daily_trend_enabled" size="tiny" type="warning" :bordered="false">
          趋势已禁用
        </NTag>
        <NTag
          v-else-if="trend.long_range_trend_required && !trend.long_range_trend_enabled"
          size="tiny"
          type="warning"
          :bordered="false"
        >
          长周期趋势已禁用
        </NTag>
      </div>
      <div class="legend-group" aria-hidden="true">
        <span class="legend-item">
          <span class="legend-swatch swatch-planned" />
          计划时长
        </span>
        <span class="legend-item">
          <span class="legend-swatch swatch-focus" />
          有效专注
        </span>
        <span class="legend-item">
          <span class="legend-swatch swatch-missing" />
          无记录（非 0）
        </span>
      </div>
    </header>

    <!-- 趋势禁用态 -->
    <div v-if="!trend.daily_trend_enabled" class="disabled-box" role="status">
      <Info :size="15" class="disabled-icon" aria-hidden="true" />
      <div class="disabled-body">
        <div class="disabled-title">每日趋势暂不可用</div>
        <p class="disabled-desc">
          {{ trend.daily_trend_disabled_reason ?? '历史记录不足，已禁用趋势展示。' }}
        </p>
      </div>
    </div>

    <template v-else>
      <div
        v-if="unrecordedCount > 0 || beforeCoverageCount > 0 || hiddenLeadingCount > 0"
        class="chart-note"
      >
        <span v-if="unrecordedCount > 0 || beforeCoverageCount > 0">
          区间含
          <template v-if="beforeCoverageCount > 0">{{ beforeCoverageCount }} 天早于历史起点</template>
          <template v-if="beforeCoverageCount > 0 && unrecordedCount > 0">、</template>
          <template v-if="unrecordedCount > 0">{{ unrecordedCount }} 天无记录</template>，以斜纹占位区分（不记作 0）。
        </span>
        <span v-if="hiddenLeadingCount > 0">
          图中展示最近 14 天以便点按，汇总指标覆盖全部 {{ days.length }} 天。
        </span>
      </div>

      <div class="bar-chart-wrap">
        <div class="bar-chart-grid tabular-nums" role="list" aria-label="每日柱状对照">
          <button
            v-for="day in visibleDays"
            :key="day.date"
            type="button"
            role="listitem"
            class="bar-day-col"
            :class="{
              active: activeDate === day.date,
              missing: day.state !== 'recorded',
            }"
            :aria-pressed="activeDate === day.date"
            :aria-label="
              day.state === 'recorded'
                ? `${day.date} 计划 ${formatDuration(day.planned_minutes_total)}，有效专注 ${formatDuration(day.focus_minutes_total)}`
                : `${day.date} ${getDayStateLabel(day.state)}`
            "
            @click="handleTapDay(day)"
          >
            <span class="bar-day-val">
              {{ day.state === 'recorded' ? formatDuration(day.focus_minutes_total) : '无记录' }}
            </span>

            <span v-if="day.state === 'recorded'" class="bar-pair">
              <span
                class="bar-stick bar-planned"
                :class="{ zero: !day.planned_minutes_total }"
                :style="{ height: `${barHeightPx(day.planned_minutes_total)}px` }"
              />
              <span
                class="bar-stick bar-focus"
                :class="{ zero: !day.focus_minutes_total }"
                :style="{ height: `${barHeightPx(day.focus_minutes_total)}px` }"
              />
            </span>
            <span v-else class="bar-missing-slot" aria-hidden="true">
              <span class="missing-hatched" />
            </span>

            <span class="bar-day-label">{{ day.date.slice(5) }}</span>
          </button>
        </div>
      </div>

      <!-- 零悬停：点按后展示当日速览条 -->
      <div v-if="activeDay" class="day-inspector tabular-nums">
        <div class="inspector-main">
          <div class="inspector-date">
            <Calendar :size="13" aria-hidden="true" />
            <strong>{{ activeDay.date }}</strong>
            <NTag
              size="tiny"
              :bordered="false"
              :type="activeDay.state === 'recorded' ? 'info' : 'warning'"
            >
              {{ getDayStateLabel(activeDay.state) }}
            </NTag>
            <NTag
              v-if="activeDay.cross_midnight_focus_minutes && activeDay.cross_midnight_focus_minutes > 0"
              size="tiny"
              :bordered="false"
              type="success"
            >
              含跨日拆分 {{ formatDuration(activeDay.cross_midnight_focus_minutes) }}
            </NTag>
          </div>

          <div v-if="activeDay.state === 'recorded'" class="inspector-metrics">
            <span>计划 <strong>{{ formatDuration(activeDay.planned_minutes_total) }}</strong></span>
            <span>
              专注 <strong>{{ formatDuration(activeDay.focus_minutes_total) }}</strong>
              <template v-if="activeDay.standalone_focus_minutes">
                （含独立 {{ formatDuration(activeDay.standalone_focus_minutes) }}）
              </template>
            </span>
            <span>
              任务 <strong>{{ activeDay.tasks_completed }} / {{ activeDay.tasks_planned }}</strong>
            </span>
            <span v-if="activeDay.deferred_count && activeDay.deferred_count > 0" class="warn-text">
              延期 {{ activeDay.deferred_count }} 次
            </span>
          </div>
          <div v-else class="inspector-metrics muted">
            当日属于「{{ getDayStateLabel(activeDay.state) }}」，不计入分母且不记作 0。
          </div>
        </div>

        <NButton
          v-if="activeDay.state === 'recorded'"
          size="tiny"
          secondary
          @click="handleOpenDay(activeDay.date)"
        >
          查看当日明细
        </NButton>
      </div>
    </template>
  </section>
</template>

<style scoped>
.sub-panel {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sub-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sub-panel-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.legend-group {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--text-muted);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.legend-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  display: inline-block;
}

.swatch-planned {
  background: var(--border-strong);
}

.swatch-focus {
  background: var(--accent);
}

.swatch-missing {
  background: repeating-linear-gradient(
    -45deg,
    var(--border-subtle),
    var(--border-subtle) 2px,
    transparent 2px,
    transparent 5px
  );
  border: 1px dashed var(--border-strong);
}

.disabled-box {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 16px 14px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-strong);
  background: var(--bg-surface);
}

.disabled-icon {
  color: var(--warning);
  flex-shrink: 0;
  margin-top: 2px;
}

.disabled-body {
  min-width: 0;
}

.disabled-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.disabled-desc {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.chart-note {
  font-size: 11.5px;
  color: var(--warning);
  line-height: 1.5;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.bar-chart-wrap {
  width: 100%;
  overflow-x: auto;
  padding-bottom: 2px;
}

.bar-chart-grid {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  min-height: 170px;
  padding: 10px 2px 4px;
}

.bar-day-col {
  flex: 1 0 46px;
  min-width: 46px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 6px 4px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease;
}

.bar-day-col:hover,
.bar-day-col.active {
  background: var(--bg-surface);
  border-color: var(--accent-border);
}

.bar-day-col.missing {
  opacity: 0.82;
}

.bar-day-val {
  font-size: 10.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.bar-pair {
  height: 118px;
  display: flex;
  align-items: flex-end;
  gap: 4px;
}

.bar-stick {
  width: 12px;
  border-radius: 4px 4px 2px 2px;
  transition: height 0.2s ease;
}

.bar-planned {
  background: var(--border-strong);
}

.bar-focus {
  background: var(--accent);
}

.bar-stick.zero {
  opacity: 0.45;
}

.bar-missing-slot {
  height: 118px;
  width: 28px;
  display: flex;
  align-items: flex-end;
}

.missing-hatched {
  width: 100%;
  height: 36px;
  border-radius: 4px;
  border: 1px dashed var(--border-strong);
  background: repeating-linear-gradient(
    -45deg,
    var(--border-subtle),
    var(--border-subtle) 3px,
    transparent 3px,
    transparent 7px
  );
}

.bar-day-label {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.day-inspector {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.inspector-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.inspector-date {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--text-primary);
}

.inspector-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.inspector-metrics strong {
  color: var(--text-primary);
}

.inspector-metrics.muted {
  color: var(--text-muted);
}

.warn-text {
  color: var(--warning);
  font-weight: 500;
}

@media (prefers-reduced-motion: reduce) {
  .bar-day-col,
  .bar-stick {
    transition: none;
  }
}
</style>
