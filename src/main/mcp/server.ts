// MCP HTTP 服务：无状态 Streamable HTTP（兼容 2024-11-05 HTTP+SSE），零外部依赖。
// 安全边界：默认仅监听回环、Bearer 令牌鉴权、Origin 防 DNS 重绑定、请求体大小限制。
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import {
  JSONRPC_ERRORS,
  MCP_INSTRUCTIONS,
  MCP_SUPPORTED_VERSIONS,
  isJsonRpcNotification,
  isJsonRpcRequest,
  makeDiscoverResult,
  makeError,
  makeInitializeResult,
  makeSuccess,
  readProtocolVersion,
  serverCapabilities,
  serverInfo,
  type JsonRpcResponse
} from '../../shared/mcp/protocol'
import { safeEqualToken } from './settings'
import {
  callMcpTool,
  getMcpToolDefinitions,
  listMcpResources,
  readMcpResource,
  type McpBackend
} from './tools'

export interface McpServerOptions {
  host: string
  port: number
  /** 为空表示不要求鉴权（仅建议在本机受信任环境使用）。 */
  token?: string
  requireAuth?: boolean
  backend: McpBackend
  /** 是否启用旧版 2024-11-05 HTTP+SSE 传输（/sse + /messages）。 */
  legacySse?: boolean
}

interface SseSession {
  res: ServerResponse
  keepalive: ReturnType<typeof setInterval>
}

const MAX_BODY_BYTES = 4 * 1024 * 1024
const CORS_ALLOW_HEADERS = 'content-type, authorization, accept, mcp-protocol-version, mcp-session-id, last-event-id, x-worldweaver-token'

export class McpHttpServer {
  private server: Server | null = null
  private readonly sseSessions = new Map<string, SseSession>()
  private boundPort = 0

  constructor(private readonly opts: McpServerOptions) {}

  get port(): number {
    return this.boundPort || this.opts.port
  }

  get running(): boolean {
    return this.server !== null
  }

  async start(): Promise<{ host: string; port: number }> {
    if (this.server) return { host: this.opts.host, port: this.port }
    const server = createServer((req, res) => { void this.onRequest(req, res) })
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => { server.removeListener('listening', onListening); reject(err) }
      const onListening = () => { server.removeListener('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.opts.port, this.opts.host)
    })
    this.server = server
    const addr = server.address()
    this.boundPort = typeof addr === 'object' && addr ? addr.port : this.opts.port
    return { host: this.opts.host, port: this.boundPort }
  }

  async stop(): Promise<void> {
    for (const session of this.sseSessions.values()) {
      clearInterval(session.keepalive)
      try { session.res.end() } catch { /* ignore */ }
    }
    this.sseSessions.clear()
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private setCommonHeaders(res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS)
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id, mcp-protocol-version')
    res.setHeader('Cache-Control', 'no-store')
  }

  /** 校验 Origin 与 Host 一致性，抵御浏览器 DNS rebinding 攻击。 */
  private originAllowed(req: IncomingMessage): boolean {
    const rawOrigin = req.headers.origin
    if (!rawOrigin) return true
    let origin: URL
    try { origin = new URL(rawOrigin) } catch { return false }
    const originHost = origin.hostname.replace(/^\[|\]$/g, '')
    const hostHeader = (req.headers.host ?? '').toLowerCase()
    const hostName = hostHeader.split(':')[0].replace(/^\[|\]$/g, '')
    const loopback = ['127.0.0.1', 'localhost', '::1']
    // 本机 Web 客户端（如 MCP Inspector）从不同端口访问本机服务属于合法场景。
    if (loopback.includes(originHost) && (loopback.includes(hostName) || hostName === '0.0.0.0' || hostName === '::')) return true
    return !!hostName && originHost.toLowerCase() === hostName.toLowerCase()
  }

