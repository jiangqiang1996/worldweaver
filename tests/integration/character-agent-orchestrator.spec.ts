// 角色独立 Agent 全链路集成测试（本地 OpenAI 兼容 stub 模拟模型输出，不发真实网络请求）。
// 验证生产编排链路：getAgentModelSettings → 每角色独立代理 → simulateYear AI-only / advanceLive AI-only，
// 且关闭规则兜底后角色行动与对白全部来自各自 Agent。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electronState = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => electronState.root, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.from(''), decryptString: () => '' }
}))

const { SimulationOrchestrator } = await import('../../src/main/simulation/orchestrator')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')

let root = ''
let orch: InstanceType<typeof SimulationOrchestrator>
let server: Server
let baseURL = ''
let savedEnv: Record<string, string | undefined>

async function startAgentStub() {
  const calls: Array<{ system: string; prompt: string }> = []
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { messages?: Array<{ role: string; content: string }> }
      const system = parsed.messages?.find(m => m.role === 'system')?.content ?? ''
      const prompt = parsed.messages?.filter(m => m.role === 'user').map(m => m.content).join('\n') ?? ''
      calls.push({ system, prompt })
      const name = /你是世界观模拟器中「(.+?)」的独立 AI Agent/.exec(system)?.[1] ?? '未知角色'
      let out: Record<string, unknown> = {}
      if (prompt.includes('独立决定这一年要采取的一项行动')) {
        out = name === '张三'
          ? { action: 'move', targetRegionId: 'r_2', text: '独赴后山探寻机缘' }
          : { action: 'cultivate', text: '闭关打磨剑意' }
      } else if (prompt.includes('决定此刻的一项行动')) {
        const nearby = Array.from(prompt.matchAll(/"id":"(c_\d+)","name":"([^"]+)"/g))
          .map(m => ({ id: m[1], name: m[2] }))
        const other = nearby.find(x => x.name !== name)?.id
        out = name === '张三' && other
          ? { kind: 'gather', label: '主动寻访同门', targetCharacterId: other }
          : { kind: 'cultivate', label: '静坐参悟功法' }
      } else if (prompt.includes('第一人称说出一句')) {
        out = { text: `${name}专属台词：此番相遇，正合我意`, affinityDelta: 2, continueConversation: false }
      } else {
        // 角色档案解析：返回空对象，让规则解析器回退，不依赖模型字段
        out = {}
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }],
        usage: { total_tokens: 17 }
      }))
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const address = srv.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { srv, baseURL: `http://127.0.0.1:${port}/v1`, calls }
}

beforeEach(async () => {
  savedEnv = {
    WORLDWEAVER_TEST_LLM_BASE_URL: process.env.WORLDWEAVER_TEST_LLM_BASE_URL,
    WORLDWEAVER_TEST_LLM_MODEL_ID: process.env.WORLDWEAVER_TEST_LLM_MODEL_ID,
    WORLDWEAVER_TEST_LLM_API_KEY: process.env.WORLDWEAVER_TEST_LLM_API_KEY,
    WORLDWEAVER_REQUIRE_CHARACTER_AGENTS: process.env.WORLDWEAVER_REQUIRE_CHARACTER_AGENTS
  }
  const stub = await startAgentStub()
  server = stub.srv
  baseURL = stub.baseURL
  process.env.WORLDWEAVER_TEST_LLM_BASE_URL = baseURL
  process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = 'agent-stub'
  delete process.env.WORLDWEAVER_TEST_LLM_API_KEY
  process.env.WORLDWEAVER_REQUIRE_CHARACTER_AGENTS = '1'
  root = await mkdtemp(join(tmpdir(), 'ww-agent-orch-'))
  electronState.root = root
  orch = new SimulationOrchestrator(root, () => undefined)
  await orch.init()
})

afterEach(async () => {
  await orch?.dispose()
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  if (root) await rm(root, { recursive: true, force: true })
})

describe('角色独立 Agent 全链路编排（AI-only）', () => {
  it('年度行动与实时对白均来自各角色 Agent，不降级为规则模板', { timeout: 60_000 }, async () => {
    const world = await orch.createWorld({
      name: 'Agent 验收世界',
      setting: defaultSetting(),
      characters: sampleCharacterTexts().map(raw => ({ raw })),
      config: {
        startYear: 100,
        seed: 'agent-orch-seed',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
    await orch.advance(world.project.id, 1)
    const afterYear = await orch.loadWorld(world.project.id)
    expect(afterYear.project.stats.totalCalls).toBeGreaterThan(0)
    expect(afterYear.project.stats.totalTokens).toBeGreaterThan(0)
    const zhang = afterYear.state.characters.find(c => c.name === '张三')
    expect(zhang?.locationRegionId).toBe('r_2')
    // AI-only 模式没有规则生成的随机相遇/炼器事件
    expect(afterYear.events.filter(e => e.type === 'encounter' || e.type === 'conflict' || e.type === 'forge')).toHaveLength(0)

    const frame = await orch.startLive(world.project.id, 43_200)
    expect(frame.running).toBe(true)
    let live = orch.getLiveView(world.project.id)!
    const deadline = Date.now() + 20_000
    while (live.stats.totalDialogues === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      live = orch.getLiveView(world.project.id)!
    }
    expect(live.stats.totalDialogues, '实时对白应由角色 Agent 产生').toBeGreaterThan(0)
    expect(live.activities.some(a => a.kind === 'dialogue' && a.text.includes('专属台词'))).toBe(true)
    await orch.stopLive(world.project.id)
    // 实时角色 Agent 的决策与对白调用必须计入统计账本并落盘，不能只记年度推演
    const afterLive = await orch.loadWorld(world.project.id)
    expect(afterLive.project.stats.totalCalls).toBeGreaterThan(afterYear.project.stats.totalCalls)
    expect(afterLive.project.stats.totalTokens).toBeGreaterThan(afterYear.project.stats.totalTokens)
    expect(afterLive.events.some(e => e.type === 'dialogue' && e.narrative.includes('专属台词'))).toBe(true)
  })
})
