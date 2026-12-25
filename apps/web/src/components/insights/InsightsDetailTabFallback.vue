<script setup lang="ts">
import { ArrowRight } from 'lucide-vue-next';
import { NButton, NTag } from 'naive-ui';
import { computed } from 'vue';
import type { InsightsDetailTabId, InsightsModuleContext } from '@/modules/insights/registry';
import {
  describeDayState,
  describeReviewStatus,
  formatDurationMinutes,
  formatRatePercent,
} from '@/utils/insights';

const props = defineProps<{
  tabId: InsightsDetailTabId;
  ownerIssue: string;
  description: string;
  context: InsightsModuleContext;
}>();

const period = computed(() => props.context.periodResponse?.period ?? null);
const facts = computed(() => period.value?.facts ?? null);
const recordedDays = computed(
  () => period.value?.days.filter((d) => d.state === 'recorded') ?? [],
);
</script>

<template>
  <div class="fallback-wrap">
    <div class="slot-banner">
      <div class="slot-banner-text">
        <NTag size="small" :bordered="false" round>模块注册槽位 · {{ ownerIssue }}</NTag>
        <span>{{ description }}</span>
      </div>
    </div>

    <div v-if="!facts || facts.unknown_reason === 'no_recorded_days'" class="empty-note">
      当前所选时间区间暂无已记录日（严格区分缺失与 0 值）。
    </div>

    <!-- Time & Tasks summary table -->
    <template v-else-if="tabId === 'time'">
      <div class="mini-stats tabular-nums">
        <div class="mini-stat">
          <div class="stat-label">计划总时长</div>
          <div class="stat-val">{{ formatDurationMinutes(facts.planned_task_minutes) }}</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">个人有效专注</div>
          <div class="stat-val">{{ formatDurationMinutes(facts.focus_minutes_total) }}</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">计时覆盖率</div>
          <div class="stat-val">{{ formatRatePercent(facts.time_recorded_rate) }}</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">延期 / 取消</div>
          <div class="stat-val">
            {{ facts.deferred_task_days ?? 0 }} / {{ facts.cancelled_task_days ?? 0 }}
          </div>
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table tabular-nums">
          <thead>
            <tr>
              <th>日期</th>
              <th>计划 / 完成</th>
              <th>计划时长</th>
              <th>有效专注</th>
              <th>复盘状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="day in recordedDays"
              :key="day.date"
              class="clickable-row"
              @click="context.openDayDrawer(day.date)"
            >
              <td><strong>{{ day.date }}</strong></td>
              <td>{{ day.tasks_completed ?? 0 }} / {{ day.tasks_planned ?? 0 }}</td>
              <td>{{ formatDurationMinutes(day.planned_minutes_total) }}</td>
              <td>{{ formatDurationMinutes(day.focus_minutes_total) }}</td>
              <td>{{ describeReviewStatus(day.review_status) }}</td>
              <td class="action-col">
                <NButton
                  size="tiny"
                  quaternary
                  type="primary"
                  @click.stop="context.openDayDrawer(day.date)"
                >
                  明细
                  <template #icon><ArrowRight :size="12" /></template>
                </NButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Habits summary -->
    <template v-else-if="tabId === 'habits'">
      <div class="mini-stats tabular-nums">
        <div class="mini-stat">
          <div class="stat-label">习惯配额达成率</div>
          <div class="stat-val">{{ formatRatePercent(facts.habit_quota.rate) }}</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">已达成 / 应打卡配额</div>
          <div class="stat-val">
            {{ facts.habit_quota.done ?? '—' }} / {{ facts.habit_quota.expected ?? '—' }}
          </div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">原始打卡总数</div>
          <div class="stat-val">{{ facts.habit_checkins ?? 0 }} 次</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">统计覆盖天数</div>
          <div class="stat-val">{{ facts.recorded_days }} 天</div>
        </div>
      </div>

      <div class="table-scroll">
        <table class="data-table tabular-nums">
          <thead>
            <tr>
              <th>自然周段</th>
              <th>活跃已记录日</th>
              <th>已达成 / 应打卡配额</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="facts.habit_quota.weeks.length === 0">
              <td colspan="3" class="muted-cell">当前区间暂无活跃习惯配额记录</td>
            </tr>
            <tr v-for="wk in facts.habit_quota.weeks" :key="wk.week_start">
              <td>{{ wk.segment_start }} ~ {{ wk.segment_end }}</td>
              <td>{{ wk.active_recorded_days.length }} 天</td>
              <td><strong>{{ wk.done }} / {{ wk.expected }}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- AI Delegation Efficiency summary -->
    <template v-else>
      <div class="mini-stats tabular-nums">
        <div class="mini-stat">
          <div class="stat-label">已归档交付</div>
          <div class="stat-val">{{ facts.ai.archived_deliveries ?? 0 }} 项</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">交付周期中位数</div>
          <div class="stat-val">{{ formatDurationMinutes(facts.ai.cycle_median_minutes) }}</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">可核实周期样本</div>
          <div class="stat-val">{{ facts.ai.cycle_samples.length }} 条</div>
        </div>
        <div class="mini-stat">
          <div class="stat-label">收回自行处理</div>
          <div class="stat-val">{{ facts.ai.returned_events ?? 0 }} 项</div>
        </div>
      </div>

      <div class="empty-note">
        口径隔离：AI 委派交付用时与个人有效专注严格分账，不相加计数；不可访问委派已在查询层前置过滤。
        <template v-if="period">
          （当前区间有效日状态：{{ describeDayState('recorded').shortLabel }} {{ period.coverage.recorded_days.length }} 天）
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.fallback-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.slot-banner {
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px dashed var(--border-strong);
}

.slot-banner-text {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.mini-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.mini-stat {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.stat-label {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-bottom: 3px;
}

.stat-val {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-primary);
}

.table-scroll {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}

.data-table {
  width: 100%;
  min-width: 520px;
  border-collapse: collapse;
  font-size: 12.5px;
}

.data-table th,
.data-table td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--border-subtle);
}

.data-table th {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--bg-subtle);
  white-space: nowrap;
}

.data-table tr:last-child td {
  border-bottom: none;
}

.clickable-row {
  cursor: pointer;
}

.clickable-row:hover td {
  background: var(--bg-subtle);
}

.action-col {
  text-align: right;
  white-space: nowrap;
}

.muted-cell {
  color: var(--text-muted);
  text-align: center;
}

.empty-note {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

@media (max-width: 960px) {
  .mini-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
