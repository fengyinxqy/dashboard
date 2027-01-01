<script setup lang="ts">
import type {
  DecompositionDraftTask,
  DecompositionFirstWeekPlanItem,
  GoalDecomposeApplyResponse,
  GoalDecompositionDraft,
  GoalDetail,
  GoalPriority,
  GoalProgressMode,
} from './types';
import {
  buildDecompositionApplyKey,
  formatGoalStatus,
  getBusinessToday,
  getMondayOf,
  GOAL_PRIORITY_LABELS,
  GOAL_STATUS_LABELS,
  makeTempId,
  recalcFirstWeekTotal,
  validateDecompositionDraft,
} from './engine';
import {
  describeV14Error,
  isConflictError,
  isEndpointUnavailableError,
  v14Api,
} from './api';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CirclePlus,
  ListTree,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  WifiOff,
  X,
} from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NDatePicker,
  NInput,
  NInputNumber,
  NModal,
  NSelect,
  NSkeleton,
  NTag,
  useDialog,
  useMessage,
} from 'naive-ui';
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue';
import { api } from '@/api/endpoints';

const props = defineProps<{ show: boolean }>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  created: [goal: GoalDetail];
}>();

const message = useMessage();
const dialog = useDialog();

const text = ref('');
const useAi = ref(false);
const loading = ref(false);
const applying = ref(false);
const delegating = ref(false);
const error = ref<string | null>(null);
const unavailable = ref(false);
const conflictError = ref<string | null>(null);
const warnings = ref<string[]>([]);
const method = ref<'local' | 'ai' | 'fallback' | null>(null);
const aiMessage = ref<string | null>(null);
const draft = ref<GoalDecompositionDraft | null>(null);
const baselineJson = ref('');
const createdResult = ref<GoalDecomposeApplyResponse | null>(null);
const selectedDelegations = ref<string[]>([]);
const delegatedTaskIds = ref<string[]>([]);
const delegationError = ref<string | null>(null);

let previewRequestSeq = 0;
let previewAbort: AbortController | null = null;
const delegationRequestIds = new Map<string, string>();
const failedDelegations = ref(new Map<string, string>());
const submittedDraft = shallowRef<GoalDecompositionDraft | null>(null);

const periodTypeOptions = [
  { label: '年度', value: 'year' as const },
  { label: '季度', value: 'quarter' as const },
  { label: '月度', value: 'month' as const },
  { label: '自定义', value: 'custom' as const },
];
const priorityOptions = (['high', 'medium', 'low'] as GoalPriority[]).map((value) => ({
  label: GOAL_PRIORITY_LABELS[value],
  value,
}));
const progressModeOptions = [
  { label: '按任务完成率', value: 'task_completion' as const },
  { label: '自定义数值', value: 'custom_value' as const },
];
const normalizedDraft = computed<GoalDecompositionDraft | null>(() =>
  draft.value ? recalcFirstWeekTotal(draft.value) : null,
);

const validation = computed(() =>
  normalizedDraft.value
    ? validateDecompositionDraft(normalizedDraft.value)
    : { ok: false, errors: [] as string[] },
);

const draftDirty = computed(
  () =>
    !!draft.value &&
    !createdResult.value &&
    JSON.stringify(normalizedDraft.value) !== baselineJson.value,
);

const weekDates = computed(() => {
  const plan = draft.value?.first_week_plan;
  if (!plan) return [];
  const list: string[] = [];
  const start = new Date(`${plan.week_start}T00:00:00Z`);
  if (Number.isNaN(start.getTime())) return list;
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(start.getTime() + i * 86400000);
    list.push(d.toISOString().slice(0, 10));
  }
  return list;
});

const weekDateOptions = computed(() => weekDates.value.map((d) => ({ label: d, value: d })));

function cloneDraft(input: GoalDecompositionDraft): GoalDecompositionDraft {
  return JSON.parse(JSON.stringify(input)) as GoalDecompositionDraft;
}

function taskOptions(excludeTempId?: string) {
  return (draft.value?.tasks ?? [])
    .filter((t) => t.temp_id !== excludeTempId)
    .map((t) => ({
      label: `${t.title || '未命名任务'}（${t.temp_id}）`,
      value: t.temp_id,
    }));
}

function milestoneTaskOptions() {
  return (draft.value?.tasks ?? []).map((t) => ({
    label: `${t.title || '未命名任务'}（${t.temp_id}）`,
    value: t.temp_id,
  }));
}

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function invalidatePreviewRequest(): void {
  previewRequestSeq += 1;
  if (previewAbort) {
    previewAbort.abort();
    previewAbort = null;
  }
  loading.value = false;
}

function syncFirstWeekFlags(target: GoalDecompositionDraft | null = draft.value): void {
  if (!target) return;
  const ids = new Set(target.first_week_plan.items.map((item) => item.temp_id));
  for (const task of target.tasks) {
    task.first_week = ids.has(task.temp_id);
  }
}

