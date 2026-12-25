<script setup lang="ts">
import type { InsightsTaskExecutionRow } from '@dashboard/shared';
import {
  AlertTriangle,
  Bot,
  Calendar,
  Clock,
  ExternalLink,
  Moon,
  PauseCircle,
  Timer,
} from 'lucide-vue-next';
import { NAlert, NButton, NDrawer, NDrawerContent, NTag } from 'naive-ui';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
  formatDuration,
  formatTaskVariance,
  getPriorityLabel,
  getTaskStatusMeta,
} from './formatters';

const props = defineProps<{
  show: boolean;
  task: InsightsTaskExecutionRow | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  'select-date': [date: string];
  'open-task': [task: InsightsTaskExecutionRow];
}>();

const isMobile = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 640px)').matches
    : false,
);
let mq: MediaQueryList | null = null;

function syncMq(ev?: MediaQueryListEvent): void {
  isMobile.value = ev ? ev.matches : Boolean(mq?.matches);
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mq = window.matchMedia('(max-width: 640px)');
    syncMq();
    mq.addEventListener('change', syncMq);
  }
});

onUnmounted(() => {
  mq?.removeEventListener('change', syncMq);
});

const drawerWidth = computed(() => (isMobile.value ? '100%' : 460));

const statusMeta = computed(() => (props.task ? getTaskStatusMeta(props.task) : null));
const varianceMeta = computed(() => (props.task ? formatTaskVariance(props.task) : null));

function handleSelectDate(date: string): void {
  emit('select-date', date);
  emit('update:show', false);
}

function handleOpenTask(): void {
  if (!props.task) return;
  emit('open-task', props.task);
}
</script>

