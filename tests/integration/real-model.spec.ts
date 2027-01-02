/**
 * 真实模型集成测试：经产品真实链路（model-gateway / dsh / AI SDK / 模拟编排 / 实时对话）验证。
 *
 * 模型来源（与 ink-mind 同口径）：scripts/test/real-model-lane.mjs 从 tests/real-model.env
 * 读取并注入 WORLDWEAVER_TEST_LLM_*，固定本机免费模型 http://127.0.0.1:3425/v1
 * 与 commandcode/stealth/crux-alpha:free。未注入或通道不可用时整组跳过；常规 npm test 不发网络请求。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electronState = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: {
    getPath: () => electronState.root,
    isPackaged: false
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.from(''),
    decryptString: () => ''
  }
}))

const { probeRealModel, readEnvRealModelProfile, isEnvironmentModelFailureText } = await import('../helpers/real-model')
const { SimulationOrchestrator } = await import('../../src/main/simulation/orchestrator')
const { getGateway, refreshGateway, createModelPort, parseCharacterWithModel } = await import('../../src/main/agent/model-gateway')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { ActorDecisionsSchema, NarratorResultSchema } = await import('../../src/shared/schema')

const profile = readEnvRealModelProfile()
const describeReal = profile ? describe : describe.skip

let root = ''
let orch: InstanceType<typeof SimulationOrchestrator>

beforeAll(async () => {
  if (!profile) return
  const probe = await probeRealModel(profile)
  if (!probe.ready) console.warn(`[real-model] 跳过准备：${probe.reason}`)
}, 120_000)

beforeEach(async (ctx) => {
  if (!profile) { ctx.skip('未注入真实模型环境变量'); return }
  const probe = await probeRealModel(profile)
  if (!probe.ready) ctx.skip(probe.reason)
  root = await mkdtemp(join(tmpdir(), 'ww-real-'))
  electronState.root = root
  orch = new SimulationOrchestrator(root, () => undefined)
  await orch.init()
}, 120_000)

afterEach(async () => {
  await orch?.dispose()
  if (root) await rm(root, { recursive: true, force: true })
}, 120_000)

async function createSample() {
  return orch.createWorld({
    name: '真实模型验收世界',
    setting: defaultSetting(),
    characters: sampleCharacterTexts().map((raw) => ({ raw })),
    config: {
      startYear: 100,
      seed: 'real-model-seed',
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    }
  })
}

describeReal('真实模型：产品链路验收', () => {
  it('模型网关连接测试成功并返回目标模型', { timeout: 300_000, retry: 0 }, async () => {
    const gw = await refreshGateway()
    const res = await gw.testConnection()
    expect(res.ok).toBe(true)
    expect(res.models).toContain(profile!.modelId)
  })

  it('一段话角色定义由真实模型抽取结构化字段且不编造', { timeout: 300_000, retry: 0 }, async () => {
    const raw = '张三，男，三十岁，眉目清朗，青云宗大弟子，性格沉稳、重情义，目标是精进修为、守护宗门。'
    const { fields, usedModel } = await parseCharacterWithModel(raw, await refreshGateway())
    expect(usedModel).toBe(true)
    expect(fields.name).toBe('张三')
    expect(fields.gender).toBe('男')
    expect(fields.age).toBe(30)
    expect(fields.appearance).toContain('眉目清朗')
    expect(fields.identity).toContain('青云宗')
    expect(fields.personality.join('')).toContain('沉稳')
    expect(fields.definitionRaw).toBe(raw)
  })

  it('角色行动提案与编年史叙事均通过 zod 严格校验', { timeout: 420_000, retry: 1 }, async () => {
    const port = createModelPort(await refreshGateway())
    const bundle = await createSample()
    const state = bundle.state
    const actors = state.characters.slice(0, 3).map((ch) => ({
      characterId: ch.id,
      name: ch.name,
      identity: ch.profile.identity ?? '',
      personality: ch.personality,
      goals: ch.goals.map((g) => g.text),
      realm: '炼气',
      locationRegionId: ch.locationRegionId,
      affiliationId: ch.affiliationId,
      inventory: ch.inventoryItemIds,
      relations: [],
      knownEvents: []
    }))
    const decisions = await port.decideActions?.({
      year: 100,
      narrativeStyle: '古典仙侠，克制而有画面感',
      rules: state.rules,
      regions: state.regions.map((r) => ({ id: r.id, name: r.name, status: r.status, danger: r.danger, adjacency: r.adjacency })),
      actors
    })
    expect(decisions).not.toBeNull()
    const parsed = ActorDecisionsSchema.parse(decisions)
    expect(parsed.proposals.length).toBeGreaterThan(0)
    expect(parsed.proposals.every((p) => actors.some((a) => a.characterId === p.characterId))).toBe(true)
    for (const p of parsed.proposals) {
      if (p.action === 'move' && p.targetRegionId) {
        const actor = actors.find((a) => a.characterId === p.characterId)!
        const region = state.regions.find((r) => r.id === actor.locationRegionId)
        expect(region?.adjacency).toContain(p.targetRegionId)
      }
    }

    const narration = await port.narrate?.({
      year: 100,
      eventType: 'encounter',
      title: '张三与李四在青云山相遇',
      summary: '同门相聚，相谈甚欢。',
      state,
      participants: state.characters.slice(0, 2)
    })
    expect(narration).not.toBeNull()
    const valid = NarratorResultSchema.parse(narration)
    expect(valid.narrative.length).toBeGreaterThan(30)
  })

  it('模糊神谕经模型归一后权威生效，且回退可撤销', { timeout: 420_000, retry: 0 }, async () => {
    const b = await createSample()
    await orch.fastForward(b.project.id, 101)
    // 规则解析器无法直接命中：“彻底抹掉”不在毁灭词表，交由模型归一
    const res = await orch.enqueueDivine(b.project.id, '一场横贯天穹的灾劫彻底抹掉了青云宗')
    expect(res.applied, res.message).toBe(true)
    const after = await orch.loadWorld(b.project.id)
    expect(after.state.factions.find((f) => f.id === 'f_1')?.status).toBe('destroyed')
    const cmd = after.commands.find((c) => c.rawText.includes('彻底抹掉'))
    expect(cmd?.intent?.interpretation).toContain('彻底抹掉')
    expect(after.project.stats.totalTokens).toBeGreaterThan(0)

    await orch.rewind(b.project.id, 100)
    const undone = await orch.loadWorld(b.project.id)
    expect(undone.state.factions.find((f) => f.id === 'f_1')?.status).toBe('active')
    expect(undone.commands.some((c) => c.rawText.includes('彻底抹掉'))).toBe(false)
  })

  it('年度推演真正调用模型并产生非规则模板的叙事与 token 统计', { timeout: 420_000, retry: 0 }, async () => {
    const b = await createSample()
    await orch.fastForward(b.project.id, 101)
    const after = await orch.loadWorld(b.project.id)
    expect(after.project.stats.totalCalls).toBeGreaterThan(0)
    expect(after.project.stats.totalTokens).toBeGreaterThan(0)
    expect(after.events.length).toBeGreaterThan(0)
    const withNarrative = after.events.filter((e) => e.narrative && e.narrative.length > 60)
    expect(withNarrative.length).toBeGreaterThan(0)
  })

  it('实时模式对白与章节初稿由真实模型生成', { timeout: 420_000, retry: 0 }, async () => {
    const b = await createSample()
    const frame = await orch.startLive(b.project.id, 43_200) // 1 月/秒
    expect(frame.running).toBe(true)
    // 真实模型在长提示词/排队时可能耗时数十秒；实时 tick 等待模型返回后才推进世界时钟，故轮询而非固定等待
    let live = orch.getLiveView(b.project.id)!
    const deadline = Date.now() + 180_000
    while (live.stats.totalDialogues === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      live = orch.getLiveView(b.project.id)!
    }
    expect(live.stats.totalDialogues).toBeGreaterThan(0)
    expect(live.activities.some((a) => a.kind === 'dialogue')).toBe(true)
    await orch.stopLive(b.project.id)

    const chapter = await orch.generateChapter(b.project.id, { fromYear: 100, toYear: 101 })
    expect(chapter.usedModel).toBe(true)
    expect(chapter.text.length).toBeGreaterThan(80)
    expect(isEnvironmentModelFailureText(chapter.text)).toBe(false)
  })
})
