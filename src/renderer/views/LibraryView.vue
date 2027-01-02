<template>
  <div class="ww-page">
    <header class="wb-topbar">
      <div class="ww-row">
        <span class="ww-seal">织</span>
        <span class="ww-serif" style="font-size: 19px; font-weight: 600">世界织者</span>
        <span class="ww-kicker">WorldWeaver</span>
        <span class="ww-muted" style="font-size: 11.5px">本地优先 · 多角色世界模拟与自动编年</span>
      </div>
      <div class="ww-row">
        <n-button size="small" quaternary @click="pickWorkspace">
          工作空间：{{ store.workspace?.root || '默认' }}
        </n-button>
        <n-button size="small" quaternary @click="toggleTheme">{{ store.theme === 'dark' ? '浅色' : '深色' }}</n-button>
        <n-button size="small" quaternary @click="router.push('/settings')">设置</n-button>
        <n-button size="small" type="primary" quaternary data-testid="global-assistant-open" @click="assistantOpen = true">全局助手</n-button>
      </div>
    </header>

    <div style="flex: 1; overflow-y: auto; padding: 26px 32px">
      <div class="ww-between" style="margin-bottom: 20px">
        <div>
          <h2 style="margin: 0 0 4px">世界库</h2>
          <div class="ww-muted" style="font-size: 13px">创建或打开一个世界，让角色在时间中自主碰撞、涌现故事。</div>
        </div>
        <div class="ww-row">
          <n-button @click="importBundle">导入世界包</n-button>
          <n-button type="primary" @click="router.push('/create')">+ 新建世界</n-button>
        </div>
      </div>

      <n-alert v-if="store.lastError" type="error" closable style="margin-bottom: 16px" @close="store.lastError = ''">
        {{ store.lastError }}
      </n-alert>
      <n-alert v-if="store.notice && !store.lastError" type="info" closable style="margin-bottom: 16px" @close="store.notice = ''">
        {{ store.notice }}
      </n-alert>

      <div v-if="!store.worlds.length" class="world-empty">
        <div class="ww-seal" style="width: 36px; height: 36px; font-size: 18px; margin: 0 auto 14px">织</div>
        <h3 class="ww-serif">尚无世界</h3>
        <p style="margin: 0 0 16px; font-size: 12.5px">定义宏观格局与若干角色，让故事在纪年中自行生长。</p>
        <n-button type="primary" size="small" @click="router.push('/create')">新建世界</n-button>
      </div>

      <div v-else class="world-grid">
        <div v-for="w in store.worlds" :key="w.id" class="world-card">
          <div class="ww-between">
            <span class="world-card-title" style="cursor: pointer" @click="open(w.id)">{{ w.name }}</span>
            <span class="ww-serif ww-num" style="color: var(--ww-accent); font-size: 13px">第 {{ w.frontier }} 年</span>
          </div>
          <div class="ww-muted" style="font-size: 11.5px">
            起始 {{ w.startYear }} · 种子 <span class="ww-mono">{{ w.seed }}</span> · 重演 {{ w.rerollCount }} 次
          </div>
          <div class="world-card-meta">
            <span>记事 {{ w.eventCount }}</span>
            <span>神谕 {{ w.divineCount }}</span>
            <span>更新 {{ formatTime(w.updatedAt) }}</span>
          </div>
          <div class="ww-row ww-rule" style="margin-top: 4px; padding-top: 8px">
            <n-button size="tiny" quaternary @click="open(w.id)">打开</n-button>
            <n-button size="tiny" quaternary @click="rename(w)">重命名</n-button>
            <n-button size="tiny" quaternary @click="exportBundle(w.id)">导出</n-button>
            <n-popconfirm positive-text="确定" negative-text="取消" @positive-click="remove(w)">
              <template #trigger>
                <n-button size="tiny" quaternary type="error">删除</n-button>
              </template>
              删除世界「{{ w.name }}」及其全部历史与快照？此操作不可恢复。
            </n-popconfirm>
          </div>
        </div>
      </div>
    </div>

    <n-modal v-model:show="showRename" preset="dialog" title="重命名世界" positive-text="保存" negative-text="取消" @positive-click="submitRename">
      <n-input v-model:value="renameValue" placeholder="输入新的世界名称" />
    </n-modal>

    <n-button v-if="!assistantOpen" class="ga-toggle" type="primary" size="small" data-testid="global-assistant-fab" @click="assistantOpen = true">
      全局助手 · 对话创建世界
    </n-button>
    <div v-if="assistantOpen" class="ga-drawer" data-testid="global-assistant-drawer" :style="{ width: `${drawerWidth}px` }">
      <PanelResizeHandle
        :width="drawerWidth" :min-width="320" :max-width="Math.max(320, windowWidth - 240)"
        :dragging="resizing" label="全局助手" testid="global-assistant-resize"
        @drag="startResize" @key="handleResizeKey"
      />
      <ChatPanel
        scope="global"
        title="全局助手"
        subtitle="用自然语言创建世界与角色 · 支持联网检索"
        assistant-name="世界织者"
        empty-title="用对话创造一个世界"
        empty-hint="描述世界观、势力与角色，AI 会解析成结构化设定；也可开启联网搜索查资料。"
        :suggestions="suggestions"
        draft-key="global-assistant"
        allow-agent-switch
        closable
        @close="assistantOpen = false"
        @world-created="onWorldCreated"
        @switch-agent="onSwitchAgent"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import { api } from '../api'
