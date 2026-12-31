import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { createIdGenerator } from '../../src/shared/ids'
import { executeDivine, recognizeDivine } from '../../src/shared/engine/divine'
import { getCharacter, getFaction, getRegion, getItem, realmName } from '../../src/shared/engine/selectors'
import { WorldStateSchema, type WorldState } from '../../src/shared/schema'

const START = 100
const WORLD_ID = 'w_divine'

function fixture(): WorldState {
  const setting = defaultSetting()
  const project = createProject({
    id: WORLD_ID, name: '神谕测试世界', setting,
    characters: [
      {
        id: 'c_1', name: '张三',
        definitionRaw: '张三，男，三十岁，青云宗大弟子，性格沉稳。',
        profile: { gender: '男', age: 30, identity: '青云宗大弟子' },
        personality: ['沉稳'], mindset: '', goals: [{ text: '精进修为', priority: 1 }],
        abilities: { realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'major' },
        lineage: { parentIds: [], childIds: [], generation: 1 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      }
    ],
    config: { startYear: START, seed: 'divine-seed' },
    startYear: START, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return WorldStateSchema.parse(project.state)
}

function exec(state: WorldState, text: string, seq = 1) {
  return executeDivine(state, text, `cmd_${seq}`, {
    worldId: WORLD_ID, year: START + 3, sequence: seq,
    eventId: `ev_div_${seq}`, idGen: createIdGenerator(5000 + seq)
  })
}

describe('神谕自然语言识别与权威结算', () => {
  it('「名为X的……」创造区域时剥离命名标记与修饰语，并连接既有地域', () => {
    const state = fixture()
    const rec = recognizeDivine('天外出现一座名为玄溟的神秘古城', state)
    expect(rec.action).toBe('create_region')
    expect(rec.newName).toBe('玄溟')

    const res = exec(state, '天外出现一座名为玄溟的神秘古城')
    expect(res.ok).toBe(true)
    expect(res.event?.title).toBe('神谕·玄溟现世')
    const created = res.state.regions.find((r) => r.name === '玄溟')
    expect(created?.originEventId).toBe('ev_div_1')
    expect(created?.adjacency).toContain(state.regions[0].id)
    expect(getRegion(res.state, state.regions[0].id)?.adjacency).toContain(created!.id)
  })

  it('不带「名为」的创造指令剥离动词和量词，不把「出现」吞进实体名', () => {
    const state = fixture()
    const rec = recognizeDivine('天外浮现一座幽冥山脉', state)
    expect(rec.action).toBe('create_region')
    expect(rec.newName).toBe('幽冥山脉')
    expect(rec.newName).not.toContain('浮现')
    expect(rec.newName).not.toContain('一座')
  })

  it('创造宝物按名称推断类别并绑定因果事件', () => {
    const state = fixture()
    const pill = exec(state, '天降赐下一枚名为回春的丹药', 1)
    expect(pill.ok).toBe(true)
    expect(pill.intent?.action).toBe('create_item')
    const createdPill = pill.state.items.find((i) => i.name === '回春')
    expect(createdPill?.category).toBe('pill')
    expect(createdPill?.createdByEventId).toBe('ev_div_1')

    const manual = exec(state, '天外赐下名为太虚剑诀的功法', 2)
    expect(manual.ok).toBe(true)
    expect(manual.state.items.find((i) => i.name === '太虚剑诀')?.category).toBe('manual')

    const artifact = exec(state, '天外赐下一柄玄铁长剑', 3)
    expect(artifact.ok).toBe(true)
    expect(artifact.state.items.find((i) => i.name === '玄铁长剑')?.category).toBe('artifact')
  })

  it('境界提升神谕按体系定位境界并写入权威变更，不越级指定胜负', () => {
    const state = fixture()
    const char = state.characters[0]
    const res = exec(state, '张三突破至金丹')
    expect(res.ok).toBe(true)
    expect(res.intent?.action).toBe('set_realm')
    expect(getCharacter(res.state, char.id)?.abilities.realmIndex).toBe(2)
    expect(getCharacter(res.state, char.id)?.state.tags).toContain('神谕加持')
    expect(realmName(getCharacter(res.state, char.id)!, res.state)).toBe('金丹')
  })

  it('毁灭指令联动成员流亡、区域废墟与宝物损毁，并保留完整因果事件', () => {
    const state = fixture()
    const res = exec(state, '天降陨石毁灭青云宗和后山禁地')
    expect(res.ok).toBe(true)
    expect(getFaction(res.state, 'f_1')?.status).toBe('destroyed')
    expect(getRegion(res.state, 'r_1')?.status).toBe('ruined')
    expect(getRegion(res.state, 'r_2')?.status).toBe('ruined')
    expect(getCharacter(res.state, 'c_1')?.affiliationId).toBeUndefined()
    expect(getCharacter(res.state, 'c_1')?.state.tags).toContain('流亡')
    expect(res.event?.effects.length).toBeGreaterThan(0)
    expect(res.event?.source).toBe('divine')
    expect(res.event?.importance).toBe(5)
  })

  it('直接点名宝物的毁灭指令将其标记为 destroyed 并写 destroyedByEventId', () => {
    const state = fixture()
    const named = state.items[0].name
    const res = exec(state, `天雷毁掉${named}`)
    expect(res.ok).toBe(true)
    expect(getItem(res.state, state.items[0].id)?.status).toBe('destroyed')
    expect(getItem(res.state, state.items[0].id)?.destroyedByEventId).toBe('ev_div_1')
  })

  it('规则类神谕追加带【神谕】前缀的公理；任意自由内容同样权威生效且原文留痕', () => {
    const state = fixture()
    const ok = exec(state, '从此此界禁止任何人在青云山斗法')
    expect(ok.ok).toBe(true)
    expect(ok.state.rules.some((r) => r.includes('【神谕】从此此界禁止'))).toBe(true)
    expect(ok.event?.effects).toContainEqual(expect.objectContaining({ op: 'add', path: 'rules' }))

    const free = exec(state, '随便说点什么吧', 2)
    expect(free.ok).toBe(true)
    expect(free.event?.source).toBe('divine')
    expect(free.event?.narrative).toContain('随便说点什么吧')
    expect(free.intent?.interpretation).toContain('随便说点什么吧')
    expect(free.state.characters).not.toBe(state.characters)
  })
})
