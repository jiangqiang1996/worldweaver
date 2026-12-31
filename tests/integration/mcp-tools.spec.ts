import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator } from '../../src/main/simulation/orchestrator'

const envState = { root: '' }
vi.mock('electron', () => ({
  app: { getPath: () => envState.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { McpHttpServer } = await import('../../src/main/mcp/server')
const { createMcpBackend } = await import('../../src/main/mcp/adapter')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { refreshGateway } = await import('../../src/main/agent/model-gateway')

const TOKEN = 'ww-tools-test-token'
const LLM_ENV_KEYS = ['WORLDWEAVER_TEST_LLM_BASE_URL', 'WORLDWEAVER_TEST_LLM_MODEL_ID', 'WORLDWEAVER_TEST_LLM_API_KEY']
let savedEnv: Record<string, string | undefined> = {}

let root: string
let orch: SimulationOrchestrator
let server: InstanceType<typeof McpHttpServer>
let endpoint: string
let worldId: string

async function rpc(method: string, params?: Record<string, unknown>) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })
  })
  return { status: res.status, body: await res.json() as any }
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc('tools/call', { name, arguments: args })
  expect(body.error).toBeUndefined()
  return body.result as { content: Array<{ text: string }>; isError?: boolean }
}

function parse<T = any>(payload: { content: Array<{ text: string }> } | { body: any }): T {
  if ('content' in payload) return JSON.parse(payload.content[0].text) as T
  const result = payload.body.result
  return ('content' in result ? JSON.parse(result.content[0].text) : result) as T
}

beforeEach(async () => {
  savedEnv = {}
  for (const key of LLM_ENV_KEYS) { savedEnv[key] = process.env[key]; delete process.env[key] }
  await refreshGateway()
  root = await mkdtemp(join(tmpdir(), 'ww-mcp-tools-'))
  envState.root = root
  orch = new OrchestratorClass(root, () => undefined)
  await orch.init()
  const created = await orch.createWorld({
    name: '百科与世界统计测试', setting: defaultSetting(),
    characters: sampleCharacterTexts().map((raw) => ({ raw })),
    config: { startYear: 100, seed: 'mcp-tools', autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false } }
  })
  worldId = created.project.id
  server = new McpHttpServer({
    host: '127.0.0.1', port: 0, token: TOKEN, requireAuth: true, backend: createMcpBackend(() => orch)
  })
  const addr = await server.start()
  endpoint = `http://127.0.0.1:${addr.port}/mcp`
})

