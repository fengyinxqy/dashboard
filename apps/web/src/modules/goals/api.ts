import { ApiError, buildQuery, request, requestEnvelope } from '@/api/client';
import type {
  Goal,
  GoalCreateInput,
  GoalDecomposeApplyInput,
  GoalDecomposeApplyResponse,
  GoalDecomposePreviewInput,
  GoalDecomposePreviewResponse,
  GoalDetail,
  GoalInsightsResponse,
  GoalLinkCreateInput,
  GoalListQuery,
  GoalListResult,
  GoalMilestoneCreateInput,
  GoalMilestoneUpdateInput,
  GoalUpdateInput,
  ReplanApplyInput,
  ReplanApplyResult,
  ReplanPreviewRequest,
  ReplanPreviewResponse,
  WeeklyPlan,
  WeeklyPlanApplyInput,
  WeeklyPlanApplyResult,
  WeeklyPlanPreviewRequest,
} from './types';

/**
 * v1.4 前端适配层接口路径集中定义。
 * 与 ARIE-75 约定的服务端路由保持一致；接口尚未部署时由上层降级为“功能暂不可用”，保护既有页面。
 */
export const V14_ENDPOINTS = {
  goals: '/api/goals',
  goalById: (id: string) => `/api/goals/${encodeURIComponent(id)}`,
  goalMilestones: (id: string) => `/api/goals/${encodeURIComponent(id)}/milestones`,
  goalMilestoneById: (id: string, milestoneId: string) =>
    `/api/goals/${encodeURIComponent(id)}/milestones/${encodeURIComponent(milestoneId)}`,
  goalLinks: (id: string) => `/api/goals/${encodeURIComponent(id)}/links`,
  goalLinkById: (id: string, linkId: string) =>
    `/api/goals/${encodeURIComponent(id)}/links/${encodeURIComponent(linkId)}`,
  goalAction: (id: string, action: 'pause' | 'resume' | 'complete' | 'archive') =>
    `/api/goals/${encodeURIComponent(id)}/${action}`,
  decomposePreview: '/api/goals/decompose/preview',
  decomposeApply: '/api/goals/decompose/apply',
  weeklyPlans: '/api/weekly-plans',
  weeklyPlanPreview: '/api/weekly-plans/preview',
  weeklyPlanApply: (id: string) => `/api/weekly-plans/${encodeURIComponent(id)}/apply`,
  replanPreview: '/api/weekly-plans/replan/preview',
  replanApply: '/api/weekly-plans/replan/apply',
  goalInsights: '/api/insights/goals',
} as const;

/**
 * 服务端尚未提供 v1.4 路由时（Fastify 未匹配路由返回 404 “接口不存在”），
 * 前端需要识别为“功能未就绪”而不是数据损坏或用户操作失败。
 */
export function isEndpointUnavailableError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if ([405, 500, 501, 502, 503, 504].includes(err.status)) return true;
    if (err.status === 404) {
      if (err.message.includes('接口不存在')) return true;
      if (/route .* not found/i.test(err.message)) return true;
      if (err.code === 'NOT_FOUND' && /not found/i.test(err.message)) return true;
    }
    return false;
  }
  if (err instanceof TypeError) return true;
  return false;
}

export function describeV14Error(err: unknown, fallback: string): string {
  if (isEndpointUnavailableError(err)) {
    return '服务端 v1.4 接口尚未就绪，已保留原有功能与数据';
  }
  if (err instanceof ApiError) {
    if (err.status === 409) {
      return err.message || '数据已被其他操作更新，请重新加载后再试';
    }
    return err.message || fallback;
  }
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

export function isConflictError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}

