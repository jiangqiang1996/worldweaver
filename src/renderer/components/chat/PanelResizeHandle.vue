<!-- 对话面板左缘宽度拖拽手柄（对齐 ink-mind PanelResizeHandle）：
     视觉 5px / 命中 11px、hover 高亮、方向键步进、Home 复位，读屏 separator 语义。 -->
<template>
  <div
    class="ww-resize-handle" :class="{ 'is-dragging': dragging }"
    role="separator" aria-orientation="vertical" tabindex="0"
    :aria-label="`调整${label}宽度`"
    :aria-valuenow="Math.round(width)" :aria-valuemin="minWidth" :aria-valuemax="maxWidth"
    :data-testid="testid"
    @mousedown.prevent="emit('drag', $event)"
    @keydown="emit('key', $event)"
  />
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  width: number
  minWidth: number
  maxWidth: number
  dragging: boolean
  label: string
  testid?: string
}>(), { testid: undefined })
const emit = defineEmits<{ drag: [event: MouseEvent]; key: [event: KeyboardEvent] }>()
</script>

<style scoped>
.ww-resize-handle { position: relative; width: 6px; min-width: 6px; flex-shrink: 0; cursor: col-resize; z-index: 5; background: transparent; }
.ww-resize-handle::before {
  content: ''; position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: 3px; height: 42px; border-radius: 2px; background: var(--ww-accent); opacity: 0; transition: opacity .15s ease;
}
.ww-resize-handle:hover::before, .ww-resize-handle.is-dragging::before, .ww-resize-handle:focus-visible::before { opacity: .85; }
.ww-resize-handle::after { content: ''; position: absolute; inset: 0 -3px; }
.ww-resize-handle:focus-visible { outline: none; }
</style>
