import type { IpcResult } from '../shared/schema'
import type { DivineCommand, ProjectMeta, SimulationConfig, WorldEvent, WorldSetting, WorldState } from '../shared/schema'
import type { WorldBundle, WorldSummary, WorkspaceMeta } from '../main/storage/workspace'
import type { PushEvent, RunStatus } from '../main/simulation/orchestrator'
import type { PublicModelSettings } from '../main/agent/model-gateway'
import type { PublicProviderState, ProviderTestResult } from '../main/agent/provider-store'
import type { CatalogProviderOption, ModelBindingsPatch, ModelBindingsState, ModelBindingEntry, ProviderInput, ProviderModel } from '../shared/provider'
import type { ParsedCharacterFields } from '../shared/engine/character-parse'
import type { Character, CharacterPatch } from '../shared/schema'
import type { LiveView } from '../shared/engine/live'
import type { WorldDraft } from '../shared/engine/world-parse'
import type { AssistantContextUsage, AssistantMessage, AssistantSendResult, AssistantSessionSummary } from '../main/agent/assistant'
import type { WebFetchResult, WebSearchResult } from '../main/agent/web-search'
import type { McpUiSettings, McpStatusPush } from '../main/mcp/settings'

export interface WorldWeaverApi {
  workspace: {
    get: () => Promise<IpcResult<{ root: string; meta: WorkspaceMeta }>>
    pick: () => Promise<IpcResult<{ root: string; meta: WorkspaceMeta } | null>>
  }
  settings: {
    get: () => Promise<IpcResult<PublicModelSettings>>
    testModel: (payload?: { providerId?: string; modelId?: string }) => Promise<IpcResult<ProviderTestResult>>
  }
  providers: {
    get: () => Promise<IpcResult<PublicProviderState>>
    catalog: () => Promise<IpcResult<readonly CatalogProviderOption[]>>
    save: (payload: ProviderInput) => Promise<IpcResult<PublicProviderState>>
    delete: (payload: { id: string }) => Promise<IpcResult<PublicProviderState>>
    setEnabled: (payload: { id: string; enabled: boolean }) => Promise<IpcResult<PublicProviderState>>
    discoverModels: (payload: { providerId: string }) => Promise<IpcResult<ProviderModel[]>>
    listModels: () => Promise<IpcResult<Array<{ value: string; label: string; providerId: string; modelId: string; api: string; reasoningEfforts?: Record<string, string | null>; catalog: boolean }>>>
    setDefaultModel: (payload: { defaultModelId: string | null }) => Promise<IpcResult<PublicProviderState>>
    setGenerationDefaults: (payload: { temperature?: number; maxTokens?: number }) => Promise<IpcResult<PublicProviderState>>
    getBindings: () => Promise<IpcResult<ModelBindingsState>>
    saveBindings: (payload: ModelBindingsPatch) => Promise<IpcResult<ModelBindingsState>>
  }
  worlds: {
    list: () => Promise<IpcResult<WorldSummary[]>>
    create: (payload: {
      name: string
      setting: WorldSetting
      characters: Array<{ raw: string; character?: Record<string, unknown> }>
      config?: Partial<SimulationConfig>
    }) => Promise<IpcResult<WorldBundle>>
    get: (payload: { worldId: string }) => Promise<IpcResult<WorldBundle>>
    rename: (payload: { worldId: string; name: string }) => Promise<IpcResult<boolean>>
    delete: (payload: { worldId: string }) => Promise<IpcResult<boolean>>
    advance: (payload: { worldId: string; years?: number }) => Promise<IpcResult<number>>
    fastForward: (payload: { worldId: string; targetYear: number }) => Promise<IpcResult<number>>
    pause: (payload: { worldId: string }) => Promise<IpcResult<boolean>>
    cancel: (payload: { worldId: string }) => Promise<IpcResult<boolean>>
    rewind: (payload: { worldId: string; targetYear: number; rerollToFrontier?: boolean }) => Promise<IpcResult<{
      frontier: number
      oldFrontier: number
      rerollCount: number
      snapshotHash: string
      rerolledTo?: number
    }>>
    divine: (payload: { worldId: string; text: string }) => Promise<IpcResult<{ applied: boolean; queued: boolean; message: string }>>
    config: (payload: { worldId: string; config: Partial<SimulationConfig> }) => Promise<IpcResult<SimulationConfig>>
    characterUpdate: (payload: { worldId: string; characterId: string; patch: CharacterPatch }) => Promise<IpcResult<Character>>
    status: (payload: { worldId: string }) => Promise<IpcResult<RunStatus>>
    snapshot: (payload: { worldId: string; year: number }) => Promise<IpcResult<{ year: number; state: WorldState; stateHash: string; eventCursor: number }>>
    exportBundle: (payload: { worldId: string }) => Promise<IpcResult<{ canceled: boolean; filePath?: string }>>
    importBundle: () => Promise<IpcResult<{ canceled: boolean; worldId?: string }>>
    chronicle: (payload: { worldId: string; options?: Record<string, unknown> }) => Promise<IpcResult<string>>
    chapter: (payload: { worldId: string; fromYear: number; toYear: number; style?: string }) => Promise<IpcResult<{ text: string; usedModel: boolean }>>
    parseCharacters: (payload: { texts: string[] }) => Promise<IpcResult<Array<{ fields: Character; usedModel: boolean }>>>
    parseDraft: (payload: { text: string; currentDraft?: WorldDraft }) => Promise<IpcResult<{ draft: WorldDraft; usedModel: boolean }>>
    createFromText: (payload: { text: string; draft?: WorldDraft }) => Promise<IpcResult<WorldBundle>>
  }
  assistant: {
    send: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string; text: string; webSearch?: boolean; modelId?: string | null; thinkingLevel?: string | null }) =>
      Promise<IpcResult<AssistantSendResult>>
    abort: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string }) => Promise<IpcResult<boolean>>
    history: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string }) => Promise<IpcResult<AssistantMessage[]>>
    newSession: (payload: { scope: 'global' | 'project'; worldId?: string }) => Promise<IpcResult<{ sessionId: string; messages: AssistantMessage[] }>>
    webSearch: (payload: { query: string; fetchUrl?: string }) => Promise<IpcResult<{ search: WebSearchResult; page?: WebFetchResult }>>
    sessions: (payload: { scope: 'global' | 'project'; worldId?: string }) => Promise<IpcResult<AssistantSessionSummary[]>>
    switchSession: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId: string }) => Promise<IpcResult<{ sessionId: string; messages: AssistantMessage[] }>>
    deleteSession: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId: string }) => Promise<IpcResult<boolean>>
    setSessionModel: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string; modelId: string | null }) => Promise<IpcResult<AssistantSessionSummary>>
    setSessionThinking: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string; thinkingLevel: string | null }) => Promise<IpcResult<AssistantSessionSummary>>
    context: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string }) => Promise<IpcResult<AssistantContextUsage>>
    deleteMessage: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string; messageId: string }) => Promise<IpcResult<AssistantMessage[]>>
    truncateFrom: (payload: { scope: 'global' | 'project'; worldId?: string; sessionId?: string; messageId: string }) => Promise<IpcResult<AssistantMessage[]>>
  }
  live: {
    start: (payload: { worldId: string; speed?: number }) => Promise<IpcResult<LiveView>>
    pause: (payload: { worldId: string }) => Promise<IpcResult<LiveView | null>>
    speed: (payload: { worldId: string; speed: number }) => Promise<IpcResult<LiveView | null>>
    view: (payload: { worldId: string }) => Promise<IpcResult<LiveView | null>>
  }
  mcp: {
    get: () => Promise<IpcResult<McpUiSettings>>
    save: (payload: Partial<McpUiSettings> & { token?: string }) => Promise<IpcResult<McpUiSettings>>
    regenerateToken: () => Promise<IpcResult<McpUiSettings>>
  }
  titlebar: {
    setOverlay: (payload: { color?: string; symbolColor?: string; height?: number }) => Promise<IpcResult<boolean>>
  }
  onPush: (callback: (event: PushEvent) => void) => () => void
}

declare global {
  interface Window {
    worldweaver: WorldWeaverApi
  }
}

export type { WorldBundle, WorldSummary, WorkspaceMeta, PushEvent, RunStatus, PublicModelSettings, ProjectMeta, WorldEvent, WorldState, DivineCommand, ParsedCharacterFields, LiveView, McpUiSettings, McpStatusPush, PublicProviderState, ProviderTestResult, ProviderInput, ProviderModel, CatalogProviderOption, ModelBindingsState, ModelBindingsPatch, ModelBindingEntry, WorldDraft, AssistantMessage, AssistantSendResult, AssistantSessionSummary, AssistantContextUsage, WebSearchResult, WebFetchResult }
