import { describe, it, expect } from 'vitest'
import { Rng, deriveYearRng } from '../../src/shared/rng'
import { createIdGenerator } from '../../src/shared/ids'
import { createProject } from '../../src/shared/engine/world'
import { simulateYear } from '../../src/shared/engine/simulate'
import { effectiveLifespan, isAcquainted, isKin, planBirth } from '../../src/shared/engine/lineage'
import { createModelPort, resolveAgentTemperature } from '../../src/main/agent/model-gateway'
import {
  WorldStateSchema, type Character, type SimulationConfig, type WorldState, type WorldEvent
} from '../../src/shared/schema'
import type { z } from 'zod'

const START = 100
const WORLD_ID = 'w_lineage'

function char(id: string, overrides: Partial<Character> = {}): Character {
  return {
    id,
    name: id,
    definitionRaw: '',
    profile: {},
    personality: [],
    goals: [],
    abilities: { realmIndex: 0, skills: [] },
    inventoryItemIds: [],
    relations: {},
    state: { alive: true, tags: [] },
    memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'normal' },
    lineage: { parentIds: [], childIds: [], generation: 1 },
    ...overrides
  } as Character
}

function makeState(chars: Character[]): WorldState {
  return WorldStateSchema.parse({
    regions: [
      { id: 'r_1', name: '青云山', danger: 1, adjacency: [] },
      { id: 'r_2', name: '东海之滨', danger: 1, adjacency: ['r_1'] }
    ],
    factions: [],
    powerSystems: [
      {
        id: 'ps_1', name: '凡俗', realms: [
          { name: '壮年', rank: 0, lifespanYears: 120 },
          { name: '长老', rank: 1, lifespanYears: 200 }
        ]
      }
    ],
    items: [],
    characters: chars,
    rules: []
  })
}

function config(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    startYear: START, seed: 'lineage-seed', rerollCount: 0, rerollSalt: '',
    evolutionIntensity: 'balanced', budgets: { perYearTokens: 200000, totalTokens: 5000000, hardStop: true },
    narrativeStyle: '克制',
    autoPause: { majorEvent: true, characterDeath: true, divine: true, budget: true, modelFailure: true },
    rerollBehavior: 'stay', liveSpeed: 60,
    ...overrides
  }
}

function advance(state: WorldState, year: number, seed = 'lineage-seed', events: WorldEvent[] = []) {
  return simulateYear({
    worldId: WORLD_ID, year, state, events, config: config(),
    rng: deriveYearRng(seed, year, 0, '')
  })
}

