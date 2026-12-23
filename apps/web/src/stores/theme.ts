import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'daily-cockpit-theme';

function loadInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return 'light';
}

function applyThemeToDocument(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', mode);
}

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<ThemeMode>(loadInitialTheme());
  applyThemeToDocument(mode.value);

  const isDark = computed(() => mode.value === 'dark');

  function setMode(next: ThemeMode): void {
    mode.value = next;
    applyThemeToDocument(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  }

  function toggle(): void {
    setMode(mode.value === 'dark' ? 'light' : 'dark');
  }

  return {
    mode,
    isDark,
    setMode,
    toggle,
  };
});
