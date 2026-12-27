<script setup lang="ts">
import type {
  CarryoverCandidate,
  DailyPlanResponse,
  ScheduleSuggestionEntity,
  Task,
} from '@dashboard/shared';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarCheck,
  Clock,
  Plus,
  Sparkles,
  Star,
  Trash2,
  Undo2,
} from 'lucide-vue-next';
import {
  NAlert,
  NCheckbox,
  NButton,
  NDatePicker,
  NEmpty,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NSkeleton,
  NSpace,
  NTag,
  NTimePicker,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api, type CarryoverItemInput } from '@/api/endpoints';
import { addDays, formatChineseDateFull, formatLocalDate, timeToMinutes } from '@/utils/date';

const props = defineProps<{
  show: boolean;
  date?: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  updated: [];
}>();

const message = useMessage();

const activeDate = computed(() => props.date || formatLocalDate());
const loading = ref(false);
const savingPlan = ref(false);
const skipping = ref(false);
const applyingCarryover = ref(false);
const generatingSuggestion = ref(false);
const confirmingSuggestion = ref(false);

const planData = ref<DailyPlanResponse | null>(null);
const candidateTasks = ref<Task[]>([]);
const workStart = ref('09:00');
const workEnd = ref('18:00');
const focusIds = ref<string[]>([]);

// 4th focus task replacement state
const pendingReplaceTask = ref<Task | null>(null);

// Quick add task inside modal
const quickTitle = ref('');
const quickEstimate = ref<number | null>(30);
const addingTask = ref(false);

// Per-carryover custom target date map
const customDates = reactive<Record<string, string | null>>({});

// Schedule suggestion preview state
interface EditableSuggestionRow {
  task_id: string;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  estimated_minutes: number;
}
const useAi = ref(false);
const basis = ref('');
const suggestionEntity = ref<ScheduleSuggestionEntity | null>(null);
const editableSuggestions = ref<EditableSuggestionRow[]>([]);

const taskById = computed(() => {
  const map = new Map<string, Task>();
  for (const t of candidateTasks.value) map.set(t.id, t);
  for (const t of planData.value?.focus_tasks ?? []) map.set(t.id, t);
  return map;
});

const selectedFocusTasks = computed<Task[]>(() => {
  const list: Task[] = [];
  for (const id of focusIds.value) {
    const found = taskById.value.get(id);
    if (found) list.push(found);
  }
  return list;
});

const selectableCandidates = computed<Task[]>(() => {
  const focusSet = new Set(focusIds.value);
  return candidateTasks.value.filter(
    (t) => t.status === 'todo' && !t.cancelled_at && !focusSet.has(t.id),
  );
});

const groupedCarryover = computed(() => {
  const groups = new Map<string, CarryoverCandidate[]>();
  for (const item of planData.value?.carryover_candidates ?? []) {
    const arr = groups.get(item.original_date) ?? [];
    arr.push(item);
    groups.set(item.original_date, arr);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([originalDate, items]) => ({ originalDate, items }));
});

const actionLabelMap: Record<string, string> = {
  move: '已移动',
  keep: '保留原状',
  cancel: '已取消',
};

async function loadAll(): Promise<void> {
  loading.value = true;
  try {
    const [planRes, tasksRes] = await Promise.all([
      api.getDailyPlan(activeDate.value),
      api.listTasks({ scope: 'todo', date: activeDate.value, limit: 200 }),
    ]);
    planData.value = planRes;
    candidateTasks.value = tasksRes.data;
    workStart.value = planRes.plan.work_start;
    workEnd.value = planRes.plan.work_end;
    focusIds.value = planRes.focus_tasks.map((t) => t.id).slice(0, 3);
    for (const c of planRes.carryover_candidates) {
      if (!(c.task.id in customDates)) {
        customDates[c.task.id] = addDays(activeDate.value, 1);
      }
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载今日计划失败');
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.show, activeDate.value] as const,
  ([visible]) => {
    if (!visible) return;
    useAi.value = false;
    pendingReplaceTask.value = null;
    suggestionEntity.value = null;
    editableSuggestions.value = [];
    void loadAll();
  },
  { immediate: true },
);

async function applyCarryoverItems(items: CarryoverItemInput[], successText: string): Promise<void> {
  if (applyingCarryover.value || items.length === 0) return;
  applyingCarryover.value = true;
  try {
    planData.value = await api.applyCarryover(activeDate.value, items);
    cancelSuggestionPreview();
    const tasksRes = await api.listTasks({ scope: 'todo', date: activeDate.value, limit: 200 });
    candidateTasks.value = tasksRes.data;
    message.success(successText);
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '结转操作失败');
  } finally {
    applyingCarryover.value = false;
  }
}

