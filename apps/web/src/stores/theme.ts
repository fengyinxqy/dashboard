import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type ThemeMode = 'light' | 'dark';
export type UiDensity = 'comfortable' | 'compact';

export const THEME_STORAGE_KEY = 'daily-cockpit-theme';
export const DENSITY_STORAGE_KEY = 'daily-cockpit-density';

function loadInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return 'light';
}

function loadInitialDensity(): UiDensity {
  if (typeof window === 'undefined') return 'compact';
  const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY);
  if (saved === 'comfortable' || saved === 'compact') return saved;
  return 'compact';
}

function applyThemeToDocument(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', mode);
}

function applyDensityToDocument(density: UiDensity): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-density', density);
}

export const useThemeStore = defineStore('theme', () => {
  const mode = ref<ThemeMode>(loadInitialTheme());
  const density = ref<UiDensity>(loadInitialDensity());

  applyThemeToDocument(mode.value);
  applyDensityToDocument(density.value);

  const isDark = computed(() => mode.value === 'dark');
  const isCompact = computed(() => density.value === 'compact');

  function setMode(next: ThemeMode): void {
    mode.value = next;
    applyThemeToDocument(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    }
  }

  function toggle(): void {
    setMode(mode.value === 'dark' ? 'light' : 'dark');
  }

  function setDensity(next: UiDensity): void {
    density.value = next;
    applyDensityToDocument(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
    }
  }

  function toggleDensity(): void {
    setDensity(density.value === 'compact' ? 'comfortable' : 'compact');
  }

  return {
    mode,
    isDark,
    density,
    isCompact,
    setMode,
    toggle,
    setDensity,
    toggleDensity,
  };
});
