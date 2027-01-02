import { describe, it, expect } from 'vitest'
import { Rng } from '../../src/shared/rng'
import { createProject } from '../../src/shared/engine/world'
import { simulateYear } from '../../src/shared/engine/simulate'
import { initLiveState, advanceLive } from '../../src/shared/engine/live'
import { buildCharacterContext, CharacterAgentUnavailableError, type CharacterAgentPort } from '../../src/shared/engine/character-agent'
import type { Character, WorldSetting } from '../../src/shared/schema'

const S = 100

function fixture() {
  const setting: WorldSetting = {
    premise: '青云宗与血刀门相争',
    calendar: { startYear: S, eraName: '玄黄' },
    tone: '古典仙侠',
    rules: ['天道有常'],
    regions: [
      { id: 'r_1', name: '青云山', description: '', resources: [], danger: 2, adjacency: ['r_2'], status: 'normal' },
      { id: 'r_2', name: '后山禁地', description: '', resources: [], danger: 5, adjacency: ['r_1'], status: 'normal' }
    ],
    factions: [],
    powerSystems: [],
    items: []
  }
  const base = (id: string, name: string, region: string): Character => ({
    id, name, definitionRaw: `${name}，青云宗弟子，性格沉稳，目标是精进修为。`,
    profile: { age: 30 }, personality: ['沉稳'], mindset: '静心修行', goals: [{ text: '精进修为', priority: 1 }],
    abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
    state: { alive: true, tags: [] }, memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'normal' }, lineage: { parentIds: [], childIds: [], generation: 1 }, locationRegionId: region
  })
  return createProject({
    id: 'w_agents', name: '角色 Agent 测试', setting,
    characters: [base('c_1', '张三', 'r_1'), base('c_2', '李四', 'r_1')],
    config: { seed: 'agent-seed', startYear: S }, startYear: S, nowIso: '2026-01-01T00:00:00.000Z'
  })
}

