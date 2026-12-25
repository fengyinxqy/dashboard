<script setup lang="ts">
import type { WeeklyReportSuggestion } from '@dashboard/shared';
import { ChevronDown, ChevronUp, ShieldCheck } from 'lucide-vue-next';
import { NButton } from 'naive-ui';
import { ref, watch } from 'vue';
import {
  describeNullReason,
  formatInterval,
  formatSnapshotDelta,
  formatSnapshotFraction,
  formatSnapshotValue,
} from './formatters';

const props = withDefaults(
  defineProps<{
    suggestion: WeeklyReportSuggestion;
    index: number;
    forceExpanded?: boolean | null;
  }>(),
  {
    forceExpanded: null,
  },
);

const evidenceExpanded = ref(false);

watch(
  () => props.forceExpanded,
  (val) => {
    if (typeof val === 'boolean') {
      evidenceExpanded.value = val;
    }
  },
  { immediate: true },
);

function toggleEvidence(): void {
  evidenceExpanded.value = !evidenceExpanded.value;
}
</script>

<template>
  <article class="suggestion-card">
    <div class="suggestion-head">
      <div class="suggestion-title-wrap">
        <span class="suggestion-index tabular-nums">{{ String(index + 1).padStart(2, '0') }}</span>
        <h3 class="suggestion-title">{{ suggestion.title }}</h3>
      </div>

      <NButton
        size="tiny"
        quaternary
        class="evidence-toggle-btn"
        :aria-expanded="evidenceExpanded"
        @click="toggleEvidence"
      >
        <template #icon>
          <ChevronUp v-if="evidenceExpanded" :size="13" />
          <ChevronDown v-else :size="13" />
        </template>
        {{ evidenceExpanded ? '收起依据' : `查看依据（${suggestion.evidence.length} 项）` }}
      </NButton>
    </div>

    <p class="suggestion-text">{{ suggestion.text }}</p>

    <!-- Compact always-visible evidence chips (no hover required) -->
    <div class="evidence-chip-row tabular-nums" aria-label="引用指标摘要">
      <button
        v-for="item in suggestion.evidence"
        :key="item.metric"
        type="button"
        class="evidence-chip"
        :aria-expanded="evidenceExpanded"
        @click="toggleEvidence"
      >
        <span class="chip-label">{{ item.label }}</span>
        <strong class="chip-val">
          {{ formatSnapshotValue(item.value, item.unit, item.metric) }}
        </strong>
        <span
          v-if="item.delta !== null"
          class="chip-delta"
          :class="`tone-${formatSnapshotDelta(item).tone}`"
        >
          {{ formatSnapshotDelta(item).text }}
        </span>
      </button>
    </div>

    <!-- Expandable verifiable evidence snapshot table -->
    <div v-if="evidenceExpanded" class="evidence-detail">
      <div class="evidence-detail-head">
        <ShieldCheck :size="13" class="verified-icon" aria-hidden="true" />
        <span>服务端核实快照（比较区间 · 指标 · 数值）</span>
      </div>

      <div class="evidence-list tabular-nums">
        <div
          v-for="item in suggestion.evidence"
          :key="item.metric"
          class="evidence-row"
        >
          <div class="ev-metric-col">
            <span class="ev-label">{{ item.label }}</span>
            <span class="ev-key">{{ item.metric }}</span>
          </div>

          <div class="ev-data-grid">
            <div class="ev-cell">
              <span class="ev-cell-label">本期区间</span>
              <span class="ev-cell-val">{{ formatInterval(item.current_interval) }}</span>
            </div>

            <div class="ev-cell">
              <span class="ev-cell-label">本期数值</span>
              <span class="ev-cell-val strong">
                {{ formatSnapshotValue(item.value, item.unit, item.metric) }}
                <span v-if="formatSnapshotFraction(item)" class="ev-fraction">
                  （{{ formatSnapshotFraction(item) }}）
                </span>
                <span v-else-if="item.value === null" class="ev-null-reason">
                  {{ describeNullReason(item.null_reason) }}
                </span>
              </span>
            </div>

            <div class="ev-cell">
              <span class="ev-cell-label">比较区间</span>
              <span class="ev-cell-val">{{ formatInterval(item.previous_interval) }}</span>
            </div>

            <div class="ev-cell">
              <span class="ev-cell-label">上期数值 / 变化</span>
              <span class="ev-cell-val">
                <span>
                  {{
                    item.previous_interval
                      ? formatSnapshotValue(item.previous_value, item.unit, item.metric)
                      : '暂不可比'
                  }}
                </span>
                <span
                  v-if="item.delta !== null"
                  class="ev-delta-badge"
                  :class="`tone-${formatSnapshotDelta(item).tone}`"
                >
                  {{ formatSnapshotDelta(item).text }}
                </span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.suggestion-card {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.suggestion-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.suggestion-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.suggestion-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--ai-soft);
  color: var(--ai-hue);
  border: 1px solid var(--ai-border);
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}

.suggestion-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.evidence-toggle-btn {
  flex-shrink: 0;
}

.suggestion-text {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.evidence-chip-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.evidence-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.evidence-chip:hover {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}

.chip-label {
  color: var(--text-muted);
}

.chip-val {
  color: var(--text-primary);
  font-weight: 600;
}

.chip-delta,
.ev-delta-badge {
  font-weight: 600;
}

.tone-up {
  color: var(--success);
}

.tone-down {
  color: var(--warning);
}

.tone-flat {
  color: var(--text-muted);
}

.evidence-detail {
  margin-top: 2px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.evidence-detail-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.verified-icon {
  color: var(--success);
  flex-shrink: 0;
}

.evidence-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.evidence-row {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ev-metric-col {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 5px;
  border-bottom: 1px dashed var(--border-subtle);
}

.ev-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.ev-key {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.ev-data-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.ev-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ev-cell-label {
  font-size: 11px;
  color: var(--text-muted);
}

.ev-cell-val {
  font-size: 12px;
  color: var(--text-primary);
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px;
  overflow-wrap: anywhere;
}

.ev-cell-val.strong {
  font-weight: 600;
}

.ev-fraction,
.ev-null-reason {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

@media (max-width: 960px) {
  .ev-data-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 600px) {
  .ev-data-grid {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}
</style>
