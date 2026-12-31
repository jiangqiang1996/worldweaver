import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting, sampleCharacterTexts } from '../../src/shared/engine/defaults'
import { deriveYearRng } from '../../src/shared/rng'
import { parseCharacterText } from '../../src/shared/engine/character-parse'
import { normalizeCharacters } from '../../src/shared/engine/normalize'
import { simulateYear, type ActionContext, type ModelPort } from '../../src/shared/engine/simulate'
import { SimulationConfigSchema, WorldEventSchema, WorldStateSchema, type SimulationConfig, type WorldEvent, type WorldState } from '../../src/shared/schema'

const START = 100
const WORLD_ID = 'w_signals_deep'

function fixture(overrides: Record<string, unknown> = {}): { state: WorldState; config: SimulationConfig } {
  const setting = defaultSetting()
  const project = createProject({
    id: WORLD_ID, name: '深层信号测试', setting,
    characters: normalizeCharacters(
      sampleCharacterTexts().map((raw) => parseCharacterText(raw)), setting, START
    ),
    config: { startYear: START, seed: 'signals-deep', ...overrides },
    startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return { state: WorldStateSchema.parse(project.state), config: project.config }
}

function input(state: WorldState, config: SimulationConfig, year = START + 1, model?: ModelPort, events: WorldEvent[] = []) {
  return {
    worldId: WORLD_ID, year, state, events, config,
    rng: deriveYearRng(config.seed, year, config.rerollCount, config.rerollSalt),
    model
  }
}

describe('配置 × 神谕 × 模型提案的上下文与认知边界数据流', () => {
  it('同年神谕追加的世界公理即时进入决策上下文，角色只看到自己可知的公开事件标题', async () => {
    const { state, config } = fixture({ narrativeStyle: '克制冷峻的暗黑史观' })
    const target = state.characters[0]
    const other = state.characters[1]
    state.characters[2].agent.importance = 'minor'
    const pub = WorldEventSchema.parse({
      id: 'evt_public', worldId: WORLD_ID, year: START, sequence: 1, type: 'worldchange',
      title: '天穹裂开一道缝隙', visibility: 'public', participantIds: [target.id]
    })
    const priv = WorldEventSchema.parse({
      id: 'evt_private', worldId: WORLD_ID, year: START, sequence: 2, type: 'dialogue',
      title: '密室私语', visibility: 'private', participantIds: [other.id]
    })
    target.memory.knownEventIds = [pub.id, priv.id]

    let captured: ActionContext | undefined
    const model: ModelPort = {
      decideActions: async (ctx) => { captured = ctx; return { proposals: [], tokens: 17 } }
    }
    const result = await simulateYear({
      ...input(state, { ...config, narrativeStyle: '克制冷峻的暗黑史观' }, START + 1, model, [pub, priv]),
      divine: [{ commandId: 'cmd_rule', rawText: '从此此界禁止斗法', createdAt: '2026-01-01T00:00:00.000Z' }]
    })
    expect(result.appliedCommandIds).toEqual(['cmd_rule'])
    expect(captured).toBeDefined()
    expect(captured!.narrativeStyle).toBe('克制冷峻的暗黑史观')
    expect(captured!.rules.some((r) => r.includes('【神谕】从此此界禁止斗法'))).toBe(true)
    expect(captured!.regions.map((r) => r.id)).toEqual(state.regions.map((r) => r.id))
    // 决策上下文只包含最多 5 位非 minor 角色，且公开事件才可能进入 knownEvents
    expect(captured!.actors.length).toBeLessThanOrEqual(5)
    expect(captured!.actors.some((a) => a.characterId === state.characters[2].id)).toBe(false)
    const actorA = captured!.actors.find((a) => a.characterId === target.id)
    expect(actorA?.knownEvents).toContain('天穹裂开一道缝隙')
    expect(actorA?.knownEvents).not.toContain('密室私语')
    expect(captured!.actors[0].inventory).toEqual(
      state.characters.find((c) => c.id === captured!.actors[0].characterId)!.inventoryItemIds
    )
    expect(result.tokensUsed).toBe(17)
    expect(result.calls).toBe(1)
  })

  it('模型移动/社交提案经引擎合法性与邻接校验后才落地，非法瞬移与已死目标被拒', async () => {
    const { state, config } = fixture()
    const ch = state.characters[0]
    const cur = state.regions.find((r) => r.id === ch.locationRegionId)!
    const adjacent = state.regions.find((r) => cur.adjacency.includes(r.id) && r.status !== 'ruined')
    state.regions.push({ id: 'r_far', name: '域外孤岛', description: '', adjacency: [], danger: 1, status: 'normal', resources: [] })
    const far = state.regions.find((r) => r.id === 'r_far')
    expect(adjacent).toBeDefined()
    expect(far).toBeDefined()

    const { state: withRuined } = (() => {
      const s = structuredClone(state)
      s.regions = s.regions.map((r) => r.id === adjacent!.id ? { ...r, status: 'ruined' } : r)
      return { state: s }
    })()

    const model: ModelPort = {
      decideActions: async () => ({
        proposals: [
          { characterId: ch.id, action: 'move', targetRegionId: far!.id, text: '' },
          { characterId: ch.id, action: 'move', targetRegionId: adjacent!.id, text: '' }
        ]
      })
    }
    const res = await simulateYear(input(withRuined, config, START + 1, model))
    const moved = res.state.characters.find((c) => c.id === ch.id)?.locationRegionId
    // 非法瞬移与进入废墟均被拒；只允许规则引擎的相邻正常移动
    expect(moved).not.toBe(far!.id)
    expect(moved).not.toBe(adjacent!.id)
    expect(res.rejectedChanges).toEqual([])

    // 合法相邻移动生效
    const valid = await simulateYear(input(state, config, START + 1, {
      decideActions: async () => ({ proposals: [
        { characterId: ch.id, action: 'move', targetRegionId: adjacent!.id, text: '' }
      ] })
    }))
    expect(valid.state.characters.find((c) => c.id === ch.id)?.locationRegionId).toBe(adjacent!.id)

    // 社交意图指向已死角色不产生碰撞偏好
    const dead = state.characters[1]
    dead.state.alive = false
    const deadIntent = await simulateYear(input(state, config, START + 1, {
      decideActions: async () => ({ proposals: [
        { characterId: ch.id, action: 'attack', targetCharacterId: dead.id, text: '寻仇' }
      ] })
    }))
    expect(deadIntent.events.some((e) => e.participantIds.includes(dead.id))).toBe(false)
    expect(deadIntent.state.characters.find((c) => c.id === dead.id)?.state.alive).toBe(false)
  })

  it('forge 提案放大炼器概率，evolutionIntensity 改变同随机流下的宝物产出', async () => {
    const { state, config } = fixture()
    const totals = { conservative: 0, balanced: 0, radical: 0, numeric: 0, withForge: 0, withoutForge: 0 }
    for (let i = 0; i < 48; i++) {
      const seed = `intensity-${i}`
      const base = { ...config, seed }
      const countFor = async (intensity: SimulationConfig['evolutionIntensity'], model?: ModelPort) => {
        const r = await simulateYear(input(state, { ...base, evolutionIntensity: intensity }, START + 1, model))
        return r.events.filter((e) => e.type === 'forge').length
      }
      totals.conservative += await countFor('conservative')
      totals.balanced += await countFor('balanced')
      totals.radical += await countFor('radical')
      totals.numeric += await countFor(0.9)
      const forgeModel: ModelPort = { decideActions: async () => ({ proposals: [{ characterId: state.characters[0].id, action: 'forge', text: '' }] }) }
      totals.withForge += await countFor('balanced', forgeModel)
      totals.withoutForge += await countFor('balanced')
    }
    expect(totals.radical).toBeGreaterThan(totals.conservative)
    expect(totals.numeric).toBeGreaterThan(totals.conservative)
    expect(totals.withForge).toBeGreaterThan(totals.withoutForge)
    expect(totals.balanced).toBeGreaterThan(0)
  })

  it('模型叙事只润色重要事件文本，不改变状态哈希、因果 effects 与 token 账本', async () => {
    const { state, config } = fixture()
    // 选定一个确定性产生重大事件的年份，保证叙事润色路径被真实触发
    let plain = await simulateYear(input(state, config))
    let year = START + 1
    for (let y = START + 2; y <= START + 30; y++) {
      const candidate = await simulateYear(input(state, config, y))
      if (candidate.events.some((e) => e.importance >= 3 && e.source !== 'divine')) {
        plain = candidate
        year = y
        break
      }
    }
    const narrated = await simulateYear(input(state, config, year, {
      narrate: async (req) => ({
        title: `润色：${req.title}`,
        summary: '润色摘要',
        narrative: '润色正文，不改变任何事实。',
        tokens: 99
      })
    }))
    expect(narrated.stateHash).toBe(plain.stateHash)
    expect(narrated.calls).toBeLessThanOrEqual(2)
    expect(narrated.calls).toBeGreaterThan(0)
    expect(narrated.tokensUsed).toBe(narrated.calls * 99)
    const major = plain.events.filter((e) => e.importance >= 3 && e.source !== 'divine')
      .sort((a, b) => b.importance - a.importance).slice(0, 2)
    expect(major.length).toBeGreaterThan(0)
    for (const ev of major) {
      const polished = narrated.events.find((e) => e.id === ev.id)
      expect(polished?.title).toBe(`润色：${ev.title}`)
      expect(polished?.narrative).toBe('润色正文，不改变任何事实。')
      expect(polished?.effects).toEqual(ev.effects)
      expect(polished?.causeEventIds).toEqual(ev.causeEventIds)
      expect(polished?.visibility).toBe(ev.visibility)
    }
    // 神谕事件不被模型改写
    const divineRun = await simulateYear({
      ...input(state, config, START + 1, { narrate: async () => ({ narrative: '模型改写', tokens: 50 }) }),
      divine: [{ commandId: 'cmd_n', rawText: '从此此界禁止斗法', createdAt: '2026-01-01T00:00:00.000Z' }]
    })
    expect(divineRun.events.find((e) => e.source === 'divine')?.narrative).not.toBe('模型改写')
  })

  it('引擎只产出暂停信号，autoPause 开关与预算上限由编排层结合统计账本最终裁决', async () => {
    const { state, config } = fixture()
    const cfg = SimulationConfigSchema.parse({
      ...config,
      autoPause: { majorEvent: true, characterDeath: true, divine: true, budget: true, modelFailure: false },
      budgets: { perYearTokens: 0, totalTokens: 10, hardStop: true }
    })
    const res = await simulateYear({
      ...input(state, cfg, START + 1, {
        decideActions: async () => { throw new Error('down') },
        divineAnalyze: async () => null
      }),
      divine: [
        { commandId: 'cmd_d', rawText: '从此此界禁止斗法', createdAt: '2026-01-01T00:00:00.000Z' },
        { commandId: 'cmd_bad', rawText: '嗯嗯啊啊也许大概可能', createdAt: '2026-01-01T00:00:00.000Z' }
      ]
    })
    expect(res.modelFailures).toBeGreaterThanOrEqual(2)
    expect(res.autoPauseReasons).toContain('modelFailure')
    expect(res.autoPauseReasons).toContain('divine')
    // 规则引擎输出全部信号；由编排层按 autoPause 开关与 budgetPause 决定是否真正暂停
    expect(cfg.autoPause.modelFailure).toBe(false)
    expect(cfg.budgets.perYearTokens).toBe(0)
  })
})
