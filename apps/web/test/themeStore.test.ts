import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DENSITY_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useThemeStore,
} from '@/stores/theme';

describe('useThemeStore mode & density persistence', () => {
  const storage = new Map<string, string>();
  const attrs = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    attrs.clear();
    setActivePinia(createPinia());

    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
      },
    });
    vi.stubGlobal('document', {
      documentElement: {
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to light mode and compact cockpit density and syncs DOM attributes', () => {
    const store = useThemeStore();
    expect(store.mode).toBe('light');
    expect(store.isDark).toBe(false);
    expect(store.density).toBe('compact');
    expect(store.isCompact).toBe(true);
    expect(attrs.get('data-theme')).toBe('light');
    expect(attrs.get('data-density')).toBe('compact');
  });

  it('persists theme and density toggles across fresh store instances', () => {
    const store1 = useThemeStore();
    store1.toggle();
    store1.toggleDensity();

    expect(storage.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(storage.get(DENSITY_STORAGE_KEY)).toBe('comfortable');
    expect(attrs.get('data-theme')).toBe('dark');
    expect(attrs.get('data-density')).toBe('comfortable');

    setActivePinia(createPinia());
    const store2 = useThemeStore();
    expect(store2.isDark).toBe(true);
    expect(store2.isCompact).toBe(false);
  });
});
