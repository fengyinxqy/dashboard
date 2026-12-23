<script setup lang="ts">
import {
  darkTheme,
  dateZhCN,
  NConfigProvider,
  NDialogProvider,
  NMessageProvider,
  zhCN,
} from 'naive-ui';
import { computed } from 'vue';
import AppShell from '@/layouts/AppShell.vue';
import { useThemeStore } from '@/stores/theme';
import { darkThemeOverrides, lightThemeOverrides } from '@/theme/naiveTheme';

const themeStore = useThemeStore();

const naiveTheme = computed(() => (themeStore.isDark ? darkTheme : null));
const overrides = computed(() =>
  themeStore.isDark ? darkThemeOverrides : lightThemeOverrides,
);
</script>

<template>
  <NConfigProvider
    :theme="naiveTheme"
    :theme-overrides="overrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
  >
    <NMessageProvider>
      <NDialogProvider>
        <AppShell />
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
