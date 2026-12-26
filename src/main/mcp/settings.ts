// MCP HTTP 服务设置持久化：默认关闭、仅回环、Bearer 令牌经 safeStorage 加密落盘。
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonAtomic } from '../storage/atomic'
import { decryptSecret, encryptSecret } from '../agent/safe-storage'

export const DEFAULT_MCP_PORT = 3939
export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'] as const
export const ALLOWED_BIND_HOSTS = [...LOOPBACK_HOSTS, '0.0.0.0', '::'] as const

export interface McpSettings {
  enabled: boolean
  host: string
  port: number
  requireAuth: boolean
  /** 明文令牌只存在于主进程内存与本地设置界面，不写入明文文件、不通过 MCP 暴露。 */
  token: string
}

export interface McpUiSettings extends Omit<McpSettings, 'token'> {
  hasToken: boolean
  token: string
  remoteAccess: boolean
  running: boolean
  endpoint: string
  error?: string
}

/** 广播给渲染层的状态（绝不含令牌明文）。 */
export type McpStatusPush = Omit<McpUiSettings, 'token'>

interface StoredMcpSettings {
  enabled?: boolean
  host?: string
  port?: number
  requireAuth?: boolean
  tokenCipher?: string
}

export function isLoopbackHost(host: string): boolean {
  return (LOOPBACK_HOSTS as readonly string[]).includes(host)
}

export function isAllowedBindHost(host: string): boolean {
  return (ALLOWED_BIND_HOSTS as readonly string[]).includes(host)
}

export function defaultMcpSettings(): McpSettings {
  return {
    enabled: false,
    host: '127.0.0.1',
    port: DEFAULT_MCP_PORT,
    requireAuth: true,
    token: ''
  }
}

export function generateMcpToken(): string {
  return randomBytes(24).toString('base64url')
}

export function safeEqualToken(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function settingsPath(explicit?: string): string {
  return explicit ?? join(app.getPath('userData'), 'mcp-settings.json')
}

export async function loadMcpSettings(explicitPath?: string): Promise<{ settings: McpSettings; warning?: string }> {
  const stored = await readJsonFile<StoredMcpSettings>(settingsPath(explicitPath))
  if (!stored) return { settings: defaultMcpSettings() }
  let token = ''
  let warning: string | undefined
  if (stored.tokenCipher) {
    try {
      token = decryptSecret(stored.tokenCipher)
    } catch (err) {
      warning = `MCP 令牌读取失败，需重新生成：${err instanceof Error ? err.message : String(err)}`
    }
  }
  const host = typeof stored.host === 'string' && isAllowedBindHost(stored.host) ? stored.host : '127.0.0.1'
  const port = typeof stored.port === 'number' && Number.isInteger(stored.port) && stored.port >= 1 && stored.port <= 65535
    ? stored.port
    : DEFAULT_MCP_PORT
  return {
    settings: {
      enabled: stored.enabled === true,
      host,
      port,
      requireAuth: stored.requireAuth !== false,
      token
    },
    warning
  }
}

export interface SaveMcpInput extends Partial<Omit<McpSettings, 'token'>> {
  /** 传入自定义令牌或 regenerateToken=true 时重新签发；留空表示沿用现有令牌。 */
  token?: string
  regenerateToken?: boolean
}

/** 保存设置；鉴权开启时必须加密保存令牌，加密不可用则 fail-closed 抛错。 */
export async function saveMcpSettings(
  input: SaveMcpInput,
  explicitPath?: string
): Promise<McpSettings> {
  const { settings: current } = await loadMcpSettings(explicitPath)
  const next: McpSettings = {
    enabled: input.enabled ?? current.enabled,
    host: input.host ?? current.host,
    port: input.port ?? current.port,
    requireAuth: input.requireAuth ?? current.requireAuth,
    token: input.token !== undefined ? input.token.trim() : current.token
  }
  if (!isAllowedBindHost(next.host)) throw new Error(`不允许的监听地址：${next.host}（仅支持 127.0.0.1 / localhost / ::1 / 0.0.0.0 / ::）`)
  if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) throw new Error('端口必须是 1–65535 的整数')
  // 非回环监听必须开启令牌鉴权，避免把本机世界数据裸奔到局域网。
  if (!isLoopbackHost(next.host) && !next.requireAuth) {
    throw new Error('允许局域网访问时必须启用 Bearer 令牌鉴权。')
  }
  if (input.regenerateToken) next.token = generateMcpToken()
  if (next.requireAuth && !next.token) next.token = generateMcpToken()

  const stored: StoredMcpSettings = {
    enabled: next.enabled,
    host: next.host,
    port: next.port,
    requireAuth: next.requireAuth,
    tokenCipher: next.token ? encryptSecret(next.token) : undefined
  }
  await writeJsonAtomic(settingsPath(explicitPath), stored)
  return next
}

export function toMcpUiSettings(
  settings: McpSettings,
  runtime: { running: boolean; error?: string; port?: number }
): McpUiSettings {
  const host = settings.host === 'localhost' ? '127.0.0.1' : settings.host
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '[::1]' : host.includes(':') ? `[${host}]` : host
  return {
    enabled: settings.enabled,
    host: settings.host,
    port: runtime.port ?? settings.port,
    requireAuth: settings.requireAuth,
    hasToken: !!settings.token,
    token: settings.token,
    remoteAccess: !isLoopbackHost(settings.host),
    running: runtime.running,
    endpoint: `http://${displayHost}:${runtime.port ?? settings.port}/mcp`,
    ...(runtime.error ? { error: runtime.error } : {})
  }
}
