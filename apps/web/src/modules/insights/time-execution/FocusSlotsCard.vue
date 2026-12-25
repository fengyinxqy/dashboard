<script setup lang="ts">
import type { InsightsFocusSlot, InsightsFocusSlotsSummary } from '@dashboard/shared';
import { Clock } from 'lucide-vue-next';
import { NEmpty, NTag } from 'naive-ui';
import { computed } from 'vue';
import { formatDuration } from './formatters';

const props = defineProps<{
  focusSlots: InsightsFocusSlotsSummary;
  pauseExcludedMinutes: number | null;
  timezone: string;
}>();

const isUnknown = computed(() => props.focusSlots.unknown_reason === 'no_recorded_days');

const hasAnyFocus = computed(
  () => !isUnknown.value && (props.focusSlots.slot_allocated_minutes ?? 0) > 0,
);

const peakSlot = computed<InsightsFocusSlot | null>(() => {
  if (!hasAnyFocus.value) return null;
  let best: InsightsFocusSlot | null = null;
  for (const slot of props.focusSlots.slots) {
    if ((slot.minutes ?? 0) > (best?.minutes ?? 0)) {
      best = slot;
    }
  }
  return best && (best.minutes ?? 0) > 0 ? best : null;
});

function barWidthPercent(slot: InsightsFocusSlot): number {
  if (!hasAnyFocus.value || !peakSlot.value || !peakSlot.value.minutes) return 0;
  const mins = slot.minutes ?? 0;
  if (mins <= 0) return 0;
  return Math.max(4, Math.round((mins / peakSlot.value.minutes) * 100));
}
</script>

<template>
  <section class="sub-panel" aria-label="高效专注时段分布">
    <header class="sub-panel-head">
      <div class="head-left">
        <Clock :size="14" class="head-icon" aria-hidden="true" />
        <h3 class="sub-panel-title">专注时段分布</h3>
      </div>
      <div class="head-tags tabular-nums">
        <NTag v-if="peakSlot" size="tiny" type="primary" :bordered="false">
          峰值：{{ peakSlot.label }} {{ peakSlot.range }}
        </NTag>
        <NTag
          v-if="pauseExcludedMinutes !== null && pauseExcludedMinutes > 0"
          size="tiny"
          :bordered="false"
        >
          已剔除暂停 {{ formatDuration(pauseExcludedMinutes) }}
        </NTag>
      </div>
    </header>

    <div v-if="isUnknown" class="empty-wrap">
      <NEmpty size="small" description="所选区间无已记录数据，无法统计专注时段（不记作 0）" />
    </div>

    <div v-else-if="!hasAnyFocus" class="empty-wrap">
      <NEmpty size="small" description="当前区间暂无已完成个人专注计时记录" />
    </div>

    <div v-else class="slot-list tabular-nums" role="list">
      <div
        v-for="slot in focusSlots.slots"
        :key="slot.key"
        role="listitem"
        class="slot-row"
        :class="{ peak: peakSlot?.key === slot.key, empty: !slot.minutes }"
      >
        <div class="slot-label-col">
          <span class="slot-name">{{ slot.label }}</span>
          <span class="slot-range">{{ slot.range }}</span>
        </div>

        <div class="slot-track" :aria-label="`${slot.label} ${slot.range} 占比 ${slot.share_percent ?? 0}%`">
          <div
            class="slot-fill"
            :class="{ peak: peakSlot?.key === slot.key }"
            :style="{ width: `${barWidthPercent(slot)}%` }"
          />
        </div>

        <div class="slot-val-col">
          <strong class="slot-mins">{{ formatDuration(slot.minutes) }}</strong>
          <span class="slot-pct">
            {{ slot.share_percent !== null && slot.minutes ? `${slot.share_percent}%` : '—' }}
          </span>
        </div>
      </div>
    </div>

    <footer class="slot-foot">
      <p class="slot-note">
        口径说明：按 {{ timezone }} 切分已完成个人专注区间，暂停时长自动剔除，跨午夜按自然日拆分；AI 委派耗时独立分账，不计入此分布。
      </p>
      <p v-if="focusSlots.snapshot_drift_minutes !== 0" class="slot-drift">
        注：历史复盘快照与实时专注会话存在 {{ formatDuration(Math.abs(focusSlots.snapshot_drift_minutes)) }} 差异（总览以复盘快照为准）。
      </p>
    </footer>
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
  gap: 6px;
}

.head-icon {
  color: var(--accent);
}

.sub-panel-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.head-tags {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.empty-wrap {
  padding: 20px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.slot-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.slot-row {
  display: grid;
  grid-template-columns: 108px minmax(0, 1fr) 86px;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}

.slot-row.empty {
  opacity: 0.58;
}

.slot-label-col {
  display: flex;
  align-items: baseline;
  gap: 5px;
  white-space: nowrap;
}

.slot-name {
  font-weight: 600;
  color: var(--text-primary);
}

.slot-range {
  font-size: 11px;
  color: var(--text-muted);
}

.slot-track {
  height: 9px;
  border-radius: 999px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  overflow: hidden;
}

.slot-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  opacity: 0.72;
  transition: width 0.2s ease;
}

.slot-fill.peak {
  opacity: 1;
}

.slot-val-col {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 6px;
  white-space: nowrap;
}

.slot-mins {
  font-size: 12px;
  color: var(--text-primary);
}

.slot-pct {
  font-size: 11px;
  color: var(--text-muted);
  min-width: 34px;
  text-align: right;
}

.slot-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.slot-note {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.slot-drift {
  margin: 0;
  font-size: 11.5px;
  color: var(--warning);
  line-height: 1.5;
}

@media (max-width: 480px) {
  .slot-row {
    grid-template-columns: 88px minmax(0, 1fr) 86px;
    gap: 6px;
  }

  .slot-label-col {
    gap: 3px;
  }

  .slot-range {
    font-size: 9.5px;
  }

  .slot-val-col {
    gap: 4px;
  }

  .slot-pct {
    min-width: 28px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .slot-fill {
    transition: none;
  }
}
</style>