import { useWorldStore } from '../stores/world'
import ChatPanel from '../components/chat/ChatPanel.vue'
import PanelResizeHandle from '../components/chat/PanelResizeHandle.vue'
import type { WorldSummary } from '../../preload/api'

const router = useRouter()
const store = useWorldStore()
const message = useMessage()
const assistantOpen = ref(false)
const suggestions = [
  '创建一个仙侠世界《天剑纪》，天剑宗与血刀门争夺灵脉，张三，男，三十岁，天剑宗大弟子，性格沉稳',
  '直接创建一个赛博朋克世界，霓虹城与巨某公司对抗',
  '联网搜索唐代官制，参考它为我设定一个王朝世界'
]
const showRename = ref(false)
const renameValue = ref('')
const renamingId = ref('')
const drawerWidth = ref(430)
const resizing = ref(false)
const windowWidth = ref(typeof window === 'undefined' ? 1280 : window.innerWidth)
const DEFAULT_DRAWER_WIDTH = 430

function startResize(event: MouseEvent) {
  resizing.value = true
  const startX = event.clientX
  const startWidth = drawerWidth.value
  const onMove = (ev: MouseEvent) => {
    drawerWidth.value = Math.min(Math.max(320, window.innerWidth - 240), Math.max(320, startWidth + startX - ev.clientX))
  }
  const onUp = () => {
    resizing.value = false
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}
function handleResizeKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 48 : 16
  const max = Math.max(320, window.innerWidth - 240)
  if (event.key === 'ArrowLeft') { drawerWidth.value = Math.min(max, drawerWidth.value + step); event.preventDefault() }
  else if (event.key === 'ArrowRight') { drawerWidth.value = Math.max(320, drawerWidth.value - step); event.preventDefault() }
  else if (event.key === 'Home') { drawerWidth.value = DEFAULT_DRAWER_WIDTH; event.preventDefault() }
}
function onSwitchAgent(scope: 'global' | 'project') {
  if (scope === 'project' && store.currentWorldId) {
    assistantOpen.value = false
    void router.push(`/world/${store.currentWorldId}`)
  }
}

/** 返回世界库时刷新列表，保证外部 MCP / 其他窗口创建的世界立即可见。 */
onMounted(() => { void store.loadWorlds() })

function formatTime(iso: string) {
  try { return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }
  catch { return iso }
}
function open(id: string) { void router.push(`/world/${id}`) }
async function onWorldCreated(id: string) {
  assistantOpen.value = false
  await store.loadWorlds()
  open(id)
}
function toggleTheme() { store.setTheme(store.theme === 'dark' ? 'light' : 'dark') }
async function pickWorkspace() {
  try { await store.pickWorkspace(); message.success('工作空间已切换') }
  catch (e) { message.error(String(e)) }
}
async function importBundle() {
  try {
    const res = await api.worlds.importBundle()
    if (!res.canceled && res.worldId) { await store.loadWorlds(); message.success('世界包导入成功'); open(res.worldId) }
  } catch (e) { message.error(String(e)) }
}
async function exportBundle(id: string) {
  try {
    const res = await api.worlds.exportBundle(id)
    if (!res.canceled) message.success(`已导出到 ${res.filePath}`)
  } catch (e) { message.error(String(e)) }
}
function rename(w: WorldSummary) { renamingId.value = w.id; renameValue.value = w.name; showRename.value = true }
async function submitRename() {
  try { await store.renameWorld(renamingId.value, renameValue.value); message.success('已重命名') }
  catch (e) { message.error(String(e)) }
}
async function remove(w: WorldSummary) {
  try { await store.deleteWorld(w.id); message.success('已删除') }
  catch (e) { message.error(String(e)) }
}
</script>
