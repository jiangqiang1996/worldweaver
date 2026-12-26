// 一键示例世界：满足 AC-1 的最小自洽仙侠设定（3 区域 / 2 势力 / 1 修炼体系 / 3 宝物）
// 与三段示例角色自然语言。离线可玩，也作为创建向导的预填模板。
import type { WorldSetting } from '../schema'

export function defaultSetting(): WorldSetting {
  return {
    premise: '一个仙侠世界，正道青云宗与邪道血刀门为灵脉与旧怨相争，后山禁地藏有上古秘辛。',
    calendar: { startYear: 100, eraName: '玄黄' },
    tone: '古典仙侠，因果分明，克制而有画面感',
    rules: ['天道有常，境界不可贸然越境', '生死有命，因果不虚'],
    regions: [
      {
        id: 'r_1', name: '青云山', description: '青云宗山门所在，灵脉绵延，主峰云雾缭绕。',
        terrain: '山地', resources: ['灵脉', '云雾茶'], danger: 2, adjacency: ['r_2', 'r_3'],
        ownerFactionId: 'f_1', status: 'normal'
      },
      {
        id: 'r_2', name: '后山禁地', description: '青云宗后山封禁之地，传闻有上古遗迹与凶阵。',
        terrain: '山谷', resources: ['灵石'], danger: 5, adjacency: ['r_1'],
        ownerFactionId: 'f_1', status: 'normal'
      },
      {
        id: 'r_3', name: '东海之滨', description: '血刀门势力范围，海港与荒滩交错，杀气深重。',
        terrain: '海岸', resources: ['海盐', '寒铁'], danger: 3, adjacency: ['r_1'],
        ownerFactionId: 'f_2', status: 'normal'
      }
    ],
    factions: [
      {
        id: 'f_1', name: '青云宗', type: '宗门', description: '正道领袖，门规森严，以御剑与心法见长。',
        goals: ['维护正道', '守护青云灵脉'], regionIds: ['r_1'], leaderId: 'c_1',
        memberIds: ['c_1', 'c_2'], resources: ['青云印'], relations: { f_2: -50 }, status: 'active'
      },
      {
        id: 'f_2', name: '血刀门', type: '宗门', description: '邪道巨擘，功法霸道，常年觊觎青云山灵脉。',
        goals: ['扩张势力', '夺取青云灵脉'], regionIds: ['r_3'], leaderId: 'c_3',
        memberIds: ['c_3'], resources: ['血刀'], relations: { f_1: -50 }, status: 'active'
      }
    ],
    powerSystems: [
      {
        id: 'ps_1', name: '修仙体系', description: '炼气、筑基、金丹、元婴，循序渐进。',
        paths: [{ name: '剑道' }, { name: '血刀' }],
        realms: [
          { name: '炼气', rank: 0, powerLevel: 10, lifespanYears: 120 },
          { name: '筑基', rank: 1, powerLevel: 30, lifespanYears: 200 },
          { name: '金丹', rank: 2, powerLevel: 70, lifespanYears: 500 },
          { name: '元婴', rank: 3, powerLevel: 150, lifespanYears: 1000 }
        ],
        costs: ['突破需灵气与心境'], taboos: ['不可越境强冲'], status: 'intact', historyEventIds: []
      }
    ],
    items: [
      {
        id: 'i_1', name: '青云印', category: 'artifact', rarity: '宝品',
        description: '青云宗镇山之宝，印玺一方，可镇灵脉气运。', ability: '镇压气运、护山结界',
        ownerCharacterId: 'c_1', locationRegionId: 'r_1', status: 'intact'
      },
      {
        id: 'i_2', name: '血刀', category: 'artifact', rarity: '宝品',
        description: '血刀门邪兵，饮血越多锋芒越盛。', ability: '血光斩、噬血',
        ownerCharacterId: 'c_3', locationRegionId: 'r_1', status: 'intact'
      },
      {
        id: 'i_3', name: '筑基丹', category: 'pill', rarity: '上品',
        description: '辅助筑基的灵丹，青云宗所炼。', ability: '提升筑基成功率',
        ownerCharacterId: 'c_2', locationRegionId: 'r_1', status: 'intact'
      }
    ]
  }
}

export function sampleCharacterTexts(): string[] {
  return [
    '张三，男，三十岁，外貌俊朗沉稳，青云宗大弟子，性格沉稳、重情义，目标是精进修为、守护宗门。',
    '李四，女，二十五岁，容貌秀丽机灵，青云宗弟子，性格活泼、机灵，目标是筑基成功、辅佐师兄。',
    '王五，男，三十五岁，面容凶悍，血刀门高手，此刻正现身青云山挑衅，性格凶狠、好斗，目标是踏平青云宗、夺取灵脉。'
  ]
}
