<script setup lang="ts">
import type { AiDelegation, DailyReviewResponse } from '@dashboard/shared';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Clock,
  Timer,
  Undo2,
} from 'lucide-vue-next';
import {
  NButton,
  NDatePicker,
  NEmpty,
  NInput,
  NModal,
  NPopconfirm,
  NSkeleton,
  NSpace,
  NTag,
  useMessage,
} from 'naive-ui';
import { computed, reactive, ref, watch } from 'vue';
import { api, type CarryoverItemInput } from '@/api/endpoints';
import { addDays, formatChineseDateFull, formatLocalDate } from '@/utils/date';

const props = defineProps<{
  show: boolean;
  date?: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  updated: [];
  'open-delegation': [delegation: AiDelegation];
}>();

const message = useMessage();

const selectedDate = ref(props.date || formatLocalDate());
const loading = ref(false);
const saving = ref(false);
const applyingCarryover = ref(false);
const reviewData = ref<DailyReviewResponse | null>(null);
const reflection = ref('');

const customDates = reactive<Record<string, string | null>>({});

const tomorrowOfSelected = computed(() => addDays(selectedDate.value, 1));

const reviewStatusLabel = computed(() => {
  if (!reviewData.value?.review) return '未保存';
  return reviewData.value.review.status === 'final' ? '已定稿' : '草稿';
});

const reviewStatusType = computed<'default' | 'warning' | 'success'>(() => {
  if (!reviewData.value?.review) return 'default';
  return reviewData.value.review.status === 'final' ? 'success' : 'warning';
});

const actionLabelMap: Record<string, string> = {
  move: '已移动',
  keep: '保留原状',
  cancel: '已取消',
};

async function loadReview(): Promise<void> {
  loading.value = true;
  try {
    const res = await api.getDailyReview(selectedDate.value);
    reviewData.value = res;
    reflection.value = res.review?.reflection ?? '';
    for (const t of res.summary.remaining_tasks) {
      if (!(t.task_id in customDates)) {
        customDates[t.task_id] = tomorrowOfSelected.value;
      }
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '加载每日复盘失败');
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.show, props.date] as const,
  ([visible, propDate]) => {
    if (!visible) return;
    selectedDate.value = propDate || formatLocalDate();
    void loadReview();
  },
  { immediate: true },
);

watch(selectedDate, () => {
  if (props.show) {
    void loadReview();
  }
});

async function applyCarryover(items: CarryoverItemInput[], tip: string, date = selectedDate.value): Promise<void> {
  if (applyingCarryover.value || items.length === 0) return;
  applyingCarryover.value = true;
  try {
    await api.applyCarryover(date, items);
    const draft = reflection.value;
    await loadReview();
    reflection.value = draft;
    message.success(tip);
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '安排剩余任务失败');
  } finally {
    applyingCarryover.value = false;
  }
}

function acceptAdjustment(taskId: string, estimate?: number): void {
  void applyCarryover([{
    task_id: taskId, action: 'move', source_date: selectedDate.value,
    target_date: tomorrowOfSelected.value, ...(estimate ? { estimate } : {}),
  }], '已顺延至 ' + tomorrowOfSelected.value, tomorrowOfSelected.value);
}

function handleMoveTomorrow(taskId: string): void {
  if (reviewData.value?.tomorrow?.some(item => item.task_id === taskId)) {
    acceptAdjustment(taskId);
    return;
  }
  void applyCarryover(
    [{ task_id: taskId, action: 'move', target_date: tomorrowOfSelected.value }],
    `已移至 ${tomorrowOfSelected.value}（保留今日快照）`,
  );
}

function handleMoveCustom(taskId: string): void {
  const target = customDates[taskId];
  if (!target) {
    message.warning('请先选择目标日期');
    return;
  }
  void applyCarryover(
    [{ task_id: taskId, action: 'move', target_date: target }],
    `已移至 ${target}`,
  );
}

function handleKeep(taskId: string): void {
  void applyCarryover([{ task_id: taskId, action: 'keep' }], '已保留原状');
}

