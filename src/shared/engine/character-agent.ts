// 角色 Agent 契约（世界观原则：角色的任何行为都由 AI 控制，每个角色本质是一个独立 dsh agent）。
// 主进程为每个角色装配独立的 DeepSeek Harness 代理：角色档案、记忆、目标与按角色绑定模型构成 persona；
// shared 引擎只依据这些 Agent 输出校验并结算状态，绝不替角色发明行为或填充规则对白。
import type { ActorProposal, Character, WorldEvent, WorldState } from '../schema'
import { getCharacter, getRegion, realmName, relationsList } from './selectors'
import { isAcquainted } from './lineage'

export interface CharacterSelfView {
  characterId: string
  name: string
  definitionRaw: string
  identity: string
  personality: string[]
  mindset: string
  moral?: string
  goals: string[]
  realm: string
  locationRegionId?: string
  affiliationId?: string
  injury?: string
  inventory: string[]
  relations: Array<{ id: string; name: string; affinity: number; label?: string }>
  /** 角色自己确实知道的公开事件标题与私有记忆；严禁注入其未知信息。 */
  knownEvents: string[]
  privateNotes: string[]
  /** 角色 Agent 的独立温度；未配置则继承其绑定模型全局温度。 */
  temperature?: number
  /** 按角色绑定的模型引用（providerId:modelId），仅用于代理身份辨识。 */
  bindingModelId?: string
}

export interface OtherCharacterView {
  id: string
  name: string
  identity: string
  personality: string[]
  realm: string
  locationRegionId?: string
  affiliationId?: string
  alive: boolean
  affinity: number
  acquainted: boolean
}

export interface CharacterAgentContext {
  year: number
  narrativeStyle: string
  rules: string[]
  regions: Array<{ id: string; name: string; status: string; danger: number; adjacency: string[] }>
  self: CharacterSelfView
  others: OtherCharacterView[]
  /** 角色记忆中最近事件的标题（认知边界内）。 */
  recentEvents: string[]
}

export interface LiveCharacterDecisionContext extends CharacterAgentContext {
  dateLabel: string
  worldMinute: number
  currentRegionName: string
  position: { x: number; y: number }
  nearby: Array<{
    id: string
    name: string
    x: number
    y: number
    regionId?: string
    affinity: number
    acquainted: boolean
    busy: boolean
  }>
  allowedKinds: ReadonlyArray<'move' | 'gather' | 'cultivate' | 'explore' | 'rest'>
}

export interface LiveCharacterIntent {
  kind: 'move' | 'gather' | 'cultivate' | 'explore' | 'rest'
  /** 角色自己给出的简短行动标题（不超过 20 字）。 */
  label: string
  /** kind === 'move' 时必须是当前所在地的邻接区域之一。 */
  targetRegionId?: string
  /** kind === 'gather' 时指定想寻访的在世角色。 */
  targetCharacterId?: string
}

export interface DialogueTurnContext extends CharacterAgentContext {
  partner: CharacterSelfView
  regionName: string
  topic: string
  affinity: number
  acquainted: boolean
  sameFaction: boolean
  /** 本场对话此前已说出的句子（含自己与对方），保证上下文连续。 */
  history: string[]
  /** 本轮是第几句；首轮为 0。 */
  turnIndex: number
}

export interface CharacterSpeech {
  text: string
  /** 本句对白体现的对对方态度变化，由角色 Agent 自报，引擎钳制到 [-5, 5]。 */
  affinityDelta?: number
  /** 角色自行决定是否继续这场对话；默认 false。 */
  continueConversation?: boolean
}

export interface CharacterAgentPort {
  /** 年度自主行动意图；返回 null 表示该角色 Agent 不可用，引擎不得用规则冒充。 */
  decideAnnual(ctx: CharacterAgentContext): Promise<{ proposal: ActorProposal; tokens?: number } | null>
  /** 实时层的移动 / 寻访 / 就地行动意图。 */
  decideLive(ctx: LiveCharacterDecisionContext): Promise<{ intent: LiveCharacterIntent; tokens?: number } | null>
  /** 以该角色自己的 Agent 身份说出一句对白。 */
  speak(ctx: DialogueTurnContext): Promise<{ speech: CharacterSpeech; tokens?: number } | null>
}

/** 角色 Agent 不可用或输出非法时抛出，由编排层显式暂停而不是静默降级。 */
export class CharacterAgentUnavailableError extends Error {
  constructor(readonly characterId: string, readonly characterName: string, reason: string) {
    super(`角色「${characterName}」的 AI Agent 输出不可用：${reason}`)
    this.name = 'CharacterAgentUnavailableError'
  }
}

// ---------- 世界状态 → 单个角色 Agent 可见上下文（严格认知边界） ----------

