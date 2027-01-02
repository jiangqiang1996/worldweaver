// 渲染层 IPC 唯一入口：只调用 preload 暴露的白名单 API，统一解包 IpcResult。
import type { IpcResult } from '../shared/schema'
import type { WorldWeaverApi } from '../preload/api'
import type { ProviderInput } from '../shared/provider'

async function unwrap<T>(promise: Promise<IpcResult<T> | undefined>): Promise<T> {
  const res = await promise
  if (!res) throw new Error('主进程无响应')
  if (!res.ok) throw new Error(res.error)
  return res.data as T
}

export const api = {
  workspace: {
    get: () => unwrap(window.worldweaver.workspace.get()),
    pick: async () => {
      const res = await window.worldweaver.workspace.pick()
      if (!res) return null
      if (!res.ok) throw new Error(res.error)
      return res.data ?? null
    }
  },
  settings: {
    get: () => unwrap(window.worldweaver.settings.get()),
    testModel: (payload?: { providerId?: string; modelId?: string }) => unwrap(window.worldweaver.settings.testModel(payload))
  },
  providers: {
    get: () => unwrap(window.worldweaver.providers.get()),
    catalog: () => unwrap(window.worldweaver.providers.catalog()),
    // Vue 响应式代理无法被 Electron 结构化克隆；统一序列化为纯 JSON 后再跨 IPC 传递
    save: (payload: ProviderInput) =>
      unwrap(window.worldweaver.providers.save(JSON.parse(JSON.stringify(payload)) as ProviderInput)),
    delete: (id: string) => unwrap(window.worldweaver.providers.delete({ id })),
    setEnabled: (id: string, enabled: boolean) => unwrap(window.worldweaver.providers.setEnabled({ id, enabled })),
    discoverModels: (providerId: string) => unwrap(window.worldweaver.providers.discoverModels({ providerId })),
    listModels: () => unwrap(window.worldweaver.providers.listModels()),
    setDefaultModel: (defaultModelId: string | null) => unwrap(window.worldweaver.providers.setDefaultModel({ defaultModelId })),
    setGenerationDefaults: (payload: { temperature?: number; maxTokens?: number }) =>
      unwrap(window.worldweaver.providers.setGenerationDefaults(payload)),
    getBindings: () => unwrap(window.worldweaver.providers.getBindings()),
    saveBindings: (payload: import('../shared/provider').ModelBindingsPatch) =>
      unwrap(window.worldweaver.providers.saveBindings(JSON.parse(JSON.stringify(payload))))
  },
  worlds: {
    list: () => unwrap(window.worldweaver.worlds.list()),
    create: (payload: Parameters<WorldWeaverApi['worlds']['create']>[0]) => unwrap(window.worldweaver.worlds.create(payload)),
    get: (worldId: string) => unwrap(window.worldweaver.worlds.get({ worldId })),
    rename: (worldId: string, name: string) => unwrap(window.worldweaver.worlds.rename({ worldId, name })),
    delete: (worldId: string) => unwrap(window.worldweaver.worlds.delete({ worldId })),
    advance: (worldId: string, years = 1) => unwrap(window.worldweaver.worlds.advance({ worldId, years })),
    fastForward: (worldId: string, targetYear: number) => unwrap(window.worldweaver.worlds.fastForward({ worldId, targetYear })),
    pause: (worldId: string) => unwrap(window.worldweaver.worlds.pause({ worldId })),
    cancel: (worldId: string) => unwrap(window.worldweaver.worlds.cancel({ worldId })),
    rewind: (worldId: string, targetYear: number, rerollToFrontier = false) =>
      unwrap(window.worldweaver.worlds.rewind({ worldId, targetYear, rerollToFrontier })),
    divine: (worldId: string, text: string) => unwrap(window.worldweaver.worlds.divine({ worldId, text })),
    config: (worldId: string, config: Record<string, unknown>) => unwrap(window.worldweaver.worlds.config({ worldId, config })),
    characterUpdate: (worldId: string, characterId: string, patch: Record<string, unknown>) =>
      unwrap(window.worldweaver.worlds.characterUpdate({ worldId, characterId, patch })),
    status: (worldId: string) => unwrap(window.worldweaver.worlds.status({ worldId })),
    snapshot: (worldId: string, year: number) => unwrap(window.worldweaver.worlds.snapshot({ worldId, year })),
    exportBundle: (worldId: string) => unwrap(window.worldweaver.worlds.exportBundle({ worldId })),
    importBundle: () => unwrap(window.worldweaver.worlds.importBundle()),
    chronicle: (worldId: string, options: Record<string, unknown> = {}) => unwrap(window.worldweaver.worlds.chronicle({ worldId, options })),
    chapter: (worldId: string, fromYear: number, toYear: number, style?: string) =>
      unwrap(window.worldweaver.worlds.chapter({ worldId, fromYear, toYear, style })),
    parseCharacters: (texts: string[]) => unwrap(window.worldweaver.worlds.parseCharacters({ texts })),
    parseDraft: (text: string, currentDraft?: import('../shared/engine/world-parse').WorldDraft) =>
      unwrap(window.worldweaver.worlds.parseDraft({ text, currentDraft })),
    createFromText: (text: string, draft?: import('../shared/engine/world-parse').WorldDraft) =>
      unwrap(window.worldweaver.worlds.createFromText({ text, draft }))
  },
  assistant: {
    send: (payload: Parameters<WorldWeaverApi['assistant']['send']>[0]) => unwrap(window.worldweaver.assistant.send(payload)),
    abort: (payload: Parameters<WorldWeaverApi['assistant']['abort']>[0]) =>
      unwrap(window.worldweaver.assistant.abort(payload)),
    history: (payload: Parameters<WorldWeaverApi['assistant']['history']>[0]) => unwrap(window.worldweaver.assistant.history(payload)),
    newSession: (payload: Parameters<WorldWeaverApi['assistant']['newSession']>[0]) => unwrap(window.worldweaver.assistant.newSession(payload)),
    webSearch: (payload: Parameters<WorldWeaverApi['assistant']['webSearch']>[0]) => unwrap(window.worldweaver.assistant.webSearch(payload)),
    sessions: (payload: Parameters<WorldWeaverApi['assistant']['sessions']>[0]) => unwrap(window.worldweaver.assistant.sessions(payload)),
    switchSession: (payload: Parameters<WorldWeaverApi['assistant']['switchSession']>[0]) => unwrap(window.worldweaver.assistant.switchSession(payload)),
    deleteSession: (payload: Parameters<WorldWeaverApi['assistant']['deleteSession']>[0]) => unwrap(window.worldweaver.assistant.deleteSession(payload)),
    setSessionModel: (payload: Parameters<WorldWeaverApi['assistant']['setSessionModel']>[0]) => unwrap(window.worldweaver.assistant.setSessionModel(payload)),
    setSessionThinking: (payload: Parameters<WorldWeaverApi['assistant']['setSessionThinking']>[0]) => unwrap(window.worldweaver.assistant.setSessionThinking(payload)),
    context: (payload: Parameters<WorldWeaverApi['assistant']['context']>[0]) => unwrap(window.worldweaver.assistant.context(payload)),
    deleteMessage: (payload: Parameters<WorldWeaverApi['assistant']['deleteMessage']>[0]) => unwrap(window.worldweaver.assistant.deleteMessage(payload)),
    truncateFrom: (payload: Parameters<WorldWeaverApi['assistant']['truncateFrom']>[0]) => unwrap(window.worldweaver.assistant.truncateFrom(payload))
  },
  live: {
    start: (worldId: string, speed?: number) => unwrap(window.worldweaver.live.start({ worldId, speed })),
    pause: (worldId: string) => unwrap(window.worldweaver.live.pause({ worldId })),
    speed: (worldId: string, speed: number) => unwrap(window.worldweaver.live.speed({ worldId, speed })),
    view: (worldId: string) => unwrap(window.worldweaver.live.view({ worldId }))
  },
  mcp: {
    get: () => unwrap(window.worldweaver.mcp.get()),
    save: (payload: Record<string, unknown>) => unwrap(window.worldweaver.mcp.save(payload)),
    regenerateToken: () => unwrap(window.worldweaver.mcp.regenerateToken())
  },
  titlebar: {
    setOverlay: (payload: { color?: string; symbolColor?: string; height?: number }) =>
      unwrap(window.worldweaver.titlebar.setOverlay(payload))
  },
  onPush: (cb: (event: import('../main/simulation/orchestrator').PushEvent) => void) =>
    window.worldweaver.onPush(cb as (data: unknown) => void)
}