function isTaskInFirstWeek(tempId: string): boolean {
  return Boolean(draft.value?.first_week_plan.items.some((item) => item.temp_id === tempId));
}

function resetState(): void {
  invalidatePreviewRequest();
  delegationRequestIds.clear();
  failedDelegations.value.clear();
  submittedDraft.value = null;
  text.value = '';
  useAi.value = false;
  loading.value = false;
  applying.value = false;
  delegating.value = false;
  error.value = null;
  unavailable.value = false;
  conflictError.value = null;
  warnings.value = [];
  method.value = null;
  aiMessage.value = null;
  draft.value = null;
  baselineJson.value = '';
  createdResult.value = null;
  selectedDelegations.value = [];
  delegatedTaskIds.value = [];
  delegationError.value = null;
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      resetState();
    } else {
      invalidatePreviewRequest();
    }
  },
  { immediate: true },
);

onUnmounted(invalidatePreviewRequest);

async function generatePreview(): Promise<void> {
  if (!props.show || applying.value || createdResult.value) return;
  const trimmed = text.value.trim();
  if (trimmed.length < 1) {
    message.warning('请先用自然语言描述目标');
    return;
  }
  if (trimmed.length > 5000) {
    message.warning('描述过长，请控制在 5000 字以内');
    return;
  }
  invalidatePreviewRequest();
  const seq = previewRequestSeq;
  const controller = new AbortController();
  previewAbort = controller;
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  conflictError.value = null;
  createdResult.value = null;
  try {
    const res = await v14Api.previewDecomposition(
      {
        text: trimmed,
        use_ai: useAi.value,
        week_start: getMondayOf(getBusinessToday()),
      },
      controller.signal,
    );
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    const cloned = cloneDraft(res.draft);
    syncFirstWeekFlags(cloned);
    draft.value = cloned;
    baselineJson.value = JSON.stringify(recalcFirstWeekTotal(cloned));
    warnings.value = res.warnings ?? [];
    method.value = res.method;
    aiMessage.value = res.ai?.message ?? null;
  } catch (err) {
    if (seq !== previewRequestSeq || !props.show || controller.signal.aborted) return;
    draft.value = null;
    if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '生成目标拆解草稿失败');
    }
  } finally {
    if (seq === previewRequestSeq) {
      loading.value = false;
      if (previewAbort === controller) previewAbort = null;
    }
  }
}

function addMilestone(): void {
  if (!draft.value) return;
  if (draft.value.milestones.length >= 50) {
    message.warning('里程碑数量不能超过 50 个');
    return;
  }
  const tempId = makeTempId(
    'm',
    [...draft.value.milestones.map((m) => m.temp_id), ...draft.value.tasks.map((t) => t.temp_id)],
  );
  draft.value.milestones.push({
    temp_id: tempId,
    title: '',
    due_date: null,
    sort_order: draft.value.milestones.length,
  });
}

function removeMilestone(index: number): void {
  if (!draft.value) return;
  draft.value.milestones.splice(index, 1);
  draft.value.milestones.forEach((m, idx) => {
    m.sort_order = idx;
  });
}

function addTask(): void {
  if (!draft.value) return;
  if (draft.value.tasks.length >= 100) {
    message.warning('任务数量不能超过 100 个');
    return;
  }
  const tempId = makeTempId(
    't',
    [...draft.value.tasks.map((t) => t.temp_id), ...draft.value.milestones.map((m) => m.temp_id)],
  );
  const newTask: DecompositionDraftTask = {
    temp_id: tempId,
    title: '',
    description: '',
    estimated_minutes: 30,
    priority: 'medium',
    due_date: null,
    depends_on: [],
    delegatable: false,
    delegate_hint: null,
    first_week: false,
  };
  draft.value.tasks.push(newTask);
}

function removeTask(index: number): void {
  if (!draft.value) return;
  const [removed] = draft.value.tasks.splice(index, 1);
  if (!removed) return;
  for (const task of draft.value.tasks) {
    task.depends_on = task.depends_on.filter((dep) => dep !== removed.temp_id);
  }
  draft.value.first_week_plan.items = draft.value.first_week_plan.items.filter(
    (item) => item.temp_id !== removed.temp_id,
  );
  syncFirstWeekFlags();
}

function handleTaskFirstWeekChange(task: DecompositionDraftTask, event: Event): void {
  if (!draft.value) return;
  const checked = (event.target as HTMLInputElement | null)?.checked ?? false;
  const plan = draft.value.first_week_plan;
  const idx = plan.items.findIndex((item) => item.temp_id === task.temp_id);
  if (checked) {
    if (idx < 0) {
      const preferredDate = weekDates.value.find((d) => d >= getBusinessToday()) ?? plan.week_start;
      plan.items.push({
        temp_id: task.temp_id,
        date: preferredDate || plan.week_start,
        suggested_minutes: Math.min(Math.max(task.estimated_minutes || 30, 5), 1440),
      });
    }
  } else if (idx >= 0) {
    plan.items.splice(idx, 1);
  }
  syncFirstWeekFlags();
}

