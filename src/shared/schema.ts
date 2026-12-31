// WorldWeaver 领域模型 + IPC DTO + LLM 输出的唯一事实来源（zod）。
// 对应 README 第 9 节数据模型草案；实现以本文件为准，零兼容策略：仅接受同 schemaVersion 数据。
import { z } from 'zod'

// ---------- 基础 ----------
export const ID = z.string().min(1)
export const Year = z.number().int()
export const SCHEMA_VERSION = 1

export const RegionStatus = z.enum(['normal', 'ruined', 'hidden', 'occupied'])
export const FactionStatus = z.enum(['active', 'declining', 'destroyed'])
export const PowerSystemStatus = z.enum(['intact', 'damaged', 'lost', 'fragmented'])
export const ItemCategory = z.enum(['artifact', 'pill', 'manual', 'material', 'other'])
export const ItemStatus = z.enum(['intact', 'destroyed', 'lost', 'sealed'])
export const Importance = z.union([
  z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)
])
export const AgentImportance = z.enum(['major', 'normal', 'minor'])
export const EventType = z.enum([
  'action', 'encounter', 'dialogue', 'conflict', 'breakthrough', 'acquire', 'forge',
  'destroy', 'faction', 'birth', 'death', 'worldchange', 'divine', 'summary'
])
export const EventVisibility = z.enum(['public', 'private', 'faction', 'divine'])
export const EventSource = z.enum(['simulation', 'divine'])
export const ChangeOp = z.enum(['set', 'add', 'remove', 'inc'])
export const DivineKind = z.enum([
  'fact', 'event', 'rule', 'character', 'item', 'faction', 'relation'
])
export type DivineKind = z.infer<typeof DivineKind>
export const DivineStatus = z.enum(['pending', 'applied', 'failed', 'reverted'])
export const EvolutionIntensity = z.enum(['conservative', 'balanced', 'radical'])
export const RerollBehavior = z.enum(['stay', 'rerollToFrontier'])
export const RunState = z.enum(['idle', 'running', 'paused'])

// ---------- 模拟配置 ----------
export const AutoPauseSchema = z.object({
  majorEvent: z.boolean().default(true),
  characterDeath: z.boolean().default(true),
  divine: z.boolean().default(true),
  budget: z.boolean().default(true),
  modelFailure: z.boolean().default(true)
})
export type AutoPause = z.infer<typeof AutoPauseSchema>

export const BudgetsSchema = z.object({
  perYearTokens: z.number().int().default(200_000),
  totalTokens: z.number().int().default(5_000_000),
  hardStop: z.boolean().default(true)
})
export type Budgets = z.infer<typeof BudgetsSchema>

export const SimulationConfigSchema = z.object({
  startYear: Year.default(1),
  seed: z.string().default('worldweaver'),
  rerollCount: z.number().int().default(0),
  rerollSalt: z.string().default(''),
  evolutionIntensity: z.union([EvolutionIntensity, z.number()]).default('balanced'),
  budgets: BudgetsSchema.default(() => BudgetsSchema.parse({})),
  narrativeStyle: z.string().default('古典仙侠，克制而有画面感'),
  autoPause: AutoPauseSchema.default(() => AutoPauseSchema.parse({})),
  rerollBehavior: RerollBehavior.default('stay'),
  // 上帝视角实时模拟：真实 1 秒对应的世界分钟数（默认 1 小时/秒）
  liveSpeed: z.number().positive().default(60)
})
export type SimulationConfig = z.infer<typeof SimulationConfigSchema>

/**
 * 配置局部更新补丁：Zod v4 的 `.partial()` 对带 `.default()` 的字段仍会注入默认值，
 * 会使未提及的设置项被静默重置，因此补丁 schema 显式使用纯 optional 字段。
 */
