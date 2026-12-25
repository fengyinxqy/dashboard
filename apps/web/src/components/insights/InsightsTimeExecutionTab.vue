<script setup lang="ts">
import type { InsightsModuleContext } from '@/modules/insights/registry';
import { TimeExecutionAnalysisPanel } from '@/modules/insights/time-execution';
import { useInsightsStore } from '@/stores/insights';

const props = defineProps<{
  context: InsightsModuleContext;
}>();

const store = useInsightsStore();
</script>

<template>
  <TimeExecutionAnalysisPanel
    :query="props.context.query"
    :selected-date="props.context.selectedDate"
    :task-filter="store.timeTaskFilter"
    @update:task-filter="(f) => (store.timeTaskFilter = f)"
    @select-date="(date) => props.context.openDayDrawer(date)"
  />
</template>
