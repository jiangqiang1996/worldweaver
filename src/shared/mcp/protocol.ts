// MCP 协议纯逻辑层：单一协议版本、JSON-RPC 2.0 信封与错误码。
// 不依赖 Electron / Node / 网络，便于脱离运行时单测。
// 零兼容：仅实现 2026-07-28 无状态 Streamable HTTP 与 server/discover 握手。

export const MCP_SERVER_NAME = 'worldweaver-mcp'
export const MCP_SERVER_VERSION = '1.0.0'
export const MCP_PROTOCOL_VERSION = '2026-07-28'

export const MCP_INSTRUCTIONS = [
  'WorldWeaver（世界织者）世界模拟器 MCP 服务：提供世界查询、时间轴推进/回退、神谕干预、编年史与章节生成、实时模拟及世界包导入导出等能力。',
  '可通过 tools/list 获取全部工具及其参数定义，通过 resources/list 发现只读世界资源。',
  '所有写入操作都会直接作用于本地工作空间；world_rewind 与 world_delete 会丢弃历史，必须显式传入 confirm=true。',
  '状态变更由本地引擎裁定并落盘，不直接修改存档文件。'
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

/** 从请求 _meta 或 HTTP 头解析协议版本；仅接受当前版本，未知返回 undefined。 */
export function readProtocolVersion(
  params: Record<string, unknown> | undefined,
  headerValue?: string | null
): string | undefined {
  const meta = params && isRecord(params._meta) ? params._meta : undefined
  const fromMeta = meta?.['io.modelcontextprotocol/protocolVersion']
  const raw = typeof fromMeta === 'string' && fromMeta.trim()
    ? fromMeta.trim()
    : (headerValue?.trim() || '')
  return raw === MCP_PROTOCOL_VERSION ? raw : undefined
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

export function makeDiscoverResult(): Record<string, unknown> {
  return {
    resultType: 'complete',
    protocolVersion: MCP_PROTOCOL_VERSION,
    supportedVersions: [MCP_PROTOCOL_VERSION],
    capabilities: serverCapabilities(),
    instructions: MCP_INSTRUCTIONS,
    _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo() },
    ttlMs: 0,
    cacheScope: 'private'
  }
}
