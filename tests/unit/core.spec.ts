import { describe, it, expect } from 'vitest'
import { Rng, deriveYearRng, deriveYearSeed } from '../../src/shared/rng'
import { hashState } from '../../src/shared/hash'
import { computeIdWatermark, createIdGenerator } from '../../src/shared/ids'
import { createProject } from '../../src/shared/engine/world'
import {
  reduceChanges, setChange, incChange, addChange, removeChange
} from '../../src/shared/engine/reducer'
import { canKnowEvent, knownEventsFor } from '../../src/shared/engine/selectors'
import { executeDivine } from '../../src/shared/engine/divine'
import { simulateYear } from '../../src/shared/engine/simulate'
import {
  canRewind, truncateEventsToYear, nextReroll,
  assertHistoryPreserved, budgetPause
} from '../../src/shared/engine/timeline'
import { WorldEventSchema } from '../../src/shared/schema'
import type {
  Character, WorldEvent, WorldSetting, SimulationConfig, WorldState
} from '../../src/shared/schema'

const SEED = 'test-seed'
const WORLD_ID = 'w_test'
const S = 100

function makeSetting(): WorldSetting {
  return {
    premise: '一个仙侠世界，青云宗与血刀门相争。',
    calendar: { startYear: S, eraName: '玄黄' },
    tone: '古典仙侠',
    rules: ['天道有常，境界不可越', '生死有命'],
    regions: [
      { id: 'r_1', name: '青云山', description: '青云宗山门所在', terrain: '山地', resources: ['灵脉'], danger: 2, adjacency: ['r_2', 'r_3'], ownerFactionId: 'f_1', status: 'normal' },
      { id: 'r_2', name: '后山禁地', description: '青云宗后山禁地', terrain: '山谷', resources: ['灵石'], danger: 5, adjacency: ['r_1'], ownerFactionId: 'f_1', status: 'normal' },
      { id: 'r_3', name: '东海之滨', description: '血刀门势力范围', terrain: '海岸', resources: ['海盐'], danger: 3, adjacency: ['r_1'], ownerFactionId: 'f_2', status: 'normal' }
    ],
    factions: [
      { id: 'f_1', name: '青云宗', type: '宗门', description: '正道宗门', goals: ['维护正道'], regionIds: ['r_1'], leaderId: 'c_1', memberIds: ['c_1', 'c_2'], resources: ['青云印'], relations: { f_2: -50 }, status: 'active' },
      { id: 'f_2', name: '血刀门', type: '宗门', description: '邪道宗门', goals: ['扩张势力'], regionIds: ['r_3'], leaderId: 'c_3', memberIds: ['c_3'], resources: ['血刀'], relations: { f_1: -50 }, status: 'active' }
    ],
    powerSystems: [
      {
        id: 'ps_1', name: '修仙体系', description: '炼气筑基金丹元婴',
        paths: [{ name: '剑道' }],
        realms: [
          { name: '炼气', rank: 0, powerLevel: 10, lifespanYears: 120 },
          { name: '筑基', rank: 1, powerLevel: 30, lifespanYears: 200 },
          { name: '金丹', rank: 2, powerLevel: 70, lifespanYears: 500 },
          { name: '元婴', rank: 3, powerLevel: 150, lifespanYears: 1000 }
        ],
        costs: ['突破需灵气'], taboos: ['不可越境'], status: 'intact', historyEventIds: []
      }
    ],
    items: [
      { id: 'i_1', name: '青云印', category: 'artifact', rarity: '宝品', description: '青云宗镇山之宝', ownerCharacterId: 'c_1', locationRegionId: 'r_1', status: 'intact' },
      { id: 'i_2', name: '血刀', category: 'artifact', rarity: '宝品', description: '血刀门邪兵', ownerCharacterId: 'c_3', locationRegionId: 'r_1', status: 'intact' },
      { id: 'i_3', name: '筑基丹', category: 'pill', rarity: '上品', description: '辅助筑基', ownerCharacterId: 'c_2', locationRegionId: 'r_1', status: 'intact' },
      { id: 'i_4', name: '禁地石碑', category: 'other', rarity: '古物', description: '后山禁地的古老石碑', locationRegionId: 'r_2', status: 'intact' }
    ]
  }
}