export const AutoPausePatchSchema = z.object({
  majorEvent: z.boolean().optional(),
  characterDeath: z.boolean().optional(),
  divine: z.boolean().optional(),
  budget: z.boolean().optional(),
  modelFailure: z.boolean().optional()
}).strict()
export const BudgetsPatchSchema = z.object({
  perYearTokens: z.number().int().optional(),
  totalTokens: z.number().int().optional(),
  hardStop: z.boolean().optional()
}).strict()
export const SimulationConfigPatchSchema = z.object({
  startYear: Year.optional(),
  seed: z.string().optional(),
  rerollCount: z.number().int().optional(),
  rerollSalt: z.string().optional(),
  evolutionIntensity: z.union([EvolutionIntensity, z.number()]).optional(),
  budgets: BudgetsPatchSchema.optional(),
  narrativeStyle: z.string().optional(),
  autoPause: AutoPausePatchSchema.optional(),
  rerollBehavior: RerollBehavior.optional(),
  liveSpeed: z.number().positive().optional()
}).strict()
export type SimulationConfigPatch = z.infer<typeof SimulationConfigPatchSchema>

// ---------- 世界设定（宏观） ----------
export const RegionSchema = z.object({
  id: ID,
  name: z.string(),
  description: z.string().default(''),
  terrain: z.string().optional(),
  resources: z.array(z.string()).default([]),
  danger: z.number().int().min(0).max(10).default(1),
  adjacency: z.array(ID).default([]),
  ownerFactionId: ID.optional(),
  status: RegionStatus.default('normal'),
  originEventId: ID.optional(),
  // 上帝视角平面坐标（0..1000）；首次进入实时模式时按邻接关系自动布局
  x: z.number().optional(),
  y: z.number().optional()
})
export type Region = z.infer<typeof RegionSchema>

export const FactionSchema = z.object({
  id: ID,
  name: z.string(),
  type: z.string().default('宗门'),
  description: z.string().default(''),
  goals: z.array(z.string()).default([]),
  regionIds: z.array(ID).default([]),
  leaderId: ID.optional(),
  memberIds: z.array(ID).default([]),
  resources: z.array(z.string()).default([]),
  relations: z.record(z.string(), z.number()).default({}),
  status: FactionStatus.default('active'),
  foundedYear: Year.optional(),
  destroyedYear: Year.optional(),
  destroyedByEventId: ID.optional(),
  originEventId: ID.optional()
})
export type Faction = z.infer<typeof FactionSchema>

export const PowerPathSchema = z.object({
  name: z.string(),
  description: z.string().optional()
})
export const RealmSchema = z.object({
  name: z.string(),
  rank: z.number().int(),
  description: z.string().optional(),
  powerLevel: z.number().optional(),
  lifespanYears: z.number().optional()
})
export const PowerSystemSchema = z.object({
  id: ID,
  name: z.string(),
  description: z.string().default(''),
  paths: z.array(PowerPathSchema).default([]),
  realms: z.array(RealmSchema).default([]),
  costs: z.array(z.string()).default([]),
  taboos: z.array(z.string()).default([]),
  status: PowerSystemStatus.default('intact'),
  originEventId: ID.optional(),
  historyEventIds: z.array(ID).default([])
})
export type PowerSystem = z.infer<typeof PowerSystemSchema>

export const ItemSchema = z.object({
  id: ID,
  name: z.string(),
  category: ItemCategory.default('other'),
  rarity: z.string().default('普通'),
  description: z.string().default(''),
  ability: z.string().optional(),
  cost: z.string().optional(),
  ownerCharacterId: ID.optional(),
  locationRegionId: ID.optional(),
  status: ItemStatus.default('intact'),
  createdByEventId: ID.optional(),
  destroyedByEventId: ID.optional(),
  originEventId: ID.optional()
})
export type Item = z.infer<typeof ItemSchema>

export const WorldSettingSchema = z.object({
  premise: z.string().default(''),
  calendar: z.object({ startYear: Year.default(1), eraName: z.string().optional() }).default(() => ({ startYear: 1 })),
  tone: z.string().default('宏大、克制、因果分明'),
  rules: z.array(z.string()).default([]),
  regions: z.array(RegionSchema).default([]),
  factions: z.array(FactionSchema).default([]),
  powerSystems: z.array(PowerSystemSchema).default([]),
  items: z.array(ItemSchema).default([])
})
export type WorldSetting = z.infer<typeof WorldSettingSchema>