function handleMoveToToday(taskId: string): void {
  void applyCarryoverItems(
    [{ task_id: taskId, action: 'move', target_date: activeDate.value }],
    '已移到今天',
  );
}

function handleMoveToCustomDate(taskId: string): void {
  const target = customDates[taskId];
  if (!target) {
    message.warning('请先选择目标日期');
    return;
  }
  void applyCarryoverItems(
    [{ task_id: taskId, action: 'move', target_date: target }],
    `已移至 ${target}`,
  );
}

function handleKeepTask(taskId: string): void {
  void applyCarryoverItems([{ task_id: taskId, action: 'keep' }], '已保留原状');
}

function handleCancelTask(taskId: string): void {
  void applyCarryoverItems([{ task_id: taskId, action: 'cancel' }], '已取消该任务（可撤销）');
}

function handleBatchMoveToday(): void {
  const candidates = planData.value?.carryover_candidates ?? [];
  if (candidates.length === 0) return;
  void applyCarryoverItems(
    candidates.map((c) => ({
      task_id: c.task.id,
      action: 'move' as const,
      target_date: activeDate.value,
    })),
    `已将 ${candidates.length} 项未完成任务移到今天`,
  );
}

function handleBatchKeep(): void {
  const candidates = planData.value?.carryover_candidates ?? [];
  if (candidates.length === 0) return;
  void applyCarryoverItems(
    candidates.map((c) => ({ task_id: c.task.id, action: 'keep' as const })),
    `已保留 ${candidates.length} 项任务原状`,
  );
}

async function handleUndoCarryover(taskId: string): Promise<void> {
  if (applyingCarryover.value) return;
  applyingCarryover.value = true;
  try {
    planData.value = await api.undoCarryover(activeDate.value, taskId);
    const tasksRes = await api.listTasks({ scope: 'todo', date: activeDate.value, limit: 200 });
    candidateTasks.value = tasksRes.data;
    message.success('已撤销该结转决定');
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '撤销结转失败');
  } finally {
    applyingCarryover.value = false;
  }
}

function handleAddFocus(task: Task): void {
  if (focusIds.value.includes(task.id)) return;
  if (focusIds.value.length >= 3) {
    pendingReplaceTask.value = task;
    return;
  }
  focusIds.value = [...focusIds.value, task.id];
}

function handleConfirmReplace(replaceId: string): void {
  if (!pendingReplaceTask.value) return;
  const idx = focusIds.value.indexOf(replaceId);
  if (idx !== -1) {
    const next = [...focusIds.value];
    next.splice(idx, 1, pendingReplaceTask.value.id);
    focusIds.value = next;
  }
  pendingReplaceTask.value = null;
}

function handleRemoveFocus(taskId: string): void {
  focusIds.value = focusIds.value.filter((id) => id !== taskId);
}

function moveFocus(index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= focusIds.value.length) return;
  const next = [...focusIds.value];
  const [item] = next.splice(index, 1);
  if (item) {
    next.splice(target, 0, item);
    focusIds.value = next;
  }
}

