import type { IpcResult } from '../shared/schema'
import type { DivineCommand, ProjectMeta, SimulationConfig, WorldEvent, WorldSetting, WorldState } from '../shared/schema'
import type { WorldBundle, WorldSummary, WorkspaceMeta } from '../main/storage/workspace'
import type { PushEvent, RunStatus } from '../main/simulation/orchestrator'
import type { PublicModelSettings, ModelSettings } from '../main/agent/model-gateway'
import type { ParsedCharacterFields } from '../shared/engine/character-parse'
import type { Character, CharacterPatch } from '../shared/schema'
import type { LiveView } from '../shared/engine/live'
import type { McpUiSettings, McpStatusPush } from '../main/mcp/settings'

export interface WorldWeaverApi {
  workspace: {
    get: () => Promise<IpcResult<{ root: string; meta: WorkspaceMeta }>>
    pick: () => Promise<IpcResult<{ root: string; meta: WorkspaceMeta } | null>>
  }
  settings: {
    get: () => Promise<IpcResult<PublicModelSettings>>
    save: (payload: Partial<ModelSettings>) => Promise<IpcResult<PublicModelSettings>>
    testModel: () => Promise<IpcResult<{ ok: boolean; message: string; models: string[] }>>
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

export type { WorldBundle, WorldSummary, WorkspaceMeta, PushEvent, RunStatus, PublicModelSettings, ProjectMeta, WorldEvent, WorldState, DivineCommand, ParsedCharacterFields, LiveView, McpUiSettings, McpStatusPush }
