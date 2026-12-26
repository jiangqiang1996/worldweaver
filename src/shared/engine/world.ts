// 世界/项目工厂：从宏观设定 + 角色创建初始状态与项目聚合。
import {
  WorldProjectSchema,
  WorldStateSchema,
  SCHEMA_VERSION
} from '../schema'
import type {
  Character, SimulationConfig, WorldProject, WorldSetting, WorldState
} from '../schema'

/** 由不可变初始设定 + 角色生成运行时世界状态（rules 初始来自设定公理）。 */
export function createWorldState(setting: WorldSetting, characters: Character[]): WorldState {
  return WorldStateSchema.parse({
    regions: setting.regions,
    factions: setting.factions,
    powerSystems: setting.powerSystems,
    items: setting.items,
    characters,
    rules: setting.rules
  })
}

export interface NewProjectInput {
  id: string
  name: string
  setting: WorldSetting
  characters: Character[]
  config?: Partial<SimulationConfig>
  startYear?: number
  nowIso: string
}

/** 创建一个新世界项目；初始前沿 = startYear - 1（尚未模拟任何年份）。 */
export function createProject(input: NewProjectInput): WorldProject {
  const startYear = input.startYear ?? input.setting.calendar?.startYear ?? 1
  const state = createWorldState(input.setting, input.characters)
  const config = { ...(input.config ?? {}), startYear } as SimulationConfig

  return WorldProjectSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    id: input.id,
    name: input.name,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
    config,
    setting: input.setting,
    frontier: startYear - 1,
    startYear,
    stats: { totalTokens: 0, totalCalls: 0, tokensByYear: {}, eventsByYear: {} },
    state
  })
}

/** 项目元数据（落盘 project.json，不含大体积 state）。 */
export function toProjectMeta(project: WorldProject): Omit<WorldProject, 'state'> {
  const { state: _state, ...meta } = project
  return meta
}
