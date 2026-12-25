import { onMounted, onUnmounted, ref, type Ref } from 'vue';

export interface PointerGlowOptions {
  /** Half-life (ms) for the inner core aura following the pointer. */
  coreHalfLifeMs?: number;
  /** Half-life (ms) for the outer diffusion halo trailing the pointer. */
  haloHalfLifeMs?: number;
  /** Half-life (ms) for diffusion spread expansion & settle. */
  spreadHalfLifeMs?: number;
  /** Maximum scale factor applied to the outer diffusion halo during motion. */
  maxSpread?: number;
  /** Scale factor contracted toward when fading out on window leave. */
  exitSpread?: number;
}

export interface PointerGlowElements {
  core: Ref<HTMLElement | null>;
  halo: Ref<HTMLElement | null>;
}

const DEFAULT_CORE_HALF_LIFE_MS = 48;
const DEFAULT_HALO_HALF_LIFE_MS = 135;
const DEFAULT_SPREAD_HALF_LIFE_MS = 150;
const DEFAULT_MAX_SPREAD = 1.2;
const DEFAULT_EXIT_SPREAD = 0.92;
const POSITION_EPSILON = 0.25;
const SPREAD_EPSILON = 0.002;
const MAX_FRAME_DT_MS = 64;

/**
 * Frame-rate-independent exponential smoothing factor in [0, 1].
 * After `halfLifeMs`, the remaining distance to the target halves.
 */
export function computeExpSmoothingFactor(dtMs: number, halfLifeMs: number): number {
  if (dtMs <= 0) return 0;
  if (halfLifeMs <= 0) return 1;
  return 1 - Math.pow(0.5, dtMs / halfLifeMs);
}

/**
 * Accumulates pointer travel distance (px) into a subtle, polling-rate-independent
 * diffusion scale target bounded by [1, maxSpread].
 */
export function computeNextSpreadTarget(
  currentTargetSpread: number,
  distancePx: number,
  maxSpread = DEFAULT_MAX_SPREAD,
): number {
  if (maxSpread <= 1) return 1;
  const base = Math.min(Math.max(currentTargetSpread, 1), maxSpread);
  if (distancePx <= 0) return base;
  const boost = (distancePx / 260) * (maxSpread - 1);
  return Math.min(base + boost, maxSpread);
}

/**
 * Returns true when core, halo, and spread have converged close enough to stop rAF.
 */
export function isGlowSettled(
  coreX: number,
  coreY: number,
  haloX: number,
  haloY: number,
  targetX: number,
  targetY: number,
  spread: number,
  targetSpread: number,
): boolean {
  return (
    Math.abs(coreX - targetX) < POSITION_EPSILON &&
    Math.abs(coreY - targetY) < POSITION_EPSILON &&
    Math.abs(haloX - targetX) < POSITION_EPSILON &&
    Math.abs(haloY - targetY) < POSITION_EPSILON &&
    Math.abs(spread - targetSpread) < SPREAD_EPSILON
  );
}

