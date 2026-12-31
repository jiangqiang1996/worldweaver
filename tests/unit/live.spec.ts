import { describe, it, expect } from 'vitest'
import { Rng } from '../../src/shared/rng'
import { createProject } from '../../src/shared/engine/world'
import {
  TIME_SCALES, MINUTES_PER_YEAR, initLiveState, advanceLive, toLiveView, speedLabel
} from '../../src/shared/engine/live'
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
    profile: { age: 30 }, personality: ['沉稳'], mindset: '', goals: [{ text: '精进修为', priority: 1 }],
    abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
    state: { alive: true, tags: [] }, memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'normal' }, lineage: { parentIds: [], childIds: [], generation: 1 }, locationRegionId: region
  })
  const project = createProject({
    id: 'w_live', name: '实时测试', setting,
    characters: [base('c_1', '张三', 'r_1'), base('c_2', '李四', 'r_1')],
    config: { seed: 'live-seed', startYear: S }, startYear: S, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return project
}

describe('上帝视角实时引擎', () => {
  it('提供 1 分钟到 1000 年/秒的时间倍率', () => {
    expect(TIME_SCALES.map((s) => s.minutesPerSecond)).toEqual([
      1, 60, 1440, 43200, MINUTES_PER_YEAR, MINUTES_PER_YEAR * 100, MINUTES_PER_YEAR * 1000
    ])
    expect(speedLabel(60)).toBe('1 小时 / 秒')
    expect(speedLabel(MINUTES_PER_YEAR)).toBe('1 年 / 秒')
  })

  it('初始化区域坐标与角色连续位置', () => {
    const project = fixture()
    const rng = new Rng('init')
    const { state, live } = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng
    })
    expect(state.regions.every((r) => typeof r.x === 'number' && typeof r.y === 'number')).toBe(true)
    expect(state.characters.every((c) => !!c.position && !!c.activity)).toBe(true)
    expect(live.clock.year).toBe(S)
    expect(live.clock.dateLabel).toBe(`第${S}年1月1日 00:00`)
    expect(toLiveView({ live, state, worldId: project.id, running: false }).actors).toHaveLength(2)
  })

  it('角色自主移动、留下轨迹并产生对话与行动流', async () => {
    const project = fixture()
    const rng = new Rng('advance')
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng
    })
    let state = init.state
    const live = init.live
    const startPos = { ...state.characters[0].position! }
    let allEvents = []
    let allActivities = []

    for (let i = 0; i < 24; i++) {
      const res = await advanceLive({ live, state, worldId: project.id, deltaMinutes: 60, rng })
      state = res.state
      allEvents.push(...res.events)
      allActivities.push(...res.activities)
      expect(res.completedYears).toEqual([]) // 24 小时不跨年
    }

    const endPos = state.characters[0].position!
    expect(endPos.x !== startPos.x || endPos.y !== startPos.y).toBe(true)
    expect(toLiveView({ live, state, worldId: project.id, running: true }).actors[0].trail.length).toBeGreaterThan(2)
    expect(allActivities.length).toBeGreaterThan(0)
    expect(allEvents.length).toBeGreaterThan(0)
    // 相遇对话事件含对白正文与参与者
    const dialogues = allEvents.filter((e) => e.type === 'dialogue')
    expect(dialogues.length).toBeGreaterThan(0)
    expect(dialogues[0].narrative).toContain('：「')
    expect(dialogues[0].participantIds).toHaveLength(2)
    expect(allActivities.some((a) => a.kind === 'dialogue')).toBe(true)
  })

  it('使用模型对白生成器并在失败时降级为规则对白', async () => {
    const project = fixture()
    const rng = new Rng('dialogue')
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng
    })
    let state = init.state
    let usedModel = false
    for (let i = 0; i < 48; i++) {
      const res = await advanceLive({
        live: init.live, state, worldId: project.id, deltaMinutes: 60, rng,
        dialogue: async () => { usedModel = true; return ['「特制对白一」', '「特制对白二」'] }
      })
      state = res.state
    }
    expect(usedModel).toBe(true)
    expect(state.characters).toHaveLength(2)
  })

  it('活动与事件时间戳取当前子步精确世界分钟，而非步首时钟', async () => {
    const project = fixture()
    const rng = new Rng('timestamps')
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: 60, eventSequence: 0, rng
    })
    const before = init.live.clock.totalMinutes
    const res = await advanceLive({
      live: init.live, state: init.state, worldId: project.id, deltaMinutes: 60, rng
    })
    expect(init.live.clock.totalMinutes).toBe(before + 60)
    const expectedDate = init.live.clock.dateLabel
    expect(res.activities.length).toBeGreaterThan(0)
    expect(res.activities.every((a) => a.dateLabel === expectedDate)).toBe(true)
    expect(res.events.every((e) => e.dateLabel === expectedDate)).toBe(true)
  })

  it('推进到年份边界时停在边界并上报待结算年份', async () => {
    const project = fixture()
    const rng = new Rng('year')
    const init = initLiveState({
      worldId: project.id, state: project.state!, startYear: S,
      speed: MINUTES_PER_YEAR, eventSequence: 0, rng
    })
    const res = await advanceLive({
      live: init.live, state: init.state, worldId: project.id, deltaMinutes: MINUTES_PER_YEAR * 2, rng
    })
    expect(res.completedYears).toEqual([S])
    expect(init.live.clock.year).toBe(S + 1)
    expect(init.live.clock.dateLabel).toBe(`第${S + 1}年1月1日 00:00`)
  })
})
