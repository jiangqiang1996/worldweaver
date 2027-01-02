<!-- 对话面板（对齐 ink-mind 对话窗口交互）：表头/代理选择、历史会话、上下文用量、
     会话级模型与思考档位、插话/排队/轮后发送、运行态指示与消息操作菜单。 -->
<template>
  <div class="ww-chat-panel" :class="{ compact }">
    <ChatPanelHeader
      :scope="scope" :title="title" :busy="busy" :closable="closable"
      :allow-agent-switch="allowAgentSwitch"
      @switch-agent="(next) => emit('switch-agent', next)"
      @toggle-history="toggleHistory" @new-session="newSession" @close="emit('close')"
    />

    <n-alert v-if="error" type="error" closable :show-icon="false" style="margin: 6px 10px 0" @close="error = ''">
      {{ error }}
    </n-alert>

    <SessionHistoryList
      v-if="historyOpen && !pending.length"
      :sessions="sessions" :active-id="sessionId"
      @close="historyOpen = false"
      @switch="switchSession" @delete="deleteSession" @new="newSession"
    />

    <ChatMessageList
      v-else class="ww-chat-panel-list"
      :messages="messages" :stream-text="streamText"
      :assistant-name="assistantName" :empty-title="emptyTitle" :empty-hint="emptyHint"
      :suggestions="suggestions" :busy="busy" :start-time="startTime"
      @quick-send="handleQuickSend"
      @regenerate="regenerateFrom" @fork="forkFrom" @remove="removeMessage"
    />

    <div class="ww-chat-composer">
      <div v-if="usage && !compact" class="ww-chat-composer-row">
        <ContextUsage :usage="usage" :compressible="usage.compressible" @compress="newSession" />
        <n-select v-model:value="sessionModelId" size="tiny" clearable :options="modelOptions"
          placeholder="本会话模型（默认跟随设置）" data-testid="session-model-select"
          :disabled="busy" style="flex: 1; min-width: 120px" />
        <n-select v-model:value="sessionThinking" size="tiny" :options="thinkingOptions"
          :disabled="busy" style="width: 92px" title="本会话思考档位" />
      </div>
      <PendingQueueDock v-if="pending.length" :items="pending"
        @promote="promotePending" @cancel="cancelPending" />
      <ChatInput
        :chat-state="chatState" :busy="busy" :compact="compact"
        :draft-key="draftKey" :input-class="inputClass" :placeholder="placeholder"
        :show-web-toggle="showWebToggle" :web-search="webSearch"
        @update:web-search="webSearch = $event"
        @send="handleSend" @abort="handleAbort" @slash-command="handleSlashCommand"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../../api'
import type { AssistantContextUsage, AssistantMessage, AssistantSessionSummary } from '../../../main/agent/assistant'
import type { PushEvent } from '../../../main/simulation/orchestrator'
import { THINKING_LEVELS } from '../../../shared/reasoning-efforts'
import ChatInput from './ChatInput.vue'
import ChatMessageList from './ChatMessageList.vue'
import ChatPanelHeader from './ChatPanelHeader.vue'
import ContextUsage from './ContextUsage.vue'
import PendingQueueDock, { type PendingQueueItem } from './PendingQueueDock.vue'
import SessionHistoryList from './SessionHistoryList.vue'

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
  allowAgentSwitch?: boolean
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
  closable: false,
  allowAgentSwitch: false
})

const emit = defineEmits<{
  'world-created': [worldId: string]
  close: []
  'switch-agent': [scope: 'global' | 'project']
}>()

type Delivery = 'steer' | 'queue' | 'after'
type ChatState = 'idle' | 'sending' | 'streaming' | 'done' | 'aborted' | 'error'

const sessionId = ref<string | undefined>(undefined)
const messages = ref<AssistantMessage[]>([])
const sessions = ref<AssistantSessionSummary[]>([])
const streamText = ref('')
const chatState = ref<ChatState>('idle')
const startTime = ref<number | null>(null)
const webSearch = ref(false)
const error = ref('')
const historyOpen = ref(false)
const pending = ref<PendingQueueItem[]>([])
const pendingInFlight = ref<Set<string>>(new Set())
const usage = ref<AssistantContextUsage | null>(null)
const sessionModelId = ref<string | null>(null)
const sessionThinking = ref<string>('auto')
const modelOptions = ref<Array<{ label: string; value: string }>>([])
const thinkingOptions = [
  { label: '默认', value: 'auto' },
  ...THINKING_LEVELS.map(level => ({ label: level, value: level }))
]

