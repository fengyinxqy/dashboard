import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import {
  computeExpSmoothingFactor,
  computeNextSpreadTarget,
  isGlowSettled,
  useGlobalPointerGlow,
} from '@/composables/useGlobalPointerGlow';

type Listener = (...args: unknown[]) => void;

interface MockMediaQuery {
  matches: boolean;
  addEventListener: (type: string, fn: Listener) => void;
  removeEventListener: (type: string, fn: Listener) => void;
  setMatches: (next: boolean) => void;
}

function createMockMediaQuery(initialMatches: boolean): MockMediaQuery {
  const listeners = new Set<Listener>();
  const mq: MockMediaQuery = {
    matches: initialMatches,
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
    setMatches: (next) => {
      mq.matches = next;
      for (const fn of listeners) fn({ matches: next });
    },
  };
  return mq;
}

describe('useGlobalPointerGlow pure helpers', () => {
  it('computes frame-rate-independent exponential smoothing factors', () => {
    expect(computeExpSmoothingFactor(0, 50)).toBe(0);
    expect(computeExpSmoothingFactor(50, 50)).toBeCloseTo(0.5, 5);
    expect(computeExpSmoothingFactor(100, 50)).toBeCloseTo(0.75, 5);
    expect(computeExpSmoothingFactor(16, 0)).toBe(1);
  });

  it('accumulates pointer travel distance into a bounded diffusion spread target', () => {
    expect(computeNextSpreadTarget(1, 0, 1.2)).toBe(1);
    const step1 = computeNextSpreadTarget(1, 130, 1.2);
    expect(step1).toBeCloseTo(1.1, 5);
    const step2 = computeNextSpreadTarget(step1, 130, 1.2);
    expect(step2).toBeCloseTo(1.2, 5);
    // Clamped to maxSpread regardless of huge jumps
    expect(computeNextSpreadTarget(step2, 500, 1.2)).toBeCloseTo(1.2, 5);
  });

  it('detects when core, halo, and spread have settled', () => {
    expect(isGlowSettled(100, 200, 100.1, 199.9, 100, 200, 1.001, 1)).toBe(true);
    expect(isGlowSettled(100, 200, 105, 200, 100, 200, 1, 1)).toBe(false);
    expect(isGlowSettled(100, 200, 100, 200, 100, 200, 1.05, 1)).toBe(false);
  });
});

