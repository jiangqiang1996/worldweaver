// 主进程 / 预加载 / 渲染层共用的 IPC 频道表（单一事实来源）。
// 渲染层只允许调用白名单频道，绝不接触 ipcRenderer 原始对象或 Node。
export const IPC = {
  WORKSPACE_GET: 'ww:workspace:get',
  WORKSPACE_PICK: 'ww:workspace:pick',
  SETTINGS_GET: 'ww:settings:get',
  MODEL_TEST: 'ww:model:test',
  PROVIDERS_GET: 'ww:providers:get',
  PROVIDERS_CATALOG: 'ww:providers:catalog',
  PROVIDER_SAVE: 'ww:providers:save',
  PROVIDER_DELETE: 'ww:providers:delete',
  PROVIDER_ENABLE: 'ww:providers:enable',
  MODELS_DISCOVER: 'ww:models:discover',
  MODELS_LIST: 'ww:models:list',
  DEFAULT_MODEL_SET: 'ww:models:default-set',
  GENERATION_DEFAULTS_SET: 'ww:models:defaults-set',
  BINDINGS_GET: 'ww:bindings:get',
  BINDINGS_SAVE: 'ww:bindings:save',
  WORLDS_LIST: 'ww:worlds:list',
  WORLDS_CREATE: 'ww:worlds:create',
  WORLDS_GET: 'ww:worlds:get',
  WORLDS_RENAME: 'ww:worlds:rename',
  WORLDS_DELETE: 'ww:worlds:delete',
  WORLDS_ADVANCE: 'ww:worlds:advance',
  WORLDS_FAST_FORWARD: 'ww:worlds:fast-forward',
  WORLDS_PAUSE: 'ww:worlds:pause',
  WORLDS_CANCEL: 'ww:worlds:cancel',
  WORLDS_REWIND: 'ww:worlds:rewind',
  WORLDS_DIVINE: 'ww:worlds:divine',
  WORLDS_CONFIG: 'ww:worlds:config',
  WORLDS_CHARACTER_UPDATE: 'ww:worlds:character-update',
  WORLDS_STATUS: 'ww:worlds:status',
  WORLDS_SNAPSHOT: 'ww:worlds:snapshot',
  WORLDS_EXPORT: 'ww:worlds:export',
  WORLDS_IMPORT: 'ww:worlds:import',
  WORLDS_CHRONICLE: 'ww:worlds:chronicle',
  WORLDS_CHAPTER: 'ww:worlds:chapter',
  WORLDS_PARSE_CHARACTERS: 'ww:worlds:parse-characters',
  WORLDS_PARSE_DRAFT: 'ww:worlds:parse-draft',
  WORLDS_CREATE_FROM_TEXT: 'ww:worlds:create-from-text',
  ASSISTANT_SEND: 'ww:assistant:send',
  ASSISTANT_ABORT: 'ww:assistant:abort',
  ASSISTANT_HISTORY: 'ww:assistant:history',
  ASSISTANT_NEW_SESSION: 'ww:assistant:new-session',
  ASSISTANT_WEB_SEARCH: 'ww:assistant:web-search',
  ASSISTANT_SESSIONS: 'ww:assistant:sessions',
  ASSISTANT_SESSION_SWITCH: 'ww:assistant:session:switch',
  ASSISTANT_SESSION_DELETE: 'ww:assistant:session:delete',
  ASSISTANT_SESSION_MODEL: 'ww:assistant:session:model',
  ASSISTANT_SESSION_THINKING: 'ww:assistant:session:thinking',
  ASSISTANT_CONTEXT: 'ww:assistant:context',
  ASSISTANT_MESSAGE_DELETE: 'ww:assistant:message:delete',
  ASSISTANT_MESSAGE_TRUNCATE: 'ww:assistant:message:truncate',
  LIVE_START: 'ww:live:start',
  LIVE_PAUSE: 'ww:live:pause',
  LIVE_SPEED: 'ww:live:speed',
  LIVE_VIEW: 'ww:live:view',
  MCP_SETTINGS_GET: 'ww:mcp:settings:get',
  MCP_SETTINGS_SAVE: 'ww:mcp:settings:save',
  MCP_TOKEN_REGENERATE: 'ww:mcp:token:regenerate',
  TITLEBAR_SET_OVERLAY: 'ww:titlebar:set-overlay',
  PUSH: 'ww:push'
} as const

/** 渲染层 -> 主进程的请求载荷（统一单对象，与 preload/api.d.ts 对齐）。 */
export interface WorldIdPayload {
  worldId: string
}
export interface AdvancePayload extends WorldIdPayload {
  years?: number
}
export interface FastForwardPayload extends WorldIdPayload {
  targetYear: number
}
export interface RewindPayload extends FastForwardPayload {
  rerollToFrontier?: boolean
}
export interface SnapshotPayload extends WorldIdPayload {
  year: number
}
export interface DivinePayload extends WorldIdPayload {
  text: string
}
export interface RenamePayload extends WorldIdPayload {
  name: string
}
export interface ConfigPayload extends WorldIdPayload {
  config?: Record<string, unknown>
}
export interface CharacterUpdatePayload extends WorldIdPayload {
  characterId: string
  patch: Record<string, unknown>
}
export interface ChapterPayload extends WorldIdPayload {
  fromYear: number
  toYear: number
  style?: string
}
export interface ParseCharactersPayload {
  texts: string[]
}
export interface ParseDraftPayload {
  text: string
  currentDraft?: unknown
}
export interface CreateFromTextPayload {
  text: string
  draft?: unknown
}
export interface AssistantSendPayload {
  scope: 'global' | 'project'
  worldId?: string
  sessionId?: string
  text: string
  webSearch?: boolean
}
export interface AssistantSessionPayload {
  scope: 'global' | 'project'
  worldId?: string
  sessionId?: string
}
export interface AssistantAbortPayload {
  scope: 'global' | 'project'
  worldId?: string
  sessionId?: string
}
export interface AssistantWebSearchPayload {
  query: string
  fetchUrl?: string
}
export interface LiveStartPayload extends WorldIdPayload {
  speed?: number
}
export interface LiveSpeedPayload extends WorldIdPayload {
  speed: number
}
export interface TitlebarOverlayPayload {
  color?: string
  symbolColor?: string
  height?: number
}