afterEach(async () => {
  await server.stop()
  await orch.dispose()
  for (const key of LLM_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  await refreshGateway()
  await rm(root, { recursive: true, force: true })
})

describe('MCP 世界百科、神谕记录与统计工具', () => {
  it('world_entities 按类别、名称、状态与分页返回一致的总数与条目', async () => {
    const regions = parse(await callTool('world_entities', { worldId, kind: 'regions' }))
    expect(regions.total).toBe(3)
    expect(regions.entities.map((r: any) => r.name)).toContain('青云山')

    const paged = parse(await callTool('world_entities', { worldId, kind: 'regions', limit: 1, offset: 1 }))
    expect(paged.total).toBe(3)
    expect(paged.entities).toHaveLength(1)
    expect(paged.entities[0].id).toBe(regions.entities[1].id)

    const byName = parse(await callTool('world_entities', { worldId, kind: 'factions', name: '青云' }))
    expect(byName.total).toBe(1)
    expect(byName.entities[0].id).toBe('f_1')

    const byStatus = parse(await callTool('world_entities', { worldId, kind: 'items', status: 'intact' }))
    expect(byStatus.total).toBe(3)
    expect(byStatus.entities.every((i: any) => i.status === 'intact')).toBe(true)

    await callTool('world_divine', { worldId, text: '天降陨石毁灭青云宗和后山禁地' })
    const ruined = parse(await callTool('world_entities', { worldId, kind: 'regions', status: 'ruined' }))
    expect(ruined.total).toBe(2)
  })

  it('world_divine_commands 返回原文、解释、生效状态并按年份与状态筛选', async () => {
    const free = await callTool('world_divine', { worldId, text: '嗯嗯啊啊也许大概可能' })
    expect(parse(free).applied).toBe(true)
    const ok = await callTool('world_divine', { worldId, text: '从此此界禁止斗法' })
    expect(parse(ok).applied).toBe(true)

    const all = parse(await callTool('world_divine_commands', { worldId }))
    expect(all.total).toBe(2)
    expect(all.commands[0].rawText).toBe('嗯嗯啊啊也许大概可能')
    expect(all.commands[0].intent.interpretation).toContain('嗯嗯啊啊也许大概可能')
    const applied = parse(await callTool('world_divine_commands', { worldId, status: 'applied', limit: 1 }))
    expect(applied.total).toBe(2)
    expect(applied.commands.length).toBe(1)
    expect(applied.commands[0].rawText).toBe('从此此界禁止斗法')
    expect(applied.commands[0].intent.interpretation).toContain('神谕立法')
    expect(applied.commands[0].eventIds.length).toBeGreaterThan(0)

    const failed = parse(await callTool('world_divine_commands', { worldId, status: 'failed' }))
    expect(failed.total).toBe(0)
    expect(parse(await callTool('world_divine_commands', { worldId, fromYear: 999 })).total).toBe(0)
  })

  it('world_stats 精确反映预算、自动暂停、实体与事件计数', async () => {
    await callTool('world_advance', { worldId, years: 2 })
    const stats = parse(await callTool('world_stats', { worldId }))
    expect(stats.frontier).toBe(101)
    expect(stats.startYear).toBe(100)
    expect(stats.budgets.perYearTokens).toBeGreaterThan(0)
    expect(stats.autoPause.modelFailure).toBe(false)
    const bundle = await orch.loadWorld(worldId)
    expect(stats.counts).toEqual({
      characters: bundle.state.characters.length,
      regions: bundle.state.regions.length,
      factions: bundle.state.factions.length,
      powerSystems: bundle.state.powerSystems.length,
      items: bundle.state.items.length,
      events: bundle.events.length,
      divineCommands: bundle.commands.length
    })
    expect(stats.stats.tokensByYear).toBeDefined()
    expect(stats.stats.callsByYear).toBeDefined()
    expect(stats.stats.eventsByYear).toBeDefined()
  })
})

describe('MCP 实时模拟、世界包与资源工具链', () => {
  it('实时模拟启动、调速、查看、暂停与停止闭环', async () => {
    const started = parse(await callTool('live_start', { worldId, speed: 60 }))
    expect(started.worldId).toBe(worldId)
    expect(started.running).toBe(true)
    expect(started.actors).toHaveLength(3)

    const sped = parse(await callTool('live_speed', { worldId, speed: 1440 }))
    expect(sped.running).toBe(true)
    const viewed = parse(await callTool('live_view', { worldId }))
    expect(viewed.clock).toBeDefined()

    expect((await callTool('live_pause', { worldId })).isError).not.toBe(true)
    expect((await callTool('live_stop', { worldId })).isError).not.toBe(true)
    expect(parse(await callTool('live_view', { worldId }))).toBeNull()
  })

  it('world_export + world_import 严格往返，world_rename/fast_forward/config_update 生效', async () => {
    const renamed = await callTool('world_rename', { worldId, name: '改名后的世界' })
    expect(renamed.isError).not.toBe(true)
    expect((await orch.loadWorld(worldId)).project.name).toBe('改名后的世界')

    const ff = parse(await callTool('world_fast_forward', { worldId, targetYear: 103 }))
    expect(ff).toBe(103)

    const updated = parse(await callTool('world_config_update', { worldId, config: { seed: 'new-seed', liveSpeed: 120 } }))
    expect(updated.seed).toBe('new-seed')
    expect(updated.liveSpeed).toBe(120)

    const bundle = parse(await callTool('world_export', { worldId }))
    expect(bundle.project.id).toBe(worldId)
    // 零兼容策略：导入前必须删除同 ID 世界，禁止覆盖
    const duplicate = await callTool('world_import', { bundle })
    expect(duplicate.isError).toBe(true)
    expect(duplicate.content[0].text).toContain('已存在')

    expect((await callTool('world_pause', { worldId }))).toBeDefined()
    expect((await callTool('world_cancel', { worldId }))).toBeDefined()
    expect(parse(await callTool('world_delete', { worldId, confirm: true }))).toBeNull()
    const importedId = (await callTool('world_import', { bundle })).content[0].text
    const imported = await orch.loadWorld(importedId)
    expect(imported.project.name).toBe('改名后的世界')
    expect(imported.project.frontier).toBe(103)
    expect(imported.events.length).toBe(bundle.events.length)
  })

  it('只读资源覆盖世界列表、概览、状态与编年史，且拒绝敏感 URI', async () => {
    const list = parse(await rpc('resources/list'))
    const uris = list.resources.map((r: any) => r.uri)
    expect(uris).toContain('worldweaver://worlds')
    expect(uris).toContain(`worldweaver://worlds/${worldId}/overview`)
    expect(uris).toContain(`worldweaver://worlds/${worldId}/state`)
    expect(uris).toContain(`worldweaver://worlds/${worldId}/chronicle`)

    const overview = parse(await rpc('resources/read', { uri: `worldweaver://worlds/${worldId}/overview` }))
    expect(JSON.parse(overview.contents[0].text).project.id).toBe(worldId)
    const chronicle = parse(await rpc('resources/read', { uri: `worldweaver://worlds/${worldId}/chronicle` }))
    expect(chronicle.contents[0].text).toContain('编年史')
    expect((await rpc('resources/read', { uri: 'worldweaver://settings' })).body.error.code).toBe(-32602)
  })

  it('world_status 返回真实前沿年份并拒绝未知世界，requireAuth 空令牌 fail-closed', async () => {
    await orch.advance(worldId, 2)
    const status = parse(await callTool('world_status', { worldId }))
    expect(status.runState).toBe('idle')
    expect(status.currentYear).toBe(101)
    expect(status.targetYear).toBe(101)

    const missing = await callTool('world_status', { worldId: 'w_missing' })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toContain('无法打开')

    const strict = new McpHttpServer({
      host: '127.0.0.1', port: 0, token: '', requireAuth: true, backend: createMcpBackend(() => orch)
    })
    const addr = await strict.start()
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      })
      expect(res.status).toBe(401)
    } finally {
      await strict.stop()
    }
  })
})
