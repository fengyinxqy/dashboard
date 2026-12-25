<script setup lang="ts">
import type { InsightsPeriodResponse } from '@dashboard/shared';
import { Bot, CheckCircle2, Flame, Timer } from 'lucide-vue-next';
import { NSkeleton, NTag } from 'naive-ui';
import { computed } from 'vue';
import type { InsightsDetailTabId } from '@/modules/insights/registry';
import {
  describeComparisonReasons,
  formatDeltaText,
  formatDurationMinutes,
  formatRatePercent,
} from '@/utils/insights';

const props = defineProps<{
  data: InsightsPeriodResponse | null;
  loading: boolean;
}>();

const emit = defineEmits<{
  'jump-tab': [tabId: InsightsDetailTabId];
}>();

const facts = computed(() => props.data?.period.facts ?? null);
const comparison = computed(() => props.data?.period.comparison ?? null);
const deltas = computed(() =>
  comparison.value?.eligible ? comparison.value.deltas : null,
);

const comparisonDisabledNote = computed(() => {
  if (!comparison.value || comparison.value.eligible) return '';
  return describeComparisonReasons(comparison.value.reasons);
});

const taskDelta = computed(() => {
  if (!deltas.value) {
    return { text: '暂不可环比', tone: 'flat' as const, title: comparisonDisabledNote.value };
  }
  const rateDelta = deltas.value.task_completion_rate;
  const formatted =
    rateDelta.delta !== null
      ? formatDeltaText(rateDelta)
      : formatDeltaText(deltas.value.tasks_completed_days);
  return { ...formatted, title: '' };
});

const focusDelta = computed(() => {
  if (!deltas.value) {
    return { text: '暂不可环比', tone: 'flat' as const, title: comparisonDisabledNote.value };
  }
  return { ...formatDeltaText(deltas.value.focus_minutes_total), title: '' };
});

const habitDelta = computed(() => {
  if (!deltas.value) {
    return { text: '暂不可环比', tone: 'flat' as const, title: comparisonDisabledNote.value };
  }
  const quotaDelta = deltas.value.habit_quota_rate;
  const formatted =
    quotaDelta.delta !== null
      ? formatDeltaText(quotaDelta)
      : formatDeltaText(deltas.value.habit_checkins);
  return { ...formatted, title: '' };
});

const aiDelta = computed(() => {
  if (!deltas.value) {
    return { text: '暂不可环比', tone: 'flat' as const, title: comparisonDisabledNote.value };
  }
  const cycleDelta = deltas.value.ai_cycle_median_minutes;
  const formatted =
    cycleDelta.delta !== null
      ? formatDeltaText(cycleDelta, { invertSentiment: true })
      : formatDeltaText(deltas.value.ai_archived_deliveries);
  return { ...formatted, title: '' };
});
</script>