<template>
  <NDrawer
    :show="show"
    :width="drawerWidth"
    placement="right"
    @update:show="emit('update:show', $event)"
  >
    <NDrawerContent v-if="task" closable title="关联任务执行明细">
      <div class="drawer-stack">
        <!-- Header -->
        <header class="task-head">
          <h3 class="task-title">{{ task.title }}</h3>
          <div class="tag-row">
            <NTag v-if="statusMeta" size="small" :type="statusMeta.type" :bordered="false">
              {{ statusMeta.label }}
            </NTag>
            <NTag size="small" :bordered="false">
              优先级：{{ getPriorityLabel(task.priority) }}
            </NTag>
            <NTag v-if="task.due_date" size="small" :bordered="false" class="tabular-nums">
              截止 {{ task.due_date }}
            </NTag>
            <NTag v-if="task.is_ai_delegated" size="small" type="info" :bordered="false">
              <template #icon><Bot :size="12" /></template>
              关联 AI 委派（耗时已分账）
            </NTag>
          </div>
        </header>

        <NAlert v-if="!task.exists_in_db" type="warning" :bordered="false">
          该任务已从当前任务表中删除，以下数据来自历史每日复盘快照，仅支持只读核查。
        </NAlert>

        <!-- Time Reconciliation -->
        <section class="metric-grid tabular-nums" aria-label="计划与有效专注对照">
          <div class="metric-card">
            <span class="metric-label">
              <Clock :size="12" aria-hidden="true" />
              计划时长
            </span>
            <strong class="metric-val">
              {{ task.planned_minutes !== null ? formatDuration(task.planned_minutes) : '未排期' }}
            </strong>
            <span class="metric-sub">
              {{
                task.planned_segments_count > 1
                  ? `${task.planned_segments_count} 段排期并集合并`
                  : task.planned_segments_count === 1
                    ? '1 段排期'
                    : '无定时日程'
              }}
            </span>
          </div>

          <div class="metric-card">
            <span class="metric-label">
              <Timer :size="12" aria-hidden="true" />
              个人有效专注
            </span>
            <strong class="metric-val">
              {{ task.untimed ? '未计时' : formatDuration(task.focus_minutes) }}
            </strong>
            <span class="metric-sub">
              <template v-if="task.untimed">不计入节省时长</template>
              <template v-else>
                {{ task.focus_sessions_count || 1 }} 次会话
                <template v-if="task.pause_minutes > 0"> · 暂停 {{ task.pause_minutes }}m 已剔除</template>
              </template>
            </span>
          </div>

          <div class="metric-card full-span">
            <span class="metric-label">计划 vs 专注对照结论</span>
            <div class="variance-line">
              <NTag
                v-if="varianceMeta"
                size="small"
                :type="varianceMeta.tone"
                :bordered="false"
              >
                {{ varianceMeta.text }}
              </NTag>
              <span v-if="varianceMeta?.hint" class="variance-hint">{{ varianceMeta.hint }}</span>
            </div>
          </div>
        </section>

        <!-- Merged Planned Segments -->
        <section v-if="task.planned_segments.length > 0" class="detail-section">
          <h4 class="section-label">排期时段明细（共 {{ task.planned_segments.length }} 段，已去重合计）</h4>
          <ul class="segment-list tabular-nums">
            <li v-for="seg in task.planned_segments" :key="seg.event_id" class="segment-item">
              <span>{{ seg.date }}</span>
              <span class="mono-range">{{ seg.start_time }} – {{ seg.end_time }}</span>
              <strong>{{ formatDuration(seg.minutes) }}</strong>
            </li>
          </ul>
        </section>

        <!-- Cross-midnight splits -->
        <section v-if="task.cross_midnight_split && task.cross_midnight_allocations.length > 0" class="detail-section">
          <h4 class="section-label">
            <Moon :size="13" aria-hidden="true" />
            跨午夜专注自然日拆分（Asia/Shanghai）
          </h4>
          <ul class="segment-list tabular-nums">
            <li
              v-for="split in task.cross_midnight_allocations"
              :key="`${split.session_id}-${split.date}`"
              class="segment-item"
            >
              <span>{{ split.date }}</span>
              <NTag size="tiny" :bordered="false" :type="split.in_window ? 'primary' : 'default'">
                {{ split.in_window ? '当前区间内' : '相邻区间' }}
              </NTag>
              <strong>{{ formatDuration(split.minutes) }}</strong>
            </li>
          </ul>
        </section>

        <!-- Pause exclusion & Deferrals -->
        <section
          v-if="task.pause_minutes > 0 || task.deferred_count > 0 || task.is_backlog"
          class="detail-section"
        >
          <h4 class="section-label">口径核验与延期记录</h4>
          <div class="audit-list">
            <div v-if="task.pause_minutes > 0" class="audit-row">
              <PauseCircle :size="14" class="audit-icon" aria-hidden="true" />
              <span>会话期间累计暂停 <strong>{{ formatDuration(task.pause_minutes) }}</strong>，已从有效专注时长中剔除。</span>
            </div>
            <div v-if="task.deferred_count > 0" class="audit-row warn">
              <AlertTriangle :size="14" class="audit-icon" aria-hidden="true" />
              <span>
                周期内结转延期 <strong>{{ task.deferred_count }}</strong> 次（{{ task.deferred_dates.join('、') }}）。
              </span>
            </div>
            <div v-if="task.is_backlog" class="audit-row warn">
              <AlertTriangle :size="14" class="audit-icon" aria-hidden="true" />
              <span>
                当前仍处于未完成积压状态
                <template v-if="task.overdue_days !== null">（已逾期 {{ task.overdue_days }} 天）</template>。
              </span>
            </div>
          </div>
        </section>

        <!-- Related Dates Drilldown -->
        <section v-if="task.dates.length > 0" class="detail-section">
          <h4 class="section-label">
            <Calendar :size="13" aria-hidden="true" />
            涉及业务日（点击回看当日）
          </h4>
          <div class="date-chips tabular-nums">
            <NButton
              v-for="d in task.dates"
              :key="d"
              size="tiny"
              secondary
              @click="handleSelectDate(d)"
            >
              {{ d }}
            </NButton>
          </div>
        </section>

        <!-- Jump to Task Module -->
        <div class="drawer-actions">
          <NButton
            v-if="task.exists_in_db"
            type="primary"
            secondary
            block
            @click="handleOpenTask"
          >
            <template #icon><ExternalLink :size="14" /></template>
            在「任务与习惯」中定位该任务
          </NButton>
        </div>
      </div>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.drawer-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.task-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.task-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tag-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.metric-card {
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.metric-card.full-span {
  grid-column: 1 / -1;
}

.metric-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.metric-val {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
}

.metric-sub {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.variance-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-top: 2px;
}

.variance-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-label {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.segment-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.segment-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-secondary);
}

.segment-item strong {
  color: var(--text-primary);
}

.mono-range {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
}

.audit-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.audit-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.audit-row.warn {
  border-color: rgba(180, 83, 9, 0.25);
  background: var(--warning-soft);
  color: var(--text-primary);
}

.audit-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--accent);
}

.audit-row.warn .audit-icon {
  color: var(--warning);
}

.date-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.drawer-actions {
  padding-top: 4px;
}
</style>