// ---------- 角色 ----------
export const GoalSchema = z.object({
  text: z.string(),
  priority: z.number().int().default(1)
})
export const AbilitySchema = z.object({
  powerSystemId: ID.optional(),
  path: z.string().optional(),
  realmIndex: z.number().int().default(0),
  skills: z.array(z.string()).default([])
})
export const RelationValueSchema = z.object({
  affinity: z.number().default(0),
  trust: z.number().default(0),
  label: z.string().optional(),
  /** 是否已实际相识；缺省时按旧存档中存在关系记录视为已相识。 */
  met: z.boolean().optional()
})
export type RelationValue = z.infer<typeof RelationValueSchema>
export const CharacterStateSchema = z.object({
  alive: z.boolean().default(true),
  injury: z.string().optional(),
  lifespanYears: z.number().optional(),
  powerLevel: z.number().optional(),
  deathYear: Year.optional(),
  deathCause: z.string().optional(),
  tags: z.array(z.string()).default([])
})
/** 血脉谱系：仅记录可考的亲子关系，后代是否卷入故事由引擎随机与相识关系决定。 */
export const LineageSchema = z.object({
  parentIds: z.array(ID).default([]),
  childIds: z.array(ID).default([]),
  generation: z.number().int().min(1).default(1)
})
export const MemorySchema = z.object({
  knownEventIds: z.array(ID).default([]),
  privateNotes: z.array(z.string()).default([]),
  summary: z.string().default('')
})
/** 角色内在倾向：善/中立/恶，由角色设定或神谕权威改写，影响后续决策与对白。 */
export const MoralAlignment = z.enum(['good', 'neutral', 'evil'])
export type MoralAlignment = z.infer<typeof MoralAlignment>

export const AgentMetaSchema = z.object({
  enabled: z.boolean().default(true),
  importance: AgentImportance.default('normal'),
  /** 单个角色 Agent 的生成温度（0–2）；缺省时继承全局模型设置温度。 */
  temperature: z.number().min(0).max(2).optional()
})
export const CharacterProfileSchema = z.object({
  gender: z.string().optional(),
  age: z.number().optional(),
  birthYear: Year.optional(),
  appearance: z.string().optional(),
  identity: z.string().optional(),
  background: z.string().optional()
})
export const CharacterSchema = z.object({
  id: ID,
  name: z.string(),
  definitionRaw: z.string().default(''),
  profile: CharacterProfileSchema.default(() => CharacterProfileSchema.parse({})),
  personality: z.array(z.string()).default([]),
  /** 当前内心想法与心性倾向；设定与神谕均可改写（如「内心变坏」「幡然向善」）。 */
  mindset: z.string().default(''),
  moral: MoralAlignment.optional(),
  goals: z.array(GoalSchema).default([]),
  abilities: AbilitySchema.default(() => AbilitySchema.parse({})),
  affiliationId: ID.optional(),
  locationRegionId: ID.optional(),
  inventoryItemIds: z.array(ID).default([]),
  relations: z.record(z.string(), RelationValueSchema).default({}),
  state: CharacterStateSchema.default(() => CharacterStateSchema.parse({})),
  memory: MemorySchema.default(() => MemorySchema.parse({})),
  agent: AgentMetaSchema.default(() => AgentMetaSchema.parse({})),
  lineage: LineageSchema.default(() => LineageSchema.parse({})),
  // 实时模拟的连续位置与当前活动（随年度快照一起保存，回退时自动恢复）
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  activity: z.object({
    kind: z.string(),
    label: z.string(),
    targetCharacterId: ID.optional(),
    untilMinute: z.number().optional()
  }).optional()
})
export type Character = z.infer<typeof CharacterSchema>