async function handleUpdateEstimate(task: Task, minutes: number | null): Promise<void> {
  const nextVal = minutes && minutes >= 1 ? Math.min(1440, Math.round(minutes)) : null;
  if (nextVal === task.estimated_minutes) return;
  try {
    const updated = await api.updateTask(task.id, { estimated_minutes: nextVal });
    const idx = candidateTasks.value.findIndex((t) => t.id === task.id);
    if (idx !== -1) candidateTasks.value.splice(idx, 1, updated);
    if (planData.value) {
      const fIdx = planData.value.focus_tasks.findIndex((t) => t.id === task.id);
      if (fIdx !== -1) planData.value.focus_tasks.splice(fIdx, 1, updated);
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新预估时长失败');
  }
}

async function handleQuickAddTask(): Promise<void> {
  const title = quickTitle.value.trim();
  if (!title || addingTask.value) return;
  addingTask.value = true;
  try {
    const created = await api.createTask({
      title,
      due_date: activeDate.value,
      estimated_minutes: quickEstimate.value ?? 30,
      priority: 'medium',
    });
    candidateTasks.value = [created, ...candidateTasks.value];
    quickTitle.value = '';
    if (focusIds.value.length < 3) {
      focusIds.value = [...focusIds.value, created.id];
    } else {
      pendingReplaceTask.value = created;
    }
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '新建任务失败');
  } finally {
    addingTask.value = false;
  }
}

async function handleApplyWorkWindow(): Promise<void> {
  if (!workStart.value || !workEnd.value) return;
  if (timeToMinutes(workEnd.value) <= timeToMinutes(workStart.value)) {
    message.warning('结束时间必须晚于开始时间');
    return;
  }
  try {
    planData.value = await api.updateDailyPlan(activeDate.value, {
      work_start: workStart.value,
      work_end: workEnd.value,
    });
    message.success('工作时段与剩余时间已刷新');
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '更新工作时段失败');
  }
}

async function handleGenerateSuggestions(): Promise<void> {
  if (generatingSuggestion.value) return;
  if (workStart.value && workEnd.value && timeToMinutes(workEnd.value) <= timeToMinutes(workStart.value)) {
    message.warning('工作时段结束时间必须晚于开始时间');
    return;
  }
  generatingSuggestion.value = true;
  try {
    const authorized = useAi.value;
    useAi.value = false;
    const res = await api.createScheduleSuggestion(activeDate.value, {
      use_ai: authorized,
      focus_task_ids: focusIds.value,
      work_start: workStart.value,
      work_end: workEnd.value,
    });
    const method = res.method === 'ai' ? 'AI 辅助' : res.method === 'fallback' ? '模型不可用，已切换本地规则' : '本地规则';
    basis.value = method + ' · ' + (res.history_count ? '参考近期 ' + res.history_count + ' 项实际耗时' : '暂无历史样本，按预估时长安排');
    suggestionEntity.value = res.suggestion;
    editableSuggestions.value = res.suggestion.items.map((item) => ({
      task_id: item.task_id,
      title: item.title,
      date: item.date,
      start_time: item.start_time,
      end_time: item.end_time,
      estimated_minutes: item.estimated_minutes,
    }));
    if (planData.value) {
      planData.value = {
        ...planData.value,
        free_slots: res.free_slots,
        remaining_minutes: res.remaining_minutes,
      };
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '生成日程建议失败');
  } finally {
    generatingSuggestion.value = false;
  }
}

function removeSuggestionRow(idx: number): void {
  editableSuggestions.value.splice(idx, 1);
}

function cancelSuggestionPreview(): void {
  suggestionEntity.value = null;
  editableSuggestions.value = [];
}

async function handleConfirmSuggestion(): Promise<void> {
  if (!suggestionEntity.value || confirmingSuggestion.value) return;
  if (editableSuggestions.value.length === 0) {
    message.warning('当前没有可写入的建议时间块');
    return;
  }
  for (const row of editableSuggestions.value) {
    if (!row.start_time || !row.end_time || timeToMinutes(row.end_time) <= timeToMinutes(row.start_time)) {
      message.warning(`「${row.title}」的结束时间必须晚于开始时间`);
      return;
    }
  }

  confirmingSuggestion.value = true;
  try {
    const res = await api.confirmScheduleSuggestion(activeDate.value, suggestionEntity.value.id, {
      items: editableSuggestions.value.map((r) => ({
        task_id: r.task_id,
        date: r.date,
        start_time: r.start_time,
        end_time: r.end_time,
      })),
    });
    if (res.deduplicated) {
      message.info('该建议已确认过，未重复创建日程');
    } else {
      message.success(`已写入 ${res.created_events.length} 条日程`);
    }
    suggestionEntity.value = null;
    editableSuggestions.value = [];
    await loadAll();
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '确认日程建议失败');
  } finally {
    confirmingSuggestion.value = false;
  }
}

