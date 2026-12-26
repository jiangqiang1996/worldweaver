// MCP 协议纯逻辑层：版本表、JSON-RPC 2.0 信封与错误码。
// 不依赖 Electron / Node / 网络，便于脱离运行时单测。
// 同时兼容 2025-11-25 及以前的 initialize 握手与 2026-07-28 的无状态 server/discover。

export const MCP_SERVER_NAME = 'worldweaver-mcp'
export const MCP_SERVER_VERSION = '0.1.0'
export const MCP_LATEST_PROTOCOL_VERSION = '2026-07-28'

/** 服务端支持的协议版本（由新到旧）。 */
export const MCP_SUPPORTED_VERSIONS = [
  '2026-07-28',
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05'
] as const

export type McpProtocolVersion = (typeof MCP_SUPPORTED_VERSIONS)[number]

export const MCP_INSTRUCTIONS = [
  'WorldWeaver（世界织者）世界模拟器 MCP 服务。',
  '建议工作流：world_list → world_get / world_events 了解当前世界 → world_advance / world_fast_forward 推进时间 → world_divine 下达上帝指令。',
  '所有修改世界的工具都会写入本地工作空间；world_rewind 与 world_delete 会丢弃历史，必须显式传入 confirm=true。',
  '世界设定遵循「模型只提案、引擎定状态」：用 world_divine 表达权威干预，而不是直接改写存档文件。'
].join(' ')

export const JSONRPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  UNSUPPORTED_PROTOCOL_VERSION: -32005
} as const

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: Record<string, unknown>
}

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0'
  id: string | number | null
  error: JsonRpcError
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result: Record<string, unknown>
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  return isRecord(value)
    && value.jsonrpc === '2.0'
    && typeof value.method === 'string'
    && (value.id === null || typeof value.id === 'string' || typeof value.id === 'number')
}

export function isJsonRpcNotification(value: unknown): value is JsonRpcNotification {
  return isRecord(value)
    && value.jsonrpc === '2.0'
    && typeof value.method === 'string'
    && !('id' in value)
}

export function makeSuccess(id: string | number | null, result: Record<string, unknown>): JsonRpcSuccessResponse {
  return { jsonrpc: '2.0', id, result }
}

export function makeError(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcErrorResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

/** 从请求 _meta 或 HTTP 头解析协议版本；未知版本返回 undefined（视为协商失败）。 */
export function readProtocolVersion(
  params: Record<string, unknown> | undefined,
  headerValue?: string | null
): string | undefined {
  const meta = params && isRecord(params._meta) ? params._meta : undefined
  const fromMeta = meta?.['io.modelcontextprotocol/protocolVersion']
  const raw = typeof fromMeta === 'string' && fromMeta.trim()
    ? fromMeta.trim()
    : (headerValue?.trim() || '')
  if (!raw) return undefined
  return (MCP_SUPPORTED_VERSIONS as readonly string[]).includes(raw) ? raw : undefined
}

/** initialize 版本协商：客户端声明的版本受支持则回显，否则回退到服务端最新版本。 */
export function negotiateProtocolVersion(requested: unknown): McpProtocolVersion {
  if (typeof requested === 'string' && (MCP_SUPPORTED_VERSIONS as readonly string[]).includes(requested)) {
    return requested as McpProtocolVersion
  }
  return MCP_LATEST_PROTOCOL_VERSION
}

export function serverCapabilities(): Record<string, unknown> {
  return {
    tools: { listChanged: false },
    resources: { subscribe: false, listChanged: false }
  }
}

export function serverInfo(): { name: string; version: string } {
  return { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }
}

export function makeInitializeResult(requestedVersion: unknown): Record<string, unknown> {
  return {
    protocolVersion: negotiateProtocolVersion(requestedVersion),
    capabilities: serverCapabilities(),
    serverInfo: serverInfo(),
    instructions: MCP_INSTRUCTIONS
  }
}

export function makeDiscoverResult(): Record<string, unknown> {
  return {
    resultType: 'complete',
    supportedVersions: [...MCP_SUPPORTED_VERSIONS],
    capabilities: serverCapabilities(),
    instructions: MCP_INSTRUCTIONS,
    _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo() },
    ttlMs: 0,
    cacheScope: 'private'
  }
}