<template>
  <section class="kpi-grid" aria-label="核心周期摘要">
    <template v-if="loading && !facts">
      <div v-for="i in 4" :key="i" class="surface-card kpi-card kpi-skeleton">
        <NSkeleton text style="width: 45%" />
        <NSkeleton text :repeat="1" style="height: 28px; width: 65%; margin-top: 6px" />
        <NSkeleton text style="width: 80%; margin-top: 10px" />
      </div>
    </template>

    <template v-else-if="facts">
      <!-- 1. 任务完成量 -->
      <button
        type="button"
        class="surface-card kpi-card"
        @click="emit('jump-tab', 'time')"
      >
        <div class="kpi-head">
          <span class="kpi-label">
            <CheckCircle2 :size="14" class="kpi-icon" aria-hidden="true" />
            任务完成
          </span>
          <NTag size="small" :bordered="false" type="primary" round class="tabular-nums">
            {{ formatRatePercent(facts.task_completion_rate) }}
          </NTag>
        </div>

        <div class="kpi-value-row tabular-nums">
          <span class="kpi-value">
            {{ facts.tasks_completed_days !== null ? facts.tasks_completed_days : '—' }}
          </span>
          <span class="kpi-sub-metric">
            / {{ facts.tasks_planned_days !== null ? facts.tasks_planned_days : '—' }} 项计划日次
          </span>
        </div>

        <div class="kpi-footer tabular-nums">
          <span :class="`delta-${taskDelta.tone}`" :title="taskDelta.title || undefined">
            {{ taskDelta.text }}
          </span>
          <span>
            延期 {{ facts.deferred_task_days ?? '—' }} · 去重完成
            {{ facts.unique_tasks_completed ?? '—' }}
          </span>
        </div>
      </button>

      <!-- 2. 个人有效专注 -->
      <button
        type="button"
        class="surface-card kpi-card"
        @click="emit('jump-tab', 'time')"
      >
        <div class="kpi-head">
          <span class="kpi-label">
            <Timer :size="14" class="kpi-icon" aria-hidden="true" />
            个人有效专注
          </span>
          <NTag size="small" :bordered="false" round>不含 AI 耗时</NTag>
        </div>

        <div class="kpi-value-row tabular-nums">
          <span class="kpi-value">{{ formatDurationMinutes(facts.focus_minutes_total) }}</span>
          <span class="kpi-sub-metric">
            计划 {{ formatDurationMinutes(facts.planned_task_minutes) }}
          </span>
        </div>

        <div class="kpi-footer tabular-nums">
          <span :class="`delta-${focusDelta.tone}`" :title="focusDelta.title || undefined">
            {{ focusDelta.text }}
          </span>
          <span>专注比 {{ formatRatePercent(facts.focus_ratio) }}</span>
        </div>
      </button>

      <!-- 3. 习惯达成率 -->
      <button
        type="button"
        class="surface-card kpi-card"
        @click="emit('jump-tab', 'habits')"
      >
        <div class="kpi-head">
          <span class="kpi-label">
            <Flame :size="14" class="kpi-icon" aria-hidden="true" />
            习惯达成率
          </span>
          <NTag size="small" :bordered="false" type="success" round class="tabular-nums">
            打卡 {{ facts.habit_checkins ?? '—' }} 次
          </NTag>
        </div>

        <div class="kpi-value-row tabular-nums">
          <span class="kpi-value">{{ formatRatePercent(facts.habit_quota.rate) }}</span>
          <span class="kpi-sub-metric">
            <template v-if="facts.habit_quota.expected !== null">
              {{ facts.habit_quota.done ?? 0 }} / {{ facts.habit_quota.expected }} 应打卡配额
            </template>
            <template v-else>暂无应打卡配额</template>
          </span>
        </div>

        <div class="kpi-footer tabular-nums">
          <span :class="`delta-${habitDelta.tone}`" :title="habitDelta.title || undefined">
            {{ habitDelta.text }}
          </span>
          <span>
            <template v-if="facts.habit_quota.rate.null_reason === 'zero_denominator'">
              无应打卡分母（不记 0%）
            </template>
            <template v-else>
              已记录 {{ facts.recorded_days }} 天
            </template>
          </span>
        </div>
      </button>

      <!-- 4. AI 委派交付 -->
      <button
        type="button"
        class="surface-card kpi-card"
        @click="emit('jump-tab', 'ai')"
      >
        <div class="kpi-head">
          <span class="kpi-label">
            <Bot :size="14" class="kpi-icon kpi-icon-ai" aria-hidden="true" />
            AI 委派交付
          </span>
          <span class="tag-ai">独立统计</span>
        </div>

        <div class="kpi-value-row tabular-nums">
          <span class="kpi-value">
            {{ facts.ai.archived_deliveries !== null ? `${facts.ai.archived_deliveries} 项` : '—' }}
          </span>
          <span class="kpi-sub-metric">
            中位 {{ formatDurationMinutes(facts.ai.cycle_median_minutes) }}
          </span>
        </div>

        <div class="kpi-footer tabular-nums">
          <span :class="`delta-${aiDelta.tone}`" :title="aiDelta.title || undefined">
            {{ aiDelta.text }}
          </span>
          <span>收回 {{ facts.ai.returned_events ?? '—' }} 项</span>
        </div>
      </button>
    </template>
  </section>
</template>

<style scoped>
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--section-gap);
  margin-bottom: var(--section-gap);
}

.kpi-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--card-pad-y) var(--card-pad-x);
  text-align: left;
  width: 100%;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.kpi-skeleton {
  cursor: default;
}

.kpi-card:not(.kpi-skeleton):hover {
  border-color: var(--accent-border);
  box-shadow: var(--shadow-card), 0 0 0 1px var(--accent-soft);
}

.kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.kpi-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.kpi-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.kpi-icon-ai {
  color: var(--ai-hue);
}

.tag-ai {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--ai-soft);
  color: var(--ai-hue);
  border: 1px solid var(--ai-border);
  white-space: nowrap;
}

.kpi-value-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.kpi-value {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.15;
  color: var(--text-primary);
}

.kpi-sub-metric {
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 500;
}

.kpi-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 7px;
  border-top: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-muted);
}

.delta-up {
  color: var(--success);
  font-weight: 600;
}

.delta-down {
  color: var(--warning);
  font-weight: 600;
}

.delta-flat {
  color: var(--text-muted);
  font-weight: 500;
}

@media (max-width: 960px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .kpi-grid {
    gap: 10px;
  }

  .kpi-card {
    padding: 11px 12px;
  }

  .kpi-head {
    flex-wrap: wrap;
    gap: 4px 6px;
  }

  .kpi-label {
    font-size: 12px;
    white-space: nowrap;
  }

  .kpi-value {
    font-size: 20px;
  }
}
</style>
