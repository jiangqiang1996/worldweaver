import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { simulateYear, type ModelPort } from '../../src/shared/engine/simulate'
import { executeDivine } from '../../src/shared/engine/divine'
import { createIdGenerator } from '../../src/shared/ids'
import { deriveYearRng } from '../../src/shared/rng'
import { SimulationConfigSchema, WorldStateSchema, type DivineAnalysis, type WorldState } from '../../src/shared/schema'

const START = 100
const WORLD_ID = 'w_divine_agent'

function fixture(): WorldState {
  const setting = defaultSetting()
  const project = createProject({
    id: WORLD_ID, name: '神谕代理测试世界', setting,
    characters: [
      {
        id: 'c_a', name: '张三', definitionRaw: '张三，青云宗大弟子',
        profile: { gender: '男', age: 30, identity: '青云宗大弟子' },
        personality: ['沉稳'], mindset: '敬重父亲，恪守正道', moral: 'good',
        goals: [{ text: '精进修为', priority: 1 }],
        abilities: { realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'major' },
        lineage: { parentIds: ['c_father'], childIds: [], generation: 2 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      },
      {
        id: 'c_father', name: '张老汉', definitionRaw: '张老汉，张三之父',
        profile: { gender: '男', age: 60, identity: '张三之父' },
        personality: ['慈和'], mindset: '', goals: [],
        abilities: { realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: false, importance: 'minor' },
        lineage: { parentIds: [], childIds: ['c_a'], generation: 1 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      },
      {
        id: 'c_b', name: '李四', definitionRaw: '李四，青云宗弟子',
        profile: { gender: '女', age: 25, identity: '青云宗弟子' },
        personality: ['机灵'], mindset: '', goals: [],
        abilities: { realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'normal' },
        lineage: { parentIds: [], childIds: [], generation: 2 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      }
    ],
    config: { startYear: START, seed: 'divine-agent-seed' },
    startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return WorldStateSchema.parse(project.state)
}

function ctx(seq = 1) {
  return {
    worldId: WORLD_ID, year: START + 3, sequence: seq,
    eventId: `evt_agent_${seq}`, idGen: createIdGenerator(9000 + seq)
  }
}

function char(state: WorldState, id: string) {
  return state.characters.find((c) => c.id === id)!
}

describe('独立神谕代理：逐角色影响分析与认知边界', () => {
  it('A 的父亲离世仅 A 知情：只给 A 注入丧父记忆，其余角色毫不知情', () => {
    const state = fixture()
    const analysis: DivineAnalysis = {
      interpretation: '张老汉骤然离世，唯有张三知晓',
      eventTitle: '神谕·张老汉之殁',
      eventNarrative: '夜半丧父，张三独自扶灵，未向同门声张。',
      publicKnowledge: false,
      action: 'kill',
      kind: 'character',
      changes: [
        { path: 'characters.c_father.state.alive', op: 'set', value: false, reason: '神谕定命' },
        { path: 'characters.c_father.state.deathYear', op: 'set', value: START + 3, reason: '神谕定命' },
        { path: 'characters.c_father.state.deathCause', op: 'set', value: '骤然离世', reason: '神谕定命' }
      ],
      characters: [
        { characterId: 'c_a', knows: true, memory: '父亲张老汉昨夜骤然离世，此事仅我一人知晓，不可外传。', tags: [], changes: [] },
        { characterId: 'c_father', knows: false, tags: [], changes: [] },
        { characterId: 'c_b', knows: false, tags: [], changes: [] }
      ]
    }
    const res = executeDivine(state, '张三的父亲张老汉昨夜离世，此事仅张三一人知晓', 'cmd_secret', { ...ctx(), analysis })
    expect(res.ok).toBe(true)
    expect(char(res.state, 'c_father').state.alive).toBe(false)
    expect(char(res.state, 'c_father').state.deathYear).toBe(START + 3)

    expect(char(res.state, 'c_a').memory.privateNotes.join(' ')).toContain('父亲张老汉昨夜骤然离世')
    expect(char(res.state, 'c_a').memory.knownEventIds).toContain('evt_agent_1')
    expect(char(res.state, 'c_b').memory.privateNotes).toEqual([])
    expect(char(res.state, 'c_b').memory.knownEventIds).toEqual([])
    expect(res.event?.visibility).toBe('private')
    expect(res.event?.participantIds).toEqual(['c_a'])
    expect(res.intent?.scope).toContain('仅 张三 知晓')
  })

  it('离线规则兜底同样解析亲属离世并隔离知情范围', () => {
    const state = fixture()
    const res = executeDivine(state, '张三的父亲张老汉昨夜暴毙，此事仅张三一人知晓，不让别人知道', 'cmd_offline', ctx())
    expect(res.ok).toBe(true)
    expect(char(res.state, 'c_father').state.alive).toBe(false)
    expect(char(res.state, 'c_a').memory.privateNotes.join(' ')).toContain('父亲')
    expect(char(res.state, 'c_a').memory.knownEventIds).toContain('evt_agent_1')
    expect(char(res.state, 'c_b').memory.privateNotes).toEqual([])
    expect(char(res.state, 'c_b').memory.knownEventIds).toEqual([])
    expect(res.event?.visibility).toBe('private')
    expect(res.event?.participantIds).toEqual(['c_a'])
  })

  it('独立代理改写内心想法与善恶倾向，且默认仅本人知晓', () => {
    const state = fixture()
    const analysis: DivineAnalysis = {
      interpretation: '张三内心变坏，暗生夺印之念',
      eventTitle: '神谕·张三心念转恶',
      eventNarrative: '一念之间，张三心性转恶，旁人无从察觉。',
      publicKnowledge: false,
      action: 'set_mindset',
      kind: 'character',
      changes: [],
      characters: [
        { characterId: 'c_a', knows: true, mindset: '内心变坏，暗中算计同门夺取青云印', moral: 'evil', memory: '我动了夺印的恶念，此事绝不能让师妹知道。', tags: ['心性转恶'], changes: [] },
        { characterId: 'c_b', knows: false, tags: [], changes: [] }
      ]
    }
    const res = executeDivine(state, '让张三内心变坏，暗中算计同门', 'cmd_mind', { ...ctx(), analysis })
    expect(res.ok).toBe(true)
    expect(char(res.state, 'c_a').mindset).toContain('内心变坏')
    expect(char(res.state, 'c_a').moral).toBe('evil')
    expect(char(res.state, 'c_a').state.tags).toContain('心性转恶')
    expect(char(res.state, 'c_a').memory.privateNotes.join(' ')).toContain('夺印的恶念')
    expect(char(res.state, 'c_b').mindset).toBe('')
    expect(char(res.state, 'c_b').memory.privateNotes).toEqual([])
    expect(res.event?.visibility).toBe('private')
  })

  it('离线神谕「让张三内心变坏/向善」直接改写角色心性，不向旁人扩散', () => {
    const state = fixture()
    const evil = executeDivine(state, '让张三内心变坏', 'cmd_evil', ctx())
    expect(evil.ok).toBe(true)
    expect(char(evil.state, 'c_a').mindset).toContain('内心变坏')
    expect(char(evil.state, 'c_a').moral).toBe('evil')
    expect(char(evil.state, 'c_a').state.tags).toContain('心性转恶')
    expect(char(evil.state, 'c_b').mindset).toBe('')
    expect(char(evil.state, 'c_b').memory.knownEventIds).toEqual([])
    expect(evil.event?.visibility).toBe('private')

    const good = executeDivine(state, '张三幡然悔悟内心变好，决意护世', 'cmd_good', ctx(2))
    expect(good.ok).toBe(true)
    expect(char(good.state, 'c_a').moral).toBe('good')
    expect(char(good.state, 'c_a').state.tags).toContain('心性向善')
  })

  it('代理按角色名给出的路径归一化为 ID；结构非法变更被忽略但神谕仍生效', () => {
    const state = fixture()
    const analysis: DivineAnalysis = {
      interpretation: '李四得到一条只有自己知道的消息',
      eventTitle: '神谕·私语',
      eventNarrative: '李四独自听闻一条秘讯。',
      publicKnowledge: false,
      changes: [
        { path: 'characters.李四.memory.privateNotes', op: 'add', value: '神谕私语：后山禁地今夜开启', reason: '代理分析' },
        { path: 'characters.__proto__.polluted', op: 'set', value: true, reason: '非法路径' },
        { path: 'characters.c_ghost.state.alive', op: 'set', value: false, reason: '目标不存在' }
      ],
      characters: [
        { characterId: 'c_b', knows: true, tags: [], changes: [] },
        { characterId: 'c_a', knows: false, tags: [], changes: [] }
      ]
    }
    const res = executeDivine(state, '李四独自听闻后山禁地今夜开启', 'cmd_norm', { ...ctx(), analysis })
    expect(res.ok).toBe(true)
    expect(char(res.state, 'c_b').memory.privateNotes.join(' ')).toContain('后山禁地今夜开启')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(res.event?.effects.some((e) => e.path.includes('__proto__') || e.path.includes('c_ghost'))).toBe(false)
    expect(res.event?.visibility).toBe('private')
    expect(res.event?.participantIds).toEqual(['c_b'])
  })

  it('年度模拟调用独立神谕代理并计入 token/调用，记忆扩散不会泄漏私有事件', async () => {
    const state = fixture()
    let calledWith = ''
    const model: ModelPort = {
      divineAnalyze: async (c) => {
        calledWith = c.rawText
        return {
          tokens: 123,
          analysis: {
            interpretation: '张老汉离世，仅张三知晓',
            eventTitle: '神谕·秘丧',
            eventNarrative: '张三独自得知父亲死讯。',
            publicKnowledge: false,
            changes: [{ path: 'characters.c_father.state.alive', op: 'set', value: false, reason: '神谕定命' }],
            characters: [
              { characterId: 'c_a', knows: true, memory: '父亲离世，此事仅我知晓', tags: [], changes: [] },
              { characterId: 'c_b', knows: false, tags: [], changes: [] }
            ]
          }
        }
      }
    }
    const result = await simulateYear({
      worldId: WORLD_ID,
      year: START + 3,
      state,
      events: [],
      config: SimulationConfigSchema.parse({ startYear: START, seed: 'divine-agent-seed' }),
      rng: deriveYearRng('divine-agent-seed', START + 3, 0, ''),
      divine: [{ commandId: 'cmd_in_year', rawText: '张三的父亲离世，仅张三知晓', createdAt: '2026-01-01T00:00:00.000Z' }],
      model
    })
    expect(calledWith).toContain('张三的父亲离世')
    expect(result.calls).toBeGreaterThanOrEqual(1)
    expect(result.tokensUsed).toBeGreaterThanOrEqual(123)
    expect(result.appliedCommandIds).toEqual(['cmd_in_year'])
    const a = char(result.state, 'c_a')
    const b = char(result.state, 'c_b')
    expect(a.memory.privateNotes.join(' ')).toContain('父亲离世')
    expect(b.memory.privateNotes).toEqual([])
    expect(a.memory.knownEventIds.some((id) => result.events.some((e) => e.id === id && e.source === 'divine'))).toBe(true)
    expect(b.memory.knownEventIds.some((id) => result.events.some((e) => e.id === id && e.source === 'divine'))).toBe(false)
  })

  it('任意自然语言均权威生效，不出现解析拒绝错误', () => {
    const state = fixture()
    const inputs = [
      '风起于青萍之末',
      '或许明年的雪会落得很早',
      '让所有人暂时都沉默片刻',
      '他忽然想起十五年前那场未说出口的告别'
    ]
    inputs.forEach((text, idx) => {
      const res = executeDivine(state, text, `cmd_free_${idx}`, ctx(idx + 1))
      expect(res.ok).toBe(true)
      expect(res.error).toBeUndefined()
      expect(res.event?.source).toBe('divine')
      expect(res.event?.narrative).toContain(text)
      expect(res.intent?.interpretation).toContain(text)
    })
  })
})
