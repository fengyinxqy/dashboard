<script setup lang="ts">
import type {
  DailyReviewResponse,
  HabitWithStats,
  InsightsDayFact,
  InsightsDayState,
} from '@dashboard/shared';
import {
  AlertCircle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-vue-next';
import { NButton, NDrawer, NDrawerContent, NSkeleton, NTag } from 'naive-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api } from '@/api/endpoints';
import {
  describeDayState,
  describeReviewStatus,
  formatDurationMinutes,
  getWeekdayCn,
} from '@/utils/insights';

const props = defineProps<{
  show: boolean;
  date: string | null;
  dayState: InsightsDayState | null;
  dayFact: InsightsDayFact | null;
  serverToday: string;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  'step-day': [delta: number];
}>();

const isMobileViewport = ref(false);
let mobileMql: MediaQueryList | null = null;

function handleMobileChange(ev?: MediaQueryListEvent): void {
  isMobileViewport.value = ev ? ev.matches : Boolean(mobileMql?.matches);
}

function handleDrawerKeydown(e: KeyboardEvent): void {
  if (!props.show || !props.date) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    emit('step-day', -1);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    emit('step-day', 1);
  }
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mobileMql = window.matchMedia('(max-width: 767px)');
    handleMobileChange();
    mobileMql.addEventListener('change', handleMobileChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleDrawerKeydown);
  }
});

onUnmounted(() => {
  mobileMql?.removeEventListener('change', handleMobileChange);
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleDrawerKeydown);
  }
  detailAbort?.abort();
});

const detailLoading = ref(false);
const detailError = ref<string | null>(null);
const reviewData = ref<DailyReviewResponse | null>(null);
const habitsData = ref<HabitWithStats[]>([]);

let detailSeq = 0;
let detailAbort: AbortController | null = null;

const isLeapDay = computed(() => Boolean(props.date?.endsWith('-02-29')));
const isToday = computed(() => Boolean(props.date && props.date === props.serverToday));

const resolvedState = computed<InsightsDayState | null>(() => {
  if (props.dayState) return props.dayState;
  if (props.dayFact) return props.dayFact.state;
  if (!props.date) return null;
  if (props.date > props.serverToday) return 'future';
  return 'unrecorded';
});

const stateInfo = computed(() =>
  resolvedState.value ? describeDayState(resolvedState.value) : null,
);

const checkedHabitsForDay = computed(() => {
  if (!props.date) return [];
  return habitsData.value.filter((h) => h.checkins.includes(props.date!));
});

const uncheckedActiveHabitsForDay = computed(() => {
  if (!props.date) return [];
  return habitsData.value.filter((h) => !h.archived && !h.checkins.includes(props.date!));
});

async function loadDayDetails(): Promise<void> {
  const targetDate = props.date;
  detailAbort?.abort();
  const controller = new AbortController();
  detailAbort = controller;
  const seq = ++detailSeq;
  reviewData.value = null;
  habitsData.value = [];
  detailError.value = null;

  if (!props.show || !targetDate || resolvedState.value !== 'recorded') {
    detailLoading.value = false;
    return;
  }

  detailLoading.value = true;
  try {
    const [reviewRes, habitsRes] = await Promise.all([
      api.getDailyReview(targetDate, controller.signal),
      api.listHabits({ from: targetDate, to: targetDate, include_archived: true }, controller.signal),
    ]);
    if (seq !== detailSeq || controller.signal.aborted) return;
    reviewData.value = reviewRes;
    habitsData.value = habitsRes;
  } catch (err) {
    if (seq !== detailSeq || controller.signal.aborted) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    detailError.value = err instanceof Error ? err.message : '加载当日明细失败';
  } finally {
    if (seq === detailSeq) {
      detailLoading.value = false;
    }
  }
}

watch(
  () => [props.show, props.date, resolvedState.value] as const,
  () => {
    void loadDayDetails();
  },
  { immediate: true },
);
</script>