function selfViewOf(state: WorldState, ch: Character, eventsById: Map<string, string>, bindingModelId?: string): CharacterSelfView {
  const knownEvents = ch.memory.knownEventIds
    .slice(-12)
    .map(id => eventsById.get(id))
    .filter((t): t is string => !!t)
  return {
    characterId: ch.id,
    name: ch.name,
    definitionRaw: ch.definitionRaw,
    identity: ch.profile.identity ?? '',
    personality: ch.personality,
    mindset: ch.mindset ?? '',
    ...(ch.moral ? { moral: ch.moral } : {}),
    goals: ch.goals.map(g => g.text),
    realm: realmName(ch, state),
    locationRegionId: ch.locationRegionId,
    affiliationId: ch.affiliationId,
    injury: ch.state.injury,
    inventory: ch.inventoryItemIds.map(id => state.items.find(i => i.id === id)?.name ?? id),
    relations: relationsList(ch).map(r => ({
      id: r.targetId,
      name: getCharacter(state, r.targetId)?.name ?? r.targetId,
      affinity: r.affinity,
      ...(r.label ? { label: r.label } : {})
    })),
    knownEvents,
    privateNotes: ch.memory.privateNotes.slice(-8),
    ...(typeof ch.agent.temperature === 'number' ? { temperature: ch.agent.temperature } : {}),
    ...(bindingModelId ? { bindingModelId } : {})
  }
}

function otherViewOf(state: WorldState, self: Character, other: Character): OtherCharacterView {
  return {
    id: other.id,
    name: other.name,
    identity: other.profile.identity ?? '',
    personality: other.personality,
    realm: realmName(other, state),
    locationRegionId: other.locationRegionId,
    affiliationId: other.affiliationId,
    alive: other.state.alive,
    affinity: self.relations?.[other.id]?.affinity ?? 0,
    acquainted: isAcquainted(self, other)
  }
}

export function buildCharacterContext(
  state: WorldState,
  events: ReadonlyArray<{ id: string; title: string } | WorldEvent>,
  characterId: string,
  year: number,
  narrativeStyle = ''
): CharacterAgentContext {
  const ch = getCharacter(state, characterId)
  if (!ch) throw new Error(`角色 ${characterId} 不存在`)
  const eventsById = new Map(events.map(e => [e.id, e.title]))
  const self = selfViewOf(state, ch, eventsById)
  const others = state.characters.filter(o => o.id !== ch.id).map(o => otherViewOf(state, ch, o))
  return {
    year,
    narrativeStyle,
    rules: state.rules ?? [],
    regions: state.regions.map(r => ({
      id: r.id, name: r.name, status: r.status, danger: r.danger, adjacency: r.adjacency
    })),
    self,
    others,
    recentEvents: self.knownEvents.slice(-6)
  }
}

export function buildDialogueContext(
  state: WorldState,
  events: ReadonlyArray<{ id: string; title: string } | WorldEvent>,
  aId: string,
  bId: string,
  year: number,
  regionName: string,
  topic: string,
  history: string[],
  turnIndex: number,
  narrativeStyle = ''
): DialogueTurnContext {
  const base = buildCharacterContext(state, events, aId, year, narrativeStyle)
  const a = getCharacter(state, aId)
  const b = getCharacter(state, bId)
  if (!a || !b) throw new Error(`对话角色不存在: ${aId} / ${bId}`)
  const eventsById = new Map(events.map(e => [e.id, e.title]))
  const affinity = a.relations?.[bId]?.affinity ?? 0
  return {
    ...base,
    partner: selfViewOf(state, b, eventsById),
    regionName,
    topic,
    affinity,
    acquainted: isAcquainted(a, b),
    sameFaction: !!a.affiliationId && a.affiliationId === b.affiliationId,
    history,
    turnIndex
  }
}

export function buildLiveContext(
  state: WorldState,
  events: ReadonlyArray<{ id: string; title: string } | WorldEvent>,
  characterId: string,
  clock: { year: number; dateLabel: string; totalMinutes: number },
  position: { x: number; y: number },
  nearby: LiveCharacterDecisionContext['nearby'],
  narrativeStyle = ''
): LiveCharacterDecisionContext {
  const base = buildCharacterContext(state, events, characterId, clock.year, narrativeStyle)
  const ch = getCharacter(state, characterId)
  return {
    ...base,
    dateLabel: clock.dateLabel,
    worldMinute: clock.totalMinutes,
    currentRegionName: getRegion(state, ch?.locationRegionId)?.name ?? '此地',
    position,
    nearby,
    allowedKinds: ['move', 'gather', 'cultivate', 'explore', 'rest']
  }
}
