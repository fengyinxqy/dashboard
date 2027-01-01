<script setup lang="ts">
import type { AiDelegation, HabitWithStats, Task } from '@dashboard/shared';
import type { GoalLinkTargetType, GoalStatus } from '@/modules/goals/types';
import {
  clampPercent,
  formatDuration,
  formatGoalProgress,
  formatGoalStatus,
  GOAL_PERIOD_LABELS,
  GOAL_PRIORITY_LABELS,
} from '@/modules/goals/engine';
import {
  Archive,
  CheckCircle2,
  Circle,
  Clock,
  Flag,
  Link2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Trophy,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NDatePicker,
  NEmpty,
  NInput,
  NModal,
  NPopconfirm,
  NSelect,
  NSkeleton,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import { useGoalsStore } from '@/stores/goals';

const props = defineProps<{
  show: boolean;
  goalId: string | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  edit: [goalId: string];
  changed: [];
}>();

const message = useMessage();
const store = useGoalsStore();

const loadError = ref<string | null>(null);
const actionPending = ref<string | null>(null);

const milestoneTitle = ref('');
const milestoneDue = ref<string | null>(null);
const addingMilestone = ref(false);

const linkType = ref<GoalLinkTargetType>('task');
const linkTargetId = ref<string | null>(null);
const linkOptionsLoading = ref(false);
const linkCandidates = ref<Array<{ id: string; label: string }>>([]);
const addingLink = ref(false);

let detailRequestSeq = 0;
let linkRequestSeq = 0;

const goal = computed(() => (store.detail && store.detail.id === props.goalId ? store.detail : null));
const progress = computed(() => (goal.value ? formatGoalProgress(goal.value) : null));
const percent = computed(() => clampPercent(progress.value?.percent));
const isArchived = computed(() => goal.value?.status === 'archived');
const canEdit = computed(() => Boolean(goal.value && !isArchived.value && goal.value.status !== 'completed'));

const linkTypeOptions: Array<{ label: string; value: GoalLinkTargetType }> = [
  { label: '已有任务', value: 'task' },
  { label: '习惯', value: 'habit' },
  { label: 'AI 任务', value: 'ai_delegation' },
];

const statusTagType: Record<GoalStatus, 'default' | 'info' | 'success' | 'warning'> = {
  active: 'info',
  paused: 'warning',
  completed: 'success',
  archived: 'default',
};

const linkTypeLabel: Record<GoalLinkTargetType, string> = {
  task: '任务',
  habit: '习惯',
  ai_delegation: 'AI 任务',
};

const linkedIds = computed(() => {
  const map = new Map<GoalLinkTargetType, Set<string>>();
  for (const type of ['task', 'habit', 'ai_delegation'] as GoalLinkTargetType[]) {
    map.set(type, new Set());
  }
  for (const link of goal.value?.links ?? []) {
    map.get(link.target_type)?.add(link.target_id);
  }
  return map;
});

const availableLinkOptions = computed(() =>
  linkCandidates.value
    .filter((c) => !linkedIds.value.get(linkType.value)?.has(c.id))
    .map((c) => ({ label: c.label, value: c.id })),
);

async function loadDetail(): Promise<void> {
  const goalId = props.goalId;
  if (!goalId) return;
  const seq = ++detailRequestSeq;
  loadError.value = null;
  try {
    await store.fetchDetail(goalId);
  } catch (err) {
    if (seq !== detailRequestSeq || props.goalId !== goalId || !props.show) return;
    loadError.value = err instanceof Error ? err.message : '加载目标详情失败';
  }
}

async function loadLinkCandidates(type: GoalLinkTargetType): Promise<void> {
  const seq = ++linkRequestSeq;
  linkOptionsLoading.value = true;
  linkTargetId.value = null;
  linkCandidates.value = [];
  try {
    let next: Array<{ id: string; label: string }> = [];
    if (type === 'task') {
      const res = await api.listTasks({ scope: 'all', limit: 300 });
      const tasks: Task[] = res.data;
      next = tasks
        .filter((t) => t.status !== 'cancelled')
        .map((t) => ({ id: t.id, label: `${t.title}（${t.status === 'done' ? '已完成' : '待办'}）` }));
    } else if (type === 'habit') {
      const habits: HabitWithStats[] = await api.listHabits({ include_archived: false });
      next = habits.map((h) => ({ id: h.id, label: h.name }));
    } else {
      const res = await api.listAiDelegations({ limit: 200 });
      const list: AiDelegation[] = res.data;
      next = list.map((d) => ({ id: d.id, label: `${d.title}（${d.status}）` }));
    }
    if (seq !== linkRequestSeq || linkType.value !== type || !props.show) return;
    linkCandidates.value = next;
  } catch (err) {
    if (seq !== linkRequestSeq || linkType.value !== type || !props.show) return;
    linkCandidates.value = [];
    message.error(err instanceof Error ? err.message : '加载可关联记录失败');
  } finally {
    if (seq === linkRequestSeq) linkOptionsLoading.value = false;
  }
}

watch(
  () => [props.show, props.goalId] as const,
  ([visible, id]) => {
    if (!visible || !id) {
      detailRequestSeq += 1;
      linkRequestSeq += 1;
      linkOptionsLoading.value = false;
      return;
    }
    milestoneTitle.value = '';
    milestoneDue.value = null;
    linkTargetId.value = null;
    loadError.value = null;
    actionPending.value = null;
    void loadDetail();
    void loadLinkCandidates(linkType.value);
  },
  { immediate: true },
);

watch(linkType, (type) => {
  if (props.show && props.goalId) void loadLinkCandidates(type);
});

async function handleStatus(action: 'pause' | 'resume' | 'complete' | 'archive'): Promise<void> {
  if (!goal.value || actionPending.value) return;
  actionPending.value = action;
  try {
    await store.changeGoalStatus(goal.value.id, action);
    const labels = { pause: '已暂停目标', resume: '已恢复目标', complete: '已标记完成', archive: '已归档目标' };
    message.success(labels[action]);
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新目标状态失败');
  } finally {
    actionPending.value = null;
  }
}

async function handleAddMilestone(): Promise<void> {
  if (!goal.value || addingMilestone.value) return;
  const title = milestoneTitle.value.trim();
  if (!title) {
    message.warning('请输入里程碑标题');
    return;
  }
  addingMilestone.value = true;
  try {
    await store.addMilestone(goal.value.id, {
      title,
      due_date: milestoneDue.value || null,
    });
    milestoneTitle.value = '';
    milestoneDue.value = null;
    message.success('里程碑已添加');
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '添加里程碑失败');
  } finally {
    addingMilestone.value = false;
  }
}

