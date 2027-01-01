import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  describeV14Error,
  isEndpointUnavailableError,
  v14Api,
} from '@/modules/goals/api';
import type {
  Goal,
  GoalCreateInput,
  GoalDetail,
  GoalLinkCreateInput,
  GoalListQuery,
  GoalMilestoneCreateInput,
  GoalMilestoneUpdateInput,
  GoalStatus,
  GoalUpdateInput,
} from '@/modules/goals/types';

function toGoal(detail: GoalDetail): Goal {
  const { milestones: _milestones, ...goal } = detail;
  void _milestones;
  return goal;
}

export const useGoalsStore = defineStore('goals', () => {
  const goals = ref<Goal[]>([]);
  const total = ref(0);
  const loading = ref(false);
  const error = ref<string | null>(null);
  /** null = 尚未请求；true = 接口可用；false = 服务端尚未提供 v1.4 目标接口 */
  const available = ref<boolean | null>(null);
  const lastLoadedAt = ref<number>(0);
  const pendingKeys = ref<Set<string>>(new Set());
  const detail = ref<GoalDetail | null>(null);
  const detailLoading = ref(false);
  const lastQuery = ref<GoalListQuery>({});
  let goalsRequestSeq = 0;
  let detailRequestSeq = 0;
  let detailRequestId: string | null = null;

  const activeGoals = computed(() => goals.value.filter((g) => g.status === 'active'));
  const hasGoals = computed(() => goals.value.length > 0);

  function isPending(key: string): boolean {
    return pendingKeys.value.has(key);
  }

  function beginPending(key: string): boolean {
    if (pendingKeys.value.has(key)) return false;
    const next = new Set(pendingKeys.value);
    next.add(key);
    pendingKeys.value = next;
    return true;
  }

  function endPending(key: string): void {
    const next = new Set(pendingKeys.value);
    next.delete(key);
    pendingKeys.value = next;
  }

  function applyDetail(updated: GoalDetail): void {
    const goal = toGoal(updated);
    const idx = goals.value.findIndex((g) => g.id === goal.id);
    if (idx >= 0) {
      const next = [...goals.value];
      next[idx] = goal;
      goals.value = next;
    } else if (lastQuery.value.status && lastQuery.value.status !== goal.status) {
      // 当前筛选不包含该状态时不强行插入
    } else {
      goals.value = [goal, ...goals.value];
      total.value += 1;
    }
    if (detail.value?.id === updated.id) {
      detail.value = updated;
    }
  }

  function markLoaded(): void {
    available.value = true;
    error.value = null;
    lastLoadedAt.value = Date.now();
  }

  function handleLoadError(err: unknown, fallback: string): void {
    if (isEndpointUnavailableError(err)) {
      available.value = false;
      error.value = null;
      goals.value = [];
      total.value = 0;
      return;
    }
    error.value = describeV14Error(err, fallback);
  }

  async function fetchGoals(query: GoalListQuery = {}, options?: { silent?: boolean }): Promise<void> {
    const seq = ++goalsRequestSeq;
    lastQuery.value = { ...query };
    loading.value = !options?.silent;
    try {
      const res = await v14Api.listGoals(query);
      if (seq !== goalsRequestSeq) return;
      goals.value = res.data;
      total.value = res.total;
      markLoaded();
    } catch (err) {
      if (seq !== goalsRequestSeq) return;
      handleLoadError(err, '加载目标失败');
    } finally {
      if (seq === goalsRequestSeq) loading.value = false;
    }
  }

  async function ensureLoaded(): Promise<void> {
    if (available.value === false || loading.value) return;
    if (lastLoadedAt.value > 0 && Date.now() - lastLoadedAt.value < 15_000) return;
    await fetchGoals({ status: 'active', limit: 200 }, { silent: true });
  }

  async function fetchDetail(id: string): Promise<void> {
    const seq = ++detailRequestSeq;
    detailRequestId = id;
    detailLoading.value = true;
    try {
      const next = await v14Api.getGoal(id);
      if (seq !== detailRequestSeq || detailRequestId !== id) return;
      detail.value = next;
      markLoaded();
    } catch (err) {
      if (seq !== detailRequestSeq || detailRequestId !== id) return;
      if (isEndpointUnavailableError(err)) {
        available.value = false;
      }
      throw err;
    } finally {
      if (seq === detailRequestSeq) detailLoading.value = false;
    }
  }

  async function createGoal(input: GoalCreateInput, key = 'goal:create'): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在提交，请稍候');
    try {
      const created = await v14Api.createGoal(input);
      markLoaded();
      applyDetail(created);
      if (lastQuery.value.status && lastQuery.value.status !== created.status) {
        // 保持筛选一致性：不在当前筛选时刷新列表
        await fetchGoals(lastQuery.value, { silent: true });
      }
      return created;
    } catch (err) {
      if (isEndpointUnavailableError(err)) available.value = false;
      throw new Error(describeV14Error(err, '创建目标失败'));
    } finally {
      endPending(key);
    }
  }

  async function updateGoal(id: string, input: GoalUpdateInput, key = `goal:update:${id}`): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在提交，请稍候');
    try {
      const updated = await v14Api.updateGoal(id, input);
      applyDetail(updated);
      return updated;
    } catch (err) {
      if (isEndpointUnavailableError(err)) available.value = false;
      throw new Error(describeV14Error(err, '保存目标失败'));
    } finally {
      endPending(key);
    }
  }

  async function changeGoalStatus(
    id: string,
    action: 'pause' | 'resume' | 'complete' | 'archive',
    key = `goal:${action}:${id}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在提交，请稍候');
    try {
      const fn =
        action === 'pause'
          ? v14Api.pauseGoal
          : action === 'resume'
            ? v14Api.resumeGoal
            : action === 'complete'
              ? v14Api.completeGoal
              : v14Api.archiveGoal;
      const updated = await fn(id);
      applyDetail(updated);
      const statusFilter = lastQuery.value.status;
      if (statusFilter && statusFilter !== (updated.status as GoalStatus)) {
        await fetchGoals(lastQuery.value, { silent: true });
      }
      return updated;
    } catch (err) {
      if (isEndpointUnavailableError(err)) available.value = false;
      throw new Error(describeV14Error(err, '更新目标状态失败'));
    } finally {
      endPending(key);
    }
  }

  async function addMilestone(
    goalId: string,
    input: GoalMilestoneCreateInput,
    key = `goal:milestone:add:${goalId}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在添加里程碑，请稍候');
    try {
      const updated = await v14Api.addMilestone(goalId, input);
      applyDetail(updated);
      return updated;
    } catch (err) {
      throw new Error(describeV14Error(err, '添加里程碑失败'));
    } finally {
      endPending(key);
    }
  }

  async function updateMilestone(
    goalId: string,
    milestoneId: string,
    input: GoalMilestoneUpdateInput,
    key = `goal:milestone:update:${milestoneId}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在更新里程碑，请稍候');
    try {
      const updated = await v14Api.updateMilestone(goalId, milestoneId, input);
      applyDetail(updated);
      return updated;
    } catch (err) {
      throw new Error(describeV14Error(err, '更新里程碑失败'));
    } finally {
      endPending(key);
    }
  }

  async function deleteMilestone(
    goalId: string,
    milestoneId: string,
    key = `goal:milestone:delete:${milestoneId}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在删除里程碑，请稍候');
    try {
      const updated = await v14Api.deleteMilestone(goalId, milestoneId);
      applyDetail(updated);
      return updated;
    } catch (err) {
      throw new Error(describeV14Error(err, '删除里程碑失败'));
    } finally {
      endPending(key);
    }
  }

  async function addLink(
    goalId: string,
    input: GoalLinkCreateInput,
    key = `goal:link:add:${goalId}:${input.target_type}:${input.target_id}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在关联，请稍候');
    try {
      const updated = await v14Api.addLink(goalId, input);
      applyDetail(updated);
      return updated;
    } catch (err) {
      throw new Error(describeV14Error(err, '关联记录失败'));
    } finally {
      endPending(key);
    }
  }

  async function removeLink(
    goalId: string,
    linkId: string,
    key = `goal:link:remove:${linkId}`,
  ): Promise<GoalDetail> {
    if (!beginPending(key)) throw new Error('正在移除关联，请稍候');
    try {
      const updated = await v14Api.removeLink(goalId, linkId);
      applyDetail(updated);
      return updated;
    } catch (err) {
      throw new Error(describeV14Error(err, '移除关联失败'));
    } finally {
      endPending(key);
    }
  }

  function resetDetail(): void {
    detailRequestSeq += 1;
    detailRequestId = null;
    detail.value = null;
    detailLoading.value = false;
  }

  return {
    goals,
    total,
    loading,
    error,
    available,
    lastLoadedAt,
    pendingKeys,
    detail,
    detailLoading,
    activeGoals,
    hasGoals,
    isPending,
    fetchGoals,
    ensureLoaded,
    fetchDetail,
    createGoal,
    updateGoal,
    changeGoalStatus,
    addMilestone,
    updateMilestone,
    deleteMilestone,
    addLink,
    removeLink,
    resetDetail,
  };
});