function handleCancel(taskId: string): void {
  void applyCarryover([{ task_id: taskId, action: 'cancel' }], '已取消（可撤销）');
}

async function handleUndoCarryover(taskId: string): Promise<void> {
  if (applyingCarryover.value) return;
  applyingCarryover.value = true;
  try {
    await api.undoCarryover(selectedDate.value, taskId);
    await loadReview();
    message.success('已撤销该决定');
    emit('updated');
  } catch (err) {
    message.error(err instanceof Error ? err.message : '撤销失败');
  } finally {
    applyingCarryover.value = false;
  }
}

async function saveReview(status: 'draft' | 'final'): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    reviewData.value = await api.updateDailyReview(selectedDate.value, {
      reflection: reflection.value,
      status,
      skipped: false,
    });
    message.success(status === 'final' ? '今日复盘已定稿保存' : '已保存复盘草稿');
    emit('updated');
    if (status === 'final') {
      emit('update:show', false);
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存复盘失败');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    style="width: 760px; max-width: calc(100vw - 20px)"
    :bordered="true"
    @update:show="emit('update:show', $event)"
  >
    <template #header>
      <div class="review-modal-header">
        <div class="review-title-wrap">
          <ClipboardCheck :size="16" aria-hidden="true" />
          <span>结束今天 · 每日复盘</span>
          <NTag size="tiny" :type="reviewStatusType" :bordered="false">
            {{ reviewStatusLabel }}
          </NTag>
        </div>
        <div class="review-date-switch">
          <NDatePicker
            v-model:formatted-value="selectedDate"
            type="date"
            size="small"
            value-format="yyyy-MM-dd"
            style="width: 146px"
          />
        </div>
      </div>
    </template>

    <NSkeleton v-if="loading && !reviewData" text :repeat="8" />

    <div v-else-if="reviewData" class="review-body">
      <div class="review-date-subtitle">{{ formatChineseDateFull(selectedDate) }}</div>

      <!-- KPI Strip -->
      <section class="review-kpi-grid tabular-nums">
        <div class="kpi-box">
          <span class="kpi-label">完成 / 剩余</span>
          <strong class="kpi-val">
            {{ reviewData.summary.completed_tasks.length }} / {{ reviewData.summary.remaining_tasks.length }}
          </strong>
          <span class="kpi-sub">当日任务对照共 {{ reviewData.summary.task_comparisons.length }} 项</span>
        </div>

        <div class="kpi-box">
          <span class="kpi-label">
            <Clock :size="12" aria-hidden="true" />
            计划时长
          </span>
          <strong class="kpi-val">
            {{ reviewData.summary.planned_minutes_total > 0 ? `${reviewData.summary.planned_minutes_total}m` : '未记录' }}
          </strong>
          <span class="kpi-sub">按关联日程时段并集统计</span>
        </div>

        <div class="kpi-box">
          <span class="kpi-label">
            <Timer :size="12" aria-hidden="true" />
            实际专注
          </span>
          <strong class="kpi-val">
            {{ reviewData.summary.focus_minutes_total > 0 || reviewData.summary.task_comparisons.some(t => t.actual_recorded) ? `${reviewData.summary.focus_minutes_total}m` : '未记录' }}
          </strong>
          <span class="kpi-sub">
            任务 {{ reviewData.summary.actual_focus_minutes_total }}m · 独立 {{ reviewData.summary.standalone_focus_minutes }}m
          </span>
        </div>

        <div class="kpi-box">
          <span class="kpi-label">未计时任务</span>
          <strong class="kpi-val">{{ reviewData.summary.task_comparisons.filter(t => !t.actual_recorded).length }}</strong>
          <span class="kpi-sub">未计时标为「未记录」；AI 不计入个人专注</span>
        </div>
      </section>

      <!-- Task-by-task Comparison -->
      <section class="review-section">
        <div class="sec-head">
          <span class="sec-title">任务计划与专注对照</span>
          <span class="sec-hint">同一任务多段排期合并为一项；已移走任务保留当日快照</span>
        </div>

        <div v-if="reviewData.summary.task_comparisons.length > 0" class="comparison-list">
          <div
            v-for="item in reviewData.summary.task_comparisons"
            :key="item.task_id"
            class="comparison-row"
            :class="{ completed: item.completed }"
          >
            <span class="comp-status-icon" :class="{ done: item.completed }" aria-hidden="true">
              <CheckCircle2 v-if="item.completed" :size="14" />
              <Circle v-else :size="14" />
            </span>
            <span class="comp-title">{{ item.title }}</span>
            <NTag v-if="item.is_ai_delegated" size="tiny" type="info" :bordered="false">
              AI 委派
            </NTag>
            <span class="comp-metric tabular-nums">
              计划：{{ item.planned_recorded && item.planned_minutes !== null ? `${item.planned_minutes}m` : '未记录' }}
            </span>
            <span class="comp-metric tabular-nums">
              专注：{{ item.actual_recorded && item.actual_minutes !== null ? `${item.actual_minutes}m` : '未记录' }}
            </span>
          </div>
        </div>
        <NEmpty v-else size="small" description="当日暂无任务或计时记录" />
      </section>

      <!-- AI Pending Acceptance -->
      <section v-if="reviewData.summary.ai_pending_acceptance.length > 0" class="review-section">
        <div class="sec-head">
          <span class="sec-title">
            <Bot :size="14" aria-hidden="true" />
            AI 待验收成果（{{ reviewData.summary.ai_pending_acceptance.length }}）
          </span>
        </div>
        <div class="ai-pending-list">
          <div
            v-for="del in reviewData.summary.ai_pending_acceptance"
            :key="del.id"
            class="ai-pending-row"
          >
            <div class="ai-pending-info">
              <strong class="ai-pending-title">{{ del.title }}</strong>
              <span class="ai-pending-summary">
                {{ del.result_summary || '已有远端交付，请查看并确认归档' }}
              </span>
            </div>
            <NButton size="tiny" type="primary" secondary @click="emit('open-delegation', del)">
              查看并验收
            </NButton>
          </div>
        </div>
      </section>

      <section v-if="reviewData.tomorrow?.length" class="review-section">
        <div class="sec-head">
          <span class="sec-title">明日调整 · {{ tomorrowOfSelected }}</span>
          <span class="sec-hint">为超时任务留出余量，确认后更新原任务日期和预计时长</span>
        </div>
        <div class="remaining-list">
          <div v-for="item in reviewData.tomorrow" :key="item.task_id" class="remaining-row">
            <div class="rem-title">
              {{ item.title }}
              <div class="sec-hint">
                {{ item.delta == null ? '缺少可比数据' : item.delta > 0 ? '超出 ' + item.delta + ' 分钟' : '未超时' }}
                · 建议预留 {{ item.estimate }} 分钟
              </div>
            </div>
            <NButton size="small" secondary type="primary" :disabled="applyingCarryover"
              @click="acceptAdjustment(item.task_id, item.estimate)">确认顺延</NButton>
          </div>
        </div>
      </section>

      <!-- Remaining Tasks Carryover -->
      <section class="review-section">
        <div class="sec-head">
          <span class="sec-title">安排剩余任务（{{ reviewData.summary.remaining_tasks.length }}）</span>
          <span class="sec-hint">移动原任务并保留当日快照，不搬移历史日程</span>
        </div>

        <div v-if="reviewData.summary.remaining_tasks.length > 0" class="remaining-list">
          <div
            v-for="item in reviewData.summary.remaining_tasks"
            :key="item.task_id"
            class="remaining-row"
          >
            <span class="rem-title">{{ item.title }}</span>
            <span v-if="reviewData.tomorrow && !reviewData.tomorrow.some(t => t.task_id === item.task_id) && !item.is_ai_delegated"
              class="sec-hint">已处理或日期已变更</span>
            <div v-else class="rem-actions">
              <NButton
                size="tiny"
                type="primary"
                secondary
                :disabled="applyingCarryover"
                @click="handleMoveTomorrow(item.task_id)"
              >
                移至明天
              </NButton>
              <div class="custom-date-move">
                <NDatePicker
                  v-model:formatted-value="customDates[item.task_id]"
                  type="date"
                  size="small"
                  value-format="yyyy-MM-dd"
                  style="width: 124px"
                />
                <NButton
                  size="tiny"
                  quaternary
                  :disabled="applyingCarryover"
                  @click="handleMoveCustom(item.task_id)"
                >
                  <template #icon><ArrowRight :size="12" aria-hidden="true" /></template>
                  改期
                </NButton>
              </div>
              <NButton size="tiny" quaternary :disabled="applyingCarryover" @click="handleKeep(item.task_id)">
                保留
              </NButton>
              <NPopconfirm @positive-click="handleCancel(item.task_id)">
                <template #trigger>
                  <NButton size="tiny" quaternary type="error" :disabled="applyingCarryover">
                    取消
                  </NButton>
                </template>
                确认取消任务「{{ item.title }}」吗？
              </NPopconfirm>
            </div>
          </div>
        </div>
        <div v-else class="sec-hint">当日没有剩余待处理任务。</div>

        <div v-if="reviewData.summary.carryover_decisions.length > 0" class="decided-list">
          <div class="sec-hint">当日已记录结转（支持撤销）：</div>
          <div class="decided-chips">
            <div
              v-for="dec in reviewData.summary.carryover_decisions"
              :key="dec.id"
              class="decided-chip"
            >
              <span>{{ dec.task_snapshot?.title ?? dec.task_id }}</span>
              <NTag size="tiny" :bordered="false">
                {{ actionLabelMap[dec.action] ?? dec.action }}
                <template v-if="dec.action === 'move' && dec.target_date">
                  → {{ dec.target_date }}
                </template>
              </NTag>
              <button type="button" class="undo-btn" @click="handleUndoCarryover(dec.task_id)">
                <Undo2 :size="12" aria-hidden="true" />
                撤销
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- Reflection -->
      <section class="review-section">
        <div class="sec-head">
          <span class="sec-title">一句话感受 / 今日复盘</span>
          <span class="sec-hint">可随时存草稿、定稿、回看与修改，不会重复计数</span>
        </div>
        <NInput
          v-model:value="reflection"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 5 }"
          maxlength="2000"
          placeholder="写一句今天的节奏感受、关键收获或明天要避开的坑…"
        />
      </section>
    </div>

    <template #footer>
      <div class="modal-footer-split">
        <NButton @click="emit('update:show', false)">关闭</NButton>
        <NSpace>
          <NButton secondary :loading="saving" @click="saveReview('draft')">保存草稿</NButton>
          <NButton type="primary" :loading="saving" @click="saveReview('final')">
            完成并定稿
          </NButton>
        </NSpace>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.review-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding-right: 16px;
}

.review-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
}

.review-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 70dvh;
  overflow-y: auto;
  padding-right: 4px;
}

.review-date-subtitle {
  font-size: 12.5px;
  color: var(--text-secondary);
}

.review-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.kpi-box {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.kpi-val {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
}

.kpi-sub {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
}

.review-section {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}

.sec-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.sec-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.comparison-list,
.ai-pending-list,
.remaining-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.comparison-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
}

.comparison-row.completed .comp-title {
  color: var(--text-secondary);
}

.comp-status-icon {
  display: inline-flex;
  color: var(--text-muted);
}

.comp-status-icon.done {
  color: var(--success);
}

.comp-title {
  flex: 1;
  min-width: 140px;
  font-weight: 500;
  color: var(--text-primary);
}

.comp-metric {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.ai-pending-row,
.remaining-row {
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

.ai-pending-info {
  flex: 1;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ai-pending-title {
  font-size: 13px;
  color: var(--text-primary);
}

.ai-pending-summary {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rem-title {
  flex: 1;
  min-width: 140px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.rem-actions {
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

.undo-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 11.5px;
  cursor: pointer;
}

.undo-btn:hover {
  text-decoration: underline;
}

.modal-footer-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 680px) {
  .review-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