const busy = computed(() => chatState.value === 'sending' || chatState.value === 'streaming')
let unsub: (() => void) | null = null

function scopeMatches(evScope: string, evSession?: string, evWorldId?: string): boolean {
  if (evScope !== props.scope) return false
  if (props.scope === 'project' && evWorldId && props.worldId && evWorldId !== props.worldId) return false
  return !evSession || !sessionId.value || evSession === sessionId.value
}

function reportBackgroundError(prefix: string, e: unknown): void {
  error.value = `${prefix}：${e instanceof Error ? e.message : String(e)}`
}

async function refreshSessions() {
  try { sessions.value = await api.assistant.sessions({ scope: props.scope, worldId: props.worldId }) }
  catch (e) { reportBackgroundError('加载会话列表失败', e) }
}
async function refreshUsage() {
  try { usage.value = await api.assistant.context({ scope: props.scope, worldId: props.worldId, sessionId: sessionId.value }) }
  catch (e) { reportBackgroundError('加载上下文用量失败', e) }
}

onMounted(() => {
  unsub = api.onPush((ev: PushEvent) => {
    if (ev.type === 'assistant:chunk' && scopeMatches(ev.scope, ev.sessionId, ev.worldId)) {
      streamText.value += ev.text
      if (chatState.value === 'sending') chatState.value = 'streaming'
    } else if (ev.type === 'assistant:done' && scopeMatches(ev.scope, ev.sessionId, ev.worldId)) {
      if (chatState.value === 'streaming') chatState.value = 'done'
    } else if (ev.type === 'assistant:status' && scopeMatches(ev.scope, ev.sessionId, ev.worldId)) {
      chatState.value = ev.state === 'sending' || ev.state === 'streaming' ? ev.state : chatState.value
    } else if (ev.type === 'assistant:usage' && scopeMatches(ev.scope, ev.sessionId, ev.worldId)) {
      usage.value = {
        sessionId: ev.sessionId, totalTokens: ev.totalTokens, lastTokens: ev.tokens,
        messageCount: messages.value.length, modelId: ev.modelId ?? null,
        compressible: messages.value.length > 4
      }
    } else if (ev.type === 'assistant:sessions' && ev.scope === props.scope) {
      void refreshSessions()
    }
  })
  void load()
})
onUnmounted(() => { unsub?.(); unsub = null })

async function load() {
  try {
    const [list, sess, options] = await Promise.all([
      api.assistant.history({ scope: props.scope, worldId: props.worldId }),
      api.assistant.sessions({ scope: props.scope, worldId: props.worldId }),
      api.providers.listModels()
    ])
    messages.value = list
    sessions.value = sess
    sessionId.value = sess.find(s => s.id)?.id
    sessionModelId.value = sess[0]?.modelId ?? null
    sessionThinking.value = sess[0]?.thinkingLevel ?? 'auto'
    modelOptions.value = options.map(o => ({ label: o.label, value: o.value }))
    await refreshUsage()
  } catch (e) { error.value = `加载对话历史失败：${e instanceof Error ? e.message : String(e)}` }
}