export const v14Api = {
  // ---------- 目标 ----------
  listGoals(params?: GoalListQuery, signal?: AbortSignal): Promise<GoalListResult> {
    return requestEnvelope<Goal[], { total?: number }>(
      `${V14_ENDPOINTS.goals}${buildQuery(
        params as Record<string, string | number | boolean | undefined>,
      )}`,
      signal ? { signal } : undefined,
    ).then((res) => ({
      data: res.data,
      total: res.meta?.total ?? res.data.length,
    }));
  },

  getGoal(id: string, signal?: AbortSignal): Promise<GoalDetail> {
    return request<GoalDetail>(
      V14_ENDPOINTS.goalById(id),
      signal ? { signal } : undefined,
    );
  },

  createGoal(input: GoalCreateInput): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goals, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateGoal(id: string, input: GoalUpdateInput): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalById(id), {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },

  pauseGoal(id: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalAction(id, 'pause'), { method: 'POST' });
  },
  resumeGoal(id: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalAction(id, 'resume'), { method: 'POST' });
  },
  completeGoal(id: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalAction(id, 'complete'), { method: 'POST' });
  },
  archiveGoal(id: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalAction(id, 'archive'), { method: 'POST' });
  },

  addMilestone(goalId: string, input: GoalMilestoneCreateInput): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalMilestones(goalId), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateMilestone(
    goalId: string,
    milestoneId: string,
    input: GoalMilestoneUpdateInput,
  ): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalMilestoneById(goalId, milestoneId), {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteMilestone(goalId: string, milestoneId: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalMilestoneById(goalId, milestoneId), {
      method: 'DELETE',
    });
  },

  addLink(goalId: string, input: GoalLinkCreateInput): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalLinks(goalId), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  removeLink(goalId: string, linkId: string): Promise<GoalDetail> {
    return request<GoalDetail>(V14_ENDPOINTS.goalLinkById(goalId, linkId), {
      method: 'DELETE',
    });
  },

  // ---------- 自然语言拆解 ----------
  previewDecomposition(
    input: GoalDecomposePreviewInput,
    signal?: AbortSignal,
  ): Promise<GoalDecomposePreviewResponse> {
    return request<GoalDecomposePreviewResponse>(V14_ENDPOINTS.decomposePreview, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  },

  applyDecomposition(input: GoalDecomposeApplyInput): Promise<GoalDecomposeApplyResponse> {
    return request<GoalDecomposeApplyResponse>(V14_ENDPOINTS.decomposeApply, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // ---------- 周规划 ----------
  previewWeeklyPlan(input: WeeklyPlanPreviewRequest, signal?: AbortSignal): Promise<WeeklyPlan> {
    return request<WeeklyPlan>(V14_ENDPOINTS.weeklyPlanPreview, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  },

  listWeeklyPlans(params?: {
    week_start?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ data: WeeklyPlan[]; total: number }> {
    return requestEnvelope<WeeklyPlan[], { total?: number }>(
      `${V14_ENDPOINTS.weeklyPlans}${buildQuery(params)}`,
    ).then((res) => ({ data: res.data, total: res.meta?.total ?? res.data.length }));
  },

  applyWeeklyPlan(planId: string, input: WeeklyPlanApplyInput): Promise<WeeklyPlanApplyResult> {
    return request<WeeklyPlanApplyResult>(V14_ENDPOINTS.weeklyPlanApply(planId), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // ---------- 动态重排 ----------
  previewReplan(input: ReplanPreviewRequest, signal?: AbortSignal): Promise<ReplanPreviewResponse> {
    return request<ReplanPreviewResponse>(V14_ENDPOINTS.replanPreview, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
  },

  applyReplan(input: ReplanApplyInput): Promise<ReplanApplyResult> {
    return request<ReplanApplyResult>(V14_ENDPOINTS.replanApply, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // ---------- 目标洞察 ----------
  getGoalInsights(
    query: { period: string; start?: string; end?: string; stall_days?: number },
    signal?: AbortSignal,
  ): Promise<GoalInsightsResponse> {
    return request<GoalInsightsResponse>(
      `${V14_ENDPOINTS.goalInsights}${buildQuery(query)}`,
      signal ? { signal } : undefined,
    );
  },
};
