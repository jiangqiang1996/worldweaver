<!-- 历史会话列表（对齐 ink-mind SessionHistoryList）：切换、删除与新建会话。 -->
<template>
  <div class="ww-session-history" data-testid="chat-session-history">
    <div class="ww-between" style="margin-bottom: 8px">
      <span class="ww-kicker">历史会话（{{ sessions.length }}）</span>
      <n-button size="tiny" quaternary @click="emit('close')">关闭</n-button>
    </div>
    <div class="ww-session-history-list">
      <div v-for="s in sessions" :key="s.id" class="ww-session-item" :class="{ active: s.id === activeId }">
        <button type="button" class="ww-session-open" @click="emit('switch', s.id)">
          <span class="ww-session-title">{{ s.title }}</span>
          <span class="ww-muted" style="font-size: 10.5px">
            {{ shortTime(s.updatedAt) }} · {{ s.messageCount }} 条{{ s.modelId ? ` · ${s.modelId}` : '' }}
          </span>
        </button>
        <n-button size="tiny" quaternary type="error" aria-label="删除会话" @click="emit('delete', s.id)">删</n-button>
      </div>
      <p v-if="!sessions.length" class="ww-muted" style="font-size: 12px; text-align: center">暂无历史会话</p>
    </div>
    <n-button size="small" type="primary" style="margin-top: 8px" @click="emit('new')">新会话</n-button>
  </div>
</template>

<script setup lang="ts">
import type { AssistantSessionSummary } from '../../../main/agent/assistant'

defineProps<{ sessions: readonly AssistantSessionSummary[]; activeId?: string }>()
const emit = defineEmits<{ close: []; switch: [id: string]; delete: [id: string]; new: [] }>()

function shortTime(iso: string): string {
  try { return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }
  catch { return '' }
}
</script>

<style scoped>
.ww-session-history { display: flex; flex-direction: column; min-height: 0; padding: 10px; }
.ww-session-history-list { flex: 1; min-height: 0; overflow-y: auto; display: grid; align-content: start; gap: 4px; }
.ww-session-item { display: flex; align-items: center; gap: 4px; padding: 5px 6px; border: 1px solid transparent; border-radius: 3px; }
.ww-session-item.active { border-color: var(--ww-accent); background: var(--ww-accent-soft); }
.ww-session-open { flex: 1; min-width: 0; display: grid; gap: 2px; text-align: left; border: none; background: transparent; cursor: pointer; padding: 0; }
.ww-session-title { font-size: 12px; color: var(--ww-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
