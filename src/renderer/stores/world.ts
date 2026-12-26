import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { api } from '../api'
import type { WorldBundle, WorldSummary, WorkspaceMeta, PushEvent, RunStatus, PublicModelSettings, LiveView, McpUiSettings } from '../../preload/api'
import type { SimulationConfig, WorldEvent } from '../../shared/schema'

export const useWorldStore = defineStore('world', () => {
  const workspace = ref<{ root: string; meta: WorkspaceMeta } | null>(null)
  const settings = ref<PublicModelSettings | null>(null)
  const mcpSettings = ref<McpUiSettings | null>(null)
  const worlds = ref<WorldSummary[]>([])
  const bundle = ref<WorldBundle | null>(null)
  const runStatus = ref<RunStatus>({ runState: 'idle', currentYear: 0, targetYear: 0, pendingDivine: 0 })
  const busy = ref(false)
  const notice = ref('')
  const lastError = ref('')
  const recentPush = ref<PushEvent[]>([])
  const liveFrame = ref<LiveView | null>(null)
  const theme = ref<'light' | 'dark'>((localStorage.getItem('ww-theme') as 'light' | 'dark') || 'light')

  const currentWorldId = computed(() => bundle.value?.project.id ?? '')
  const frontier = computed(() => bundle.value?.project.frontier ?? 0)
  const isRunning = computed(() => runStatus.value.runState === 'running')

  function setTheme(next: 'light' | 'dark') {
    theme.value = next
    localStorage.setItem('ww-theme', next)
  }

  function say(msg: string) {
    notice.value = msg
    if (msg) lastError.value = ''
  }

  function fail(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    lastError.value = msg
    notice.value = msg
  }

  let unsubscribe: (() => void) | null = null

  async function init() {
    if (!unsubscribe) {
      unsubscribe = api.onPush((event) => {
        recentPush.value = [...recentPush.value.slice(-30), event]
        void applyPush(event)
      })
    }
    try {
      const [ws, st, list, mcp] = await Promise.all([
        api.workspace.get(), api.settings.get(), api.worlds.list(), api.mcp.get()
      ])
      workspace.value = ws
      settings.value = st
      worlds.value = list
      mcpSettings.value = mcp
    } catch (err) {
      fail(err)
    }
  }

  async function applyPush(event: PushEvent) {
    if (event.type === 'mcp:status') {
      mcpSettings.value = mcpSettings.value ? { ...mcpSettings.value, ...event.status } : { ...event.status, token: '', hasToken: false, remoteAccess: false }
      return
    }
    if (event.worldId && event.worldId !== currentWorldId.value) return
    if (event.type === 'sim:progress') {
      runStatus.value = {
        runState: event.runState,
        currentYear: event.currentYear,
        targetYear: event.targetYear,
        pendingDivine: runStatus.value.pendingDivine,
        lastMessage: event.message
      }
      if (event.message) say(event.message)
      if (bundle.value) {
        if (event.events.length) {
          const existing = new Set(bundle.value.events.map((e) => e.id))
          bundle.value.events = [...bundle.value.events, ...event.events.filter((e) => !existing.has(e.id))]
            .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
          bundle.value.project.frontier = Math.max(bundle.value.project.frontier, event.currentYear)
        }
        if (event.runState !== 'running') await refreshBundle(event.worldId)
      }
    } else if (event.type === 'world:updated') {
      if (event.message) say(event.message)
      await loadWorlds()
      if (event.worldId === currentWorldId.value) await refreshBundle(event.worldId)
    } else if (event.type === 'live:frame') {
      if (event.worldId === currentWorldId.value || !currentWorldId.value) liveFrame.value = event.frame
    } else if (event.type === 'sim:error') {
      fail(event.message)
    }
  }

  async function refreshBundle(worldId: string) {
    try {
      const [b, st] = await Promise.all([api.worlds.get(worldId), api.worlds.status(worldId)])
      if (b.project.id === currentWorldId.value) {
        bundle.value = b
        runStatus.value = st
      }
    } catch (err) {
      fail(err)
    }
  }

  async function loadWorlds() {
    worlds.value = await api.worlds.list()
  }

  async function openWorld(worldId: string) {
    busy.value = true
    try {
      const [b, st] = await Promise.all([api.worlds.get(worldId), api.worlds.status(worldId)])
      bundle.value = b
      runStatus.value = st
      if (b.recoveryNote) say(b.recoveryNote)
      return b
    } finally {
      busy.value = false
    }
  }

  async function createWorld(payload: Parameters<typeof api.worlds.create>[0]) {
    busy.value = true
    try {
      const b = await api.worlds.create(payload)
      bundle.value = b
      await loadWorlds()
      say(`世界「${b.project.name}」已创建。`)
      return b
    } finally {
      busy.value = false
    }
  }

  async function advance(years = 1) {
    if (!bundle.value) return
    busy.value = true
    try {
      await api.worlds.advance(bundle.value.project.id, years)
      await refreshBundle(bundle.value.project.id)
      await loadWorlds()
    } catch (err) { fail(err) } finally { busy.value = false }
  }

  async function fastForward(targetYear: number) {
    if (!bundle.value) return
    busy.value = true
    try {
      await api.worlds.fastForward(bundle.value.project.id, targetYear)
      await refreshBundle(bundle.value.project.id)
      await loadWorlds()
    } catch (err) { fail(err) } finally { busy.value = false }
  }

  async function rewind(targetYear: number, rerollToFrontier = false) {
    if (!bundle.value) return
    busy.value = true
    try {
      const res = await api.worlds.rewind(bundle.value.project.id, targetYear, rerollToFrontier)
      await refreshBundle(bundle.value.project.id)
      await loadWorlds()
      say(`已回退至第 ${res.frontier} 年，随机源重新采样（第 ${res.rerollCount} 次）。`)
      return res
    } catch (err) { fail(err); throw err } finally { busy.value = false }
  }

  async function divine(text: string): Promise<{ applied: boolean; queued: boolean; message: string } | undefined> {
    if (!bundle.value) return undefined
    try {
      const res = await api.worlds.divine(bundle.value.project.id, text)
      say(res.message)
      await refreshBundle(bundle.value.project.id)
      return res
    } catch (err) { fail(err); return undefined }
  }

  async function pause() { if (bundle.value) await api.worlds.pause(bundle.value.project.id) }
  async function cancel() { if (bundle.value) await api.worlds.cancel(bundle.value.project.id) }
  async function deleteWorld(id: string) {
    await api.worlds.delete(id)
    if (bundle.value?.project.id === id) bundle.value = null
    await loadWorlds()
    say('世界已删除。')
  }
  async function renameWorld(id: string, name: string) {
    await api.worlds.rename(id, name)
    await loadWorlds()
    if (bundle.value?.project.id === id) await refreshBundle(id)
  }
  async function updateConfig(patch: Partial<SimulationConfig>) {
    if (!bundle.value) return
    const config = await api.worlds.config(bundle.value.project.id, patch as Record<string, unknown>)
    if (bundle.value) bundle.value.project.config = config
  }
  async function pickWorkspace() {
    const info = await api.workspace.pick()
    if (info) {
      workspace.value = info
      await loadWorlds()
      bundle.value = null
      say(`工作空间已切换至 ${info.root}`)
    }
  }
  async function saveSettings(patch: Record<string, unknown>) {
    settings.value = await api.settings.save(patch)
    say('模型设置已安全保存（密钥经系统加密存储）。')
  }
  async function testModel() { return api.settings.testModel() }

  async function saveMcpSettings(patch: Record<string, unknown>) {
    const res = await api.mcp.save(patch)
    mcpSettings.value = res
    return res
  }
  async function regenerateMcpToken() {
    const res = await api.mcp.regenerateToken()
    mcpSettings.value = res
    return res
  }

  async function startLive(worldId: string, speed?: number) {
    const frame = await api.live.start(worldId, speed)
    liveFrame.value = frame
    return frame
  }
  async function pauseLive(worldId: string) {
    const frame = await api.live.pause(worldId)
    if (frame) liveFrame.value = frame
    return frame
  }
  async function setLiveSpeed(worldId: string, speed: number) {
    const frame = await api.live.speed(worldId, speed)
    if (frame) liveFrame.value = frame
    return frame
  }
  async function loadLiveView(worldId: string) {
    liveFrame.value = await api.live.view(worldId)
    return liveFrame.value
  }

  return {
    workspace, settings, mcpSettings, worlds, bundle, runStatus, busy, notice, lastError, recentPush, theme, liveFrame,
    currentWorldId, frontier, isRunning,
    setTheme, say, fail, init, loadWorlds, openWorld, createWorld, advance, fastForward,
    rewind, divine, pause, cancel, deleteWorld, renameWorld, updateConfig, pickWorkspace,
    saveSettings, testModel, saveMcpSettings, regenerateMcpToken, startLive, pauseLive, setLiveSpeed, loadLiveView
  }
})
