<script setup lang="ts">
import { FileText, Sparkles } from 'lucide-vue-next';
import { NButton, NTag } from 'naive-ui';
import { computed } from 'vue';
import type { InsightsModuleContext } from '@/modules/insights/registry';
import {
  describeComparisonReasons,
  formatDeltaText,
  formatDurationMinutes,
  formatRatePercent,
} from '@/utils/insights';

const props = defineProps<{
  context: InsightsModuleContext;
  reportExpanded: boolean;
  aiExpanded: boolean;
}>();

const emit = defineEmits<{
  'toggle-report': [];
  'toggle-ai': [];
}>();

const period = computed(() => props.context.periodResponse?.period ?? null);
const facts = computed(() => period.value?.facts ?? null);
const comparison = computed(() => period.value?.comparison ?? null);

const comparisonSummary = computed(() => {
  if (!comparison.value) return '暂无对比周期数据。';
  if (!comparison.value.eligible || !comparison.value.deltas) {
    return `暂不可直接环比：${describeComparisonReasons(comparison.value.reasons)}。`;
  }
  const focus = formatDeltaText(comparison.value.deltas.focus_minutes_total, { suffix: '' }).text;
  const taskRate = formatDeltaText(comparison.value.deltas.task_completion_rate, { suffix: '' }).text;
  const habitRate = formatDeltaText(comparison.value.deltas.habit_quota_rate, { suffix: '' }).text;
  return `个人专注 ${focus}，任务完成率 ${taskRate}，习惯达成率 ${habitRate}。`;
});
</script>

<template>
  <section class="surface-card report-card" aria-label="周期摘要周报与 AI 解读">
    <div class="report-top">
      <div class="title-wrap">
        <h2 class="card-title">
          <FileText :size="15" class="title-icon" aria-hidden="true" />
          周期摘要与周报
          <span v-if="period" class="period-range tabular-nums">
            （{{ period.start }} ~ {{ period.effective_end }}）
          </span>
        </h2>
        <NTag size="small" :bordered="false" round>本地只读聚合 · 离线可读</NTag>
      </div>

      <div class="tools">
        <NButton size="small" quaternary @click="emit('toggle-report')">
          {{ reportExpanded ? '收起周报摘要' : '展开周报摘要' }}
        </NButton>
        <NButton size="small" type="primary" secondary @click="emit('toggle-ai')">
          <template #icon><Sparkles :size="13" /></template>
          {{ aiExpanded ? '收起 AI 解读' : 'AI 解读（默认收起）' }}
        </NButton>
      </div>
    </div>

    <div v-if="reportExpanded" class="report-summary-grid tabular-nums">
      <template v-if="facts && facts.unknown_reason !== 'no_recorded_days'">
        <div class="report-block">
          <div class="block-label">周期成果</div>
          <p class="block-text">
            完成任务 <strong>{{ facts.tasks_completed_days ?? 0 }}/{{ facts.tasks_planned_days ?? 0 }}</strong> 日次
            （完成率 {{ formatRatePercent(facts.task_completion_rate) }}），个人有效专注
            <strong>{{ formatDurationMinutes(facts.focus_minutes_total) }}</strong>。
          </p>
        </div>

        <div class="report-block">
          <div class="block-label">较上期变化</div>
          <p class="block-text">{{ comparisonSummary }}</p>
        </div>

        <div class="report-block">
          <div class="block-label">习惯与复盘</div>
          <p class="block-text">
            习惯打卡 <strong>{{ facts.habit_checkins ?? 0 }}</strong> 次
            （配额达成率 {{ formatRatePercent(facts.habit_quota.rate) }}），完成复盘
            <strong>{{ facts.review.final_days ?? 0 }}</strong>/{{ facts.review.recorded_days }} 天。
          </p>
        </div>

        <div class="report-block">
          <div class="block-label">遗留与 AI 委派</div>
          <p class="block-text">
            延期结转 <strong>{{ facts.deferred_task_days ?? 0 }}</strong> 次，取消
            <strong>{{ facts.cancelled_task_days ?? 0 }}</strong> 次；AI 归档交付
            <strong>{{ facts.ai.archived_deliveries ?? 0 }}</strong> 项（独立于个人专注）。
          </p>
        </div>
      </template>

      <div v-else class="report-empty">
        当前所选区间无已记录日，基础周报不补零、不生成推断结论。
      </div>
    </div>

    <!-- AI Interpretation Panel (Collapsed by default per ARIE-39 decision #2 & #4) -->
    <div v-if="aiExpanded" class="ai-panel">
      <div class="ai-panel-head">
        <span class="ai-badge">可核实 AI 解读槽位 · ARIE-47</span>
        <span class="ai-note">
          遵循只读与最小化输入约定：仅用户主动点击「生成 AI 解读」触发，缓存本周结果不重复调用，不上传私密原文。
        </span>
      </div>
      <div class="ai-placeholder-box">
        自动周报增强与主动触发的 AI 解读模块将由 ARIE-47 注册接入本槽位；当前未向任何外部服务发送数据，上方基础周报摘要已完整可用。
      </div>
    </div>
  </section>
</template>

<style scoped>
.report-card {
  margin-bottom: var(--section-gap);
  overflow: hidden;
}

.report-top {
  padding: var(--card-pad-y) var(--card-pad-x);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.title-wrap {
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
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.title-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.period-range {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.report-summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  padding: 14px var(--card-pad-x);
}

.report-block {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  min-width: 0;
}

.block-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 5px;
}

.block-text {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-primary);
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.report-empty {
  grid-column: 1 / -1;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.ai-panel {
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  padding: 14px var(--card-pad-x);
}

.ai-panel-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.ai-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--ai-soft);
  color: var(--ai-hue);
  border: 1px solid var(--ai-border);
}

.ai-note {
  font-size: 11.5px;
  color: var(--text-muted);
}

.ai-placeholder-box {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

@media (max-width: 1180px) {
  .report-summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .report-summary-grid {
    grid-template-columns: 1fr;
    padding: 12px;
  }
}
</style>