  private authAllowed(req: IncomingMessage): boolean {
    if (!this.opts.requireAuth || !this.opts.token) return true
    const auth = req.headers.authorization ?? ''
    const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1] ?? ''
    const fallback = typeof req.headers['x-worldweaver-token'] === 'string'
      ? req.headers['x-worldweaver-token']
      : ''
    const provided = bearer || fallback
    return safeEqualToken(provided, this.opts.token)
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) })
    res.end(text)
  }

  private sendError(res: ServerResponse, status: number, message: string): void {
    this.sendJson(res, status, makeError(null, JSONRPC_ERRORS.INVALID_REQUEST, message))
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
      size += buf.length
      if (size > MAX_BODY_BYTES) throw new Error('请求体超过 4MB 上限')
      chunks.push(buf)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.setCommonHeaders(res)
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    if (!this.authAllowed(req)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="WorldWeaver MCP"')
      this.sendJson(res, 401, makeError(null, -32001, '需要有效的 Bearer 令牌'))
      return
    }
    if (!this.originAllowed(req)) {
      this.sendError(res, 403, 'Origin 与 Host 不匹配，已拒绝跨源请求')
      return
    }
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (path === '/health') {
      if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET, OPTIONS' }); res.end(); return }
      this.sendJson(res, 200, {
        ok: true,
        server: serverInfo(),
        tools: getMcpToolDefinitions().length,
        protocolVersions: [...MCP_SUPPORTED_VERSIONS]
      })
      return
    }

    if (path === '/sse' && this.opts.legacySse !== false) {
      if (req.method === 'GET') { this.handleLegacySse(req, res); return }
      res.writeHead(405, { Allow: 'GET, OPTIONS' }); res.end(); return
    }
    if (path === '/messages' && this.opts.legacySse !== false) {
      if (req.method === 'POST') { await this.handleLegacyMessage(req, res, url.searchParams.get('sessionId')); return }
      res.writeHead(405, { Allow: 'POST, OPTIONS' }); res.end(); return
    }

    if (path !== '/mcp' && path !== '/') {
      this.sendError(res, 404, '未知路径，MCP 端点为 /mcp')
      return
    }
    // 无状态 Streamable HTTP：不提供 GET SSE 与 DELETE 会话终止。
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, OPTIONS', 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(makeError(null, JSONRPC_ERRORS.INVALID_REQUEST, '仅支持 POST；本服务为无状态 MCP，不提供 GET SSE 流')))
      return
    }

    const headerVersion = req.headers['mcp-protocol-version']
    if (typeof headerVersion === 'string' && headerVersion.trim()
      && !(MCP_SUPPORTED_VERSIONS as readonly string[]).includes(headerVersion.trim())) {
      this.sendError(res, 400, `不支持的 MCP-Protocol-Version：${headerVersion}`)
      return
    }

    let raw: string
    try { raw = await this.readBody(req) } catch (err) {
      this.sendError(res, 413, err instanceof Error ? err.message : '请求体过大')
      return
    }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch {
      this.sendJson(res, 200, makeError(null, JSONRPC_ERRORS.PARSE_ERROR, 'JSON 解析失败'))
      return
    }
    // 2025-06-18 起 MCP Streamable HTTP 不支持 JSON-RPC 批处理。
    if (Array.isArray(parsed)) {
      this.sendJson(res, 200, makeError(null, JSONRPC_ERRORS.INVALID_REQUEST, '不支持 JSON-RPC 批处理，请逐条发送请求'))
      return
    }
    if (isJsonRpcNotification(parsed)) {
      await this.dispatchNotification(parsed.method)
      res.writeHead(202)
      res.end()
      return
    }
    if (!isJsonRpcRequest(parsed)) {
      this.sendJson(res, 200, makeError(null, JSONRPC_ERRORS.INVALID_REQUEST, '无效的 JSON-RPC 2.0 请求'))
      return
    }
    const response = await this.dispatch(parsed, headerVersion)
    this.sendJson(res, 200, response)
  }

  private async dispatchNotification(method: string): Promise<void> {
    // notifications/initialized 等通知无副作用；日志留出可观测性。
    if (method.startsWith('notifications/')) return
    console.warn(`[WorldWeaver MCP] 忽略未知通知：${method}`)
  }

  private async dispatch(
    req: { id: string | number | null; method: string; params?: Record<string, unknown> },
    headerVersion?: string | string[]
  ): Promise<JsonRpcResponse> {
    const id = req.id
    const params = req.params ?? {}
    try {
      const header = typeof headerVersion === 'string' ? headerVersion : undefined
      const declared = readProtocolVersion(params, header)
      if (declared === undefined && (header || (params._meta && typeof params._meta === 'object'
        && 'io.modelcontextprotocol/protocolVersion' in params._meta))) {
        return makeError(id, JSONRPC_ERRORS.UNSUPPORTED_PROTOCOL_VERSION, '不支持的 MCP 协议版本', {
          supportedVersions: [...MCP_SUPPORTED_VERSIONS]
        })
      }
      switch (req.method) {
        case 'server/discover':
          return makeSuccess(id, makeDiscoverResult())
        case 'initialize':
          return makeSuccess(id, makeInitializeResult(params.protocolVersion))
        case 'ping':
          return makeSuccess(id, {})
        case 'tools/list':
          return makeSuccess(id, {
            tools: getMcpToolDefinitions(),
            ttlMs: 0,
            cacheScope: 'private'
          })
        case 'tools/call': {
          const name = params.name
          if (typeof name !== 'string' || !name.trim()) {
            return makeError(id, JSONRPC_ERRORS.INVALID_PARAMS, 'tools/call 需要字符串参数 name')
          }
          const args = params.arguments ?? {}
          if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            return makeError(id, JSONRPC_ERRORS.INVALID_PARAMS, 'tools/call 的 arguments 必须是对象')
          }
          if (!MCP_TOOL_NAMES.has(name)) {
            return makeError(id, JSONRPC_ERRORS.INVALID_PARAMS, `未知工具：${name}`)
          }
          const result = await callMcpTool(name, args as Record<string, unknown>, this.opts.backend)
          return makeSuccess(id, result)
        }
        case 'resources/list': {
          const resources = await listMcpResources(this.opts.backend)
          return makeSuccess(id, { resources, ttlMs: 0, cacheScope: 'private' })
        }
        case 'resources/read': {
          const uri = params.uri
          if (typeof uri !== 'string') {
            return makeError(id, JSONRPC_ERRORS.INVALID_PARAMS, 'resources/read 需要字符串参数 uri')
          }
          try {
            const result = await readMcpResource(uri, this.opts.backend)
            return makeSuccess(id, result)
          } catch (err) {
            return makeError(id, JSONRPC_ERRORS.INVALID_PARAMS, err instanceof Error ? err.message : String(err))
          }
        }
        case 'resources/templates/list':
          return makeSuccess(id, {
            resourceTemplates: [
              { uriTemplate: 'worldweaver://worlds/{worldId}/overview', name: '世界概览', mimeType: 'application/json' },
              { uriTemplate: 'worldweaver://worlds/{worldId}/state', name: '世界状态', mimeType: 'application/json' },
              { uriTemplate: 'worldweaver://worlds/{worldId}/chronicle', name: '编年史', mimeType: 'text/markdown' }
            ]
          })
        default:
          return makeError(id, JSONRPC_ERRORS.METHOD_NOT_FOUND, `不支持的方法：${req.method}`, {
            capabilities: serverCapabilities(),
            instructions: MCP_INSTRUCTIONS
          })
      }
    } catch (err) {
      console.error(`[WorldWeaver MCP] ${req.method} 执行失败:`, err)
      return makeError(id, JSONRPC_ERRORS.INTERNAL_ERROR, err instanceof Error ? err.message : String(err))
    }
  }

  // ---------- 旧版 2024-11-05 HTTP+SSE 传输（向后兼容） ----------

  private handleLegacySse(req: IncomingMessage, res: ServerResponse): void {
    const sessionId = randomBytes(16).toString('hex')
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })
    res.write(`event: endpoint\ndata: /messages?sessionId=${sessionId}\n\n`)
    const keepalive = setInterval(() => {
      try { res.write(': keepalive\n\n') } catch { /* ignore */ }
    }, 15_000)
    this.sseSessions.set(sessionId, { res, keepalive })
    req.on('close', () => {
      clearInterval(keepalive)
      this.sseSessions.delete(sessionId)
    })
  }

  private async handleLegacyMessage(req: IncomingMessage, res: ServerResponse, sessionId: string | null): Promise<void> {
    const session = sessionId ? this.sseSessions.get(sessionId) : undefined
    if (!session) { this.sendError(res, 404, 'SSE 会话不存在或已过期'); return }
    let raw: string
    try { raw = await this.readBody(req) } catch (err) {
      this.sendError(res, 413, err instanceof Error ? err.message : '请求体过大')
      return
    }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch {
      this.sendError(res, 400, 'JSON 解析失败')
      return
    }
    if (isJsonRpcNotification(parsed)) {
      await this.dispatchNotification(parsed.method)
      res.writeHead(202); res.end(); return
    }
    if (!isJsonRpcRequest(parsed)) {
      this.sendError(res, 400, '无效的 JSON-RPC 2.0 请求')
      return
    }
    const response = await this.dispatch(parsed, req.headers['mcp-protocol-version'])
    try {
      session.res.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`)
    } catch { /* 客户端已断开 */ }
    res.writeHead(202)
    res.end()
  }
}

const MCP_TOOL_NAMES = new Set(getMcpToolDefinitions().map((t) => String(t.name)))