function makeCharacters(): Character[] {
  const base = (c: Partial<Character> & { id: string; name: string }): Character => ({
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
    ...c
  }) as Character

  return [
    base({
      id: 'c_1', name: '张三', definitionRaw: '张三，男，三十岁，青云宗大弟子，性格沉稳，目标是精进修为。',
      profile: { gender: '男', age: 30, birthYear: S - 30, identity: '青云宗大弟子', background: '孤儿，被青云宗收养' },
      personality: ['沉稳', '重情义'], goals: [{ text: '精进修为', priority: 1 }],
      abilities: { powerSystemId: 'ps_1', path: '剑道', realmIndex: 2, skills: ['御剑术'] },
      affiliationId: 'f_1', locationRegionId: 'r_1', inventoryItemIds: ['i_1'],
      relations: { c_2: { affinity: 30, trust: 20, label: '同门', met: true }, c_3: { affinity: -40, trust: -20, label: '仇敌', met: true } },
      state: { alive: true, lifespanYears: 500, tags: [] }, agent: { enabled: true, importance: 'major' }
    }),
    base({
      id: 'c_2', name: '李四', definitionRaw: '李四，女，二十五岁，青云宗弟子，活泼机灵。',
      profile: { gender: '女', age: 25, birthYear: S - 25, identity: '青云宗弟子' },
      personality: ['活泼', '机灵'], goals: [{ text: '筑基成功', priority: 1 }],
      abilities: { powerSystemId: 'ps_1', path: '剑道', realmIndex: 1, skills: ['治疗术'] },
      affiliationId: 'f_1', locationRegionId: 'r_1', inventoryItemIds: ['i_3'],
      relations: { c_1: { affinity: 30, trust: 25, label: '师兄', met: true } },
      state: { alive: true, lifespanYears: 500, tags: [] }, agent: { enabled: true, importance: 'normal' }
    }),
    base({
      id: 'c_3', name: '王五', definitionRaw: '王五，男，三十五岁，血刀门高手，凶狠好斗。',
      profile: { gender: '男', age: 35, birthYear: S - 35, identity: '血刀门高手' },
      personality: ['凶狠', '好斗'], goals: [{ text: '踏平青云宗', priority: 1 }],
      abilities: { powerSystemId: 'ps_1', path: '血刀', realmIndex: 2, skills: ['血刀斩'] },
      affiliationId: 'f_2', locationRegionId: 'r_1', inventoryItemIds: ['i_2'],
      relations: { c_1: { affinity: -40, trust: -20, label: '仇敌', met: true }, c_2: { affinity: -30, trust: -10, met: true } },
      state: { alive: true, lifespanYears: 500, tags: [] }, agent: { enabled: true, importance: 'major' }
    })
  ]
}

