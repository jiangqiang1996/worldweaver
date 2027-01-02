<!-- 对话输入框（对齐 ink-mind ChatInput）：
     斜杠命令提示、IME 安全按键、草稿槽位、受控预填、运行态插话/排队/轮后发送方式与中止按钮。 -->
<template>
  <div class="ww-chat-input">
    <div ref="inputWrapRef" class="ww-chat-input-wrap">
      <div v-if="slashItems && !disabled" id="ww-slash-menu" class="ww-slash-menu" role="listbox" aria-label="快捷命令提示">
        <div class="ww-slash-header">命令 · ↑↓ 选择，Enter/Tab 补全，Esc 关闭</div>
        <button
          v-for="(item, idx) in slashItems" :id="`ww-slash-option-${idx}`" :key="item.id"
          type="button" class="ww-slash-item" :class="{ active: idx === slashIndex }"
          role="option" :aria-selected="idx === slashIndex" @mousedown.prevent @click="selectSlash(item)"
        >
          <span class="ww-slash-cmd">/{{ item.id }}</span>
          <span class="ww-slash-name">{{ item.name }}</span>
          <span v-if="item.description" class="ww-slash-desc">{{ item.description }}</span>
        </button>
      </div>
      <n-input
        ref="inputRef"
        v-model:value="text"
        type="textarea"
        :bordered="false"
        :autosize="{ minRows: compact ? 2 : 3, maxRows: compact ? 5 : 8 }"
        :placeholder="resolvedPlaceholder"
        :disabled="disabled"
        :maxlength="4000"
        class="chat-textarea"
        :input-props="inputClass ? { class: inputClass } : undefined"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="slashItems !== null && !disabled"
        :aria-controls="slashItems !== null && !disabled ? 'ww-slash-menu' : undefined"
        :aria-activedescendant="slashItems && slashItems.length ? `ww-slash-option-${slashIndex}` : undefined"
        @keydown="handleKeydown"
      />
    </div>
    <div class="ww-chat-footer">
      <div class="ww-chat-tools">
        <button
          v-if="showWebToggle" type="button" class="ww-chat-tool"
          :class="{ on: webSearch }" :aria-pressed="webSearch"
          title="开启后本轮对话自动联网检索并把来源附在答复中"
          @click="emit('update:webSearch', !webSearch)"
        >
          <span class="ww-chat-tool-dot" />联网搜索{{ webSearch ? '·开' : '' }}
        </button>
        <span class="ww-muted" style="font-size: 11px">
          {{ busy ? 'Enter 插话 · Ctrl+Enter 排队 · Shift+Enter 换行' : 'Enter 发送 · Shift+Enter 换行 · / 命令' }}
        </span>
      </div>
      <div class="ww-chat-actions">
        <button
          v-if="busy" type="button" class="ww-chat-send abort" aria-label="中止生成" title="中止生成"
          @click="handleAbort"
        >■</button>
        <div v-if="busy" class="ww-send-group">
          <button
            type="button" class="ww-chat-send" :disabled="!canSend" :aria-label="'插话发送（Enter）'"
            title="插话发送（Enter）" @click="handleSend('steer')"
          >↑</button>
          <n-dropdown trigger="click" placement="top-end" :options="deliveryOptions"
            :disabled="!canSend" @select="handleDeliverySelect">
            <button type="button" class="ww-chat-delivery" aria-label="发送方式" title="发送方式">▾</button>
          </n-dropdown>
        </div>
        <button
          v-else type="button" class="ww-chat-send" :disabled="!canSend" aria-label="发送消息"
          @click="handleSend('steer')"
        >↑</button>
      </div>
    </div>
    <div v-if="draftError" class="ww-chat-hint" role="alert">{{ draftError }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

export interface SlashCommand {
  id: string
  name: string
  description: string
}

const props = withDefaults(defineProps<{
  chatState?: 'idle' | 'sending' | 'streaming' | 'done' | 'aborted' | 'error'
  busy?: boolean
  disabled?: boolean
  compact?: boolean
  placeholder?: string
  draftKey?: string
  inputClass?: string
  showWebToggle?: boolean
  webSearch?: boolean
  commands?: SlashCommand[]
  prefillRequest?: { text: string; seq: number } | null
}>(), {
  chatState: 'idle',
  busy: false,
  disabled: false,
  compact: false,
  placeholder: '',
  draftKey: 'chat',
  inputClass: '',
  showWebToggle: true,
  webSearch: false,
  commands: () => [
    { id: 'search', name: '联网检索', description: '搜索公开网页并附上来源，例：/search 唐代官制' },
    { id: 'create', name: '创建世界', description: '确认当前解析出的世界草案并落盘' },
    { id: 'new', name: '新会话', description: '清空当前对话与待确认草案' }
  ],
  prefillRequest: undefined
})

const emit = defineEmits<{
  send: [text: string, delivery: 'steer' | 'queue' | 'after']
  abort: []
  'update:webSearch': [value: boolean]
  'prefill-consumed': []
  'slash-command': [command: string]
}>()

const draftStorageKey = (key: string) => `ww:chat-draft:${key}`
const draftError = ref('')
function readDraft(key: string): string {
  try {
    const value = localStorage.getItem(draftStorageKey(key)) ?? ''
    draftError.value = ''
    return value
  } catch (e) {
    draftError.value = `草稿读取失败：${e instanceof Error ? e.message : String(e)}`
    return ''
  }
}
function writeDraft(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(draftStorageKey(key), value)
    else localStorage.removeItem(draftStorageKey(key))
    draftError.value = ''
  } catch (e) {
    draftError.value = `草稿保存失败：${e instanceof Error ? e.message : String(e)}`
  }
}