async function handleSavePlan(): Promise<void> {
  if (savingPlan.value) return;
  if (timeToMinutes(workEnd.value) <= timeToMinutes(workStart.value)) {
    message.warning('结束时间必须晚于开始时间');
    return;
  }
  savingPlan.value = true;
  try {
    await api.updateDailyPlan(activeDate.value, {
      work_start: workStart.value,
      work_end: workEnd.value,
      focus_task_ids: focusIds.value,
      skipped: false,
    });
    message.success('今日计划已保存');
    emit('updated');
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存今日计划失败');
  } finally {
    savingPlan.value = false;
  }
}

async function handleSkipToday(): Promise<void> {
  if (skipping.value) return;
  skipping.value = true;
  try {
    await api.updateDailyPlan(activeDate.value, { skipped: true });
    message.info('已暂跳过今日计划，随时可在顶部重新打开');
    emit('updated');
    emit('update:show', false);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '跳过失败');
  } finally {
    skipping.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="`安排今天 · ${formatChineseDateFull(activeDate)}`"
    style="width: 740px; max-width: calc(100vw - 20px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <NSkeleton v-if="loading && !planData" text :repeat="8" />

    <div v-else-if="planData" class="plan-body">
      <!-- Section 1: Carryover -->
      <section class="plan-section">
        <div class="plan-sec-head">
          <div class="plan-sec-title">
            <span>1 · 处理此前未完成任务</span>
            <NTag size="tiny" :bordered="false">
              {{ planData.carryover_candidates.length }} 项待处理
            </NTag>
          </div>
          <div v-if="planData.carryover_candidates.length > 1" class="batch-ops">
            <NButton size="tiny" secondary :loading="applyingCarryover" @click="handleBatchMoveToday">
              全部移到今天
            </NButton>
            <NButton size="tiny" quaternary :loading="applyingCarryover" @click="handleBatchKeep">
              全部跳过
            </NButton>
          </div>
        </div>

        <div v-if="groupedCarryover.length > 0" class="carryover-groups">
          <div v-for="group in groupedCarryover" :key="group.originalDate" class="carryover-group">
            <div class="group-date-label tabular-nums">{{ group.originalDate === addDays(activeDate, -1) ? '昨日未完成' : '更早未完成' }} · {{ group.originalDate }}</div>
            <div v-for="cand in group.items" :key="cand.task.id" class="carryover-row">
              <div class="carryover-main">
                <span class="carryover-title">{{ cand.task.title }}</span>
              </div>
              <div class="carryover-actions">
                <NButton
                  size="tiny"
                  type="primary"
                  secondary
                  :disabled="applyingCarryover"
                  @click="handleMoveToToday(cand.task.id)"
                >
                  移到今天
                </NButton>
                <div class="custom-date-move">
                  <NDatePicker
                    v-model:formatted-value="customDates[cand.task.id]"
                    type="date"
                    size="small"
                    value-format="yyyy-MM-dd"
                    style="width: 124px"
                  />
                  <NButton
                    size="tiny"
                    quaternary
                    :disabled="applyingCarryover"
                    @click="handleMoveToCustomDate(cand.task.id)"
                  >
                    <template #icon><ArrowRight :size="12" aria-hidden="true" /></template>
                    改期
                  </NButton>
                </div>
                <NButton
                  size="tiny"
                  quaternary
                  :disabled="applyingCarryover"
                  @click="handleKeepTask(cand.task.id)"
                >
                  今日跳过
                </NButton>
                <NPopconfirm @positive-click="handleCancelTask(cand.task.id)">
                  <template #trigger>
                    <NButton size="tiny" quaternary type="error" :disabled="applyingCarryover">
                      取消
                    </NButton>
                  </template>
                  确认取消任务「{{ cand.task.title }}」吗？（取消后仍可在本页撤销）
                </NPopconfirm>
              </div>
            </div>
          </div>
        </div>

        <div v-else class="subtle-hint">
          暂无此前遗留未处理任务（习惯、已完成与已取消项不进入结转）。
        </div>

        <!-- Already Decided Carryovers with Undo -->
        <div v-if="planData.carryover_decisions.length > 0" class="decided-list">
          <div class="decided-title">本次已处理（支持撤销）：</div>
          <div class="decided-chips">
            <div v-for="dec in planData.carryover_decisions" :key="dec.id" class="decided-chip">
              <span class="decided-name">{{ dec.task_snapshot?.title ?? dec.task_id }}</span>
              <NTag size="tiny" :bordered="false">
                {{ actionLabelMap[dec.action] ?? dec.action }}
                <template v-if="dec.action === 'move' && dec.target_date">
                  → {{ dec.target_date }}
                </template>
              </NTag>
              <button
                type="button"
                class="undo-btn"
                title="撤销此结转决定"
                @click="handleUndoCarryover(dec.task_id)"
              >
                <Undo2 :size="12" aria-hidden="true" />
                撤销
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 2: Work Window & Focus 0-3 -->
      <section class="plan-section">
        <div class="plan-sec-head">
          <div class="plan-sec-title">
            <span>2 · 工作时段与今日重点（0–3 件）</span>
          </div>
          <span class="remaining-badge tabular-nums">
            <Clock :size="13" aria-hidden="true" />
            剩余可排 {{ planData.remaining_minutes }} 分钟
          </span>
        </div>

        <div class="work-window-bar">
          <span class="window-label">工作时段</span>
          <NTimePicker
            v-model:formatted-value="workStart"
            size="small"
            format="HH:mm"
            value-format="HH:mm"
            style="width: 108px"
          />
          <span class="window-sep">–</span>
          <NTimePicker
            v-model:formatted-value="workEnd"
            size="small"
            format="HH:mm"
            value-format="HH:mm"
            style="width: 108px"
          />
          <NButton size="small" secondary @click="handleApplyWorkWindow">刷新空档</NButton>

          <div class="free-slots-strip tabular-nums">
            <template v-if="planData.free_slots.length > 0">
              <span v-for="slot in planData.free_slots" :key="`${slot.start_time}-${slot.end_time}`" class="slot-chip">
                {{ slot.start_time }}–{{ slot.end_time }} ({{ slot.minutes }}m)
              </span>
            </template>
            <span v-else class="slot-empty">当前无剩余连续空档（含全天日程或已过下班时间）</span>
          </div>
        </div>

        <!-- 4th Focus Replacement Prompt -->
        <NAlert
          v-if="pendingReplaceTask"
          type="warning"
          :bordered="false"
          closable
          @close="pendingReplaceTask = null"
        >
          <div class="replace-prompt">
            <span>
              今日重点最多 3 件，请选择要被「<strong>{{ pendingReplaceTask.title }}</strong>」替换的一项：
            </span>
            <div class="replace-btns">
              <NButton
                v-for="ft in selectedFocusTasks"
                :key="ft.id"
                size="tiny"
                secondary
                @click="handleConfirmReplace(ft.id)"
              >
                替换「{{ ft.title }}」
              </NButton>
              <NButton size="tiny" quaternary @click="pendingReplaceTask = null">取消</NButton>
            </div>
          </div>
        </NAlert>

        <!-- Selected Focus List -->
        <div class="focus-picked-box">
          <div class="sub-label">已选今日重点（{{ selectedFocusTasks.length }}/3，按优先顺序）</div>
          <div v-if="selectedFocusTasks.length > 0" class="focus-picked-list">
            <div v-for="(task, idx) in selectedFocusTasks" :key="task.id" class="focus-picked-row">
              <span class="rank-pill tabular-nums">{{ idx + 1 }}</span>
              <span class="picked-title">{{ task.title }}</span>
              <div class="estimate-edit">
                <span class="est-label">预估</span>
                <NInputNumber
                  :value="task.estimated_minutes ?? 30"
                  size="tiny"
                  :min="5"
                  :max="480"
                  :step="15"
                  style="width: 82px"
                  @update:value="(v) => handleUpdateEstimate(task, v)"
                />
                <span class="est-unit">分</span>
              </div>
              <div class="picked-ops">
                <NButton
                  size="tiny"
                  quaternary
                  :disabled="idx === 0"
                  aria-label="上移"
                  @click="moveFocus(idx, -1)"
                >
                  <template #icon><ArrowUp :size="12" aria-hidden="true" /></template>
                </NButton>
                <NButton
                  size="tiny"
                  quaternary
                  :disabled="idx === selectedFocusTasks.length - 1"
                  aria-label="下移"
                  @click="moveFocus(idx, 1)"
                >
                  <template #icon><ArrowDown :size="12" aria-hidden="true" /></template>
                </NButton>
                <NButton
                  size="tiny"
                  quaternary
                  type="error"
                  aria-label="移出重点"
                  @click="handleRemoveFocus(task.id)"
                >
                  <template #icon><Trash2 :size="12" aria-hidden="true" /></template>
                </NButton>
              </div>
            </div>
          </div>
          <div v-else class="subtle-hint">尚未选定重点任务，可从下方挑选或直接新建（也可保持 0 件）。</div>
        </div>

        <!-- Quick Add & Pick Candidates -->
        <div class="quick-add-focus">
          <NInput
            v-model:value="quickTitle"
            size="small"
            placeholder="直接新建一条今日任务并设为重点…"
            @keyup.enter="handleQuickAddTask"
          />
          <NInputNumber
            v-model:value="quickEstimate"
            size="small"
            :min="5"
            :max="480"
            :step="15"
            placeholder="分钟"
            style="width: 96px; flex-shrink: 0"
          />
          <NButton
            size="small"
            type="primary"
            secondary
            :loading="addingTask"
            :disabled="!quickTitle.trim()"
            @click="handleQuickAddTask"
          >
            <template #icon><Plus :size="13" aria-hidden="true" /></template>
            新建
          </NButton>
        </div>

        <div v-if="selectableCandidates.length > 0" class="candidate-pool">
          <button
            v-for="task in selectableCandidates.slice(0, 12)"
            :key="task.id"
            type="button"
            class="candidate-chip"
            @click="handleAddFocus(task)"
          >
            <Star :size="12" aria-hidden="true" />
            <span class="cand-title">{{ task.title }}</span>
            <span class="cand-est tabular-nums">{{ task.estimated_minutes ?? 30 }}m</span>
          </button>
        </div>
      </section>

      <!-- Section 3: Schedule Suggestion Preview -->
      <section class="plan-section">
        <div class="plan-sec-head">
          <div class="plan-sec-title">
            <span>3 · 智能排期建议（预览确认后写入）</span>
          </div>
          <NButton
            size="small"
            secondary
            type="primary"
            :loading="generatingSuggestion"
            @click="handleGenerateSuggestions"
          >
            <template #icon><Sparkles :size="13" aria-hidden="true" /></template>
            生成日程建议
          </NButton>
        </div>

        <NCheckbox v-model:checked="useAi" :disabled="generatingSuggestion">
          本次允许已配置的 AI 调整时长，仅发送样本数、耗时比、空闲与预计总分钟
        </NCheckbox>
        <div v-if="suggestionEntity" class="suggestion-preview">
          <span class="group-date-label">{{ basis }}</span>
          <div v-if="editableSuggestions.length > 0" class="suggestion-list">
            <div v-for="(row, idx) in editableSuggestions" :key="`${row.task_id}-${idx}`" class="suggestion-row">
              <span class="sug-title">{{ row.title }} · 预计 {{ row.estimated_minutes }}m</span>
              <div class="sug-times">
                <NTimePicker
                  v-model:formatted-value="row.start_time"
                  size="small"
                  format="HH:mm"
                  value-format="HH:mm"
                  style="width: 98px"
                />
                <span>–</span>
                <NTimePicker
                  v-model:formatted-value="row.end_time"
                  size="small"
                  format="HH:mm"
                  value-format="HH:mm"
                  style="width: 98px"
                />
                <NButton size="tiny" quaternary type="error" @click="removeSuggestionRow(idx)">
                  <template #icon><Trash2 :size="12" aria-hidden="true" /></template>
                </NButton>
              </div>
            </div>
          </div>

          <NEmpty
            v-else
            size="small"
            description="当前没有可自动排入连续空档的任务"
          />

          <div v-if="suggestionEntity.unscheduled.length > 0" class="unscheduled-box">
            <div class="sub-label">保留待排（未自动排期）：</div>
            <div v-for="u in suggestionEntity.unscheduled" :key="u.task_id" class="unscheduled-row">
              <span class="unsched-title">{{ u.title }}</span>
              <span class="unsched-reason">{{ u.reason }}</span>
            </div>
          </div>

          <div class="suggestion-actions">
            <span class="subtle-hint">预览不会写入日程；取消预览后时间线保持不变</span>
            <NSpace>
              <NButton size="small" quaternary @click="cancelSuggestionPreview">取消预览</NButton>
              <NButton
                size="small"
                type="primary"
                :loading="confirmingSuggestion"
                :disabled="editableSuggestions.length === 0"
                @click="handleConfirmSuggestion"
              >
                <template #icon><CalendarCheck :size="13" aria-hidden="true" /></template>
                确认写入日程
              </NButton>
            </NSpace>
          </div>
        </div>

        <div v-else class="subtle-hint">
          点击「生成日程建议」，按重点顺序将未排期且需自己执行的任务放入连续空档（默认 30 分钟）。
        </div>
      </section>
    </div>

    <template #footer>
      <div class="modal-footer-split">
        <NButton quaternary :loading="skipping" @click="handleSkipToday">暂不计划（跳过）</NButton>
        <NSpace>
          <NButton @click="emit('update:show', false)">关闭</NButton>
          <NButton type="primary" :loading="savingPlan" @click="handleSavePlan">保存今日计划</NButton>
        </NSpace>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.plan-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 70dvh;
  overflow-y: auto;
  padding-right: 4px;
}

