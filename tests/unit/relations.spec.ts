import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { createIdGenerator } from '../../src/shared/ids'
import { Rng } from '../../src/shared/rng'
import { executeDivine } from '../../src/shared/engine/divine'
import { simulateYear } from '../../src/shared/engine/simulate'
import { buildEvolutionDigest, buildRelationGraph, relationStage } from '../../src/shared/engine/relations'
import { RelationValueSchema, WorldStateSchema, type Character, type WorldEvent, type WorldState } from '../../src/shared/schema'

const START = 100
const WORLD_ID = 'w_relations'

function char(id: string, name: string, gender: string, region: string): Character {
  return {
    id, name, definitionRaw: name,
    profile: { gender, age: 28, birthYear: START - 28 },
    personality: [], mindset: '', goals: [],
    abilities: { realmIndex: 0, skills: [] },
    affiliationId: 'f_1', locationRegionId: region, inventoryItemIds: [],
    relations: {},
    state: { alive: true, lifespanYears: 500, tags: [] },
    memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'minor' },
    lineage: { parentIds: [], childIds: [], generation: 1 }
  }
}

function fixture(intensity: 'conservative' | 'balanced' | 'radical' = 'balanced'): WorldState {
  const project = createProject({
    id: WORLD_ID, name: '关系网单测世界', setting: defaultSetting(),
    characters: [char('c_1', '张三', '男', 'r_1'), char('c_2', '李四', '女', 'r_1'), char('c_3', '王五', '男', 'r_3')],
    config: { startYear: START, seed: 'rel-unit', evolutionIntensity: intensity },
    startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return WorldStateSchema.parse(project.state)
}

function execDivine(state: WorldState, text: string, seq: number) {
  return executeDivine(state, text, `cmd_${seq}`, {
    worldId: WORLD_ID, year: START, sequence: seq,
    eventId: `evt_div_${seq}`, idGen: createIdGenerator(4000 + seq)
  })
}

describe('关系网与自我演化派生', () => {
  it('关系阶段由显式 met 标记与好感派生，met 缺省一律视为未相识', () => {
    expect(relationStage(undefined)).toBe('stranger')
    expect(relationStage({ affinity: 0, trust: 0, met: false })).toBe('stranger')
    expect(relationStage({ affinity: 10, trust: 5, met: true })).toBe('acquainted')
    expect(relationStage({ affinity: 30, trust: 10, met: true })).toBe('familiar')
    expect(relationStage({ affinity: 70, trust: 40, met: true })).toBe('bonded')
    expect(relationStage({ affinity: -25, trust: -10, met: true })).toBe('rival')
    expect(relationStage({ affinity: -60, trust: -30, met: true })).toBe('hostile')
    expect(relationStage({ affinity: 12, trust: 4, met: false })).toBe('stranger')
    expect(RelationValueSchema.parse({ affinity: 12, trust: 4 }).met).toBe(false)
  })

  it('初始陌生人统计为 0 相识 / 3 路人，神谕牵线与加深情谊可推导挚交', () => {

    let state = fixture()
    expect(buildRelationGraph(state, []).stats).toMatchObject({
      actors: 3, acquaintancePairs: 0, strangerPairs: 3, isolatedCharacters: 3, firstMeetings: 0
    })

    const meet = execDivine(state, '让张三与李四在近期自然相遇，初次相识', 1)
    expect(meet.ok).toBe(true)
    expect(meet.event?.title).toContain('初次相识')
    state = meet.state
    expect(buildRelationGraph(state, [meet.event!]).stats.acquaintancePairs).toBe(1)
    expect(buildRelationGraph(state, [meet.event!]).stats.isolatedCharacters).toBe(1)

    const bond = execDivine(state, '让张三与李四多往来，情谊加深', 2)
    state = bond.state
    const link = buildRelationGraph(state, [meet.event!, bond.event!]).links.find(
      l => l.aId === 'c_1' && l.bId === 'c_2'
    )
    expect(link?.stage).toBe('bonded')
    expect(link?.affinity).toBeGreaterThanOrEqual(29)

    const digest = buildEvolutionDigest(state, [meet.event!, bond.event!], START, START)
    expect(digest.counts.divine).toBe(2)
    expect(digest.shifts.length).toBeGreaterThanOrEqual(1)
    expect(digest.byYear).toEqual([{ year: START, events: 2, firstMeetings: 1, milestones: 2 }])
  })

  it('神谕「保持路人」清空相识并将关系锁定为路人', () => {
    let state = fixture()
    state = execDivine(state, '让张三与李四初次相识', 1).state
    state = execDivine(state, '让张三与李四从此互不往来，保持路人', 2).state
    expect(state.characters.find(c => c.id === 'c_1')?.relations.c_2).toMatchObject({ met: false, label: '路人' })
    const graph = buildRelationGraph(state, [])
    expect(graph.stats.acquaintancePairs).toBe(0)
    expect(graph.links.some(l => l.label === '路人' && !l.met)).toBe(true)
  })

  it('演化强度调节自发的初次相识密度，激进不低于保守', async () => {
    const run = async (intensity: 'conservative' | 'radical') => {
      let state = fixture(intensity)
      let events: WorldEvent[] = []
      const config = createProject({
        id: WORLD_ID, name: 'x', setting: defaultSetting(), characters: [],
        config: { startYear: START, seed: 'social-density-seed', evolutionIntensity: intensity },
        startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
      }).config
      for (let y = START; y < START + 10; y++) {
        const res = await simulateYear({
          worldId: WORLD_ID, year: y, state, events, config,
          rng: new Rng(`social-density-seed-${y}`), idGen: createIdGenerator(1000 + y)
        })
        state = res.state
        events = [...events, ...res.events]
      }
      return buildEvolutionDigest(state, events, START, START + 9).counts.firstMeetings
    }
    const conservative = await run('conservative')
    const radical = await run('radical')
    expect(conservative).toBeGreaterThan(0)
    expect(radical).toBeGreaterThanOrEqual(conservative)
  })
})
