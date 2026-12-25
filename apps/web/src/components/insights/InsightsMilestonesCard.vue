<script setup lang="ts">
import { Award, Calendar, CheckCircle2, Flame, Sparkles, Timer } from 'lucide-vue-next';
import { NSkeleton, NTag } from 'naive-ui';
import type { MilestoneKind, VerifiableMilestone } from '@/utils/insights';

defineProps<{
  year: number;
  milestones: VerifiableMilestone[];
  loading: boolean;
}>();

const emit = defineEmits<{
  inspect: [date: string];
}>();

function iconForKind(kind: MilestoneKind) {
  switch (kind) {
    case 'max_focus_day':
      return Timer;
    case 'max_tasks_day':
      return CheckCircle2;
    case 'longest_active_streak':
      return Flame;
    case 'max_habit_day':
      return Award;
    case 'leap_day_record':
      return Sparkles;
    default:
      return Calendar;
  }
}
</script>

<template>
  <section class="surface-card milestones-card" aria-label="成长里程碑">
    <div class="card-header">
      <h2 class="card-title">
        <Award :size="15" class="title-icon" aria-hidden="true" />
        成长里程碑
      </h2>
      <NTag size="small" :bordered="false" round>{{ year }} · 均可追溯日期</NTag>
    </div>

    <div v-if="loading" class="milestone-skeletons" aria-busy="true">
      <NSkeleton v-for="i in 3" :key="i" height="62px" :sharp="false" />
    </div>

    <div v-else-if="milestones.length === 0" class="milestone-empty">
      <div class="empty-title">{{ year }} 年暂无可追溯的个人纪录</div>
      <div class="empty-desc">
        完成任务、开启有效专注或习惯打卡后，系统会自动提炼可核实的个人最佳纪录与对应日期（零值或无记录不生成虚假里程碑）。
      </div>
    </div>

    <div v-else class="milestone-list">
      <button
        v-for="item in milestones"
        :key="item.id"
        type="button"
        class="milestone-item"
        :aria-label="`${item.title}，数值 ${item.valueText}，日期 ${item.date}，点击查看当日明细`"
        @click="emit('inspect', item.date)"
      >
        <span class="milestone-icon" :class="{ 'is-leap': item.kind === 'leap_day_record' }" aria-hidden="true">
          <component :is="iconForKind(item.kind)" :size="15" />
        </span>

        <span class="milestone-body">
          <span class="milestone-top">
            <span class="milestone-title">{{ item.title }}</span>
            <span class="milestone-value tabular-nums">{{ item.valueText }}</span>
          </span>
          <span class="milestone-meta tabular-nums">{{ item.metaText }}</span>
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.milestones-card {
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
  gap: 8px;
  margin-bottom: 12px;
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

.milestone-skeletons {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.milestone-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 26px 12px;
  gap: 6px;
}

.empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.empty-desc {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.55;
  max-width: 280px;
}

.milestone-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.milestone-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  text-align: left;
  width: 100%;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.milestone-item:hover {
  border-color: var(--accent-border);
  background: var(--bg-hover);
}

.milestone-icon {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.milestone-icon.is-leap {
  background: var(--warning-soft);
  color: var(--warning);
}

.milestone-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.milestone-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.milestone-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.milestone-value {
  color: var(--accent);
  font-weight: 700;
  font-size: 12.5px;
  white-space: nowrap;
  flex-shrink: 0;
}

.milestone-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
</style>
