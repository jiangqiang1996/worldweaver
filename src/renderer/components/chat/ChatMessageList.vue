<!-- 消息列表（对齐 ink-mind ChatMessageList）：Markdown 正文、操作菜单、流式运行态与来源引用。 -->
<template>
  <div ref="scrollRef" class="ww-chat-messages" data-testid="chat-messages" @scroll="handleScroll">
    <div v-if="!displayMessages.length" class="ww-chat-empty">
      <div class="ww-seal" style="width: 32px; height: 32px; font-size: 15px; margin: 0 auto 10px">织</div>
      <div class="ww-serif" style="font-size: 15px; margin-bottom: 4px">{{ emptyTitle }}</div>
      <div class="ww-muted" style="font-size: 12px; margin-bottom: 14px">{{ emptyHint }}</div>
      <div class="ww-chat-suggestions">
        <button v-for="s in suggestions" :key="s" type="button" class="ww-chat-suggestion" @click="emit('quick-send', s)">{{ s }}</button>
      </div>
    </div>

    <template v-else>
      <div v-for="m in displayMessages" :key="m.id" class="ww-chat-msg" :class="m.role">
        <div class="ww-chat-msg-head">
          <span class="ww-seal">{{ m.role === 'user' ? '我' : '织' }}</span>
          <span class="ww-kicker">{{ m.role === 'user' ? '用户' : assistantName }}</span>
          <span class="ww-muted ww-num" style="font-size: 10.5px">{{ shortTime(m.createdAt) }}</span>
          <span v-if="m.action" class="ww-chat-action" :class="m.action.kind">{{ m.action.label }}</span>
          <span v-if="m.tokens" class="ww-muted ww-num" style="font-size: 10px">{{ m.tokens }} tok</span>
          <span class="ww-chat-msg-menu">
            <ChatMessageMenu :message="m" :busy="busy"
              @regenerate="(msg) => emit('regenerate', msg)"
              @fork="(msg) => emit('fork', msg)"
              @remove="(msg) => emit('remove', msg)" />
          </span>
        </div>
        <div class="ww-chat-msg-body">
          <MarkdownSegment :text="m.text" />
        </div>
        <div v-if="m.sources?.length" class="ww-chat-sources">
          <div class="ww-kicker" style="font-size: 10px; margin-bottom: 4px">联网来源</div>
          <a v-for="(s, i) in m.sources.slice(0, 6)" :key="s.url + i" :href="s.url" target="_blank" rel="noopener noreferrer">
            [{{ i + 1 }}] {{ s.title }}
          </a>
        </div>
      </div>
      <div v-if="streamText" class="ww-chat-msg assistant">
        <div class="ww-chat-msg-head">
          <span class="ww-seal">织</span>
          <span class="ww-kicker">{{ assistantName }}</span>
          <span class="ww-muted" style="font-size: 10.5px">生成中…</span>
        </div>
        <div class="ww-chat-msg-body">
          <MarkdownSegment :text="streamText" /><span class="ww-chat-cursor">▌</span>
        </div>
      </div>
      <RunningStatus v-if="busy && !streamText" :start-time="startTime" :divider="true" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { AssistantMessage } from '../../../main/agent/assistant'
import ChatMessageMenu from './ChatMessageMenu.vue'
import MarkdownSegment from './MarkdownSegment.vue'
import RunningStatus from './RunningStatus.vue'

const props = withDefaults(defineProps<{
  messages: AssistantMessage[]
  streamText?: string
  assistantName?: string
  emptyTitle?: string
  emptyHint?: string
  suggestions?: string[]
  busy?: boolean
  startTime?: number | null
}>(), {
  streamText: '',
  assistantName: '助手',
  emptyTitle: '开始对话',
  emptyHint: '用自然语言描述你想创建的世界或想下达的指令。',
  suggestions: () => [],
  busy: false,
  startTime: null
})

const emit = defineEmits<{
  'quick-send': [text: string]
  regenerate: [message: AssistantMessage]
  fork: [message: AssistantMessage]
  remove: [message: AssistantMessage]
}>()
const scrollRef = ref<HTMLElement | null>(null)
const displayMessages = computed(() => props.messages)
const stickToBottom = ref(true)

function shortTime(iso: string): string {
  try { return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }
  catch { return '' }
}
function handleScroll() {
  const el = scrollRef.value
  if (!el) return
  stickToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48
}
watch(() => [displayMessages.value.length, props.streamText, props.busy], async () => {
  await nextTick()
  const el = scrollRef.value
  if (el && stickToBottom.value) el.scrollTop = el.scrollHeight
}, { immediate: true })
</script>

<style scoped>
.ww-chat-msg-menu { margin-left: auto; opacity: 0; transition: opacity .15s ease; }
.ww-chat-msg:hover .ww-chat-msg-menu, .ww-chat-msg-menu:focus-within { opacity: 1; }
</style>