async function handleToggleMilestone(milestoneId: string, done: boolean): Promise<void> {
  if (!goal.value) return;
  try {
    await store.updateMilestone(goal.value.id, milestoneId, { status: done ? 'done' : 'pending' });
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新里程碑失败');
  }
}

async function handleDeleteMilestone(milestoneId: string): Promise<void> {
  if (!goal.value) return;
  try {
    await store.deleteMilestone(goal.value.id, milestoneId);
    message.success('里程碑已删除');
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '删除里程碑失败');
  }
}

async function handleAddLink(): Promise<void> {
  if (!goal.value || addingLink.value) return;
  if (!linkTargetId.value) {
    message.warning('请选择要关联的记录');
    return;
  }
  addingLink.value = true;
  try {
    await store.addLink(goal.value.id, {
      target_type: linkType.value,
      target_id: linkTargetId.value,
    });
    linkTargetId.value = null;
    message.success('已关联到目标（不会复制原记录）');
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '关联失败');
  } finally {
    addingLink.value = false;
  }
}

async function handleRemoveLink(linkId: string): Promise<void> {
  if (!goal.value) return;
  try {
    await store.removeLink(goal.value.id, linkId);
    message.success('已移除关联');
    emit('changed');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '移除关联失败');
  }
}

function handleEdit(): void {
  if (!goal.value) return;
  emit('update:show', false);
  emit('edit', goal.value.id);
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="goal ? goal.title : '目标详情'"
    style="width: 760px; max-width: calc(100dvw - 20px)"
    :bordered="true"
    :content-style="{ maxHeight: '72dvh', overflowY: 'auto' }"
    @update:show="emit('update:show', $event)"
  >
    <div v-if="store.detailLoading && !goal" class="detail-skeleton">
      <NSkeleton text :repeat="6" />
    </div>

    <NAlert v-else-if="loadError" type="error" :title="loadError">
      <NButton size="small" @click="loadDetail">
        <template #icon><RefreshCw :size="13" /></template>
        重试
      </NButton>
    </NAlert>

    <div v-else-if="goal" class="detail-body">
      <div class="detail-top">
        <div class="detail-tags">
          <NTag size="small" :type="statusTagType[goal.status]" :bordered="false">
            {{ formatGoalStatus(goal.status) }}
          </NTag>
          <NTag size="small" :bordered="false">{{ GOAL_PERIOD_LABELS[goal.period_type] }}</NTag>
          <NTag
            size="small"
            :bordered="false"
            :type="goal.priority === 'high' ? 'error' : goal.priority === 'medium' ? 'warning' : 'default'"
          >
            {{ GOAL_PRIORITY_LABELS[goal.priority] }}
          </NTag>
          <NTag v-if="goal.completed_early" size="small" type="success" :bordered="false">提前完成</NTag>
        </div>
        <div class="detail-actions">
          <NButton v-if="canEdit" size="small" secondary @click="handleEdit">
            <template #icon><Pencil :size="13" /></template>
            编辑
          </NButton>
          <NButton
            v-if="goal.status === 'active'"
            size="small"
            secondary
            :loading="actionPending === 'pause'"
            :disabled="actionPending !== null"
            @click="handleStatus('pause')"
          >
            <template #icon><Pause :size="13" /></template>
            暂停
          </NButton>
          <NButton
            v-if="goal.status === 'paused'"
            size="small"
            secondary
            type="primary"
            :loading="actionPending === 'resume'"
            :disabled="actionPending !== null"
            @click="handleStatus('resume')"
          >
            <template #icon><Play :size="13" /></template>
            恢复
          </NButton>
          <NButton
            v-if="goal.status === 'active' || goal.status === 'paused'"
            size="small"
            type="primary"
            :loading="actionPending === 'complete'"
            :disabled="actionPending !== null"
            @click="handleStatus('complete')"
          >
            <template #icon><Trophy :size="13" /></template>
            提前完成
          </NButton>
          <NPopconfirm
            v-if="goal.status !== 'archived'"
            @positive-click="handleStatus('archive')"
          >
            <template #trigger>
              <NButton
                size="small"
                secondary
                :loading="actionPending === 'archive'"
                :disabled="actionPending !== null"
              >
                <template #icon><Archive :size="13" /></template>
                归档
              </NButton>
            </template>
            归档后不可再编辑，确认归档该目标吗？
          </NPopconfirm>
        </div>
      </div>

      <p v-if="goal.description" class="detail-desc">{{ goal.description }}</p>

      <div class="period-line tabular-nums">
        <Clock :size="13" aria-hidden="true" />
        <span>周期 {{ goal.period_start }} ~ {{ goal.period_end }}</span>
        <span>· 截止 {{ goal.effective_deadline }}{{ goal.deadline ? '' : '（默认取周期结束）' }}</span>
      </div>

      <!-- Progress -->
      <section class="detail-section">
        <div class="section-row">
          <h3 class="sub-title">当前进度</h3>
          <span class="progress-value tabular-nums">{{ progress?.text }}</span>
        </div>
        <div
          v-if="progress && progress.percent !== null"
          class="progress-track"
          role="progressbar"
          :aria-valuenow="percent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-label="`目标进度 ${percent}%`"
        >
          <div class="progress-fill" :style="{ width: `${percent}%` }" />
        </div>
        <p v-else-if="progress?.nullReasonText" class="progress-null">{{ progress.nullReasonText }}</p>
        <div class="stat-row tabular-nums">
          <div class="stat-cell">
            <span class="stat-label">关联任务</span>
            <strong>{{ goal.linked_tasks.done }} / {{ goal.linked_tasks.total }}</strong>
          </div>
          <div class="stat-cell">
            <span class="stat-label">累计投入</span>
            <strong>{{ formatDuration(goal.invested_minutes) }}</strong>
            <span class="stat-sub">{{ goal.invested_focus_sessions }} 次专注</span>
          </div>
          <div class="stat-cell">
            <span class="stat-label">习惯打卡</span>
            <strong>{{ goal.habit_checkin_count }} 次</strong>
          </div>
          <div class="stat-cell">
            <span class="stat-label">AI 任务</span>
            <strong>{{ goal.ai_delegation_count }} 项</strong>
          </div>
        </div>
      </section>

      <!-- Milestones -->
      <section class="detail-section">
        <div class="section-row">
          <h3 class="sub-title">
            <Flag :size="14" aria-hidden="true" />
            里程碑（{{ goal.linked_milestones.done }} / {{ goal.linked_milestones.total }}）
          </h3>
          <span v-if="goal.linked_milestones.next_due_date" class="muted-text tabular-nums">
            最近到期 {{ goal.linked_milestones.next_due_date }}
          </span>
        </div>

        <div v-if="(goal.milestones?.length ?? 0) === 0" class="empty-inline">
          暂无里程碑，可添加关键节点追踪阶段进展。
        </div>
        <ul v-else class="milestone-list">
          <li
            v-for="ms in goal.milestones"
            :key="ms.id"
            class="milestone-item"
            :class="{ done: ms.status === 'done' }"
          >
            <button
              type="button"
              class="check-btn"
              :disabled="isArchived"
              :aria-label="ms.status === 'done' ? `将「${ms.title}」标记为未完成` : `完成里程碑「${ms.title}」`"
              :aria-pressed="ms.status === 'done'"
              @click="handleToggleMilestone(ms.id, ms.status !== 'done')"
            >
              <CheckCircle2 v-if="ms.status === 'done'" :size="16" aria-hidden="true" />
              <Circle v-else :size="16" aria-hidden="true" />
            </button>
            <span class="milestone-title">{{ ms.title }}</span>
            <span v-if="ms.due_date" class="milestone-due tabular-nums">{{ ms.due_date }}</span>
            <button
              v-if="!isArchived"
              type="button"
              class="icon-btn danger"
              :aria-label="`删除里程碑「${ms.title}」`"
              @click="handleDeleteMilestone(ms.id)"
            >
              <Trash2 :size="13" aria-hidden="true" />
            </button>
          </li>
        </ul>

        <div v-if="!isArchived" class="inline-add-row">
          <NInput
            v-model:value="milestoneTitle"
            size="small"
            placeholder="添加里程碑，如：完成初稿"
            maxlength="200"
            @keyup.enter="handleAddMilestone"
          />
          <NDatePicker
            v-model:formatted-value="milestoneDue"
            size="small"
            type="date"
            value-format="yyyy-MM-dd"
            clearable
            placeholder="到期日"
            class="inline-date"
          />
          <NButton
            size="small"
            type="primary"
            secondary
            :loading="addingMilestone"
            :disabled="!milestoneTitle.trim() || addingMilestone"
            @click="handleAddMilestone"
          >
            <template #icon><Plus :size="13" /></template>
            添加
          </NButton>
        </div>
      </section>

      <!-- Links -->
      <section class="detail-section">
        <div class="section-row">
          <h3 class="sub-title">
            <Link2 :size="14" aria-hidden="true" />
            关联记录（{{ goal.links.length }}）
          </h3>
          <span class="muted-text">关联已有记录，不复制数据；同一记录只归属一个目标</span>
        </div>

        <div v-if="goal.links.length === 0" class="empty-inline">
          暂无关联的任务、习惯或 AI 任务。关联后可累计投入并计算完成率进度。
        </div>
        <ul v-else class="link-list">
          <li v-for="link in goal.links" :key="link.id" class="link-item">
            <NTag size="tiny" :bordered="false">{{ linkTypeLabel[link.target_type] }}</NTag>
            <div class="link-main">
              <span class="link-title">{{ link.target.title }}</span>
              <span class="link-sub">
                {{
                  link.target.exists
                    ? [link.target.status, link.target.due_date ? `截止 ${link.target.due_date}` : null, link.target.detail]
                        .filter(Boolean)
                        .join(' · ') || '已关联'
                    : '原记录已不存在'
                }}
              </span>
            </div>
            <button
              v-if="!isArchived"
              type="button"
              class="icon-btn danger"
              :aria-label="`移除关联「${link.target.title}」`"
              @click="handleRemoveLink(link.id)"
            >
              <Trash2 :size="13" aria-hidden="true" />
            </button>
          </li>
        </ul>

        <div v-if="!isArchived" class="link-add-box">
          <div class="segmented-control" role="tablist" aria-label="关联记录类型">
            <button
              v-for="opt in linkTypeOptions"
              :key="opt.value"
              type="button"
              role="tab"
              class="segmented-btn"
              :class="{ active: linkType === opt.value }"
              :aria-selected="linkType === opt.value"
              @click="linkType = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
          <NSelect
            v-model:value="linkTargetId"
            :options="availableLinkOptions"
            :loading="linkOptionsLoading"
            filterable
            clearable
            size="small"
            placeholder="搜索并选择要关联的已有记录"
            class="link-select"
          />
          <NButton
            size="small"
            type="primary"
            :loading="addingLink"
            :disabled="!linkTargetId || addingLink"
            @click="handleAddLink"
          >
            关联
          </NButton>
        </div>
        <NEmpty v-if="!isArchived && !linkOptionsLoading && linkCandidates.length > 0 && availableLinkOptions.length === 0" description="该类型记录已全部关联" :show-icon="false" style="margin-top: 6px">
          <template #extra>
            <span class="muted-text">可切换上方类型，或先在原模块创建记录。</span>
          </template>
        </NEmpty>
      </section>
    </div>
  </NModal>
</template>

<style scoped>
.detail-skeleton {
  padding: 8px 0;
}

.detail-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}

