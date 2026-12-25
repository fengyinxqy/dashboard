<script setup lang="ts">
import { ref } from 'vue';
import { useGlobalPointerGlow } from '@/composables/useGlobalPointerGlow';

const coreRef = ref<HTMLElement | null>(null);
const haloRef = ref<HTMLElement | null>(null);

const { isEnabled, isActive } = useGlobalPointerGlow({
  core: coreRef,
  halo: haloRef,
});
</script>

<template>
  <div
    v-if="isEnabled"
    class="pointer-glow-layer"
    :class="{ 'is-active': isActive }"
    aria-hidden="true"
  >
    <div ref="haloRef" class="pointer-glow-halo" />
    <div ref="coreRef" class="pointer-glow-core" />
  </div>
</template>

<style scoped>
.pointer-glow-layer {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 40;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  opacity: 0;
  mix-blend-mode: var(--pointer-glow-blend, normal);
}

.pointer-glow-halo,
.pointer-glow-core {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 50%;
  pointer-events: none;
  transform: translate3d(-9999px, -9999px, 0);
}

.pointer-glow-halo {
  width: 620px;
  height: 620px;
  background: radial-gradient(
    circle,
    var(--pointer-glow-halo-inner) 0%,
    var(--pointer-glow-halo-mid) 38%,
    transparent 72%
  );
}

.pointer-glow-core {
  width: 400px;
  height: 400px;
  background: radial-gradient(
    circle,
    var(--pointer-glow-core-inner) 0%,
    var(--pointer-glow-core-mid) 34%,
    transparent 68%
  );
}

/* Opt in to ambient pointer motion only for fine-pointer devices without reduced-motion preference */
@media (prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine) {
  .pointer-glow-layer {
    display: block;
    transition: opacity 0.38s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .pointer-glow-layer.is-active {
    opacity: 1;
    transition: opacity 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .pointer-glow-halo,
  .pointer-glow-core {
    will-change: transform;
  }
}
</style>
