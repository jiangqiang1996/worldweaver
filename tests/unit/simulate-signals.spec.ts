import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting, sampleCharacterTexts } from '../../src/shared/engine/defaults'
import { deriveYearRng } from '../../src/shared/rng'
import { simulateYear, type ModelPort } from '../../src/shared/engine/simulate'
import { buildCharacterContext } from '../../src/shared/engine/character-agent'
import { parseCharacterText } from '../../src/shared/engine/character-parse'
import { WorldStateSchema, type SimulationConfig, type WorldState } from '../../src/shared/schema'

const START = 100
const WORLD_ID = 'w_signals'

function fixture(): { state: WorldState; config: SimulationConfig } {
  const project = createProject({
    id: WORLD_ID, name: '信号测试世界', setting: defaultSetting(),
    characters: sampleCharacterTexts().map((raw) => parseCharacterText(raw)),
    config: { startYear: START, seed: 'signals' }, startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return { state: WorldStateSchema.parse(project.state), config: project.config }
}

function input(state: WorldState, config: SimulationConfig, year = START + 1, model?: ModelPort) {
  return {
    worldId: WORLD_ID, year, state, events: [], config,
    rng: deriveYearRng(config.seed, year, config.rerollCount, config.rerollSalt),
    model
  }
}

describe('年度模拟自动暂停信号与确定性', () => {
  it('相同输入重复推演得到完全一致的 stateHash、事件序列与事件游标', async () => {
    const { state, config } = fixture()
    const a = await simulateYear(input(state, config))
    const b = await simulateYear(input(state, config))
    expect(a.stateHash).toBe(b.stateHash)
    expect(a.eventCursor).toBe(b.eventCursor)
    expect(a.events.map((e) => e.id)).toEqual(b.events.map((e) => e.id))
    expect(a.rejectedChanges).toEqual([])
  })

  it('单次模型降级不触发 modelFailure 暂停；年内两次以上失败产生 modelFailure 信号', async () => {
    const { state, config } = fixture()
    const failOnce: ModelPort = {
      decideActions: async () => null,
      narrate: async () => ({ narrative: '润色文本' })
    }
    const one = await simulateYear(input(state, config, START + 1, failOnce))
    expect(one.modelFailures).toBe(1)
    expect(one.autoPauseReasons).not.toContain('modelFailure')

    const failTwice: ModelPort = {
      decideActions: async () => { throw new Error('模型超时') },
      narrate: async () => null
    }
    const two = await simulateYear(input(state, config, START + 1, failTwice))
    expect(two.modelFailures).toBeGreaterThanOrEqual(2)
    expect(two.autoPauseReasons).toContain('modelFailure')
    expect(two.events.length).toBeGreaterThan(0) // 降级后仍由规则引擎完成年度事务
  })

  it('独立神谕代理不可用时离线规则兜底，任意内容仍权威生效并留痕', async () => {
    const { state, config } = fixture()
    const res = await simulateYear({
      ...input(state, config, START + 1, { divineAnalyze: async () => null }),
      divine: [{ commandId: 'cmd_any', rawText: '嗯嗯啊啊也许大概可能', createdAt: '2026-01-01T00:00:00.000Z' }]
    })
    expect(res.modelFailures).toBe(1)
    expect(res.failedDivine).toEqual([])
    expect(res.appliedCommandIds).toEqual(['cmd_any'])
    expect(res.events.some((e) => e.source === 'divine' && e.narrative.includes('嗯嗯啊啊也许大概可能'))).toBe(true)
    expect(res.autoPauseReasons).not.toContain('modelFailure')
  })

  it('神谕生效产生 divine 自动暂停信号，重大事件与角色陨落按配置分别触发', async () => {
    const { state, config } = fixture()
    const withDivine = await simulateYear({
      ...input(state, config, START + 1),
      divine: [{ commandId: 'cmd_x', rawText: '从此此界禁止斗法', createdAt: '2026-01-01T00:00:00.000Z' }]
    })
    expect(withDivine.appliedCommandIds).toEqual(['cmd_x'])
    expect(withDivine.autoPauseReasons).toContain('divine')

    const allOff: SimulationConfig = {
      ...config,
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    }
    const off = await simulateYear({
      ...input(state, allOff, START + 1),
      divine: [{ commandId: 'cmd_y', rawText: '从此此界禁止斗法', createdAt: '2026-01-01T00:00:00.000Z' }]
    })
    expect(off.appliedCommandIds).toEqual(['cmd_y'])
    expect(off.autoPauseReasons.filter((r) => r !== 'divine' && r !== 'modelFailure')).toEqual([])
  })

  it('实时跨年结算模式跳过年度行动与碰撞，仅结算年龄/演化/神谕', async () => {
    const { state, config } = fixture()
    const regular = await simulateYear(input(state, config))
    const crossYear = await simulateYear({ ...input(state, config), skipActionAndCollision: true })
    expect(crossYear.events.filter((e) => e.type === 'encounter' || e.type === 'conflict')).toEqual([])
    expect(crossYear.state.rules).toEqual(regular.state.rules)
  })

  it('AI-only 平静年份没有重大事件时仍由叙事代理润色当年最重要的事件', async () => {
    const { state, config } = fixture()
    const ids = state.characters.filter((c) => c.state.alive && c.agent.enabled).map((c) => c.id)
    const narrated: string[] = []
    const model: ModelPort = {
      decideActions: async () => ({
        proposals: ids.map((characterId) => ({ characterId, action: 'rest', text: '静心调息' })),
        tokens: 10
      }),
      narrate: async (req) => {
        narrated.push(req.title)
        return { title: '静岁记', summary: '诸人各安其位', narrative: '这一年山风缓慢，诸人各守本心，静待来日机缘。', tokens: 20 }
      }
    }
    const res = await simulateYear({
      ...input(state, config, START + 1, model),
      requireCharacterAgents: true,
      buildCharacterContexts: (s, evs, list, year) => list.map((id) => buildCharacterContext(s, evs, id, year, config.narrativeStyle))
    })
    expect(res.events.every((e) => e.importance < 3)).toBe(true)
    expect(narrated.length).toBeGreaterThan(0)
    expect(res.events.some((e) => e.narrative === '这一年山风缓慢，诸人各守本心，静待来日机缘。')).toBe(true)
    expect(res.tokensUsed).toBeGreaterThanOrEqual(30)
  })
})