<template>
  <NDrawer
    :show="show"
    :placement="isMobileViewport ? 'bottom' : 'right'"
    :width="isMobileViewport ? undefined : 500"
    :height="isMobileViewport ? '86vh' : undefined"
    @update:show="emit('update:show', $event)"
  >
    <NDrawerContent closable>
      <template #header>
        <div class="drawer-head-wrap">
          <div class="drawer-head-title-block">
            <div class="drawer-date-row tabular-nums">
              <span>{{ date ?? '—' }}</span>
              <span v-if="date" class="drawer-weekday">{{ getWeekdayCn(date) }}</span>
              <NTag v-if="isLeapDay" size="small" type="warning" :bordered="false" round>
                闰日
              </NTag>
              <NTag v-if="isToday" size="small" type="primary" :bordered="false" round>
                今日进行中
              </NTag>
            </div>
            <div v-if="stateInfo" class="drawer-sub">
              {{ stateInfo.label }} · 只读核验视图
            </div>
          </div>

          <div class="drawer-nav-btns">
            <NButton
              size="tiny"
              quaternary
              aria-label="查看上一天"
              @click="emit('step-day', -1)"
            >
              <template #icon><ChevronLeft :size="14" /></template>
              上一天
            </NButton>
            <NButton
              size="tiny"
              quaternary
              aria-label="查看下一天"
              @click="emit('step-day', 1)"
            >
              下一天
              <template #icon><ChevronRight :size="14" /></template>
            </NButton>
          </div>
        </div>
      </template>

      <div v-if="!date" class="drawer-empty">未选择日期</div>

      <!-- Future / Before coverage / Unrecorded -->
      <div
        v-else-if="resolvedState && resolvedState !== 'recorded'"
        class="drawer-empty-card"
      >
        <div class="empty-icon" aria-hidden="true">
          <Calendar :size="20" />
        </div>
        <h3 class="empty-title">{{ stateInfo?.label }}</h3>
        <p class="empty-desc">{{ stateInfo?.description }}</p>
        <NTag v-if="isLeapDay" size="small" type="warning" :bordered="false" round>
          {{ date }} 闰日可正常定位与查询
        </NTag>
      </div>

      <!-- Recorded Day Detail -->
      <div v-else class="drawer-body">
        <!-- Summary Strip strictly aligned with InsightsDayFact -->
        <div v-if="dayFact" class="summary-strip tabular-nums">
          <div class="summary-kpi">
            <div class="kpi-label">完成任务</div>
            <div class="kpi-val">
              {{ dayFact.tasks_completed ?? 0 }} / {{ dayFact.tasks_planned ?? 0 }}
            </div>
          </div>
          <div class="summary-kpi">
            <div class="kpi-label">个人专注</div>
            <div class="kpi-val">{{ formatDurationMinutes(dayFact.focus_minutes_total) }}</div>
          </div>
          <div class="summary-kpi">
            <div class="kpi-label">习惯打卡</div>
            <div class="kpi-val">{{ dayFact.habit_checkins_raw ?? 0 }} 次</div>
          </div>
          <div class="summary-kpi">
            <div class="kpi-label">当日复盘</div>
            <div class="kpi-val kpi-val-sm">
              {{ describeReviewStatus(dayFact.review_status) }}
            </div>
          </div>
        </div>

        <div v-if="dayFact" class="focus-breakdown-note tabular-nums">
          计划时长 {{ formatDurationMinutes(dayFact.planned_minutes_total) }} · 任务专注
          {{ formatDurationMinutes(dayFact.task_focus_minutes) }} + 独立专注
          {{ formatDurationMinutes(dayFact.standalone_focus_minutes) }}
          <template v-if="(dayFact.tasks_without_time ?? 0) > 0">
            · 未计时任务 {{ dayFact.tasks_without_time }} 项
          </template>
        </div>

        <!-- Detail fetch loading / error -->
        <div v-if="detailLoading" class="detail-skeletons">
          <NSkeleton text :repeat="3" />
          <NSkeleton height="56px" :sharp="false" />
        </div>

        <div v-else-if="detailError" class="detail-error" role="alert">
          <AlertCircle :size="16" class="err-icon" aria-hidden="true" />
          <span class="err-text">{{ detailError }}（上方当日汇总数值仍可核验）</span>
          <NButton size="tiny" secondary type="primary" @click="loadDayDetails">
            <template #icon><RefreshCw :size="12" /></template>
            重试
          </NButton>
        </div>

        <template v-else-if="reviewData">
          <!-- Daily Reflection -->
          <section v-if="reviewData.review?.reflection" class="detail-section">
            <h3 class="detail-section-title">复盘记录</h3>
            <div class="reflection-box">{{ reviewData.review.reflection }}</div>
          </section>

          <!-- Tasks & Focus Comparisons -->
          <section class="detail-section">
            <div class="detail-section-head">
              <h3 class="detail-section-title">任务与个人专注明细</h3>
              <span class="detail-section-meta tabular-nums">
                共 {{ reviewData.summary.task_comparisons.length }} 项
              </span>
            </div>

            <div
              v-if="reviewData.summary.task_comparisons.length === 0"
              class="detail-row muted-row"
            >
              当日无计划或完成任务（真实 0 值记录日）
            </div>

            <div v-else class="detail-list">
              <div
                v-for="task in reviewData.summary.task_comparisons"
                :key="task.task_id"
                class="detail-row"
              >
                <div class="detail-row-top">
                  <span class="detail-row-title">{{ task.title }}</span>
                  <NTag
                    size="small"
                    :bordered="false"
                    :type="task.completed ? 'success' : 'default'"
                    round
                  >
                    {{ task.completed ? '已完成' : '未完成' }}
                  </NTag>
                </div>
                <div class="detail-row-sub tabular-nums">
                  计划 {{ task.planned_recorded ? formatDurationMinutes(task.planned_minutes) : '未排期' }}
                  · 专注
                  {{
                    task.actual_recorded
                      ? formatDurationMinutes(task.actual_minutes)
                      : '未计时（不计入节省）'
                  }}
                </div>
              </div>
            </div>
          </section>

          <!-- Carryover Decisions -->
          <section
            v-if="reviewData.summary.carryover_decisions.length > 0"
            class="detail-section"
          >
            <h3 class="detail-section-title">结转与改期记录</h3>
            <div class="detail-list">
              <div
                v-for="item in reviewData.summary.carryover_decisions"
                :key="item.id"
                class="detail-row"
              >
                <div class="detail-row-top">
                  <span class="detail-row-title">
                    {{ item.task_snapshot?.title ?? item.task_id }}
                  </span>
                  <NTag size="small" type="warning" :bordered="false" round>
                    {{
                      item.action === 'move'
                        ? `移至 ${item.target_date ?? '后续'}`
                        : item.action === 'keep'
                          ? '保留延后'
                          : '已取消'
                    }}
                  </NTag>
                </div>
              </div>
            </div>
          </section>

          <!-- Habit Checkins -->
          <section class="detail-section">
            <div class="detail-section-head">
              <h3 class="detail-section-title">习惯打卡状态</h3>
              <span class="detail-section-meta tabular-nums">
                已打卡 {{ checkedHabitsForDay.length }} 项
              </span>
            </div>

            <div
              v-if="checkedHabitsForDay.length === 0 && uncheckedActiveHabitsForDay.length === 0"
              class="detail-row muted-row"
            >
              当日无习惯打卡记录
            </div>

            <div v-else class="detail-list">
              <div
                v-for="habit in checkedHabitsForDay"
                :key="habit.id"
                class="detail-row habit-row"
              >
                <span class="detail-row-title">
                  {{ habit.name }}
                  <span v-if="habit.archived" class="archived-note">（已归档）</span>
                </span>
                <NTag size="small" type="primary" :bordered="false" round>已打卡</NTag>
              </div>

              <div
                v-for="habit in uncheckedActiveHabitsForDay"
                :key="habit.id"
                class="detail-row habit-row"
              >
                <span class="detail-row-title">{{ habit.name }}</span>
                <NTag size="small" :bordered="false" round>
                  {{ isToday ? '今日未截止' : '未打卡' }}
                </NTag>
              </div>
            </div>
          </section>
        </template>
      </div>
    </NDrawerContent>
  </NDrawer>