function handleFirstWeekItemTaskChange(item: DecompositionFirstWeekPlanItem, tempId: string): void {
  if (!draft.value || !tempId) return;
  const plan = draft.value.first_week_plan;
  if (plan.items.some((other) => other !== item && other.temp_id === tempId)) {
    message.warning('该任务已在首周计划中，不能重复排入');
    return;
  }
  item.temp_id = tempId;
  syncFirstWeekFlags();
}

function addFirstWeekItem(): void {
  if (!draft.value) return;
  const plan = draft.value.first_week_plan;
  const available = draft.value.tasks.find(
    (t) => !plan.items.some((item) => item.temp_id === t.temp_id),
  );
  if (!available) {
    message.info('所有任务都已在首周计划中');
    return;
  }
  const preferredDate = weekDates.value.find((d) => d >= getBusinessToday()) ?? plan.week_start;
  plan.items.push({
    temp_id: available.temp_id,
    date: preferredDate || plan.week_start,
    suggested_minutes: Math.min(Math.max(available.estimated_minutes || 30, 5), 1440),
  });
  syncFirstWeekFlags();
}

function removeFirstWeekItem(index: number): void {
  if (!draft.value) return;
  const [removed] = draft.value.first_week_plan.items.splice(index, 1);
  if (!removed) return;
  syncFirstWeekFlags();
}

function moveMilestone(index: number, delta: number): void {
  if (!draft.value) return;
  const target = index + delta;
  if (target < 0 || target >= draft.value.milestones.length) return;
  const list = draft.value.milestones;
  const [item] = list.splice(index, 1);
  if (!item) return;
  list.splice(target, 0, item);
  list.forEach((m, idx) => {
    m.sort_order = idx;
  });
}

async function applyDecomposition(): Promise<void> {
  if (!props.show || loading.value || applying.value || createdResult.value || !draft.value) return;
  syncFirstWeekFlags();
  if (!validation.value.ok) {
    message.warning(`请先修正 ${validation.value.errors.length} 项草稿问题`);
    return;
  }
  const seq = previewRequestSeq;
  const snapshot = cloneDraft(recalcFirstWeekTotal(draft.value));
  applying.value = true;
  error.value = null;
  conflictError.value = null;
  try {
    const result = await v14Api.applyDecomposition({
      draft: snapshot,
      idempotency_key: buildDecompositionApplyKey(snapshot),
    });
    if (seq !== previewRequestSeq || !props.show) return;
    submittedDraft.value = snapshot;
    delegationRequestIds.clear();
    createdResult.value = result;
    selectedDelegations.value = [];
    delegatedTaskIds.value = [];
    if (result.deduplicated) {
      message.info('该拆解已创建过（幂等去重），未重复创建目标、里程碑与任务');
    } else {
      message.success('已创建目标、里程碑与任务；委派需单独确认');
    }
    emit('created', result.goal);
  } catch (err) {
    if (seq !== previewRequestSeq || !props.show) return;
    if (isConflictError(err)) {
      conflictError.value = describeV14Error(err, '目标或任务数据已变化，请重新生成预览后再确认');
    } else if (isEndpointUnavailableError(err)) {
      unavailable.value = true;
    } else {
      error.value = describeV14Error(err, '创建目标与任务失败');
    }
  } finally {
    if (seq === previewRequestSeq) applying.value = false;
  }
}

const delegatableTasks = computed(() => {
  const result = createdResult.value;
  const snapshot = submittedDraft.value;
  if (!result || !snapshot) return [];
  return result.tasks
    .filter((t) => result.delegatable_task_ids.includes(t.id))
    .map((t) => {
      const draftTask = snapshot.tasks.find((dt) => dt.temp_id === t.temp_id);
      return {
        id: t.id,
        title: t.title,
        description: draftTask?.description ?? '',
        hint: draftTask?.delegate_hint ?? '',
        estimate: t.estimated_minutes,
      };
    });
});

const pendingDelegations = computed(() =>
  delegatableTasks.value.filter(
    (t) => selectedDelegations.value.includes(t.id) && !delegatedTaskIds.value.includes(t.id),
  ),
);

function getDelegationRequestId(taskId: string): string {
  let requestId = delegationRequestIds.get(taskId);
  if (!requestId) {
    requestId = newRequestId();
    delegationRequestIds.set(taskId, requestId);
  }
  return requestId;
}