const text = ref(readDraft(props.draftKey))
const slashIndex = ref(0)
const slashDismissed = ref(false)
const submitting = ref(false)
const inputRef = ref<{ focus: () => void } | null>(null)
const inputWrapRef = ref<HTMLElement | null>(null)

watch(text, (v) => {
  writeDraft(props.draftKey, v)
  slashIndex.value = 0
  if (!v.startsWith('/')) slashDismissed.value = false
})
watch(() => props.draftKey, (next, prev) => {
  writeDraft(prev, text.value)
  text.value = readDraft(next)
})
watch(() => props.prefillRequest, (req) => {
  if (!req) return
  if (req.text) text.value = req.text
  emit('prefill-consumed')
  void nextTick(() => inputRef.value?.focus())
}, { immediate: true })

const canSend = computed(() => !props.disabled && text.value.trim().length > 0)
const resolvedPlaceholder = computed(() =>
  props.placeholder || '与助手对话；可用自然语言创建世界、下达神谕或开启联网搜索…'
)

const deliveryOptions = computed(() => [
  { key: 'steer', label: '插话发送（Enter）' },
  { key: 'queue', label: '排队发送（Ctrl+Enter）' },
  { key: 'after', label: '本轮结束后发送' }
])
function handleDeliverySelect(key: string) {
  void handleSend(key === 'steer' ? 'steer' : key === 'after' ? 'after' : 'queue')
}

const slashItems = computed(() => {
  if (slashDismissed.value || props.disabled || !text.value.startsWith('/')) return null
  if (/\s/.test(text.value)) return null
  const token = text.value.slice(1).toLowerCase()
  const matched = props.commands.filter((c) => !token || c.id.includes(token) || c.name.includes(token))
  return matched.length ? matched : null
})

function selectSlash(item: SlashCommand) {
  text.value = `/${item.id} `
  slashDismissed.value = false
  void nextTick(() => inputRef.value?.focus())
}
function handleDocumentPointerDown(event: MouseEvent) {
  if (!slashItems.value) return
  const wrap = inputWrapRef.value
  if (wrap && event.target instanceof Node && wrap.contains(event.target)) return
  slashDismissed.value = true
}
onMounted(() => document.addEventListener('pointerdown', handleDocumentPointerDown))
onUnmounted(() => document.removeEventListener('pointerdown', handleDocumentPointerDown))

async function handleSend(delivery: 'steer' | 'queue' | 'after') {
  if (submitting.value || !canSend.value) return
  const value = text.value.trim()
  if (!value) return
  submitting.value = true
  try {
    if (/^\/(?:new|clear)$/i.test(value)) {
      text.value = ''
      emit('slash-command', value.slice(1).toLowerCase())
      return
    }
    // 仅当输入仍是已发送文本时清空，保留 await 期间用户续敲的内容
    emit('send', value, delivery)
    if (text.value.trim() === value) text.value = ''
    void nextTick(() => inputRef.value?.focus())
  } finally {
    submitting.value = false
  }
}

function handleAbort() {
  emit('abort')
  void nextTick(() => inputRef.value?.focus())
}

function isComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229
}
function handleKeydown(e: KeyboardEvent) {
  if (isComposing(e)) return
  // Ctrl/Cmd+Enter 优先于斜杠菜单：空闲立即发送，运行态排队
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    slashDismissed.value = true
    void handleSend(props.busy ? 'queue' : 'steer')
    return
  }
  if (slashItems.value) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const len = slashItems.value.length
      slashIndex.value = e.key === 'ArrowDown' ? (slashIndex.value + 1) % len : (slashIndex.value - 1 + len) % len
      return
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault()
      selectSlash(slashItems.value[Math.min(slashIndex.value, slashItems.value.length - 1)])
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      slashDismissed.value = true
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    slashDismissed.value = true
    void handleSend('steer')
  }
}

defineExpose({ focus: () => inputRef.value?.focus(), setText: (v: string) => { text.value = v } })
</script>
