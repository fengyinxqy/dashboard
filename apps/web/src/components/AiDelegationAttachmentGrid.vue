<script setup lang="ts">
import type { AiDelegationAttachment } from '@dashboard/shared';
import { ImageOff } from 'lucide-vue-next';
import { NImage, NImageGroup } from 'naive-ui';
import { formatFileSize } from '@/composables/usePastedImages';

withDefaults(
  defineProps<{
    attachments: AiDelegationAttachment[];
    size?: 'sm' | 'md';
  }>(),
  {
    size: 'md',
  },
);
</script>

<template>
  <div v-if="attachments.length > 0" class="delegation-attachments">
    <NImageGroup show-toolbar-tooltip>
      <div class="attachment-grid" :class="`size-${size}`">
        <div
          v-for="att in attachments"
          :key="att.id"
          class="attachment-thumb"
          :class="`size-${size}`"
          :title="`${att.filename}（${formatFileSize(att.size)}）`"
          @click.stop
        >
          <NImage
            :src="att.url"
            :alt="att.filename"
            object-fit="cover"
            lazy
            show-toolbar-tooltip
            class="thumb-image"
          >
            <template #error>
              <div class="thumb-error" :title="`无法加载 ${att.filename}`">
                <ImageOff :size="size === 'sm' ? 14 : 16" aria-hidden="true" />
                <span>加载失败</span>
              </div>
            </template>
          </NImage>
        </div>
      </div>
    </NImageGroup>
  </div>
</template>

<style scoped>
.delegation-attachments {
  width: 100%;
}

.attachment-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.attachment-grid.size-sm {
  gap: 6px;
}

.attachment-thumb {
  position: relative;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  overflow: hidden;
  flex-shrink: 0;
  transition: border-color 0.14s ease;
}

.attachment-thumb.size-sm {
  width: 52px;
  height: 52px;
}

.attachment-thumb.size-md {
  width: 76px;
  height: 76px;
}

.attachment-thumb:hover {
  border-color: var(--border-strong);
}

.thumb-image {
  width: 100%;
  height: 100%;
  display: block;
}

.thumb-image :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  cursor: zoom-in;
}

.thumb-error {
  width: 100%;
  height: 100%;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 10px;
  line-height: 1.2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px;
  text-align: center;
}
</style>
