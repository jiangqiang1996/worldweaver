import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator } from '../../src/main/simulation/orchestrator'

const state = { root: '' }
vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { McpHttpServer } = await import('../../src/main/mcp/server')
const { createMcpBackend } = await import('../../src/main/mcp/adapter')
const { saveMcpSettings, loadMcpSettings, generateMcpToken } = await import('../../src/main/mcp/settings')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { refreshGateway } = await import('../../src/main/agent/model-gateway')
const { readEnvRealModelProfile, probeRealModel } = await import('../helpers/real-model')

const TOKEN = 'ww-test-secret-token'
let root: string
let orch: SimulationOrchestrator
let server: InstanceType<typeof McpHttpServer>
let endpoint: string

interface RpcResponse {
  jsonrpc: string
  id: string | number | null
  result?: any
  error?: { code: number; message: string; data?: unknown }
}

async function rpc(method: string, params?: Record<string, unknown>, opts?: {
  token?: string | null
  headers?: Record<string, string>
  body?: unknown
}): Promise<{ status: number; body: RpcResponse | null; raw: string }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(opts?.headers ?? {})
  }
  if (opts?.token !== null) headers.authorization = `Bearer ${opts?.token ?? TOKEN}`
  const body = opts?.body ?? { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }
  const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) })
  const raw = await res.text()
  let parsed: RpcResponse | null = null
  try { parsed = JSON.parse(raw) as RpcResponse } catch { /* 202 等空响应 */ }
  return { status: res.status, body: parsed, raw }
}

async function callTool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { body } = await rpc('tools/call', { name, arguments: args })
  expect(body?.error).toBeUndefined()
  return body!.result!
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-mcp-test-'))
  state.root = root
  orch = new OrchestratorClass(root, () => undefined)
  await orch.init()
  const backend = createMcpBackend({
    orchestra: () => orch,
    getMcpStatus: () => {
      const { token: _token, ...status } = {
        running: true, endpoint, token: TOKEN, tools: 30
      }
      return status
    }
  })
  server = new McpHttpServer({
    host: '127.0.0.1', port: 0, token: TOKEN, requireAuth: true, backend, legacySse: true
  })
  const addr = await server.start()
  endpoint = `http://127.0.0.1:${addr.port}/mcp`
})

afterEach(async () => {
  await server.stop()
  await orch.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('WorldWeaver 开放 HTTP MCP（协议与安全）', () => {
  it('initialize 握手与 2026-07-28 server/discover 均可用', async () => {
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0' }
    })
    expect(init.status).toBe(200)
    expect(init.body?.result?.protocolVersion).toBe('2025-06-18')
    expect(init.body?.result?.capabilities?.tools).toBeTruthy()

    const discover = await rpc('server/discover', {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }
    })
    expect(discover.body?.result?.supportedVersions).toContain('2026-07-28')
    expect(discover.body?.result?._meta?.['io.modelcontextprotocol/serverInfo']?.name).toBe('worldweaver-mcp')
  })

  it('通知返回 202、批处理被拒绝、非法协议头返回 400', async () => {
    const notif = await rpc('', undefined, { body: { jsonrpc: '2.0', method: 'notifications/initialized' } })
    expect(notif.status).toBe(202)

    const batch = await rpc('', undefined, { body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }] })
    expect(batch.body?.error?.code).toBe(-32600)

    const badVersion = await rpc('ping', undefined, { headers: { 'MCP-Protocol-Version': '1999-01-01' } })
    expect(badVersion.status).toBe(400)

    const get = await fetch(endpoint, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(get.status).toBe(405)
  })

  it('Bearer 令牌与 Origin 校验生效', async () => {
    expect((await rpc('ping', undefined, { token: 'wrong-token' })).status).toBe(401)
    expect((await rpc('ping', undefined, { token: null })).status).toBe(401)
    const evilOrigin = await rpc('ping', undefined, { headers: { origin: 'https://evil.example' } })
    expect(evilOrigin.status).toBe(403)
    const localOrigin = await rpc('ping', undefined, { headers: { origin: 'http://localhost:5173' } })
    expect(localOrigin.status).toBe(200)
  })

  it('工具与资源目录完整，且 mcp_status 不泄露令牌', async () => {
    const list = await rpc('tools/list')
    const tools = list.body!.result!.tools as Array<{ name: string; inputSchema: Record<string, unknown> }>
    expect(tools.length).toBeGreaterThanOrEqual(30)
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true)
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining([
      'world_create', 'world_get', 'world_events', 'world_advance', 'world_rewind', 'world_divine', 'world_delete'
    ]))
    const status = await callTool('mcp_status')
    expect(status.content[0].text).not.toContain(TOKEN)
  })

  it('设置持久化：令牌生成、加密落盘与读取', async () => {
    const saved = await saveMcpSettings({ enabled: true, port: 3999, regenerateToken: true }, join(root, 'mcp-settings.json'))
    expect(saved.token.length).toBeGreaterThan(20)
    const loaded = await loadMcpSettings(join(root, 'mcp-settings.json'))
    expect(loaded.settings.token).toBe(saved.token)
    expect(loaded.settings.port).toBe(3999)
    await expect(saveMcpSettings({ host: '1.2.3.4' }, join(root, 'mcp-settings.json'))).rejects.toThrow()
    await expect(saveMcpSettings({ host: '0.0.0.0', requireAuth: false }, join(root, 'mcp-settings.json'))).rejects.toThrow()
    expect(generateMcpToken()).not.toBe(saved.token)
  })
})

