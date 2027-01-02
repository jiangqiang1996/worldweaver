<!-- 消息操作菜单（对齐 ink-mind ChatMessageMenu）：复制、重新生成、从此处分叉、删除。 -->
<template>
  <n-dropdown trigger="click" placement="bottom-end" :options="options" @select="handleSelect">
    <button type="button" class="ww-msg-menu-btn" aria-label="消息操作" title="消息操作" data-testid="chat-message-menu-trigger">⋯</button>
  </n-dropdown>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useMessage } from 'naive-ui'
import type { AssistantMessage } from '../../../main/agent/assistant'

const props = defineProps<{ message: AssistantMessage; busy?: boolean }>()
const emit = defineEmits<{ regenerate: [message: AssistantMessage]; fork: [message: AssistantMessage]; remove: [message: AssistantMessage] }>()
const message = useMessage()

const options = computed(() => [
  { key: 'copy', label: '复制内容' },
  { key: 'regenerate', label: '从此重生成', disabled: props.busy || props.message.role !== 'user' },
  { key: 'fork', label: '从此处分叉', disabled: props.busy },
  { key: 'delete', label: '删除消息', disabled: props.busy }
])

async function handleSelect(key: string) {
  if (key === 'copy') {
    try { await navigator.clipboard.writeText(props.message.text); message.success('已复制') }
    catch { message.error('复制失败，请手动选中复制') }
  } else if (key === 'regenerate') emit('regenerate', props.message)
  else if (key === 'fork') emit('fork', props.message)
  else if (key === 'delete') emit('remove', props.message)
}
</script>

<style scoped>
.ww-msg-menu-btn {
  border: 0; background: transparent; color: var(--ww-muted); cursor: pointer;
  font-size: 15px; line-height: 1; padding: 2px 6px; border-radius: 3px;
}
.ww-msg-menu-btn:hover { background: var(--ww-surface-3); color: var(--ww-text); }
</style>
