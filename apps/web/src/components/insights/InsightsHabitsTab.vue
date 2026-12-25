<script setup lang="ts">
import { computed } from 'vue';
import { InsightsHabitPanel, type HabitInsightsQuery } from '@/modules/insights/habits';
import type { InsightsModuleContext } from '@/modules/insights/registry';
import { useInsightsStore } from '@/stores/insights';

const props = defineProps<{
  context: InsightsModuleContext;
}>();

const store = useInsightsStore();

const habitQuery = computed<HabitInsightsQuery>(() => ({
  period: props.context.query.period,
  start: props.context.query.start,
  end: props.context.query.end,
  calendar_mode: store.habitCalendarMode,
}));
</script>

<template>
  <InsightsHabitPanel
    :query="habitQuery"
    :period-response="props.context.periodResponse"
    :auto-load="!props.context.periodLoading"
    :loading="props.context.periodLoading && !props.context.periodResponse"
    :habit-filter="store.habitFilter"
    :selected-habit-id="store.selectedHabitId"
    @update:habit-filter="(f) => (store.habitFilter = f)"
    @update:calendar-mode="(m) => (store.habitCalendarMode = m)"
    @update:selected-habit-id="(id) => (store.selectedHabitId = id)"
    @select-day="(date) => props.context.openDayDrawer(date)"
  />
</template>