/** 角色档案局部编辑补丁：仅允许编辑用户可配置项，禁止直接篡改生死、血脉与内存。 */
export const CharacterPatchSchema = z.object({
  name: z.string().min(1).optional(),
  definitionRaw: z.string().optional(),
  profile: z.object({
    gender: z.string().optional(),
    age: z.number().optional(),
    appearance: z.string().optional(),
    identity: z.string().optional(),
    background: z.string().optional()
  }).strict().optional(),
  personality: z.array(z.string()).optional(),
  mindset: z.string().optional(),
  moral: MoralAlignment.optional(),
  goals: z.array(GoalSchema).optional(),
  agent: z.object({
    enabled: z.boolean().optional(),
    importance: AgentImportance.optional(),
    temperature: z.number().min(0).max(2).optional()
  }).strict().optional(),
  state: z.object({
    lifespanYears: z.number().positive().optional()
  }).strict().optional()
}).strict()
export type CharacterPatch = z.infer<typeof CharacterPatchSchema>

// ---------- 运行时世界状态 ----------
export const WorldStateSchema = z.object({
  regions: z.array(RegionSchema).default([]),
  factions: z.array(FactionSchema).default([]),
  powerSystems: z.array(PowerSystemSchema).default([]),
  items: z.array(ItemSchema).default([]),
  characters: z.array(CharacterSchema).default([]),
  // 运行时生效的世界公理（初始来自 setting.rules，神谕可权威增改；不可变初始设定仍在 project.setting）
  rules: z.array(z.string()).default([])
})
export type WorldState = z.infer<typeof WorldStateSchema>

// ---------- 状态变更 / 事件 / 神谕 / 快照 ----------
export const StateChangeSchema = z.object({
  path: z.string().min(1),
  op: ChangeOp.default('set'),
  value: z.unknown().optional(),
  reason: z.string().optional()
})
export type StateChange = z.infer<typeof StateChangeSchema>

export const WorldEventSchema = z.object({
  id: ID,
  worldId: ID,
  year: Year,
  sequence: z.number().int(),
  dateLabel: z.string().optional(),
  worldMinute: z.number().int().optional(),
  type: EventType,
  importance: Importance.default(3),
  title: z.string(),
  summary: z.string().default(''),
  narrative: z.string().default(''),
  participantIds: z.array(ID).default([]),
  factionIds: z.array(ID).default([]),
  regionId: ID.optional(),
  causeEventIds: z.array(ID).default([]),
  effects: z.array(StateChangeSchema).default([]),
  visibility: EventVisibility.default('public'),
  source: EventSource.default('simulation'),
  commandId: ID.optional(),
  traceId: ID.optional()
})
export type WorldEvent = z.infer<typeof WorldEventSchema>

export const DivineIntentSchema = z.object({
  kind: DivineKind.default('fact'),
  hard: z.boolean().default(true),
  targetIds: z.array(ID).default([]),
  scope: z.string().optional(),
  duration: z.string().optional(),
  interpretation: z.string().default(''),
  action: z.string().optional(),
  changes: z.array(StateChangeSchema).default([]),
  eventTitle: z.string().optional(),
  eventNarrative: z.string().optional()
})
export type DivineIntent = z.infer<typeof DivineIntentSchema>

/** 独立神谕代理对单个角色的认知与影响分析（认知边界的核心载体）。 */
export const DivineCharacterImpactSchema = z.object({
  /** 角色 ID 或角色名（执行时归一化为 ID）。 */
  characterId: ID,
  /** 该角色是否知晓本条神谕及其事实；false 表示绝不写入其记忆与 knownEventIds。 */
  knows: z.boolean().default(true),
  /** 仅注入该角色自身的私有记忆（其他角色不可见）。 */
  memory: z.string().optional(),
  /** 改写该角色当前的内心想法/心性。 */
  mindset: z.string().optional(),
  moral: MoralAlignment.optional(),
  /** 为该角色追加的状态标签。 */
  tags: z.array(z.string()).default([]),
  /** 针对该角色的其他合法权威状态变更。 */
  changes: z.array(StateChangeSchema).default([])
})
export type DivineCharacterImpact = z.infer<typeof DivineCharacterImpactSchema>