</template>

<style scoped>
.drawer-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  width: 100%;
  padding-right: 12px;
}

.drawer-head-title-block {
  min-width: 0;
}

.drawer-date-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.drawer-weekday {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.drawer-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}

.drawer-nav-btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.drawer-empty {
  padding: 24px 0;
  text-align: center;
  color: var(--text-muted);
}

.drawer-empty-card {
  padding: 28px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.empty-icon {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.empty-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  max-width: 340px;
}

.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.summary-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.summary-kpi {
  padding: 9px 10px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.kpi-label {
  font-size: 11px;
  color: var(--text-muted);
}

.kpi-val {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  margin-top: 2px;
}

.kpi-val-sm {
  font-size: 12.5px;
}

.focus-breakdown-note {
  padding: 8px 10px;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  font-size: 12px;
  color: var(--text-secondary);
}

.detail-skeletons {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.detail-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.25);
  font-size: 12px;
}

.err-icon {
  color: var(--danger);
  flex-shrink: 0;
}

.err-text {
  flex: 1;
  color: var(--text-primary);
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.detail-section-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-secondary);
}

.detail-section-meta {
  font-size: 11.5px;
  color: var(--text-muted);
}

.reflection-box {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.detail-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-row {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: 12.5px;
}

.muted-row {
  color: var(--text-muted);
}

.detail-row-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.detail-row-title {
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.detail-row-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.habit-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.archived-note {
  font-weight: 400;
  font-size: 11.5px;
  color: var(--text-muted);
}

@media (max-width: 767px) {
  .summary-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
