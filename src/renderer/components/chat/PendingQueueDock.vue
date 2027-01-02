<!-- 排队区汇总条（对齐 ink-mind PendingQueueDock）：排队消息不进消息流，可提升为插话或撤回。 -->
<template>
  <n-popover trigger="click" placement="top-start" :show-arrow="false">
    <template #trigger>
      <button type="button" class="ww-pending-dock" :title="`排队 ${items.length} 条消息`">
        <span class="ww-pending-count">排队 {{ items.length }}</span>
        <span class="ww-pending-preview">{{ items[0]?.text.replaceAll('\n', ' ') }}</span>
      </button>
    </template>
    <div class="ww-pending-list">
      <div class="ww-kicker" style="font-size: 11px; margin-bottom: 4px">待发送消息（{{ items.length }}）</div>
      <div v-for="item in items" :key="item.id" class="ww-pending-item">
        <span v-if="item.delivery === 'after'" class="ww-pill">轮后</span>
        <span class="ww-pending-text" :title="item.text">{{ item.text }}</span>
        <n-button text size="tiny" :disabled="inFlightIds.has(item.id)" @click="emit('promote', item.id)">插话</n-button>
        <n-button text size="tiny" type="error" :disabled="inFlightIds.has(item.id)" @click="emit('cancel', item.id)">撤回</n-button>
      </div>
    </div>
  </n-popover>
</template>

<script setup lang="ts">
export interface PendingQueueItem { id: string; text: string; delivery: 'steer' | 'queue' | 'after'; createdAt: string }
withDefaults(defineProps<{ items: readonly PendingQueueItem[]; inFlightIds?: ReadonlySet<string> }>(), {
  inFlightIds: () => new Set<string>()
})
const emit = defineEmits<{ promote: [id: string]; cancel: [id: string] }>()
</script>

<style scoped>
.ww-pending-dock {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 8px;
  border: 1px dashed var(--ww-border-strong); border-radius: 3px;
  background: var(--ww-surface-2); color: var(--ww-muted); font-size: 11px; text-align: left; cursor: pointer;
}
.ww-pending-dock:hover { background: var(--ww-surface-3); color: var(--ww-text); }
.ww-pending-count { flex: 0 0 auto; color: var(--ww-accent); font-weight: 600; }
.ww-pending-preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ww-pending-list { display: grid; gap: 6px; max-width: 380px; max-height: 280px; overflow-y: auto; }
.ww-pending-item { display: flex; align-items: center; gap: 6px; padding-top: 6px; border-top: 1px solid var(--ww-border); font-size: 12px; }
.ww-pending-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