.detail-tags,
.detail-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.detail-desc {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.55;
  white-space: pre-wrap;
}

.period-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}

.detail-section {
  border-top: 1px solid var(--border-subtle);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.sub-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.progress-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.progress-track {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), #14b8a6);
  transition: width 0.25s ease;
}

.progress-null {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.stat-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-top: 4px;
}

.stat-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

.stat-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.milestone-list,
.link-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.milestone-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-size: 12.5px;
}

.milestone-item.done .milestone-title {
  text-decoration: line-through;
  color: var(--text-muted);
}

.milestone-title {
  flex: 1;
  min-width: 0;
  color: var(--text-primary);
}

.milestone-due {
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.check-btn,
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  min-height: 28px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.check-btn:hover,
.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-btn.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.inline-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.inline-add-row :deep(.n-input) {
  flex: 1;
  min-width: 160px;
}

.inline-date {
  width: 132px;
}

.empty-inline {
  font-size: 12px;
  color: var(--text-muted);
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-subtle);
}

.link-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.link-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.link-title {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-sub {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-add-box {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.link-select {
  flex: 1;
  min-width: 180px;
}

.muted-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

@media (max-width: 640px) {
  .stat-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .link-add-box {
    flex-direction: column;
    align-items: stretch;
  }

  .link-select {
    min-width: 0;
  }

  .inline-date {
    width: 100%;
  }
}
</style>
