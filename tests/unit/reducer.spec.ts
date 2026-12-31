import { describe, it, expect } from 'vitest'
import { createProject } from '../../src/shared/engine/world'
import { defaultSetting } from '../../src/shared/engine/defaults'
import {
  applyOne, reduceChanges, cloneState, setChange, addChange, removeChange, incChange
} from '../../src/shared/engine/reducer'
import { WorldStateSchema, type WorldState } from '../../src/shared/schema'

function fixture(): WorldState {
  const project = createProject({
    id: 'w_reducer', name: '归约测试', setting: defaultSetting(),
    characters: [
      {
        id: 'c_1', name: '张三',
        definitionRaw: '张三，青云宗弟子', profile: { age: 30 }, personality: [], mindset: '', goals: [],
        abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'normal' },
        lineage: { parentIds: [], childIds: [], generation: 1 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      }
    ],
    config: { startYear: 100, seed: 'reducer' }, startYear: 100, nowIso: '2026-01-01T00:00:00.000Z'
  })
  return WorldStateSchema.parse(project.state)
}

describe('确定性状态归约器', () => {
  it('set/inc/add/remove 全部按路径语义落盘，且 cloneState 不共享引用', () => {
    const state = fixture()
    const copy = cloneState(state)
    copy.characters[0].profile.age = 99
    expect(state.characters[0].profile.age).toBe(30)

    const { state: next, applied, rejected } = reduceChanges(state, [
      setChange('characters.c_1.profile.age', 31),
      incChange('characters.c_1.profile.age', 2),
      addChange('characters.c_1.state.tags', '历练'),
      addChange('characters.c_1.state.tags', '历练'), // 去重
      addChange('rules', '新公理'),
      removeChange('characters.c_1.affiliationId'),
      removeChange('characters.c_1.state.tags', '历练')
    ])
    expect(rejected).toEqual([])
    expect(applied).toHaveLength(7)
    expect(next.characters[0].profile.age).toBe(33)
    expect(next.characters[0].affiliationId).toBeUndefined()
    expect(next.characters[0].state.tags).toEqual([])
    expect(next.rules).toContain('新公理')
    expect(state.characters[0].profile.age).toBe(30)
  })

  it('add 同 id 实体走更新而非重复插入，remove 按 id 删除实体', () => {
    const state = fixture()
    const base = state.regions[0]
    const { state: next, rejected } = reduceChanges(state, [
      addChange('regions', { ...base, danger: 9 }),
      removeChange('regions', 'r_2')
    ])
    expect(rejected).toEqual([])
    expect(next.regions.filter((r) => r.id === 'r_1')).toHaveLength(1)
    expect(next.regions.find((r) => r.id === 'r_1')?.danger).toBe(9)
    expect(next.regions.some((r) => r.id === 'r_2')).toBe(false)
  })

  it('非权威模式拒绝境界越界，权威模式放行神谕越级', () => {
    const state = fixture()
    const maxRank = state.powerSystems[0].realms.length - 1
    const change = setChange('characters.c_1.abilities.realmIndex', maxRank + 1)
    expect(applyOne(cloneState(state), change, false)).toContain('境界越界')
    expect(applyOne(cloneState(state), change, true)).toBeNull()
    expect(applyOne(cloneState(state), setChange('characters.c_1.abilities.realmIndex', -1), true)).toBe('境界不能低于最低重')
  })

  it('拒绝原型键、未知状态根、不存在的实体与非法操作', () => {
    const state = fixture()
    expect(applyOne(cloneState(state), setChange('__proto__.polluted', 'x', '恶意'), true)).toContain('非法路径')
    expect(applyOne(cloneState(state), setChange('constructor.prototype.x', 1), true)).toContain('非法路径')
    expect(applyOne(cloneState(state), setChange('settings.model', 'x'), true)).toContain('未知状态根字段')
    expect(applyOne(cloneState(state), setChange('characters.c_missing.state.alive', false), true)).toContain('目标实体不存在')
    expect(applyOne(cloneState(state), { op: 'explode', path: 'rules', reason: '' } as never, true)).toContain('非法操作')
    expect(applyOne(cloneState(state), setChange('rules', undefined), true)).toContain('set 操作缺少 value')
    expect(applyOne(cloneState(state), incChange('characters.c_1.profile.age', Number.NaN), true)).toContain('必须是数字')
  })

  it('权威模式下也拒绝把对象写入 rules，保证状态 schema 不被模型输出污染', () => {
    const state = fixture()
    const bad = [
      addChange('rules', { text: '禁止斗法' }),
      setChange('rules.3', { text: '禁止斗法' }),
      setChange('rules', ['合法', 42]),
      incChange('rules', 1)
    ]
    for (const change of bad) expect(applyOne(cloneState(state), change, true)).toContain('rules')
    const { state: next, rejected } = reduceChanges(state, [
      ...bad,
      addChange('rules', '【神谕】禁止在青云山斗法')
    ], { authoritative: true })
    expect(rejected).toHaveLength(4)
    expect(next.rules.filter((r) => typeof r === 'string')).toEqual(next.rules)
    expect(next.rules).toContain('【神谕】禁止在青云山斗法')
    expect(() => WorldStateSchema.parse(next)).not.toThrow()
  })

  it('被拒变更不污染中间对象创建，且同一批次后续合法变更仍可执行', () => {
    const state = fixture()
    const { state: next, applied, rejected } = reduceChanges(state, [
      setChange('characters.c_1.relations.c_3.affinity', 10),
      setChange('characters.c_missing.relations.c_3.affinity', 20),
      addChange('rules', '有效公理')
    ])
    expect(rejected).toHaveLength(1)
    expect(applied).toHaveLength(2)
    expect(next.characters[0].relations.c_3.affinity).toBe(10)
    expect(next.rules).toContain('有效公理')
  })
})