describe('WorldWeaver 开放 HTTP MCP（工具闭环）', () => {
  it('通过 MCP 完成建世界 → 推进 → 神谕 → 查询 → 回退 → 删除', async () => {
    const created = await callTool('world_create', {
      name: 'MCP 测试世界',
      useDefaultSetting: true,
      characters: sampleCharacterTexts(),
      config: {
        startYear: 100,
        seed: 'mcp-seed',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
    const worldId = JSON.parse(created.content[0].text).project.id as string
    expect(worldId).toMatch(/^w_/)

    const advanced = await callTool('world_advance', { worldId, years: 3 })
    expect(JSON.parse(advanced.content[0].text)).toBe(102)

    const status = await callTool('world_status', { worldId })
    expect(JSON.parse(status.content[0].text).currentYear).toBe(102)

    const events = await callTool('world_events', { worldId, limit: 10 })
    const evData = JSON.parse(events.content[0].text)
    expect(evData.total).toBeGreaterThan(0)
    expect(evData.events.length).toBeLessThanOrEqual(10)

    const divine = await callTool('world_divine', { worldId, text: '天降陨石毁灭青云宗和后山禁地' })
    expect(JSON.parse(divine.content[0].text).applied).toBe(true)
    const world = await callTool('world_get', { worldId, eventLimit: 5 })
    expect(JSON.parse(world.content[0].text).state.factions.find((f: any) => f.id === 'f_1').status).toBe('destroyed')

    const chronicle = await callTool('world_chronicle', { worldId, fromYear: 100, toYear: 102 })
    expect(chronicle.content[0].text).toContain('编年史')

    const snap = await callTool('world_snapshot', { worldId, year: 101 })
    expect(JSON.parse(snap.content[0].text).year).toBe(101)

    const badRewind = await callTool('world_rewind', { worldId, targetYear: 101 })
    expect(badRewind.isError).toBe(true)
    const rewound = await callTool('world_rewind', { worldId, targetYear: 101, confirm: true })
    expect(JSON.parse(rewound.content[0].text).frontier).toBe(101)

    const badDelete = await callTool('world_delete', { worldId })
    expect(badDelete.isError).toBe(true)
    await callTool('world_delete', { worldId, confirm: true })
    expect(JSON.parse((await callTool('world_list')).content[0].text)).toHaveLength(0)
  })

  it('资源读写与旧版 HTTP+SSE 传输可用', async () => {
    const world = await orch.createWorld({
      name: '资源世界',
      setting: defaultSetting(),
      characters: sampleCharacterTexts().map((raw) => ({ raw })),
      config: { startYear: 100, seed: 'res-seed' }
    })
    const list = await rpc('resources/list')
    const uris = (list.body!.result!.resources as Array<{ uri: string }>).map((r) => r.uri)
    expect(uris).toContain('worldweaver://worlds')
    expect(uris).toContain(`worldweaver://worlds/${world.project.id}/chronicle`)

    const read = await rpc('resources/read', { uri: `worldweaver://worlds/${world.project.id}/state` })
    expect(JSON.parse(read.body!.result!.contents[0].text).characters).toHaveLength(3)

    // 旧版 2024-11-05 SSE transport
    const base = endpoint.replace(/\/mcp$/, '')
    const sseRes = await fetch(`${base}/sse`, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body!.getReader()
    const first = await reader.read()
    const firstText = new TextDecoder().decode(first.value)
    const sessionId = /\/messages\?sessionId=([a-f0-9]+)/.exec(firstText)?.[1]
    expect(sessionId).toBeTruthy()
    const msgRes = await fetch(`${base}/messages?sessionId=${sessionId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' })
    })
    expect(msgRes.status).toBe(202)
    const second = await reader.read()
    expect(new TextDecoder().decode(second.value)).toContain('"id":7')
    await reader.cancel()
  })
})

const realProfile = readEnvRealModelProfile()
const describeRealMcp = realProfile ? describe : describe.skip

describeRealMcp('WorldWeaver HTTP MCP 真实模型验收', () => {
  it('经 MCP 调用真实模型解析角色并下达神谕', async (ctx) => {
    const profile = realProfile!
    const probe = await probeRealModel(profile)
    if (!probe.ready) ctx.skip(probe.reason)
    process.env.WORLDWEAVER_TEST_LLM_BASE_URL = profile.baseUrl
    process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = profile.modelId
    if (profile.apiKey) process.env.WORLDWEAVER_TEST_LLM_API_KEY = profile.apiKey
    await refreshGateway()

    const parsed = await callTool('parse_characters', {
      texts: ['苏婉，女，二十二岁，青云宗外门弟子，性情清冷，目标是寻回失落剑谱。']
    })
    const data = JSON.parse(parsed.content[0].text)
    expect(data[0].usedModel).toBe(true)
    expect(data[0].fields.name).toContain('苏婉')

    const created = await callTool('world_create', {
      name: '真实模型验收世界',
      setting: defaultSetting(),
      characters: ['苏婉，女，二十二岁，青云宗外门弟子，性情清冷，目标是寻回失落剑谱。'],
      config: { startYear: 100, seed: 'real-model-mcp', autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false } }
    })
    const worldId = JSON.parse(created.content[0].text).project.id as string
    const divine = await callTool('world_divine', {
      worldId,
      text: '从此此界禁止任何人在青云山斗法'
    })
    expect(divine.isError).not.toBe(true)
    const res = JSON.parse(divine.content[0].text)
    expect(typeof res.message).toBe('string')
  }, 180_000)
})
