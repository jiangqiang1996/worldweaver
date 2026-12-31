import { describe, it, expect, vi } from 'vitest'
import { parseWorldDraftOffline, WorldDraftSchema } from '../../src/shared/engine/world-parse'
import { parseWorldDraftWithModel } from '../../src/main/agent/model-gateway'
import { createProject } from '../../src/shared/engine/world'
import type { ModelGateway } from '../../src/main/agent/model-gateway'

const SAMPLE = `《玄黄纪·灵脉之争》
玄黄纪第120年开始，正道青云宗与邪道血刀门为灵脉相争，后山禁地藏有上古秘辛。
规则：境界不可贸然越境；禁止在青云山斗法。
区域有青云山、后山禁地、东海之滨，宝物有青云印、筑基丹、血刀。
修仙境界分为炼气、筑基、金丹、元婴。
张三，男，三十岁，外貌俊朗沉稳，青云宗大弟子，性格沉稳、重情义，内心向善，目标是精进修为、守护宗门。
李四，女，二十五岁，容貌秀丽机灵，青云宗弟子，性格活泼、机灵，目标是筑基成功。
王五，男，三十五岁，面容凶悍，血刀门高手，性格凶狠、好斗，内心变坏，目标是踏平青云宗。`

describe('自然语言世界观 / 角色解析', () => {
  it('离线解析抽取世界观、区域、势力、体系、宝物、规则与角色并产出合法项目', async () => {
    const { draft } = await parseWorldDraftWithModel(SAMPLE)
    expect(draft.name).toBe('玄黄纪·灵脉之争')
    expect(draft.startYear).toBe(120)
    expect(draft.eraName).toBe('玄黄')
    expect(draft.rules.length).toBeGreaterThanOrEqual(1)
    expect(draft.setting.regions.map((r) => r.name)).toEqual(expect.arrayContaining(['青云山', '后山禁地', '东海之滨']))
    expect(draft.setting.factions.map((f) => f.name)).toEqual(expect.arrayContaining(['青云宗', '血刀门']))
    expect(draft.setting.powerSystems[0].realms.map((r) => r.name)).toEqual(['炼气', '筑基', '金丹', '元婴'])
    expect(draft.setting.items.map((i) => i.name)).toEqual(expect.arrayContaining(['青云印', '筑基丹', '血刀']))
    expect(draft.characters.map((c) => c.character.name)).toEqual(expect.arrayContaining(['张三', '李四', '王五']))
    expect(draft.characters.find((c) => c.character.name === '张三')?.character.profile.gender).toBe('男')
    expect(draft.characters.find((c) => c.character.name === '王五')?.character.moral).toBe('evil')
    expect(WorldDraftSchema.safeParse(draft).success).toBe(true)

    const project = createProject({
      id: 'w_parse_test', name: draft.name, setting: draft.setting,
      characters: draft.characters.map((c) => c.character),
      config: { startYear: draft.startYear, narrativeStyle: draft.narrativeStyle },
      startYear: draft.startYear, nowIso: '2026-01-01T00:00:00.000Z'
    })
    expect(project.state?.regions.length ?? 0).toBeGreaterThanOrEqual(3)
    expect(project.state?.characters.length ?? 0).toBeGreaterThanOrEqual(3)
  })

  it('极简描述也有至少一个区域与角色，保证可创建', () => {
    const draft = parseWorldDraftOffline('来一个赛博朋克世界，巨某公司控制霓虹城。')
    expect(draft.setting.regions.length).toBeGreaterThanOrEqual(1)
    expect(draft.characters.length).toBeGreaterThanOrEqual(1)
    expect(draft.narrativeStyle).toContain('科幻')
    expect(WorldDraftSchema.safeParse(draft).success).toBe(true)
  })

  it('模型输出优先于离线解析，失败时无损回退', async () => {
    const fake = (data: unknown): ModelGateway => ({
      defaultTemperature: 0.8,
      complete: vi.fn(),
      generateJSON: vi.fn(async () => ({ data, tokens: 100 })),
      testConnection: vi.fn(),
      dispose: vi.fn()
    }) as unknown as ModelGateway
    const model = await parseWorldDraftWithModel(SAMPLE, fake({
      name: 'AI 命名世界', startYear: 300,
      regions: [{ name: '天剑峰', danger: 7 }],
      factions: [{ name: '天剑宗', regionNames: ['天剑峰'] }],
      characters: [{ name: '陆离', gender: '男', age: 22, identity: '天剑宗弟子', personality: ['孤傲'], goals: ['问鼎剑道'] }],
      summary: 'AI 解析完成'
    }))
    expect(model.usedModel).toBe(true)
    expect(model.draft.name).toBe('AI 命名世界')
    expect(model.draft.startYear).toBe(300)
    expect(model.draft.setting.regions[0].name).toBe('天剑峰')
    expect(model.draft.setting.factions[0].regionIds).toEqual(['r_1'])
    expect(model.draft.characters[0].character.name).toBe('陆离')

    const broken = ({
      defaultTemperature: 0.8,
      complete: vi.fn(),
      generateJSON: vi.fn(async () => null),
      testConnection: vi.fn(),
      dispose: vi.fn()
    }) as unknown as ModelGateway
    const fallback = await parseWorldDraftWithModel(SAMPLE, broken)
    expect(fallback.usedModel).toBe(false)
    expect(fallback.draft.name).toBe('玄黄纪·灵脉之争')
  })

  it('支持基于既有草案增量修改', async () => {
    const base = parseWorldDraftOffline(SAMPLE)
    const fake = ({
      defaultTemperature: 0.8,
      complete: vi.fn(),
      generateJSON: vi.fn(async () => ({ data: { name: '新名·灵脉之争' }, tokens: 50 })),
      testConnection: vi.fn(),
      dispose: vi.fn()
    }) as unknown as ModelGateway
    const edited = await parseWorldDraftWithModel('把世界改名为新名·灵脉之争', fake, base)
    expect(edited.draft.name).toBe('新名·灵脉之争')
    expect(edited.draft.setting.regions.length).toBe(base.setting.regions.length)
    expect(edited.draft.characters.length).toBe(base.characters.length)
  })
})