export function useGlobalPointerGlow(
  elements: PointerGlowElements,
  options: PointerGlowOptions = {},
) {
  const coreHalfLifeMs = options.coreHalfLifeMs ?? DEFAULT_CORE_HALF_LIFE_MS;
  const haloHalfLifeMs = options.haloHalfLifeMs ?? DEFAULT_HALO_HALF_LIFE_MS;
  const spreadHalfLifeMs = options.spreadHalfLifeMs ?? DEFAULT_SPREAD_HALF_LIFE_MS;
  const maxSpread = options.maxSpread ?? DEFAULT_MAX_SPREAD;
  const exitSpread = options.exitSpread ?? DEFAULT_EXIT_SPREAD;

  const isEnabled = ref(false);
  const isActive = ref(false);

  let reducedMotionQuery: MediaQueryList | null = null;
  let finePointerQuery: MediaQueryList | null = null;
  let listenersAttached = false;

  let rafId: number | null = null;
  let lastFrameTime = 0;

  let hasPosition = false;
  let targetX = 0;
  let targetY = 0;
  let coreX = 0;
  let coreY = 0;
  let haloX = 0;
  let haloY = 0;
  let spread = 1;
  let targetSpread = 1;

  function applyTransforms(): void {
    const coreEl = elements.core.value;
    const haloEl = elements.halo.value;
    if (coreEl) {
      coreEl.style.transform = `translate3d(${coreX.toFixed(1)}px, ${coreY.toFixed(1)}px, 0) translate3d(-50%, -50%, 0)`;
    }
    if (haloEl) {
      haloEl.style.transform = `translate3d(${haloX.toFixed(1)}px, ${haloY.toFixed(1)}px, 0) translate3d(-50%, -50%, 0) scale(${spread.toFixed(4)})`;
    }
  }

  function stopLoop(): void {
    if (rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastFrameTime = 0;
  }

  function tick(now: number): void {
    rafId = null;
    if (!isEnabled.value || !hasPosition) {
      lastFrameTime = 0;
      return;
    }

    const dtMs = lastFrameTime > 0 ? Math.min(Math.max(now - lastFrameTime, 0), MAX_FRAME_DT_MS) : 16;
    lastFrameTime = now;

    const coreAlpha = computeExpSmoothingFactor(dtMs, coreHalfLifeMs);
    const haloAlpha = computeExpSmoothingFactor(dtMs, haloHalfLifeMs);
    const spreadAlpha = computeExpSmoothingFactor(dtMs, spreadHalfLifeMs);

    coreX += (targetX - coreX) * coreAlpha;
    coreY += (targetY - coreY) * coreAlpha;
    haloX += (targetX - haloX) * haloAlpha;
    haloY += (targetY - haloY) * haloAlpha;

    // Gently decay active diffusion boost back to resting scale (1.0) when pointer pauses
    if (isActive.value && targetSpread > 1) {
      targetSpread += (1 - targetSpread) * computeExpSmoothingFactor(dtMs, 170);
      if (targetSpread - 1 < SPREAD_EPSILON) {
        targetSpread = 1;
      }
    }

    spread += (targetSpread - spread) * spreadAlpha;

    const settled = isGlowSettled(
      coreX,
      coreY,
      haloX,
      haloY,
      targetX,
      targetY,
      spread,
      targetSpread,
    );

    if (settled) {
      coreX = targetX;
      coreY = targetY;
      haloX = targetX;
      haloY = targetY;
      spread = targetSpread;
      applyTransforms();
      lastFrameTime = 0;
      return;
    }

    applyTransforms();
    rafId = window.requestAnimationFrame(tick);
  }

  function ensureLoop(): void {
    if (rafId !== null || typeof window === 'undefined') return;
    lastFrameTime = 0;
    rafId = window.requestAnimationFrame(tick);
  }

  function deactivate(immediate = false): void {
    isActive.value = false;
    if (immediate) {
      hasPosition = false;
      targetSpread = 1;
      spread = 1;
      stopLoop();
      return;
    }
    if (hasPosition) {
      targetSpread = exitSpread;
      ensureLoop();
    }
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!isEnabled.value) return;
    if (e.pointerType && e.pointerType !== 'mouse') {
      deactivate(true);
      return;
    }

    const nextX = e.clientX;
    const nextY = e.clientY;

    if (!isActive.value || !hasPosition) {
      // Snap immediately on entry so the glow never flies in from (0, 0) or the previous exit edge
      targetX = nextX;
      targetY = nextY;
      coreX = nextX;
      coreY = nextY;
      haloX = nextX;
      haloY = nextY;
      spread = 0.95;
      targetSpread = 1.04;
      hasPosition = true;
      applyTransforms();
      isActive.value = true;
      ensureLoop();
      return;
    }

    const dx = nextX - targetX;
    const dy = nextY - targetY;
    const dist = Math.hypot(dx, dy);

    targetX = nextX;
    targetY = nextY;
    targetSpread = computeNextSpreadTarget(targetSpread, dist, maxSpread);
    ensureLoop();
  }

  function handlePointerDown(e: PointerEvent): void {
    if (e.pointerType && e.pointerType !== 'mouse') {
      deactivate(true);
    }
  }

  function handleDocumentPointerLeave(): void {
    deactivate(false);
  }

  function handleWindowMouseOut(e: MouseEvent): void {
    if (e.relatedTarget !== null) return;
    deactivate(false);
  }

  function handleWindowBlur(): void {
    deactivate(false);
  }

  function handleVisibilityChange(): void {
    if (typeof document !== 'undefined' && document.hidden) {
      deactivate(true);
    }
  }

  function attachPointerListeners(): void {
    if (listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('mouseout', handleWindowMouseOut, { passive: true });
    window.addEventListener('blur', handleWindowBlur);
    document.documentElement?.addEventListener('pointerleave', handleDocumentPointerLeave, {
      passive: true,
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    listenersAttached = true;
  }

  function detachPointerListeners(): void {
    if (!listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerdown', handlePointerDown);
    window.removeEventListener('mouseout', handleWindowMouseOut);
    window.removeEventListener('blur', handleWindowBlur);
    document.documentElement?.removeEventListener('pointerleave', handleDocumentPointerLeave);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    listenersAttached = false;
  }

  function syncCapability(): void {
    const prefersReducedMotion = Boolean(reducedMotionQuery?.matches);
    const hasFineHoverPointer = finePointerQuery ? finePointerQuery.matches : true;
    const nextEnabled = !prefersReducedMotion && hasFineHoverPointer;

    isEnabled.value = nextEnabled;
    if (nextEnabled) {
      attachPointerListeners();
    } else {
      deactivate(true);
      detachPointerListeners();
    }
  }

  onMounted(() => {
    if (typeof window === 'undefined') return;
    if (typeof window.matchMedia === 'function') {
      reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
      reducedMotionQuery.addEventListener('change', syncCapability);
      finePointerQuery.addEventListener('change', syncCapability);
    }
    syncCapability();
  });

  onUnmounted(() => {
    deactivate(true);
    detachPointerListeners();
    reducedMotionQuery?.removeEventListener('change', syncCapability);
    finePointerQuery?.removeEventListener('change', syncCapability);
    reducedMotionQuery = null;
    finePointerQuery = null;
  });

  return {
    isEnabled,
    isActive,
  };
}