function newProject() {
  const setting = makeSetting()
  const characters = makeCharacters()
  const project = createProject({
    id: WORLD_ID, name: '测试世界', setting, characters,
    config: { seed: SEED, startYear: S, evolutionIntensity: 'balanced' },
    startYear: S, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return { project, setting, characters, config: project.config }
}

async function runYears(opts: {
  state: WorldState
  events: WorldEvent[]
  config: SimulationConfig
  years: number[]
  rc: number
  salt: string
  idGen?: ReturnType<typeof createIdGenerator>
}) {
  let state = opts.state
  let events = opts.events
  const snapshots: Record<number, { state: WorldState; stateHash: string; eventCursor: number; rngState: string }> = {}
  const allRejected: Array<{ year: number; error: string }> = []
  const idGen = opts.idGen ?? createIdGenerator(
    computeIdWatermark([state.characters, state.factions, state.regions, state.powerSystems, state.items], events)
  )

  for (const y of opts.years) {
    const rng = deriveYearRng(SEED, y, opts.rc, opts.salt)
    const res = await simulateYear({
      worldId: WORLD_ID, year: y, state, events, config: opts.config, rng, idGen
    })
    for (const r of res.rejectedChanges) allRejected.push({ year: y, error: r.error })
    state = res.state
    events = events.concat(res.events)
    snapshots[y] = { state: res.state, stateHash: res.stateHash, eventCursor: res.eventCursor, rngState: res.rngState }
  }
  return { state, events, snapshots, allRejected, idGen }
}

describe('确定性基础：RNG / 哈希 / ID', () => {
  it('相同种子产生相同随机序列，不同 rc/salt 派生不同种子', () => {
    const a = new Rng(deriveYearSeed(SEED, 5, 0, ''))
    const b = new Rng(deriveYearSeed(SEED, 5, 0, ''))
    const seqA = [a.next(), a.next(), a.int(1, 100), a.chance(0.5)]
    const seqB = [b.next(), b.next(), b.int(1, 100), b.chance(0.5)]
    expect(seqA).toEqual(seqB)

    const s0 = deriveYearSeed(SEED, 6, 0, '')
    const s1 = deriveYearSeed(SEED, 6, 1, 'newsalt')
    expect(s0).not.toBe(s1)
  })

  it('状态哈希对键顺序不敏感、对内容敏感', () => {
    const h1 = hashState({ a: 1, b: [1, 2, 3] })
    const h2 = hashState({ b: [1, 2, 3], a: 1 })
    const h3 = hashState({ a: 2, b: [1, 2, 3] })
    expect(h1).toBe(h2)
    expect(h1).not.toBe(h3)
  })

  it('id 生成器单调且基于水位', () => {
    const gen = createIdGenerator(computeIdWatermark([[{ id: 'c_9' }, { id: 'x_20' }]], [{ sequence: 15 }]))
    expect(gen('evt')).toBe('evt_21')
    expect(gen('item')).toBe('item_22')
  })
})

describe('状态归约器：引擎校验', () => {
  it('合法 set/inc/add/remove 生效', () => {
    const { project } = newProject()
    const state = project.state!
    const res = reduceChanges(state, [
      incChange('characters.c_1.abilities.realmIndex', 1, '测试突破'),
      addChange('characters.c_1.inventoryItemIds', 'i_99', '获得物品'),
      setChange('characters.c_2.state.injury', '轻伤', '测试受伤')
    ])
    expect(res.rejected).toHaveLength(0)
    const c1 = res.state.characters.find((c) => c.id === 'c_1')!
    expect(c1.abilities.realmIndex).toBe(3)
    expect(c1.inventoryItemIds).toContain('i_99')
    const c2 = res.state.characters.find((c) => c.id === 'c_2')!
    expect(c2.state.injury).toBe('轻伤')

    const removed = reduceChanges(res.state, [removeChange('characters.c_1.inventoryItemIds', 'i_99')])
    expect(removed.rejected).toHaveLength(0)
    expect(removed.state.characters.find((c) => c.id === 'c_1')!.inventoryItemIds).not.toContain('i_99')
  })

  it('越境境界变更被拒绝（非权威），神谕权威可越过', () => {
    const { project } = newProject()
    const state = project.state!
    const tooHigh = reduceChanges(state, [incChange('characters.c_1.abilities.realmIndex', 10, '非法越境')])
    expect(tooHigh.rejected.length).toBeGreaterThan(0)
    expect(tooHigh.state.characters.find((c) => c.id === 'c_1')!.abilities.realmIndex).toBe(2)

    const divine = reduceChanges(state, [incChange('characters.c_1.abilities.realmIndex', 10, '神谕加持')], { authoritative: true })
    expect(divine.rejected).toHaveLength(0)
    expect(divine.state.characters.find((c) => c.id === 'c_1')!.abilities.realmIndex).toBe(12)
  })

  it('原型污染路径被拒绝', () => {
    const { project } = newProject()
    const res = reduceChanges(project.state!, [setChange('__proto__.polluted', true, '攻击')])
    expect(res.rejected.length).toBeGreaterThan(0)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('未知根字段与不存在实体被拒绝', () => {
    const { project } = newProject()
    const badRoot = reduceChanges(project.state!, [setChange('hacker.x', 1)])
    expect(badRoot.rejected.length).toBeGreaterThan(0)
    const missing = reduceChanges(project.state!, [setChange('characters.c_999.state.alive', false)])
    expect(missing.rejected.length).toBeGreaterThan(0)
  })

  it('被拒变更与幂等 remove 不会创建缺失的中间对象污染状态', () => {
    const { project } = newProject()
    const before = JSON.stringify(project.state!)
    const badInc = reduceChanges(project.state!, [
      incChange('characters.c_1.relations.c_999.affinity', Number.NaN, '非法增量')
    ])
    expect(badInc.rejected).toHaveLength(1)
    expect(badInc.state.characters.find((c) => c.id === 'c_1')!.relations.c_999).toBeUndefined()
    expect(JSON.stringify(badInc.state)).toBe(before)

    const idempotentRemove = reduceChanges(project.state!, [
      removeChange('characters.c_1.relations.c_999.affinity')
    ])
    expect(idempotentRemove.rejected).toHaveLength(0)
    expect(idempotentRemove.state.characters.find((c) => c.id === 'c_1')!.relations.c_999).toBeUndefined()
    expect(JSON.stringify(idempotentRemove.state)).toBe(before)
  })
})

describe('认知边界与可见性', () => {
  it('私密事件仅参与者可知；公开/势力事件按规则扩散', () => {
    const { project } = newProject()
    const state = project.state!
    const c1 = state.characters.find((c) => c.id === 'c_1')!
    const c2 = state.characters.find((c) => c.id === 'c_2')!
    const c3 = state.characters.find((c) => c.id === 'c_3')!

    const privateEvent = WorldEventSchema.parse({
      id: 'e_priv', worldId: WORLD_ID, year: S, sequence: 1, type: 'action',
      title: '密谈', participantIds: ['c_2'], visibility: 'private'
    })
    expect(canKnowEvent(c1, privateEvent, state)).toBe(false)
    expect(canKnowEvent(c2, privateEvent, state)).toBe(true)

    const publicEvent = WorldEventSchema.parse({
      id: 'e_pub', worldId: WORLD_ID, year: S, sequence: 2, type: 'encounter',
      title: '公开相遇', visibility: 'public'
    })
    expect(canKnowEvent(c3, publicEvent, state)).toBe(true)

    const factionEvent = WorldEventSchema.parse({
      id: 'e_fac', worldId: WORLD_ID, year: S, sequence: 3, type: 'faction',
      title: '血刀门议事', factionIds: ['f_2'], visibility: 'faction'
    })
    expect(canKnowEvent(c3, factionEvent, state)).toBe(true)
    expect(canKnowEvent(c1, factionEvent, state)).toBe(false)

    // 角色可见事件集合不包含越界事件
    const ids = knownEventsFor(c1, [privateEvent, publicEvent, factionEvent], state).map((e) => e.id)
    expect(ids).toContain('e_pub')
    expect(ids).not.toContain('e_priv')
    expect(ids).not.toContain('e_fac')
  })
})

describe('神谕干预（AC-4 / FR-6）', () => {
  it('“毁灭青云宗和后山禁地”联动灭亡势力、废墟区域、成员流亡、宝物损毁', () => {
    const { project } = newProject()
    const state = project.state!
    const res = executeDivine(state, '天降陨石毁灭青云宗和后山禁地', 'cmd_1', {
      worldId: WORLD_ID, year: S + 5, sequence: 1, eventId: 'evt_div1', idGen: createIdGenerator(1000)
    })
    expect(res.ok).toBe(true)
    expect(res.event?.source).toBe('divine')
    expect(res.event?.type).toBe('divine')
    expect(res.event?.commandId).toBe('cmd_1')

    const f1 = res.state.factions.find((f) => f.id === 'f_1')!
    expect(f1.status).toBe('destroyed')
    expect(f1.destroyedByEventId).toBe('evt_div1')
    expect(f1.destroyedYear).toBe(S + 5)

    const r2 = res.state.regions.find((r) => r.id === 'r_2')!
    expect(r2.status).toBe('ruined')
    const r1 = res.state.regions.find((r) => r.id === 'r_1')!
    expect(r1.status).toBe('ruined')

    const c1 = res.state.characters.find((c) => c.id === 'c_1')!
    expect(c1.affiliationId).toBeUndefined()
    expect(c1.state.tags).toContain('流亡')

    const i4 = res.state.items.find((i) => i.id === 'i_4')!
    expect(i4.status).toBe('destroyed')
    expect(i4.destroyedByEventId).toBe('evt_div1')
    const i1 = res.state.items.find((i) => i.id === 'i_1')!
    expect(['destroyed', 'lost']).toContain(i1.status)

    expect(res.event!.effects.length).toBeGreaterThan(0)
  })

  it('规则类神谕写入世界公理；任意无结构指令也权威生效并保留原文', () => {
    const { project } = newProject()
    const ok = executeDivine(project.state!, '从此此界无人可飞升', 'cmd_2', {
      worldId: WORLD_ID, year: S, sequence: 2, eventId: 'evt_div2', idGen: createIdGenerator(2000)
    })
    expect(ok.ok).toBe(true)
    expect(ok.state.rules.some((r) => r.includes('无人可飞升'))).toBe(true)

    const free = executeDivine(project.state!, '嗯嗯啊啊也许大概可能', 'cmd_3', {
      worldId: WORLD_ID, year: S, sequence: 3, eventId: 'evt_div3', idGen: createIdGenerator(3000)
    })
    expect(free.ok).toBe(true)
    expect(free.event?.source).toBe('divine')
    expect(free.event?.narrative).toContain('嗯嗯啊啊也许大概可能')
    expect(free.intent?.interpretation).toContain('嗯嗯啊啊也许大概可能')
  })
})

describe('年度模拟与时间轴回退不变式（AC-2 / AC-3）', () => {
  it('快进 10 年产出事件、无非法变更；回退到第 5 年历史哈希一致、未来彻底截断、重演重新采样', async () => {
    const { project, config } = newProject()
    const idGen = createIdGenerator(
      computeIdWatermark(
        [project.state!.characters, project.state!.factions, project.state!.regions, project.state!.powerSystems, project.state!.items],
        []
      )
    )

    // 首次模拟 S..S+9
    const first = await runYears({
      state: project.state!, events: [], config,
      years: Array.from({ length: 10 }, (_, i) => S + i),
      rc: 0, salt: '', idGen
    })
    expect(first.allRejected).toEqual([])
    expect(first.events.length).toBeGreaterThan(0)
    const frontier = S + 9
    const targetYear = S + 4

    // 第 5 年快照与历史
    const snap5 = first.snapshots[targetYear]
    expect(snap5).toBeTruthy()
    const hash5 = snap5.stateHash
    const eventsBefore = first.events

    // 回退前置校验
    expect(canRewind({ startYear: S, frontier, targetYear: S - 1, running: false }).ok).toBe(false)
    expect(canRewind({ startYear: S, frontier, targetYear: frontier, running: false }).ok).toBe(false)
    expect(canRewind({ startYear: S, frontier, targetYear, running: true }).ok).toBe(false)
    expect(canRewind({ startYear: S, frontier, targetYear, running: false, hasSnapshot: true }).ok).toBe(true)

    // 截断未来 + 从快照恢复（序列化往返，模拟真实落盘恢复）
    const truncated = truncateEventsToYear(eventsBefore, targetYear)
    expect(truncated.every((e) => e.year <= targetYear)).toBe(true)
    expect(truncated.length).toBeLessThan(eventsBefore.length)
    const restored = JSON.parse(JSON.stringify(snap5.state)) as WorldState
    expect(hashState(restored)).toBe(hash5)

    // 快照选择与 reroll 派生
    const snaps = Object.values(first.snapshots).map((s, idx) => ({
      year: S + idx, eventCursor: s.eventCursor, rngState: s.rngState, stateHash: s.stateHash, state: s.state
    }))
    expect(snaps.find((s) => s.year === targetYear)?.year).toBe(targetYear)
    const reroll = nextReroll(config, 'new-salt')
    expect(reroll.rerollCount).toBe(1)
    expect(reroll.rerollSalt).toBe('new-salt')

    // 重演 S+5..S+9（新 rc/salt，重新调用随机/模型）
    const config2: SimulationConfig = { ...config, rerollCount: 1, rerollSalt: 'new-salt' }
    const second = await runYears({
      state: restored, events: truncated, config: config2,
      years: Array.from({ length: 5 }, (_, i) => targetYear + 1 + i),
      rc: 1, salt: 'new-salt'
    })
    expect(second.allRejected).toEqual([])

    // 不变式：<=targetYear 的事件与状态哈希完全一致；未来无残留
    const invariant = assertHistoryPreserved({
      beforeEvents: eventsBefore,
      afterEvents: second.events,
      beforeStateHash: hash5,
      afterStateHash: hashState(restored),
      targetYear
    })
    expect(invariant.errors).toEqual([])
    expect(invariant.ok).toBe(true)

    // 重演范围严格落在回退点之后到原前沿之间，且确实产生新事件
    expect(second.events.some((e) => e.year > targetYear)).toBe(true)
    expect(second.events.every((e) => e.year <= frontier)).toBe(true)
  }, 60_000)

  it('预算硬上限触发暂停判定（AC-7）', () => {
    const pause = budgetPause({
      tokensThisYear: 250_000, totalTokens: 300_000,
      perYearLimit: 200_000, totalLimit: 5_000_000, hardStop: true
    })
    expect(pause.pause).toBe(true)
    const noPause = budgetPause({
      tokensThisYear: 100, totalTokens: 200, perYearLimit: 200_000, totalLimit: 5_000_000, hardStop: true
    })
    expect(noPause.pause).toBe(false)
  })

  it('模型 attack 意图使同门碰撞强制敌对，但胜负仍由引擎战力裁定', async () => {
    const { project, config } = newProject()
    const baseline = await simulateYear({
      worldId: WORLD_ID, year: S + 1, state: project.state!, events: [], config,
      rng: deriveYearRng(SEED, S + 1, 0, 'clash')
    })
    expect(baseline.events.some((e) => e.type === 'conflict' || e.type === 'death')).toBe(false)

    const withModel = await simulateYear({
      worldId: WORLD_ID, year: S + 1, state: project.state!, events: [], config,
      rng: deriveYearRng(SEED, S + 1, 0, 'clash'),
      model: {
        decideActions: () => Promise.resolve({
          proposals: [{ characterId: 'c_1', action: 'attack', targetCharacterId: 'c_2', text: '质问师妹' }],
          tokens: 12
        })
      }
    })
    const clash = withModel.events.find((e) => e.type === 'conflict' || e.type === 'death')
    expect(clash).toBeTruthy()
    expect(clash!.participantIds).toEqual(expect.arrayContaining(['c_1', 'c_2']))
    // c_1 为金丹（realmIndex 2）、c_2 为筑基（realmIndex 1），引擎裁定 c_1 胜出，模型无权指定胜负
    const loserId = clash!.effects.find((ef) => ef.path.endsWith('.state.injury'))?.path.split('.')[1]
    expect(loserId).toBe('c_2')
    expect(withModel.tokensUsed).toBeGreaterThanOrEqual(12)
  })
})