/** 独立神谕代理的完整分析结果；所有 StateChange 仍须由 shared 引擎权威归约。 */
export const DivineAnalysisSchema = z.object({
  interpretation: z.string().default(''),
  eventTitle: z.string().default(''),
  eventNarrative: z.string().default(''),
  /** 是否所有在世角色都知晓此事件；false 时严格按 characters[].knows 分配认知。 */
  publicKnowledge: z.boolean().default(true),
  action: z.string().optional(),
  kind: DivineKind.optional(),
  changes: z.array(StateChangeSchema).default([]),
  characters: z.array(DivineCharacterImpactSchema).default([])
})
export type DivineAnalysis = z.infer<typeof DivineAnalysisSchema>

export const DivineCommandSchema = z.object({
  id: ID,
  rawText: z.string(),
  year: Year,
  createdAt: z.string(),
  status: DivineStatus.default('pending'),
  intent: DivineIntentSchema.optional(),
  eventIds: z.array(ID).default([]),
  error: z.string().optional()
})
export type DivineCommand = z.infer<typeof DivineCommandSchema>

export const SnapshotSchema = z.object({
  year: Year,
  eventCursor: z.number().int(),
  rngState: z.string().default(''),
  stateHash: z.string(),
  state: WorldStateSchema
})
export type Snapshot = z.infer<typeof SnapshotSchema>

export const WorldStatsSchema = z.object({
  totalTokens: z.number().int().default(0),
  totalCalls: z.number().int().default(0),
  tokensByYear: z.record(z.string(), z.number()).default({}),
  callsByYear: z.record(z.string(), z.number()).default({}),
  eventsByYear: z.record(z.string(), z.number()).default({})
})
export type WorldStats = z.infer<typeof WorldStatsSchema>

export const WorldProjectSchema = z.object({
  schemaVersion: z.number().int().default(SCHEMA_VERSION),
  id: ID,
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  config: SimulationConfigSchema.default(() => SimulationConfigSchema.parse({})),
  setting: WorldSettingSchema.default(() => WorldSettingSchema.parse({})),
  frontier: Year.default(0),
  startYear: Year.default(1),
  stats: WorldStatsSchema.default(() => WorldStatsSchema.parse({})),
  state: WorldStateSchema.optional()
})
export type WorldProject = z.infer<typeof WorldProjectSchema>

/** 落盘的 project.json（不含大体积 state；state 单独存 state.json）。 */
export const ProjectMetaSchema = WorldProjectSchema.extend({
  state: z.never().optional()
})
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>

// ---------- 模型提案（LLM / 规则适配器共同产出，均为“意图”，不直接改状态） ----------
export const ActorAction = z.enum([
  'move', 'cultivate', 'social', 'explore', 'rest', 'attack', 'forge', 'trade', 'faction', 'idle'
])
export const ActorProposalSchema = z.object({
  characterId: ID,
  action: ActorAction.default('idle'),
  targetRegionId: ID.optional(),
  targetCharacterId: ID.optional(),
  targetFactionId: ID.optional(),
  text: z.string().default(''),
  confidence: z.number().optional()
})
export type ActorProposal = z.infer<typeof ActorProposalSchema>

export const ActorDecisionsSchema = z.object({
  proposals: z.array(ActorProposalSchema).default([])
})
export type ActorDecisions = z.infer<typeof ActorDecisionsSchema>

export const NarratorResultSchema = z.object({
  title: z.string().default(''),
  summary: z.string().default(''),
  narrative: z.string().default(''),
  importance: Importance.optional()
})
export type NarratorResult = z.infer<typeof NarratorResultSchema>

// ---------- IPC 通用信封 ----------
export const IpcOkSchema = z.object({ ok: z.literal(true), data: z.unknown().optional() })
export const IpcErrSchema = z.object({ ok: z.literal(false), error: z.string() })
export type IpcResult<T = unknown> = { ok: true; data?: T } | { ok: false; error: string }