describe('useGlobalPointerGlow lifecycle & interactions', () => {
  let reducedMotionMq: MockMediaQuery;
  let finePointerMq: MockMediaQuery;
  let windowListeners: Map<string, Set<Listener>>;
  let docListeners: Map<string, Set<Listener>>;
  let docElListeners: Map<string, Set<Listener>>;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let docHidden: boolean;

  function emit(map: Map<string, Set<Listener>>, type: string, event: unknown = {}) {
    const set = map.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(event);
  }

  function flushFrame(timestamp: number) {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(timestamp);
  }

  async function mountGlow() {
    const { createRenderer } = await import('vue');
    const coreEl = { style: { transform: '' } } as unknown as HTMLElement;
    const haloEl = { style: { transform: '' } } as unknown as HTMLElement;
    let exposed!: ReturnType<typeof useGlobalPointerGlow>;

    const Host = defineComponent({
      setup() {
        const core = ref<HTMLElement | null>(coreEl);
        const halo = ref<HTMLElement | null>(haloEl);
        exposed = useGlobalPointerGlow({ core, halo });
        return () => h('div');
      },
    });

    const noop = () => undefined;
    const { createApp } = createRenderer({
      patchProp: noop,
      insert: noop,
      remove: noop,
      createElement: () => ({}),
      createText: () => ({}),
      createComment: () => ({}),
      setText: noop,
      setElementText: noop,
      parentNode: () => null,
      nextSibling: () => null,
    });

    const app = createApp(Host);
    app.mount({});

    return {
      exposed,
      coreEl,
      haloEl,
      unmount: () => app.unmount(),
    };
  }

  beforeEach(() => {
    reducedMotionMq = createMockMediaQuery(false);
    finePointerMq = createMockMediaQuery(true);
    windowListeners = new Map();
    docListeners = new Map();
    docElListeners = new Map();
    rafQueue = new Map();
    nextRafId = 1;
    docHidden = false;

    const addTo = (map: Map<string, Set<Listener>>) => (type: string, fn: Listener) => {
      const set = map.get(type) ?? new Set<Listener>();
      set.add(fn);
      map.set(type, set);
    };
    const removeFrom = (map: Map<string, Set<Listener>>) => (type: string, fn: Listener) => {
      map.get(type)?.delete(fn);
    };

    vi.stubGlobal('window', {
      matchMedia: (query: string) => {
        if (query.includes('prefers-reduced-motion')) return reducedMotionMq;
        return finePointerMq;
      },
      addEventListener: addTo(windowListeners),
      removeEventListener: removeFrom(windowListeners),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue.delete(id);
      },
    });

    vi.stubGlobal('document', {
      get hidden() {
        return docHidden;
      },
      addEventListener: addTo(docListeners),
      removeEventListener: removeFrom(docListeners),
      documentElement: {
        addEventListener: addTo(docElListeners),
        removeEventListener: removeFrom(docElListeners),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('snaps to entry coordinates on first mouse move, trails smoothly, and stops rAF once settled', async () => {
    const { exposed, coreEl, haloEl, unmount } = await mountGlow();

    expect(exposed.isEnabled.value).toBe(true);
    expect(exposed.isActive.value).toBe(false);

    emit(windowListeners, 'pointermove', {
      pointerType: 'mouse',
      clientX: 420,
      clientY: 260,
    });

    expect(exposed.isActive.value).toBe(true);
    expect(coreEl.style.transform).toContain('translate3d(420.0px, 260.0px, 0)');
    expect(haloEl.style.transform).toContain('translate3d(420.0px, 260.0px, 0)');
    expect(rafQueue.size).toBe(1);

    // Move pointer further to trigger diffusion halo trail + spread
    emit(windowListeners, 'pointermove', {
      pointerType: 'mouse',
      clientX: 520,
      clientY: 310,
    });

    flushFrame(16);
    flushFrame(32);

    // Core should have moved closer to 520 than halo (inertial trail)
    const coreMatch = coreEl.style.transform.match(/translate3d\(([-\d.]+)px/);
    const haloMatch = haloEl.style.transform.match(/translate3d\(([-\d.]+)px/);
    expect(Number(coreMatch?.[1])).toBeGreaterThan(Number(haloMatch?.[1]));
    expect(Number(coreMatch?.[1])).toBeLessThanOrEqual(520);

    // Run enough frames for both layers and spread to settle cleanly
    let now = 48;
    for (let i = 0; i < 120 && rafQueue.size > 0; i++) {
      flushFrame(now);
      now += 16;
    }

    expect(rafQueue.size).toBe(0);
    expect(coreEl.style.transform).toContain('translate3d(520.0px, 310.0px, 0)');
    expect(haloEl.style.transform).toContain('scale(1.0000)');

    unmount();
  });

  it('fades out cleanly on pointer leave, mouseout to null, blur, and tab hide', async () => {
    const { exposed, unmount } = await mountGlow();

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 300, clientY: 200 });
    expect(exposed.isActive.value).toBe(true);

    emit(docElListeners, 'pointerleave');
    expect(exposed.isActive.value).toBe(false);

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 310, clientY: 200 });
    expect(exposed.isActive.value).toBe(true);

    // Non-null relatedTarget means cursor moved between child nodes — stay active
    emit(windowListeners, 'mouseout', { relatedTarget: {} });
    expect(exposed.isActive.value).toBe(true);

    // Null relatedTarget means cursor left the browser viewport — fade out
    emit(windowListeners, 'mouseout', { relatedTarget: null });
    expect(exposed.isActive.value).toBe(false);

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 320, clientY: 200 });
    emit(windowListeners, 'blur');
    expect(exposed.isActive.value).toBe(false);

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 330, clientY: 200 });
    docHidden = true;
    emit(docListeners, 'visibilitychange');
    expect(exposed.isActive.value).toBe(false);
    expect(rafQueue.size).toBe(0);

    unmount();
  });

  it('ignores touch pointer events so mobile taps never leave a stuck glow', async () => {
    const { exposed, unmount } = await mountGlow();

    emit(windowListeners, 'pointermove', { pointerType: 'touch', clientX: 100, clientY: 100 });
    expect(exposed.isActive.value).toBe(false);
    expect(rafQueue.size).toBe(0);

    // Switching from mouse to touch deactivates immediately
    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 120, clientY: 120 });
    expect(exposed.isActive.value).toBe(true);

    emit(windowListeners, 'pointerdown', { pointerType: 'touch' });
    expect(exposed.isActive.value).toBe(false);
    expect(rafQueue.size).toBe(0);

    unmount();
  });

  it('disables itself and stops rAF when prefers-reduced-motion is active or toggled on', async () => {
    reducedMotionMq.matches = true;
    const { exposed, unmount } = await mountGlow();

    expect(exposed.isEnabled.value).toBe(false);
    expect(windowListeners.get('pointermove')?.size ?? 0).toBe(0);

    // Dynamically turning reduced motion off enables tracking
    reducedMotionMq.setMatches(false);
    expect(exposed.isEnabled.value).toBe(true);

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 240, clientY: 180 });
    expect(exposed.isActive.value).toBe(true);
    expect(rafQueue.size).toBe(1);

    // Dynamically turning reduced motion back on immediately shuts down glow and rAF
    reducedMotionMq.setMatches(true);
    expect(exposed.isEnabled.value).toBe(false);
    expect(exposed.isActive.value).toBe(false);
    expect(rafQueue.size).toBe(0);
    expect(windowListeners.get('pointermove')?.size ?? 0).toBe(0);

    unmount();
  });

  it('cleans up listeners and cancels pending rAF on unmount', async () => {
    const { unmount } = await mountGlow();

    emit(windowListeners, 'pointermove', { pointerType: 'mouse', clientX: 150, clientY: 150 });
    expect(rafQueue.size).toBe(1);

    unmount();
    expect(rafQueue.size).toBe(0);
    expect(windowListeners.get('pointermove')?.size ?? 0).toBe(0);
    expect(docElListeners.get('pointerleave')?.size ?? 0).toBe(0);
  });
});