async function newSession() {
  try {
    const res = await api.assistant.newSession({ scope: props.scope, worldId: props.worldId })
    sessionId.value = res.sessionId
    messages.value = res.messages
    streamText.value = ''
    pending.value = []
    error.value = ''
    historyOpen.value = false
    sessionModelId.value = null
    sessionThinking.value = 'auto'
    await Promise.all([refreshSessions(), refreshUsage()])
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

async function switchSession(id: string) {
  try {
    const res = await api.assistant.switchSession({ scope: props.scope, worldId: props.worldId, sessionId: id })
    sessionId.value = res.sessionId
    messages.value = res.messages
    streamText.value = ''
    error.value = ''
    historyOpen.value = false
    await refreshUsage()
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

async function deleteSession(id: string) {
  try {
    await api.assistant.deleteSession({ scope: props.scope, worldId: props.worldId, sessionId: id })
    if (sessionId.value === id) {
      const res = await api.assistant.history({ scope: props.scope, worldId: props.worldId })
      messages.value = res
    }
    await refreshSessions()
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

function toggleHistory() {
  if (busy.value) return
  historyOpen.value = !historyOpen.value
  if (historyOpen.value) void refreshSessions()
}

async function setSessionModel(value: string | null) {
  try {
    await api.assistant.setSessionModel({ scope: props.scope, worldId: props.worldId, sessionId: sessionId.value, modelId: value })
    sessionModelId.value = value
    await refreshUsage()
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
watch(sessionModelId, (v) => { if (v !== null) void setSessionModel(v) })
watch(sessionThinking, (v) => {
  void api.assistant.setSessionThinking({
    scope: props.scope, worldId: props.worldId, sessionId: sessionId.value,
    thinkingLevel: v === 'auto' ? null : v
  }).catch((e) => reportBackgroundError('设置思考档位失败', e))
})

function handleSlashCommand(cmd: string) {
  if (cmd === 'new' || cmd === 'clear') void newSession()
}

function handleQuickSend(text: string) { void send(text) }

function handleSend(text: string, delivery: Delivery) {
  if (busy.value || (delivery !== 'steer' && pending.value.length)) {
    pending.value.push({
      id: `pend_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      text, delivery, createdAt: new Date().toISOString()
    })
    return
  }
  void send(text)
}

function promotePending(id: string) {
  const idx = pending.value.findIndex(p => p.id === id)
  if (idx < 0) return
  const [item] = pending.value.splice(idx, 1)
  if (!busy.value) void send(item.text)
  else {
    // 提升为插话：插入队首，当前轮收尾后立即优先送达
    pending.value.unshift({ ...item, delivery: 'steer' })
  }
}
function cancelPending(id: string) { pending.value = pending.value.filter(p => p.id !== id) }

async function send(text: string, retry = false) {
  if (busy.value || !text.trim()) return
  chatState.value = 'sending'
  startTime.value = Date.now()
  error.value = ''
  streamText.value = ''
  const tmpId = `tmp_${Date.now()}`
  if (!retry) messages.value = [...messages.value, {
    id: tmpId, role: 'user', text, createdAt: new Date().toISOString()
  }]
  try {
    const res = await api.assistant.send({
      scope: props.scope,
      worldId: props.worldId,
      sessionId: sessionId.value,
      text,
      webSearch: webSearch.value,
      modelId: sessionModelId.value,
      thinkingLevel: sessionThinking.value === 'auto' ? null : sessionThinking.value
    })
    sessionId.value = res.sessionId
    const finalAssistant = res.aborted
      ? { ...res.assistantMessage, text: streamText.value || res.assistantMessage.text, action: undefined }
      : res.assistantMessage
    messages.value = [...messages.value.filter((m) => m.id !== tmpId), res.userMessage, finalAssistant]
    if (res.assistantMessage.action?.kind === 'world_created' && res.assistantMessage.action.worldId) {
      emit('world-created', res.assistantMessage.action.worldId)
    }
    await Promise.all([refreshSessions(), refreshUsage()])
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    chatState.value = 'error'
    messages.value = messages.value.filter((m) => m.id !== tmpId)
  } finally {
    streamText.value = ''
    startTime.value = null
    chatState.value = error.value ? 'error' : 'idle'
    if (pending.value.length) {
      const next = pending.value.shift()!
      void send(next.text)
    }
  }
}

async function handleAbort() {
  try { await api.assistant.abort({ scope: props.scope, worldId: props.worldId, sessionId: sessionId.value }) }
  catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

/** 从用户消息处截断并重生成 */
async function regenerateFrom(m: AssistantMessage) {
  if (busy.value || m.role !== 'user') return
  try {
    messages.value = await api.assistant.truncateFrom({
      scope: props.scope, worldId: props.worldId, sessionId: sessionId.value, messageId: m.id
    })
    await send(m.text, true)
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

/** 从指定消息处分叉：截断后续消息并将该条文本回填输入框 */
async function forkFrom(m: AssistantMessage) {
  if (busy.value) return
  try {
    messages.value = await api.assistant.truncateFrom({
      scope: props.scope, worldId: props.worldId, sessionId: sessionId.value, messageId: m.id
    })
    await refreshUsage()
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}

async function removeMessage(m: AssistantMessage) {
  if (busy.value) return
  try {
    messages.value = await api.assistant.deleteMessage({
      scope: props.scope, worldId: props.worldId, sessionId: sessionId.value, messageId: m.id
    })
    await refreshUsage()
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
</script>