describe('角色 AI-only Agent 模式', () => {
  it('角色上下文只投射该角色自身记忆与可见档案，不注入未知事件', () => {
    const project = fixture()
    const events = [{ id: 'evt_1', title: '公开大典' }, { id: 'evt_2', title: '隐秘密谈' }]
    const state = {
      ...project.state!,
      characters: project.state!.characters.map((c, i) => i === 0
        ? { ...c, memory: { ...c.memory, knownEventIds: ['evt_1'], privateNotes: ['心中所念'] } }
        : c)
    }
    const ctx = buildCharacterContext(state, events, 'c_1', S, '古典仙侠')
    expect(ctx.self.name).toBe('张三')
    expect(ctx.self.knownEvents).toEqual(['公开大典'])
    expect(ctx.self.privateNotes).toEqual(['心中所念'])
    expect(ctx.recentEvents).toEqual(['公开大典'])
    expect(ctx.others.map(o => o.id)).toEqual(['c_2'])
    expect(ctx.narrativeStyle).toBe('古典仙侠')
  })

  it('年度模拟中角色行为完全来自其 Agent 提案，无随机移动与随机相遇', async () => {
    const project = fixture()
    const state = project.state!
    const rng = new Rng('strict-year')
    const contexts = state.characters.map(c => buildCharacterContext(state, [], c.id, S, '古典仙侠'))
    const result = await simulateYear({
      worldId: project.id, year: S, state, events: [], config: project.config, rng,
      requireCharacterAgents: true,
      buildCharacterContexts: () => contexts,
      model: {
        decideActions: async () => ({
          proposals: [{ characterId: 'c_1', action: 'move', targetRegionId: 'r_2', text: '独赴后山禁地' }],
          tokens: 12
        })
      }
    })
    expect(result.tokensUsed).toBe(12)
    expect(result.state.characters.find(c => c.id === 'c_1')?.locationRegionId).toBe('r_2')
    // c_2 没有 Agent 提案，保持原地且无随机移动/突破/相遇事件
    expect(result.state.characters.find(c => c.id === 'c_2')?.locationRegionId).toBe('r_1')
    expect(result.events.filter(e => e.type === 'encounter' || e.type === 'conflict' || e.type === 'forge')).toHaveLength(0)
    expect(result.modelFailures).toBeGreaterThanOrEqual(1)
  })

  it('Agent 全部失败时显式计入失败，绝不降级为规则行为', async () => {
    const project = fixture()
    const state = project.state!
    const result = await simulateYear({
      worldId: project.id, year: S, state, events: [], config: project.config, rng: new Rng('strict-fail'),
      requireCharacterAgents: true,
      buildCharacterContexts: (s, evs, ids, y) => ids.map(id => buildCharacterContext(s, evs, id, y)),
      model: { decideActions: async () => null }
    })
    expect(result.modelFailures).toBeGreaterThanOrEqual(2)
    expect(result.events.filter(e => e.type !== 'death')).toHaveLength(0)
    expect(result.state.characters.every(c => c.locationRegionId === 'r_1')).toBe(true)
  })

  it('实时层对白与移动均来自各角色 Agent，失败时 fail-closed 抛错', async () => {
    const project = fixture()
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng: new Rng('strict-live')
    })
    const agent: CharacterAgentPort = {
      decideAnnual: async () => null,
      decideLive: async (ctx) => ({
        intent: ctx.self.characterId === 'c_1'
          ? { kind: 'gather', label: '主动寻访李四', targetCharacterId: 'c_2' }
          : { kind: 'cultivate', label: '静坐参悟功法' },
        tokens: 5
      }),
      speak: async (ctx) => ({
        speech: {
          text: `${ctx.self.name}专属台词：${ctx.turnIndex === 0 ? '请讲' : '我愿同行'}`,
          affinityDelta: 2,
          continueConversation: false
        },
        tokens: 8
      })
    }
    const res = await advanceLive({
      live: init.live, state: init.state, worldId: project.id, deltaMinutes: 120,
      rng: new Rng('strict-live-advance'), characterAgent: agent, requireAgents: true
    })
    expect(res.tokensUsed).toBeGreaterThan(0)
    const speechLines = res.activities.filter(a => a.kind === 'dialogue')
    expect(speechLines.length).toBeGreaterThanOrEqual(2)
    expect(speechLines[0].text).toContain('专属台词')
    const dialogueEvent = res.events.find(e => e.type === 'dialogue')
    expect(dialogueEvent?.narrative).toContain('专属台词')
    expect(dialogueEvent?.narrative).not.toContain('素昧平生，幸会')

    const fresh = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 6, rng: new Rng('strict-live-fail')
    })
    const failing: CharacterAgentPort = { ...agent, decideLive: async () => null, speak: async () => null }
    await expect(advanceLive({
      live: fresh.live, state: fresh.state, worldId: project.id, deltaMinutes: 60,
      rng: new Rng('strict-live-fail-advance'), characterAgent: failing, requireAgents: true
    })).rejects.toBeInstanceOf(CharacterAgentUnavailableError)
  })

  it('物理接近即由双方 Agent 生成对白，无需主动 gather 或掷骰子决定相识', async () => {
    const project = fixture()
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng: new Rng('strict-proximity')
    })
    const agent: CharacterAgentPort = {
      decideAnnual: async () => null,
      decideLive: async () => ({ intent: { kind: 'cultivate', label: '静坐参悟' }, tokens: 3 }),
      speak: async (ctx) => ({
        speech: { text: `${ctx.self.name}：${ctx.turnIndex === 0 ? '近前叙话' : '确是巧合'}`, affinityDelta: 1, continueConversation: false },
        tokens: 6
      })
    }
    const res = await advanceLive({
      live: init.live, state: init.state, worldId: project.id, deltaMinutes: 60,
      rng: new Rng('strict-proximity-advance'), characterAgent: agent, requireAgents: true
    })
    const dialogue = res.events.find((e) => e.type === 'dialogue')
    expect(dialogue).toBeDefined()
    expect(dialogue!.narrative).toContain('张三：近前叙话')
    expect(dialogue!.narrative).toContain('李四：确是巧合')
    expect(dialogue!.narrative).not.toContain('素昧平生，幸会')
    // 已在交谈半径内时直接由双方 Agent 开场，不额外请求决策
    expect(res.calls).toBe(2)

    const noAgent = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 10, rng: new Rng('strict-proximity-no-agent')
    })
    await expect(advanceLive({
      live: noAgent.live, state: noAgent.state, worldId: project.id, deltaMinutes: 60,
      rng: new Rng('strict-proximity-no-agent-advance'), requireAgents: true
    })).rejects.toBeInstanceOf(CharacterAgentUnavailableError)
  })
})