async function confirmDelegations(): Promise<void> {
  if (!props.show || delegating.value || !createdResult.value) return;
  const targets = pendingDelegations.value;
  if (targets.length === 0) return;
  const seq = previewRequestSeq;
  const failures: string[] = [];
  let reused = 0;
  let succeeded = 0;
  delegating.value = true;
  delegationError.value = null;
  try {
    for (const task of targets) {
      const existingId = failedDelegations.value.get(task.id);
      const { data, created } = existingId
        ? { data: await api.retryAiDelegation(existingId), created: false }
        : await api.createAiDelegation({
            request_id: getDelegationRequestId(task.id),
            source_task_id: task.id,
            title: task.title,
            description: task.description || `来自目标「${createdResult.value.goal.title}」的任务：${task.title}`,
            expected_deliverable: task.hint || `完成「${task.title}」并回传可验收结果`,
          });
      if (seq !== previewRequestSeq || !props.show) return;
      if (data.status === 'failed') {
        failedDelegations.value.set(task.id, data.id);
        failures.push(`「${task.title}」已记录，远端提交失败（${data.error || '桥接暂不可用'}）`);
        continue;
      }
      failedDelegations.value.delete(task.id);
      if (!created) reused += 1;
      succeeded += 1;
      delegatedTaskIds.value.push(task.id);
    }
  } catch (err) {
    failures.push(describeV14Error(err, '创建 AI 委派失败'));
  } finally {
    if (seq === previewRequestSeq) delegating.value = false;
  }
  if (seq !== previewRequestSeq || !props.show) return;
  selectedDelegations.value = selectedDelegations.value.filter((id) => !delegatedTaskIds.value.includes(id));
  if (failures.length) {
    delegationError.value = `已委派 ${succeeded} 项。${failures.join('。')}。可重试所选任务或到 AI 任务中心核对记录。`;
  } else {
    const note = reused ? `（其中 ${reused} 项复用已有委派记录，未重复创建）` : '';
    message.success(`已确认委派 ${succeeded} 项 AI 任务${note}`);
  }
}

function requestClose(): void {
  if (applying.value || delegating.value) return;
  if (draftDirty.value) {
    dialog.warning({
      title: '关闭拆解草稿？',
      content: '尚未确认创建的草稿修改将被丢弃，不会创建目标或任务。',
      positiveText: '丢弃并关闭',
      negativeText: '继续编辑',
      onPositiveClick: () => emit('update:show', false),
    });
    return;
  }
  emit('update:show', false);
}

function handleShowChange(value: boolean): void {
  if (value) {
    emit('update:show', true);
    return;
  }
  requestClose();
}

function methodLabel(m: 'local' | 'ai' | 'fallback'): string {
  if (m === 'ai') return 'AI 生成';
  if (m === 'fallback') return 'AI 不可用，已回退本地规则';
  return '本地规则生成';
}

