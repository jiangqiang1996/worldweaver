// 预加载层：contextBridge 白名单 API；禁止暴露 ipcRenderer / require / process。
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc-channels'

// Vue 响应式代理无法被 Electron 的结构化克隆算法序列化，入参统一转为纯 JSON 数据。
const plain = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const invoke = (channel: string) => (payload?: unknown) => ipcRenderer.invoke(channel, plain(payload))
const subscribe = (channel: string) => (callback: (data: unknown) => void): (() => void) => {
  const handler = (_event: unknown, data: unknown) => callback(data)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  workspace: {
    get: invoke(IPC.WORKSPACE_GET),
    pick: invoke(IPC.WORKSPACE_PICK)
  },
  settings: {
    get: invoke(IPC.SETTINGS_GET),
    testModel: invoke(IPC.MODEL_TEST)
  },
  providers: {
    get: invoke(IPC.PROVIDERS_GET),
    catalog: invoke(IPC.PROVIDERS_CATALOG),
    save: invoke(IPC.PROVIDER_SAVE),
    delete: invoke(IPC.PROVIDER_DELETE),
    setEnabled: invoke(IPC.PROVIDER_ENABLE),
    discoverModels: invoke(IPC.MODELS_DISCOVER),
    listModels: invoke(IPC.MODELS_LIST),
    setDefaultModel: invoke(IPC.DEFAULT_MODEL_SET),
    setGenerationDefaults: invoke(IPC.GENERATION_DEFAULTS_SET),
    getBindings: invoke(IPC.BINDINGS_GET),
    saveBindings: invoke(IPC.BINDINGS_SAVE)
  },
  worlds: {
    list: invoke(IPC.WORLDS_LIST),
    create: invoke(IPC.WORLDS_CREATE),
    get: invoke(IPC.WORLDS_GET),
    rename: invoke(IPC.WORLDS_RENAME),
    delete: invoke(IPC.WORLDS_DELETE),
    advance: invoke(IPC.WORLDS_ADVANCE),
    fastForward: invoke(IPC.WORLDS_FAST_FORWARD),
    pause: invoke(IPC.WORLDS_PAUSE),
    cancel: invoke(IPC.WORLDS_CANCEL),
    rewind: invoke(IPC.WORLDS_REWIND),
    divine: invoke(IPC.WORLDS_DIVINE),
    config: invoke(IPC.WORLDS_CONFIG),
    characterUpdate: invoke(IPC.WORLDS_CHARACTER_UPDATE),
    status: invoke(IPC.WORLDS_STATUS),
    snapshot: invoke(IPC.WORLDS_SNAPSHOT),
    exportBundle: invoke(IPC.WORLDS_EXPORT),
    importBundle: invoke(IPC.WORLDS_IMPORT),
    chronicle: invoke(IPC.WORLDS_CHRONICLE),
    chapter: invoke(IPC.WORLDS_CHAPTER),
    parseCharacters: invoke(IPC.WORLDS_PARSE_CHARACTERS),
    parseDraft: invoke(IPC.WORLDS_PARSE_DRAFT),
    createFromText: invoke(IPC.WORLDS_CREATE_FROM_TEXT)
  },
  assistant: {
    send: invoke(IPC.ASSISTANT_SEND),
    abort: invoke(IPC.ASSISTANT_ABORT),
    history: invoke(IPC.ASSISTANT_HISTORY),
    newSession: invoke(IPC.ASSISTANT_NEW_SESSION),
    webSearch: invoke(IPC.ASSISTANT_WEB_SEARCH),
    sessions: invoke(IPC.ASSISTANT_SESSIONS),
    switchSession: invoke(IPC.ASSISTANT_SESSION_SWITCH),
    deleteSession: invoke(IPC.ASSISTANT_SESSION_DELETE),
    setSessionModel: invoke(IPC.ASSISTANT_SESSION_MODEL),
    setSessionThinking: invoke(IPC.ASSISTANT_SESSION_THINKING),
    context: invoke(IPC.ASSISTANT_CONTEXT),
    deleteMessage: invoke(IPC.ASSISTANT_MESSAGE_DELETE),
    truncateFrom: invoke(IPC.ASSISTANT_MESSAGE_TRUNCATE)
  },
  live: {
    start: invoke(IPC.LIVE_START),
    pause: invoke(IPC.LIVE_PAUSE),
    speed: invoke(IPC.LIVE_SPEED),
    view: invoke(IPC.LIVE_VIEW)
  },
  mcp: {
    get: invoke(IPC.MCP_SETTINGS_GET),
    save: invoke(IPC.MCP_SETTINGS_SAVE),
    regenerateToken: invoke(IPC.MCP_TOKEN_REGENERATE)
  },
  titlebar: {
    setOverlay: invoke(IPC.TITLEBAR_SET_OVERLAY)
  },
  onPush: subscribe(IPC.PUSH)
}

contextBridge.exposeInMainWorld('worldweaver', api)