.plan-section {
  padding: 13px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.plan-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.plan-sec-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.batch-ops {
  display: flex;
  align-items: center;
  gap: 6px;
}

.remaining-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
}

.carryover-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.carryover-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.group-date-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.carryover-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.carryover-main {
  min-width: 140px;
  flex: 1;
}

.carryover-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.carryover-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.custom-date-move {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.decided-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
}

.decided-title {
  font-size: 11.5px;
  color: var(--text-muted);
}

.decided-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.decided-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
}

.decided-name {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.undo-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 11.5px;
  cursor: pointer;
  padding: 0 2px;
}

.undo-btn:hover {
  text-decoration: underline;
}

.work-window-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.window-label {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.window-sep {
  color: var(--text-muted);
}

.free-slots-strip {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.slot-chip {
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.slot-empty {
  font-size: 12px;
  color: var(--text-muted);
}

.replace-prompt {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12.5px;
}

.replace-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.focus-picked-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sub-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.focus-picked-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.focus-picked-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--accent-border);
}

.rank-pill {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-contrast);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.picked-title {
  flex: 1;
  min-width: 120px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.estimate-edit {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.est-label,
.est-unit {
  font-size: 11.5px;
  color: var(--text-muted);
}

.picked-ops {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.quick-add-focus {
  display: flex;
  align-items: center;
  gap: 8px;
}

.candidate-pool {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.candidate-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  max-width: 100%;
  transition: border-color 0.14s ease, color 0.14s ease;
}

.candidate-chip:hover {
  border-color: var(--accent-border);
  color: var(--accent);
}

.cand-title {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cand-est {
  font-size: 11px;
  color: var(--text-muted);
}

.suggestion-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
}

.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.suggestion-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
}

.sug-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.sug-times {
  flex-wrap: wrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.unscheduled-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
}

.unscheduled-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.unsched-title {
  color: var(--text-primary);
}

.unsched-reason {
  color: var(--text-muted);
}

.suggestion-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
}

.subtle-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.modal-footer-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
</style>