function methodTagType(m: 'local' | 'ai' | 'fallback'): 'success' | 'info' | 'warning' {
  if (m === 'ai') return 'success';
  if (m === 'fallback') return 'warning';
  return 'info';
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="自然语言拆解目标"
    style="width: 980px; max-width: calc(100dvw - 12px)"
    :bordered="true"
    :content-style="{ maxHeight: '78dvh', overflowY: 'auto' }"
    @update:show="handleShowChange"
  >
    <div class="gd-body">
      <!-- 输入 -->
      <section v-if="!createdResult" class="gd-input-section">
        <label class="gd-label" for="gd-text">用一句话或一段话描述目标（可含时间、里程碑、任务、估时、依赖、可委派事项）</label>
        <NInput
          id="gd-text"
          v-model:value="text"
          type="textarea"
          :rows="4"
          :maxlength="5000"
          show-count
          placeholder="例：三个月内上线个人工作台 v1.4，包含目标管理、周规划与复盘；先完成数据模型设计，再实现前端页面，最后联调验收。"
          :disabled="loading || applying"
        />
        <div class="gd-input-row">
          <label class="gd-ai-toggle">
            <input v-model="useAi" type="checkbox" :disabled="loading || applying" />
            <span>优先使用 AI 生成（无授权或失败时自动回退本地规则，不会跳过确认直接创建）</span>
          </label>
          <NButton
            type="primary"
            :loading="loading"
            :disabled="loading || applying || text.trim().length < 1"
            @click="generatePreview"
          >
            <template #icon><Wand2 :size="14" /></template>
            {{ loading ? '正在生成草稿…' : '生成可编辑草稿' }}
          </NButton>
        </div>
        <p class="gd-hint">确认创建后会保存目标、里程碑和任务。首周安排仅为建议，请在「周一规划」中另行预览并确认排程。AI 委派也需单独确认。</p>
      </section>

      <!-- 不可用 -->
      <section v-if="unavailable" class="state-box" role="status">
        <WifiOff :size="24" class="state-icon warn" aria-hidden="true" />
        <h3>目标拆解服务尚未就绪</h3>
        <p>当前服务端尚未提供 v1.4 拆解接口，未创建任何目标或任务；已有目标与任务功能不受影响。</p>
        <NButton size="small" type="primary" :disabled="loading" @click="generatePreview">
          <template #icon><RefreshCw :size="13" /></template>
          重新检测
        </NButton>
      </section>

      <section v-else-if="error && !draft" class="state-box" role="alert">
        <AlertTriangle :size="24" class="state-icon danger" aria-hidden="true" />
        <h3>生成拆解草稿失败</h3>
        <p>{{ error }}</p>
        <NButton size="small" type="primary" @click="generatePreview">重试</NButton>
      </section>

      <div v-else-if="loading || applying" class="gd-skeleton">
        <NSkeleton text :repeat="7" />
      </div>

      <!-- 已创建结果 -->
      <template v-if="createdResult">
        <section class="created-banner" aria-live="polite">
          <CheckCircle2 :size="20" class="created-icon" aria-hidden="true" />
          <div class="created-copy">
            <strong>
              {{ createdResult.deduplicated ? '该拆解此前已创建（未重复写入）' : '已创建目标与任务' }}
            </strong>
            <span class="tabular-nums">
              目标「{{ createdResult.goal.title }}」· 里程碑 {{ createdResult.milestones.length }} 个 · 任务
              {{ createdResult.tasks.length }} 个 · 依赖 {{ createdResult.dependencies.length }} 条 · 首周建议
              {{ createdResult.first_week_plan.total_minutes }} 分钟，尚未排入日程。请在「周一规划」中预览并确认。
            </span>
          </div>
        </section>

        <section class="result-block">
          <h3 class="gd-section-title">创建结果</h3>
          <ul class="result-list">
            <li>
              <strong>目标状态</strong>
              <span>{{ GOAL_STATUS_LABELS[createdResult.goal.status] ?? formatGoalStatus(createdResult.goal.status) }}</span>
            </li>
            <li v-for="ms in createdResult.milestones" :key="ms.id">
              <strong>里程碑 · {{ ms.title }}</strong>
              <span class="tabular-nums">{{ ms.due_date ?? '未设截止' }}</span>
            </li>
            <li v-for="task in createdResult.tasks" :key="task.id">
              <strong>任务 · {{ task.title }}</strong>
              <span class="tabular-nums">
                {{ task.status }} · {{ task.priority }} · {{ task.estimated_minutes ?? '—' }}m
                <template v-if="task.due_date"> · {{ task.due_date }}</template>
                <template v-if="task.depends_on_task_ids.length > 0">
                  · 依赖 {{ task.depends_on_task_ids.length }} 项
                </template>
              </span>
            </li>
          </ul>
        </section>

        <section class="result-block delegation-block">
          <div class="delegation-head">
            <h3 class="gd-section-title">
              <Bot :size="14" aria-hidden="true" />
              单独确认 AI 委派（{{ delegatableTasks.length }} 项可委派）
            </h3>
            <span class="gd-hint">不会自动委派。勾选后仍需点击下方按钮单独确认。</span>
          </div>
          <div v-if="delegatableTasks.length === 0" class="empty-inline">
            本次拆解没有标记为可委派的任务。
          </div>
          <template v-else>
            <ul class="delegation-list">
              <li v-for="task in delegatableTasks" :key="task.id" class="delegation-item">
                <label class="delegation-check">
                  <input
                    v-model="selectedDelegations"
                    type="checkbox"
                    :value="task.id"
                    :disabled="delegatedTaskIds.includes(task.id) || delegating"
                  />
                  <div class="delegation-main">
                    <strong>{{ task.title }}</strong>
                    <span v-if="task.hint" class="delegation-hint">期望交付：{{ task.hint }}</span>
                    <span v-else class="delegation-hint">期望交付：完成该任务并回传结果</span>
                  </div>
                </label>
                <NTag
                  v-if="delegatedTaskIds.includes(task.id)"
                  size="tiny"
                  type="success"
                  :bordered="false"
                >
                  已委派
                </NTag>
                <NTag v-else-if="failedDelegations.has(task.id)" size="tiny" type="error">远端提交失败</NTag>
              </li>
            </ul>
            <NAlert v-if="delegationError" type="error" :bordered="false">
              <div class="alert-row">
                <span>{{ delegationError }}</span>
                <NButton size="tiny" :disabled="delegating || !pendingDelegations.length" @click="confirmDelegations">重试所选任务</NButton>
              </div>
            </NAlert>
            <div class="delegation-actions">
              <NButton
                type="primary"
                secondary
                :loading="delegating"
                :disabled="delegating || pendingDelegations.length === 0"
                @click="confirmDelegations"
              >
                <template #icon><Bot :size="14" /></template>
                {{ delegating ? '正在创建委派…' : `确认委派所选任务（${pendingDelegations.length}）` }}
              </NButton>
            </div>
          </template>
        </section>
      </template>

      <!-- 可编辑草稿 -->
      <template v-if="draft && !createdResult && !loading && !applying">
        <NAlert v-if="conflictError" type="warning" :bordered="false" title="提交冲突">
          {{ conflictError }}
        </NAlert>
        <NAlert v-if="error" type="error" :bordered="false">
          <div class="alert-row">
            <span>{{ error }}</span>
            <NButton size="tiny" :disabled="applying" @click="applyDecomposition">重试</NButton>
          </div>
        </NAlert>

        <div class="draft-meta">
          <NTag v-if="method" size="small" :type="methodTagType(method)" :bordered="false">
            <template #icon><Sparkles :size="11" /></template>
            {{ methodLabel(method) }}
          </NTag>
          <NTag v-if="useAi && aiMessage" size="small" :bordered="false" type="default">
            {{ aiMessage }}
          </NTag>
          <NButton size="tiny" quaternary :disabled="loading || applying" @click="generatePreview">
            <template #icon><RefreshCw :size="12" /></template>
            重新生成（覆盖草稿）
          </NButton>
        </div>

        <NAlert v-if="warnings.length > 0" type="warning" :bordered="false" title="生成提示">
          <ul class="warn-list">
            <li v-for="(w, i) in warnings" :key="i">{{ w }}</li>
          </ul>
        </NAlert>

        <!-- 目标 -->
        <section class="draft-section">
          <h3 class="gd-section-title">目标</h3>
          <div class="gd-grid">
            <label class="gd-field span-2">
              <span>目标标题</span>
              <NInput v-model:value="draft.goal.title" :maxlength="200" placeholder="目标标题" />
            </label>
            <label class="gd-field span-2">
              <span>目标描述</span>
              <NInput
                v-model:value="draft.goal.description"
                type="textarea"
                :rows="2"
                :maxlength="2000"
                placeholder="目标说明（可选）"
              />
            </label>
            <div class="gd-field span-2">
              <span>周期类型</span>
              <div class="segmented-control" role="group" aria-label="周期类型">
                <button
                  v-for="opt in periodTypeOptions"
                  :key="opt.value"
                  type="button"
                  class="segmented-btn"
                  :class="{ active: draft.goal.period_type === opt.value }"
                  @click="draft.goal.period_type = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <label class="gd-field">
              <span>周期开始</span>
              <NDatePicker
                v-model:formatted-value="draft.goal.period_start"
                type="date"
                value-format="yyyy-MM-dd"
                :clearable="false"
                style="width: 100%"
              />
            </label>
            <label class="gd-field">
              <span>周期结束</span>
              <NDatePicker
                v-model:formatted-value="draft.goal.period_end"
                type="date"
                value-format="yyyy-MM-dd"
                :clearable="false"
                style="width: 100%"
              />
            </label>
            <label class="gd-field">
              <span>截止日期（可选，需在周期内）</span>
              <NDatePicker
                v-model:formatted-value="draft.goal.deadline"
                type="date"
                value-format="yyyy-MM-dd"
                clearable
                style="width: 100%"
              />
            </label>
            <label class="gd-field">
              <span>优先级</span>
              <NSelect v-model:value="draft.goal.priority" :options="priorityOptions" />
            </label>
            <div class="gd-field span-2">
              <span>进度方式</span>
              <div class="segmented-control" role="group" aria-label="进度方式">
                <button
                  v-for="opt in progressModeOptions"
                  :key="opt.value"
                  type="button"
                  class="segmented-btn"
                  :class="{ active: draft.goal.progress_mode === opt.value }"
                  @click="draft.goal.progress_mode = opt.value as GoalProgressMode"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
            <template v-if="draft.goal.progress_mode === 'custom_value'">
              <label class="gd-field">
                <span>当前数值</span>
                <NInputNumber v-model:value="draft.goal.custom_value" :min="0" :precision="0" style="width: 100%" />
              </label>
              <label class="gd-field">
                <span>目标数值</span>
                <NInputNumber v-model:value="draft.goal.custom_target" :min="0.01" style="width: 100%" />
              </label>
              <label class="gd-field">
                <span>单位</span>
                <NInput v-model:value="draft.goal.custom_unit" :maxlength="20" placeholder="如 章 / 次 / km" />
              </label>
            </template>
          </div>
        </section>

        <!-- 里程碑 -->
        <section class="draft-section">
          <div class="gd-section-head">
            <h3 class="gd-section-title">里程碑（{{ draft.milestones.length }}）</h3>
            <NButton size="tiny" secondary @click="addMilestone">
              <template #icon><CirclePlus :size="12" /></template>
              添加里程碑
            </NButton>
          </div>
          <div v-if="draft.milestones.length === 0" class="empty-inline">暂无里程碑，可添加关键节点。</div>
          <ul v-else class="edit-list">
            <li v-for="(ms, idx) in draft.milestones" :key="ms.temp_id" class="edit-row milestone-row">
              <span class="temp-id tabular-nums">{{ ms.temp_id }}</span>
              <NInput v-model:value="ms.title" size="small" placeholder="里程碑标题" class="grow" />
              <NDatePicker
                v-model:formatted-value="ms.due_date"
                type="date"
                value-format="yyyy-MM-dd"
                size="small"
                clearable
                placeholder="截止日期"
                class="date-input"
              />
              <div class="row-btns">
                <button
                  type="button"
                  class="icon-btn"
                  :disabled="idx === 0"
                  aria-label="上移里程碑"
                  @click="moveMilestone(idx, -1)"
                >
                  <ChevronUp :size="13" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  :disabled="idx === draft.milestones.length - 1"
                  aria-label="下移里程碑"
                  @click="moveMilestone(idx, 1)"
                >
                  <ChevronDown :size="13" />
                </button>
                <button
                  type="button"
                  class="icon-btn danger"
                  aria-label="删除里程碑"
                  @click="removeMilestone(idx)"
                >
                  <Trash2 :size="13" />
                </button>
              </div>
            </li>
          </ul>
        </section>

        <!-- 任务 -->
        <section class="draft-section">
          <div class="gd-section-head">
            <h3 class="gd-section-title">
              <ListTree :size="14" aria-hidden="true" />
              任务（{{ draft.tasks.length }}）
            </h3>
            <NButton size="tiny" secondary @click="addTask">
              <template #icon><CirclePlus :size="12" /></template>
              添加任务
            </NButton>
          </div>
          <div v-if="draft.tasks.length === 0" class="empty-inline error-text">至少需要保留 1 个任务。</div>
          <div v-else class="task-edit-list">
            <article v-for="(task, idx) in draft.tasks" :key="task.temp_id" class="task-edit-card">
              <div class="task-edit-head">
                <span class="temp-id tabular-nums">{{ task.temp_id }}</span>
                <NInput v-model:value="task.title" size="small" placeholder="任务标题" class="grow" />
                <NInputNumber
                  v-model:value="task.estimated_minutes"
                  size="small"
                  :min="5"
                  :max="1440"
                  :precision="0"
                  placeholder="分钟"
                  class="est-input"
                />
                <NSelect
                  v-model:value="task.priority"
                  :options="priorityOptions"
                  size="small"
                  class="prio-select"
                />
                <button
                  type="button"
                  class="icon-btn danger"
                  :aria-label="`删除任务 ${task.title || task.temp_id}`"
                  @click="removeTask(idx)"
                >
                  <Trash2 :size="13" />
                </button>
              </div>
              <div class="task-edit-grid">
                <label class="gd-field span-2">
                  <span>说明</span>
                  <NInput v-model:value="task.description" size="small" placeholder="任务说明（可选）" />
                </label>
                <label class="gd-field">
                  <span>截止日期</span>
                  <NDatePicker
                    v-model:formatted-value="task.due_date"
                    type="date"
                    value-format="yyyy-MM-dd"
                    size="small"
                    clearable
                    style="width: 100%"
                  />
                </label>
                <label class="gd-field">
                  <span>依赖任务</span>
                  <NSelect
                    v-model:value="task.depends_on"
                    multiple
                    clearable
                    size="small"
                    :options="taskOptions(task.temp_id)"
                    placeholder="无依赖"
                  />
                </label>
                <label class="gd-check">
                  <input
                    :checked="isTaskInFirstWeek(task.temp_id)"
                    type="checkbox"
                    @change="handleTaskFirstWeekChange(task, $event)"
                  />
                  <span>纳入首周计划</span>
                </label>
                <label class="gd-check">
                  <input v-model="task.delegatable" type="checkbox" />
                  <span>可委派给 AI（需创建后单独确认）</span>
                </label>
                <label v-if="task.delegatable" class="gd-field span-2">
                  <span>委派期望说明</span>
                  <NInput
                    v-model:value="task.delegate_hint"
                    size="small"
                    :maxlength="500"
                    placeholder="希望 AI 交付什么结果"
                  />
                </label>
              </div>
            </article>
          </div>
        </section>

        <!-- 首周计划 -->
        <section class="draft-section">
          <div class="gd-section-head">
            <h3 class="gd-section-title">首周建议（{{ draft.first_week_plan.week_start }} ~ {{ draft.first_week_plan.week_end }}）</h3>
            <div class="fw-head-right">
              <span class="tabular-nums fw-total">合计 {{ normalizedDraft?.first_week_plan.total_minutes ?? 0 }} 分钟</span>
              <NButton size="tiny" secondary @click="addFirstWeekItem">
                <template #icon><CirclePlus :size="12" /></template>
                添加排入
              </NButton>
            </div>
          </div>
          <div v-if="draft.first_week_plan.items.length === 0" class="empty-inline">
            首周暂未安排任务，可勾选任务「纳入首周计划」或添加排入。
          </div>
          <ul v-else class="edit-list">
            <li v-for="(item, idx) in draft.first_week_plan.items" :key="`${item.temp_id}-${idx}`" class="edit-row fw-row">
              <NSelect
                :value="item.temp_id"
                size="small"
                :options="milestoneTaskOptions()"
                class="grow"
                placeholder="选择任务"
                @update:value="(value: string) => handleFirstWeekItemTaskChange(item, value)"
              />
              <NSelect
                v-model:value="item.date"
                size="small"
                :options="weekDateOptions"
                class="date-input"
                placeholder="日期"
              />
              <NInputNumber
                v-model:value="item.suggested_minutes"
                size="small"
                :min="5"
                :max="1440"
                :precision="0"
                class="est-input"
              />
              <button
                type="button"
                class="icon-btn danger"
                aria-label="移除首周排入"
                @click="removeFirstWeekItem(idx)"
              >
                <Trash2 :size="13" />
              </button>
            </li>
          </ul>
          <p v-if="draft.first_week_plan.note" class="gd-hint">{{ draft.first_week_plan.note }}</p>
        </section>

        <div v-if="validation.errors.length > 0" class="issue-box error" role="alert">
          <strong>草稿需修正（{{ validation.errors.length }}）</strong>
          <ul>
            <li v-for="(err, idx) in validation.errors" :key="idx">{{ err }}</li>
          </ul>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="gd-footer">
        <span class="gd-footer-note">
          <template v-if="createdResult">目标与任务已创建完成，委派需单独确认。</template>
          <template v-else-if="draft">确认创建前不会写入任何数据。</template>
          <template v-else>仅生成可编辑草稿，不直接创建。</template>
        </span>
        <div class="gd-footer-actions">
          <NButton :disabled="applying || delegating" @click="requestClose">
            <template #icon><X :size="13" /></template>
            关闭
          </NButton>
          <NButton
            v-if="draft && !createdResult"
            type="primary"
            :loading="applying"
            :disabled="loading || applying || !validation.ok"
            @click="applyDecomposition"
          >
            <template #icon><ShieldCheck :size="14" /></template>
            {{ applying ? '正在创建…' : '确认创建目标与任务' }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.gd-body {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.gd-input-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gd-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.gd-input-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.gd-ai-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  max-width: 560px;
}

.gd-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.gd-skeleton {
  padding: 8px 0;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 26px 12px;
  text-align: center;
}

.state-box h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-primary);
}

