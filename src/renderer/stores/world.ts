import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { api } from '../api'
import type { WorldBundle, WorldSummary, WorkspaceMeta, PushEvent, RunStatus, PublicModelSettings, LiveView, McpUiSettings, PublicProviderState, ProviderTestResult } from '../../preload/api'
import type { ProviderInput, ProviderModel } from '../../shared/provider'
import type { SimulationConfig } from '../../shared/schema'

export const useWorldStore = defineStore('world', () => {
  const workspace = ref<{ root: string; meta: WorkspaceMeta } | null>(null)
  const settings = ref<PublicModelSettings | null>(null)
  const providerState = ref<PublicProviderState | null>(null)
  const mcpSettings = ref<McpUiSettings | null>(null)
  const worlds = ref<WorldSummary[]>([])
  const bundle = ref<WorldBundle | null>(null)
  const runStatus = ref<RunStatus>({ runState: 'idle', currentYear: 0, targetYear: 0, pendingDivine: 0 })
  const busy = ref(false)
  const notice = ref('')
  const lastError = ref('')
  const recentPush = ref<PushEvent[]>([])
  const liveFrame = ref<LiveView | null>(null)
  const autoEvolve = ref(false)
  const autoIntervalMs = ref(800)
  const theme = ref<'light' | 'dark'>((localStorage.getItem('ww-theme') as 'light' | 'dark') || 'light')

  const currentWorldId = computed(() => bundle.value?.project.id ?? '')
  const frontier = computed(() => bundle.value?.project.frontier ?? 0)
  const isRunning = computed(() => runStatus.value.runState === 'running')

  /** 单调递增的刷新序号：并发 push 与显式刷新只接受最后一次结果。 */
  let refreshSeq = 0
  let unsubscribe: (() => void) | null = null
  let autoTimer: ReturnType<typeof setTimeout> | null = null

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

  function stopAutoEvolve(message?: string) {
    autoEvolve.value = false
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null }
    if (message) say(message)
  }

  function startAutoEvolve(intervalMs?: number) {
    if (typeof intervalMs === 'number' && intervalMs >= 100) autoIntervalMs.value = intervalMs
    if (autoEvolve.value || !currentWorldId.value) return
    autoEvolve.value = true
    say('自我演化已启动，将逐年自动推进并在自动暂停条件触发时停下。')
    autoTimer = setTimeout(() => { void autoTick() }, autoIntervalMs.value)
  }

  async function autoTick() {
    autoTimer = null
    if (!autoEvolve.value || !currentWorldId.value) return
    const id = currentWorldId.value
    try {
      await advance(1)
      if (!autoEvolve.value || currentWorldId.value !== id) return
      const msg = runStatus.value.lastMessage ?? ''
      const paused = runStatus.value.runState === 'paused' ||
        /自动暂停|预算触顶|陨落|重大事件|神谕已生效|模型连续失败/.test(msg)
      if (paused) {
        stopAutoEvolve(`自我演化已自动暂停：${msg || '触发自动暂停规则'}`)
        return
      }
    } catch (err) {
      fail(err)
      stopAutoEvolve()
      return
    }
    if (autoEvolve.value && currentWorldId.value === id) {
      autoTimer = setTimeout(() => { void autoTick() }, autoIntervalMs.value)
    }
  }

  function clearWorld() {
    stopAutoEvolve()
    refreshSeq += 1
    bundle.value = null
    liveFrame.value = null
    runStatus.value = { runState: 'idle', currentYear: 0, targetYear: 0, pendingDivine: 0 }
  }

  async function init() {
    if (!unsubscribe) {
      unsubscribe = api.onPush((event) => {
        recentPush.value = [...recentPush.value.slice(-30), event]
        void applyPush(event)
      })
    }
    try {
      const [ws, st, list, mcp, providers] = await Promise.all([
        api.workspace.get(), api.settings.get(), api.worlds.list(), api.mcp.get(),
        api.providers.get()
      ])
      workspace.value = ws
      settings.value = st
      worlds.value = list
      mcpSettings.value = mcp
      providerState.value = providers
    } catch (err) {
      fail(err)
    }
  }

  async function applyPush(event: PushEvent) {
    if (event.type === 'mcp:status') {
      mcpSettings.value = mcpSettings.value ? { ...mcpSettings.value, ...event.status } : { ...event.status, token: '', hasToken: false, remoteAccess: false }
      return
    }
    // 世界库列表变动是全局信号：外部 MCP / 其他窗口创建、删除、重命名世界时没有当前打开世界，
    // 必须在按 worldId 过滤之前刷新列表，否则库页会长期显示过期数据。
    if (event.type === 'world:updated') {
      if (event.message) say(event.message)
      await loadWorlds()
      if (event.reason === 'deleted') {
        if (event.worldId === currentWorldId.value) clearWorld()
        return
      }
      if (event.worldId === currentWorldId.value) await refreshBundle(event.worldId)
      return
    }
    if (event.type === 'assistant:chunk' || event.type === 'assistant:done') return
    if ('worldId' in event && event.worldId !== currentWorldId.value) return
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
    } else if (event.type === 'live:frame') {
      liveFrame.value = event.frame
    } else if (event.type === 'sim:error') {
      fail(event.message)
    }
  }

  async function refreshBundle(worldId: string) {
    const seq = ++refreshSeq
    try {
      const [b, st] = await Promise.all([api.worlds.get(worldId), api.worlds.status(worldId)])
      if (seq === refreshSeq && b.project.id === currentWorldId.value) {
        bundle.value = b
        runStatus.value = st
      }
    } catch (err) {
      if (seq === refreshSeq) fail(err)
    }
  }

  async function loadWorlds() {
    try {
      worlds.value = await api.worlds.list()
    } catch (err) {
      fail(err)
    }
  }

  async function openWorld(worldId: string) {
    stopAutoEvolve()
    const seq = ++refreshSeq
    busy.value = true
    try {
      const [b, st] = await Promise.all([api.worlds.get(worldId), api.worlds.status(worldId)])
      if (seq !== refreshSeq) return b
      bundle.value = b
      runStatus.value = st
      liveFrame.value = null
      if (b.recoveryNote) say(b.recoveryNote)
      return b
    } finally {
      busy.value = false
    }
  }

  async function createWorld(payload: Parameters<typeof api.worlds.create>[0]) {
    busy.value = true
    try {
      const seq = ++refreshSeq
      const b = await api.worlds.create(payload)
      const st = await api.worlds.status(b.project.id)
      if (seq === refreshSeq) {
        bundle.value = b
        runStatus.value = st
        liveFrame.value = null
      }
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
      const id = bundle.value.project.id
      await api.worlds.advance(id, years)
      await refreshBundle(id)
      await loadWorlds()
    } catch (err) { fail(err); throw err } finally { busy.value = false }
  }

  async function fastForward(targetYear: number) {
    if (!bundle.value) return
    busy.value = true
    try {
      const id = bundle.value.project.id
      await api.worlds.fastForward(id, targetYear)
      await refreshBundle(id)
      await loadWorlds()
    } catch (err) { fail(err); throw err } finally { busy.value = false }
  }

  async function rewind(targetYear: number, rerollToFrontier = false) {
    if (!bundle.value) return undefined
    stopAutoEvolve()
    busy.value = true
    try {
      const id = bundle.value.project.id
      const res = await api.worlds.rewind(id, targetYear, rerollToFrontier)
      await refreshBundle(id)
      await loadWorlds()
      say(`已回退至第 ${res.frontier} 年，随机源重新采样（第 ${res.rerollCount} 次）。`)
      return res
    } catch (err) { fail(err); throw err } finally { busy.value = false }
  }

  async function divine(text: string): Promise<{ applied: boolean; queued: boolean; message: string } | undefined> {
    if (!bundle.value) return undefined
    try {
      const id = bundle.value.project.id
      const res = await api.worlds.divine(id, text)
      say(res.message)
      await refreshBundle(id)
      return res
    } catch (err) { fail(err); return undefined }
  }

  async function pause() {
    if (!bundle.value) return
    try { await api.worlds.pause(bundle.value.project.id) } catch (err) { fail(err) }
  }
  async function cancel() {
    stopAutoEvolve()
    if (!bundle.value) return
    try { await api.worlds.cancel(bundle.value.project.id) } catch (err) { fail(err) }
  }
  async function deleteWorld(id: string) {
    stopAutoEvolve()
    await api.worlds.delete(id)
    if (bundle.value?.project.id === id) clearWorld()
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
    const id = bundle.value.project.id
    const config = await api.worlds.config(id, patch as Record<string, unknown>)
    if (bundle.value?.project.id === id) bundle.value.project.config = config
  }
  async function updateCharacter(characterId: string, patch: Record<string, unknown>) {
    if (!bundle.value) return
    const id = bundle.value.project.id
    const updated = await api.worlds.characterUpdate(id, characterId, patch)
    if (bundle.value?.project.id === id) {
      const idx = bundle.value.state.characters.findIndex((c) => c.id === characterId)
      if (idx >= 0) bundle.value.state.characters[idx] = updated
    }
    return updated
  }
  async function pickWorkspace() {
    const info = await api.workspace.pick()
    if (info) {
      workspace.value = info
      clearWorld()
      await loadWorlds()
      say(`工作空间已切换至 ${info.root}`)
    }
  }
  async function testModel(payload?: { providerId?: string; modelId?: string }): Promise<ProviderTestResult> {
    return api.settings.testModel(payload)
  }
  async function loadProviders() {
    providerState.value = await api.providers.get()
    return providerState.value
  }
  async function saveProvider(payload: ProviderInput) {
    providerState.value = await api.providers.save(payload)
    settings.value = await api.settings.get()
    return providerState.value
  }
  async function deleteProvider(id: string) {
    providerState.value = await api.providers.delete(id)
    settings.value = await api.settings.get()
    return providerState.value
  }
  async function setProviderEnabled(id: string, enabled: boolean) {
    providerState.value = await api.providers.setEnabled(id, enabled)
    settings.value = await api.settings.get()
    return providerState.value
  }
  async function discoverModels(providerId: string): Promise<ProviderModel[]> {
    return api.providers.discoverModels(providerId)
  }
  async function listModelOptions() {
    return api.providers.listModels()
  }
  async function saveBindings(patch: import('../../shared/provider').ModelBindingsPatch) {
    const bindings = await api.providers.saveBindings(patch)
    await loadProviders()
    settings.value = await api.settings.get()
    return bindings
  }
  async function setDefaultModel(defaultModelId: string | null) {
    providerState.value = await api.providers.setDefaultModel(defaultModelId)
    settings.value = await api.settings.get()
    return providerState.value
  }
  async function setGenerationDefaults(patch: { temperature?: number; maxTokens?: number }) {
    providerState.value = await api.providers.setGenerationDefaults(patch)
    settings.value = await api.settings.get()
    return providerState.value
  }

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
    if (frame.worldId === currentWorldId.value) liveFrame.value = frame
    return frame
  }
  async function pauseLive(worldId: string) {
    const frame = await api.live.pause(worldId)
    if (frame && frame.worldId === currentWorldId.value) liveFrame.value = frame
    return frame
  }
  async function setLiveSpeed(worldId: string, speed: number) {
    const frame = await api.live.speed(worldId, speed)
    if (frame && frame.worldId === currentWorldId.value) liveFrame.value = frame
    return frame
  }
  async function loadLiveView(worldId: string) {
    const frame = await api.live.view(worldId)
    if (worldId === currentWorldId.value) liveFrame.value = frame
    return frame
  }

  return {
    workspace, settings, providerState, mcpSettings, worlds, bundle, runStatus, busy, notice, lastError, recentPush, theme, liveFrame, autoEvolve, autoIntervalMs,
    currentWorldId, frontier, isRunning,
    setTheme, say, fail, init, applyPush, loadWorlds, openWorld, createWorld, advance, fastForward,
    rewind, divine, pause, cancel, deleteWorld, renameWorld, updateConfig, updateCharacter, pickWorkspace,
    testModel, loadProviders, saveProvider, deleteProvider, setProviderEnabled, discoverModels, listModelOptions, saveBindings,
    setDefaultModel, setGenerationDefaults, saveMcpSettings, regenerateMcpToken, startLive, pauseLive, setLiveSpeed, loadLiveView,
    startAutoEvolve, stopAutoEvolve
  }
})