describe('血脉与相识关系', () => {
  it('陌生人默认不相识，相识只认显式 met 标记，血脉天然可考', () => {
    const a = char('c_a', { lineage: { parentIds: [], childIds: ['c_c'], generation: 1 } })
    const b = char('c_b', { lineage: { parentIds: [], childIds: [], generation: 1 } })
    const c = char('c_c', { lineage: { parentIds: ['c_a'], childIds: [], generation: 2 } })
    const d = char('c_d', { relations: { c_b: { affinity: 0, trust: 0, met: false } } })
    const explicit = char('c_e', { relations: { c_b: { affinity: 12, trust: 4, met: true } } })

    expect(isAcquainted(a, b)).toBe(false)
    expect(isAcquainted(c, a)).toBe(true) // 亲子
    expect(isKin(c, a)).toBe(true)
    expect(isAcquainted(d, b)).toBe(false)
    expect(isAcquainted(explicit, b)).toBe(true)
  })

  it('寿元取角色显式设定优先，其次取世界观当前境界寿元', () => {
    const state = makeState([
      char('c_1', { abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] } }),
      char('c_2', { state: { alive: true, lifespanYears: 42, tags: [] } }),
      char('c_3', { abilities: { powerSystemId: 'ps_1', realmIndex: 1, skills: [] } })
    ])
    expect(effectiveLifespan(state.characters[0], state)).toBe(120)
    expect(effectiveLifespan(state.characters[1], state)).toBe(42)
    expect(effectiveLifespan(state.characters[2], state)).toBe(200)
  })

  it('planBirth 需要相识且有情分的适龄角色；不满足条件时绝不诞生后代', () => {
    const parentA = char('c_1', {
      name: '云清', profile: { gender: '男', age: 28, birthYear: START - 28 },
      locationRegionId: 'r_1', abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
      relations: { c_2: { affinity: 45, trust: 30, met: true } }
    })
    const parentB = char('c_2', {
      name: '沈微', profile: { gender: '女', age: 26, birthYear: START - 26 },
      locationRegionId: 'r_1', abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] }
    })
    const state = makeState([parentA, parentB])
    const idGen = createIdGenerator(2)
    const found = Array.from({ length: 60 }, (_, i) =>
      planBirth({ state, year: START, rng: new Rng(`birth-${i}`), idGen, evolutionIntensity: 'balanced' })
    ).find(Boolean)
    expect(found).toBeTruthy()
    expect(found!.child.lineage.parentIds).toEqual(['c_1', 'c_2'])
    expect(found!.child.lineage.generation).toBe(2)
    expect(found!.child.profile.birthYear).toBe(START)
    expect(found!.effects.some((e) => e.path === 'characters' && e.op === 'add')).toBe(true)
    expect(found!.effects.some((e) => e.path === 'characters.c_1.lineage.childIds')).toBe(true)

    // 互不认识的两人绝不会凭空产生后代
    const strangers = makeState([
      { ...parentA, relations: {} },
      { ...parentB, relations: {} }
    ])
    for (let i = 0; i < 20; i++) {
      expect(planBirth({ state: strangers, year: START, rng: new Rng(`no-${i}`), idGen, evolutionIntensity: 'radical' })).toBeNull()
    }
  })

  it('陌生人可能因擦肩而过终生不相识；初次相识只建立浅层关系，后续逐年加深', async () => {
    const a = char('c_1', {
      name: '甲', profile: { gender: '男', age: 25, birthYear: START - 25 },
      locationRegionId: 'r_1', agent: { enabled: true, importance: 'minor', temperature: 0.2 }
    })
    const b = char('c_2', {
      name: '乙', profile: { gender: '女', age: 24, birthYear: START - 24 },
      locationRegionId: 'r_1', agent: { enabled: true, importance: 'minor', temperature: 0.8 }
    })
    let state = makeState([a, b])
    let events: WorldEvent[] = []
    // 低相遇概率下，多年中仍有年份只擦肩而过，不会每年必然结交
    let noEncounterYears = 0
    for (let y = START; y < START + 24; y++) {
      const res = await advance(state, y, 'stranger-seed', events)
      state = res.state
      events = [...events, ...res.events]
      if (!res.events.some((e) => e.type === 'encounter' || e.type === 'conflict')) noEncounterYears++
    }
    expect(noEncounterYears).toBeGreaterThan(0)
    const firstMeet = events.find((e) => e.type === 'encounter' && e.effects.some((ef) => ef.path.endsWith('.met')))
    expect(firstMeet).toBeTruthy()
    const firstAff = firstMeet!.effects.find((ef) => ef.path === 'characters.c_1.relations.c_2.affinity')!.value as number
    expect(firstAff).toBeGreaterThanOrEqual(1)
    expect(firstAff).toBeLessThanOrEqual(4)
    expect(state.characters.find((c) => c.id === 'c_1')!.relations.c_2?.met).toBe(true)
  })

  it('相识有情的角色可诞下后代；后代进入角色表并携带可考血脉谱系', async () => {
    const a = char('c_1', {
      name: '云清', profile: { gender: '男', age: 28, birthYear: START - 28 },
      locationRegionId: 'r_1', abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
      relations: { c_2: { affinity: 60, trust: 40, met: true } },
      agent: { enabled: true, importance: 'major' },
      state: { alive: true, lifespanYears: 500, tags: [] }
    })
    const b = char('c_2', {
      name: '沈微', profile: { gender: '女', age: 26, birthYear: START - 26 },
      locationRegionId: 'r_1', abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
      agent: { enabled: true, importance: 'normal' },
      state: { alive: true, lifespanYears: 500, tags: [] }
    })
    let state = makeState([a, b])
    let events: WorldEvent[] = []
    let birth: WorldEvent | undefined
    for (let y = START; y < START + 40 && !birth; y++) {
      const res = await advance(state, y, 'birth-lineage-seed', events)
      state = res.state
      events = [...events, ...res.events]
      birth = res.events.find((e) => e.type === 'birth')
    }
    expect(birth).toBeTruthy()
    const childId = birth!.participantIds.find((id) => !['c_1', 'c_2'].includes(id))!
    const child = state.characters.find((c) => c.id === childId)
    expect(child).toBeTruthy()
    expect(child!.lineage.parentIds).toEqual(['c_1', 'c_2'])
    expect(child!.lineage.generation).toBe(2)
    expect(child!.profile.age).toBeGreaterThanOrEqual(0)
    expect(state.characters.find((c) => c.id === 'c_1')!.lineage.childIds).toContain(childId)
    expect(state.characters.some((c) => c.state.alive)).toBe(true)
  })

  it('生老病死由世界观寿元驱动，死亡事件记录死因与死亡年份', async () => {
    const mortal = char('c_m', {
      name: '凡人', profile: { gender: '男', age: 118, birthYear: START - 118 },
      locationRegionId: 'r_1', abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] }
    })
    const state = makeState([mortal])
    let cur = state
    let events: WorldEvent[] = []
    for (let y = START; y <= START + 3; y++) {
      const res = await advance(cur, y, 'mortality-seed', events)
      cur = res.state
      events = [...events, ...res.events]
    }
    const dead = cur.characters.find((c) => c.id === 'c_m')!
    expect(dead.state.alive).toBe(false)
    expect(dead.state.deathYear).toBeGreaterThanOrEqual(START)
    expect(dead.state.deathCause).toBeTruthy()
    expect(events.some((e) => e.type === 'death' && e.participantIds.includes('c_m'))).toBe(true)
  })
})

