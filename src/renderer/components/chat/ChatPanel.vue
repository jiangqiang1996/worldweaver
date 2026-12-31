<template>
  <div class="ww-chat-panel" :class="{ compact }">
    <div class="ww-chat-panel-head">
      <div style="min-width: 0">
        <div class="ww-row" style="gap: 8px">
          <span class="ww-seal">{{ scope === 'global' ? '全' : '谕' }}</span>
          <span class="ww-serif" style="font-size: 14px; font-weight: 600">{{ title }}</span>
          <span v-if="busy" class="ww-chat-busy">生成中</span>
        </div>
        <div v-if="subtitle" class="ww-muted" style="font-size: 11px; margin-top: 2px">{{ subtitle }}</div>
      </div>
      <div class="ww-row" style="gap: 4px; flex-shrink: 0">
        <n-button size="tiny" quaternary title="新会话" @click="newSession">新会话</n-button>
        <n-button v-if="closable" size="tiny" quaternary aria-label="收起助手" @click="emit('close')">收起</n-button>
      </div>
    </div>

    <n-alert v-if="error" type="error" closable :show-icon="false" style="margin: 6px 10px 0" @close="error = ''">
      {{ error }}
    </n-alert>

    <ChatMessageList
      class="ww-chat-panel-list"
      :messages="messages"
      :stream-text="streamText"
      :assistant-name="assistantName"
      :empty-title="emptyTitle"
      :empty-hint="emptyHint"
      :suggestions="suggestions"
      @quick-send="handleQuickSend"
    />

    <div v-if="pending.length" class="ww-chat-queue">
      排队 {{ pending.length }} 条：{{ pending.join('；') }}
    </div>

    <ChatInput
      :busy="busy"
      :draft-key="draftKey"
      :input-class="inputClass"
      :placeholder="placeholder"
      :show-web-toggle="showWebToggle"
      :web-search="webSearch"
      @update:web-search="webSearch = $event"
      @send="handleSend"
      @abort="handleAbort"
      @slash-command="handleSlashCommand"
    />
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { api } from '../../api'
import type { AssistantMessage } from '../../../main/agent/assistant'
import ChatInput from './ChatInput.vue'
import ChatMessageList from './ChatMessageList.vue'

const props = withDefaults(defineProps<{
  scope: 'global' | 'project'
  worldId?: string
  title?: string
  subtitle?: string
  assistantName?: string
  emptyTitle?: string
  emptyHint?: string
  suggestions?: string[]
  draftKey?: string
  inputClass?: string
  placeholder?: string
  showWebToggle?: boolean
  compact?: boolean
  closable?: boolean
}>(), {
  title: '世界织者助手',
  subtitle: '支持自然语言创建世界、联网检索与权威神谕',
  assistantName: '世界织者',
  emptyTitle: '有什么想创造或改写的？',
  emptyHint: '可用一段话描述世界观与角色，或直接下达神谕；开启「联网搜索」可引用公开资料。',
  suggestions: () => [],
  draftKey: 'chat',
  inputClass: '',
  placeholder: '',
  showWebToggle: true,
  compact: false,
  closable: false
})

const emit = defineEmits<{ 'world-created': [worldId: string]; close: [] }>()

const sessionId = ref<string | undefined>(undefined)
const messages = ref<AssistantMessage[]>([])
const streamText = ref('')
const busy = ref(false)
const webSearch = ref(false)
const error = ref('')
const pending = ref<string[]>([])
let unsub: (() => void) | null = null

function scopeMatches(evScope: string, evSession?: string, evWorldId?: string): boolean {
  if (evScope !== props.scope) return false
  if (props.scope === 'project' && evWorldId && props.worldId && evWorldId !== props.worldId) return false
  return !evSession || !sessionId.value || evSession === sessionId.value
}

onMounted(() => {
  unsub = api.onPush((ev) => {
    if (ev.type === 'assistant:chunk' && scopeMatches(ev.scope, ev.sessionId, ev.worldId)) {
      streamText.value += ev.text
    }
  })
  api.assistant.history({ scope: props.scope, worldId: props.worldId })
    .then((list) => { messages.value = list })
    .catch((e) => { error.value = `加载对话历史失败：${e instanceof Error ? e.message : String(e)}` })
})
onUnmounted(() => { unsub?.(); unsub = null })

async function newSession() {
  try {
    const res = await api.assistant.newSession({ scope: props.scope, worldId: props.worldId })
    sessionId.value = res.sessionId
    messages.value = res.messages
    streamText.value = ''
    pending.value = []
    error.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

function handleSlashCommand(cmd: string) {
  if (cmd === 'new' || cmd === 'clear') void newSession()
}

function handleQuickSend(text: string) {
  void send(text)
}

function handleSend(text: string, delivery: 'steer' | 'queue') {
  // 空闲时 Ctrl+Enter 与 Enter 一致立即发送；仅在生成中或已有排队时才入队
  if (busy.value || (delivery === 'queue' && pending.value.length)) {
    pending.value.push(text)
    return
  }
  void send(text)
}

async function send(text: string) {
  if (busy.value || !text.trim()) return
  busy.value = true
  error.value = ''
  streamText.value = ''
  const tmpId = `tmp_${Date.now()}`
  messages.value = [...messages.value, {
    id: tmpId, role: 'user', text, createdAt: new Date().toISOString()
  }]
  try {
    const res = await api.assistant.send({
      scope: props.scope,
      worldId: props.worldId,
      sessionId: sessionId.value,
      text,
      webSearch: webSearch.value
    })
    sessionId.value = res.sessionId
    const finalAssistant = res.aborted
      ? { ...res.assistantMessage, text: streamText.value || res.assistantMessage.text, action: undefined }
      : res.assistantMessage
    messages.value = [...messages.value.filter((m) => m.id !== tmpId), res.userMessage, finalAssistant]
    if (res.assistantMessage.action?.kind === 'world_created' && res.assistantMessage.action.worldId) {
      emit('world-created', res.assistantMessage.action.worldId)
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    messages.value = messages.value.filter((m) => m.id !== tmpId)
  } finally {
    streamText.value = ''
    busy.value = false
    if (pending.value.length) {
      const next = pending.value.shift()!
      void send(next)
    }
  }
}

async function handleAbort() {
  try {
    await api.assistant.abort({ scope: props.scope, worldId: props.worldId, sessionId: sessionId.value })
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
</script>
