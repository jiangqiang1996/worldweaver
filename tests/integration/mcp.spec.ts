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
const { MCP_TOOLS } = await import('../../src/main/mcp/tools')
const { saveMcpSettings, loadMcpSettings, generateMcpToken } = await import('../../src/main/mcp/settings')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { refreshGateway } = await import('../../src/main/agent/model-gateway')
const { readEnvRealModelProfile, probeRealModel } = await import('../helpers/real-model')

const TOKEN = 'ww-test-secret-token'
let root: string
let orch: SimulationOrchestrator
let server: InstanceType<typeof McpHttpServer>
let endpoint: string
const LLM_ENV_KEYS = ['WORLDWEAVER_TEST_LLM_BASE_URL', 'WORLDWEAVER_TEST_LLM_MODEL_ID', 'WORLDWEAVER_TEST_LLM_API_KEY']
let savedLlmEnv: Record<string, string | undefined> = {}

/** 离线闭环用例显式隔离真实模型环境，保证工具协议验证稳定快速；真实模型由专门用例覆盖。 */
function useOfflineModel(): void {
  savedLlmEnv = {}
  for (const key of LLM_ENV_KEYS) {
    savedLlmEnv[key] = process.env[key]
    delete process.env[key]
  }
}
async function restoreLlmEnv(): Promise<void> {
  for (const key of LLM_ENV_KEYS) {
    if (savedLlmEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedLlmEnv[key]
  }
  await refreshGateway()
}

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
  const backend = createMcpBackend(() => orch)
  server = new McpHttpServer({
    host: '127.0.0.1', port: 0, token: TOKEN, requireAuth: true, backend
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
  it('server/discover 仅协商 2026-07-28，旧版 initialize 握手已移除', async () => {
    const discover = await rpc('server/discover', {
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }
    })
    expect(discover.body?.result?.protocolVersion).toBe('2026-07-28')
    expect(discover.body?.result?.supportedVersions).toEqual(['2026-07-28'])
    expect(discover.body?.result?.capabilities?.tools).toBeTruthy()
    expect(discover.body?.result?._meta?.['io.modelcontextprotocol/serverInfo']?.name).toBe('worldweaver-mcp')

    const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
    expect(init.body?.error?.code).toBe(-32601)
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

  it('工具白名单仅暴露对外部 AI 有意义的世界能力，且资源不泄露本地配置', async () => {
    const list = await rpc('tools/list')
    const tools = list.body!.result!.tools as Array<{ name: string; inputSchema: Record<string, unknown> }>
    expect(tools.length).toBeGreaterThanOrEqual(25)
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true)
    const names = tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining([
      'world_create', 'world_get', 'world_events', 'world_advance', 'world_rewind', 'world_divine', 'world_delete',
      'world_characters', 'world_chronicle', 'world_chapter', 'parse_characters', 'live_start', 'live_view'
    ]))
    expect(names).not.toEqual(expect.arrayContaining([
      'settings_save', 'settings_get', 'model_test', 'mcp_status', 'workspace_info', 'world_step'
    ]))
    const cfgSchema = tools.find((t) => t.name === 'world_config_update')!.inputSchema as any
    expect(cfgSchema.properties?.config?.properties?.startYear).toBeUndefined()
    expect(cfgSchema.properties?.config?.properties?.rerollCount).toBeUndefined()
    const resources = await rpc('resources/list')
    const uris = (resources.body!.result!.resources as Array<{ uri: string }>).map((r) => r.uri)
    expect(uris).not.toContain('worldweaver://settings')
  })

  it('工具入参校验、未知工具与非法资源 URI 均返回明确错误', async () => {
    const badYear = await callTool('world_advance', { worldId: 'w_missing', years: 0 })
    expect(badYear.isError).toBe(true)
    expect(badYear.content[0].text).toContain('参数校验失败')

    const unknown = await rpc('tools/call', { name: 'worldweaver://exec', arguments: {} })
    expect(unknown.body?.error?.code).toBe(-32602)

    const badUri = await rpc('resources/read', { uri: 'worldweaver://settings' })
    expect(badUri.body?.error?.code).toBe(-32602)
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
  beforeEach(async () => {
    useOfflineModel()
    await refreshGateway()
  })
  afterEach(async () => { await restoreLlmEnv() })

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

    // 世界 ID 参与年度随机种子派生，推进 3 年不保证必然产出事件；改校验计数一致性与神谕事件确定性。
    const events = await callTool('world_events', { worldId, limit: 10 })
    const evData = JSON.parse(events.content[0].text)
    const overview = JSON.parse((await callTool('world_get', { worldId, eventLimit: 0 })).content[0].text)
    expect(evData.total).toBe(overview.totalEvents)
    expect(evData.events.length).toBeLessThanOrEqual(10)

    const divine = await callTool('world_divine', { worldId, text: '天降陨石毁灭青云宗和后山禁地' })
    expect(JSON.parse(divine.content[0].text).applied).toBe(true)
    const divineEvents = JSON.parse((await callTool('world_events', { worldId, source: 'divine' })).content[0].text)
    expect(divineEvents.total).toBe(1)
    expect(divineEvents.events[0].title).toContain('神谕')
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
  }, 180_000)

  it('world_characters 筛选与分页总数一致，危险工具需显式确认', async () => {
    const world = await orch.createWorld({
      name: '角色筛选世界',
      setting: defaultSetting(),
      characters: sampleCharacterTexts().map((raw) => ({ raw })),
      config: { startYear: 100, seed: 'char-filter' }
    })
    const all = JSON.parse((await callTool('world_characters', { worldId: world.project.id })).content[0].text)
    expect(all.total).toBe(3)
    expect(all.characters).toHaveLength(3)
    const one = JSON.parse((await callTool('world_characters', { worldId: world.project.id, name: '张三', limit: 1 })).content[0].text)
    expect(one.total).toBe(1)
    expect(one.characters[0].name).toBe('张三')
    const rewind = await callTool('world_rewind', { worldId: world.project.id, targetYear: 100 })
    expect(rewind.isError).toBe(true)
    const immutable = await callTool('world_config_update', {
      worldId: world.project.id, config: { startYear: 200 }
    })
    expect(immutable.isError).toBe(true)
    expect(immutable.content[0].text).toContain('startYear')
  }, 60_000)

  it('资源读写、资源模板与健康检查可用，旧版 SSE 传输已移除', async () => {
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

    const templates = await rpc('resources/templates/list')
    expect((templates.body!.result!.resourceTemplates as Array<{ uriTemplate: string }>).map((t) => t.uriTemplate))
      .toContain('worldweaver://worlds/{worldId}/overview')

    const base = endpoint.replace(/\/mcp$/, '')
    const health = await fetch(`${base}/health`, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(health.status).toBe(200)
    expect((await health.json()).protocolVersion).toBe('2026-07-28')

    const sseRes = await fetch(`${base}/sse`, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(sseRes.status).toBe(404)
  }, 180_000)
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