describe('温度参数解析', () => {
  it('按显式角色温度优先，全缺省时继承全局模型温度', () => {
    expect(resolveAgentTemperature([0.2, 0.8], 0.9)).toBe(0.5)
    expect(resolveAgentTemperature([undefined, 0.4], 0.9)).toBe(0.4)
    expect(resolveAgentTemperature([undefined, undefined], 0.9)).toBe(0.9)
    expect(resolveAgentTemperature([-1, 5], 0.9)).toBe(0.9)
  })

  it('角色决策与叙事润色把角色温度传入模型网关', async () => {
    const seen: number[] = []
    const port = createModelPort({
      defaultTemperature: 0.9,
      complete: async () => ({ text: '{}', tokens: 1 }),
      generateJSON: async <T>(opts: { temperature?: number; schema: z.ZodType<T> }) => {
        seen.push(opts.temperature ?? -1)
        return { data: opts.schema.parse({}), tokens: 1 }
      },
      testConnection: async () => ({ ok: true, message: '', models: [] }),
      dispose: async () => undefined
    })
    const baseCtx = {
      year: START, narrativeStyle: '', rules: [], regions: [],
      actors: [{ characterId: 'c_1', name: '甲', identity: '', personality: [], goals: [], realm: '', inventory: [], relations: [], knownEvents: [], temperature: 0.3 }]
    }
    await port.decideActions?.(baseCtx)
    await port.decideActions?.({ ...baseCtx, actors: [{ ...baseCtx.actors[0], temperature: undefined }] })
    await port.narrate?.({
      year: START, eventType: 'action', title: '', summary: '', state: makeState([]),
      participants: [char('c_2', { agent: { enabled: true, importance: 'normal', temperature: 1.4 } })]
    })
    expect(seen).toEqual([0.3, 0.9, 1.4])
  })

  it('项目工厂保留角色 Agent 温度', () => {
    const project = createProject({
      id: WORLD_ID, name: '温度世界', setting: {
        premise: '', calendar: { startYear: START }, tone: '', rules: [],
        regions: [{ id: 'r_1', name: '山门', description: '', resources: [], danger: 1, adjacency: [], status: 'normal' }],
        factions: [], powerSystems: [], items: []
      },
      characters: [char('c_1', { agent: { enabled: true, importance: 'major', temperature: 0.35 } })],
      startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
    })
    expect(project.state?.characters[0].agent.temperature).toBe(0.35)
  })
})