.state-box p {
  margin: 0;
  max-width: 500px;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.state-icon.warn {
  color: var(--warning);
}

.state-icon.danger {
  color: var(--danger);
}

.draft-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.warn-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.draft-section {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gd-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.gd-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.gd-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.gd-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.span-2 {
  grid-column: span 2;
}

.segmented-control {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  flex-wrap: wrap;
}

.segmented-btn {
  border: none;
  background: transparent;
  padding: 5px 10px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  min-height: 28px;
}

.segmented-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--shadow-xs);
}

.edit-list,
.task-edit-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.edit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.grow {
  flex: 1;
  min-width: 140px;
}

.date-input {
  width: 132px;
}

.est-input {
  width: 80px;
}

.prio-select {
  width: 86px;
}

.temp-id {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 2px 5px;
  flex-shrink: 0;
}

.row-btns {
  display: flex;
  align-items: center;
  gap: 2px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  min-height: 26px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.icon-btn.danger:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.task-edit-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.task-edit-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.task-edit-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
  align-items: end;
}

.gd-check {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  min-height: 28px;
}

.fw-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.fw-total {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.empty-inline {
  font-size: 12px;
  color: var(--text-muted);
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-subtle);
}

.error-text {
  color: var(--danger);
}

.issue-box.error {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.3);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.issue-box ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.created-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--success-soft);
  border: 1px solid rgba(21, 128, 61, 0.25);
  flex-wrap: wrap;
}

.created-icon {
  color: var(--success);
  flex-shrink: 0;
}

.created-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.created-copy strong {
  font-size: 13px;
  color: var(--text-primary);
}

.result-block {
  border-top: 1px solid var(--border-subtle);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.result-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.result-list li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.result-list strong {
  color: var(--text-primary);
}

.result-list span {
  font-size: 11px;
  color: var(--text-muted);
}

.delegation-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.delegation-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.delegation-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.delegation-check {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  cursor: pointer;
  min-width: 0;
}

.delegation-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.delegation-main strong {
  font-size: 12.5px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.delegation-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.delegation-actions {
  display: flex;
  justify-content: flex-end;
}

.gd-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.gd-footer-note {
  font-size: 11.5px;
  color: var(--text-muted);
}

.gd-footer-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 767px) {
  .gd-grid,
  .task-edit-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .date-input {
    width: 100%;
    flex: 1;
  }

  .task-edit-head .prio-select,
  .task-edit-head .est-input {
    width: 84px;
  }

  .gd-footer-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
