<script setup lang="ts">
import AiDelegationEfficiencyPanel from '@/components/insights/AiDelegationEfficiencyPanel.vue';
import type { InsightsModuleContext } from '@/modules/insights/registry';

const props = defineProps<{
  context: InsightsModuleContext;
}>();
</script>

<template>
  <AiDelegationEfficiencyPanel
    :period="props.context.query.period"
    :start="props.context.query.start"
    :end="props.context.query.end"
    :embedded="true"
  />
</template>
