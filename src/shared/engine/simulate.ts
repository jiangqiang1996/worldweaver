// 年度模拟纯核心（FR-4 / 10.1）：感知 -> 行动意图 -> 碰撞裁定 -> 状态变更 -> 事件 -> 记忆 -> 演化 -> 提交。
// 所有随机性来自注入的 Rng，所有 id 来自注入/确定性 idGen；不访问 fs/网络/时钟。
// AI-only 模式（requireCharacterAgents）下每个在世角色的行为都由其独立 Agent 产生；
// 引擎只做合法性校验与状态结算，绝不用规则/随机替角色发明行动或对白。
import type { Rng } from '../rng'
import type { CharacterAgentContext } from './character-agent'
import { hashState } from '../hash'
import { computeIdWatermark, createIdGenerator, type IdGenerator } from '../ids'
import type {
  ActorProposal, Character, SimulationConfig, StateChange, WorldEvent, WorldState
} from '../schema'
import { WorldEventSchema } from '../schema'
import {
  addChange, applyOne, cloneState, incChange, removeChange, setChange,
  type RejectRecord
} from './reducer'
import {
  getCharacter, getFaction, getItem, getPowerSystem, getRegion,
  powerScore, realmName, realmRank, relationsList
} from './selectors'
import { executeDivine, type DivineExecution } from './divine'
import type { DivineAnalysis } from '../schema'
import { effectiveLifespan, isAcquainted, isKin, planBirth } from './lineage'

export interface PendingDivine {
  commandId: string
  rawText: string
  createdAt: string
}

export interface NarrateRequest {
  year: number
  eventType: string
  title: string
  summary: string
  state: WorldState
  participants: Character[]
}

/** 角色决策上下文：只携带角色自身可知信息，杜绝模型给角色“开天眼”。 */
export interface ActionContext {
  year: number
  narrativeStyle: string
  rules: string[]
  regions: Array<{ id: string; name: string; status: string; danger: number; adjacency: string[] }>
  actors: Array<{
    characterId: string
    name: string
    identity: string
    personality: string[]
    /** 当前内心想法与善恶倾向；神谕/设定改写后即时进入角色决策上下文。 */
    mindset?: string
    moral?: string
    goals: string[]
    realm: string
    locationRegionId?: string
    affiliationId?: string
    injury?: string
    inventory: string[]
    relations: Array<{ id: string; name: string; affinity: number; label?: string }>
    knownEvents: string[]
    /** 角色 Agent 的独立温度；未配置则继承全局模型温度。 */
    temperature?: number
  }>
  /** 每个在世角色独立 Agent 的专属上下文（AI-only 模式必填）。 */
  characterContexts?: CharacterAgentContext[]
}

export interface DivineContext {
  year: number
  rawText: string
  state: WorldState
}

/** 独立神谕代理的调用入参（与决策/叙事代理隔离）。 */
export interface DivineAnalysisContext extends DivineContext {
  eventId?: string
  /** 助手联网搜索得到的参考资料，仅注入神谕分析代理，不写入神谕原文。 */
  extraContext?: string
}

/** 模型端口：主进程用 DeepSeek Harness / AI SDK 实现；测试与离线用规则引擎兜底（不传 model）。 */
export interface ModelPort {
  decideActions?(ctx: ActionContext): Promise<{ proposals: ActorProposal[]; tokens?: number } | null>
  narrate?(req: NarrateRequest): Promise<{
    title?: string
    summary?: string
    narrative?: string
    tokens?: number
  } | null>
  /** 独立代理逐角色分析神谕影响与认知边界；仍由 executeDivine 权威归约。 */
  divineAnalyze?(ctx: DivineAnalysisContext): Promise<{ analysis: DivineAnalysis; tokens?: number } | null>
}

export interface SimYearInput {
  worldId: string
  year: number
  state: WorldState
  events: WorldEvent[]
  config: SimulationConfig
  rng: Rng
  idGen?: IdGenerator
  divine?: PendingDivine[]
  model?: ModelPort
  /** AI-only 模式：角色行动与相遇必须来自其独立 Agent，失败时显式记录而不降级为规则行为。 */
  requireCharacterAgents?: boolean
  /** 为指定在世角色构造独立 Agent 上下文（仅 AI-only 模式使用）。 */
  buildCharacterContexts?: (state: WorldState, history: WorldEvent[], characterIds: string[], year: number) => CharacterAgentContext[]
  /** 实时模式跨年结算：跳过年度移动与碰撞（已由实时层在年内完成），仅结算年龄/突破/演化/神谕等。 */
  skipActionAndCollision?: boolean
}

export interface SimYearResult {
  year: number
  state: WorldState
  events: WorldEvent[]
  changes: StateChange[]
  divineResults: DivineExecution[]
  appliedCommandIds: string[]
  failedDivine: Array<{ commandId: string; error: string }>
  tokensUsed: number
  calls: number
  modelFailures: number
  autoPauseReasons: string[]
  eventCursor: number
  rngState: string
  stateHash: string
  rejectedChanges: RejectRecord[]
}

const clampAffinity = (n: number) => Math.max(-100, Math.min(100, n))

/** 演化强度对社交涌现的调节；balanced 保持 1（与既有确定性基线完全一致）。 */
function socialIntensity(intensity: SimulationConfig['evolutionIntensity']): number {
  if (intensity === 'conservative') return 0.7
  if (intensity === 'radical') return 1.45
  return 1
}

function uniq<T>(arr: T[]): T[] {
  return Array.from(new Set(arr))
}

/** 占位事件 id：提交事件时由 commit 替换为真实 id（用于 destroyedByEventId 等自引用因果字段）。 */
const EVENT_ID_PLACEHOLDER = '__EVENT_ID__'
function resolvePlaceholders(value: unknown, eventId: string): unknown {
  if (typeof value === 'string') return value === EVENT_ID_PLACEHOLDER ? eventId : value
  if (Array.isArray(value)) return value.map((v) => resolvePlaceholders(v, eventId))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = resolvePlaceholders(v, eventId)
    }
    return out
  }
  return value
}

export async function simulateYear(input: SimYearInput): Promise<SimYearResult> {
  const { worldId, year, config, rng, model } = input
  let draft = cloneState(input.state)
  const rejected: RejectRecord[] = []
  const newEvents: WorldEvent[] = []
  const divineResults: DivineExecution[] = []
  const appliedCommandIds: string[] = []
  const failedDivine: Array<{ commandId: string; error: string }> = []
  const autoPauseReasons: string[] = []
  let tokensUsed = 0
  let calls = 0
  let modelFailures = 0

  const idGen: IdGenerator =
    input.idGen ??
    createIdGenerator(
      computeIdWatermark(
        [draft.characters, draft.factions, draft.regions, draft.powerSystems, draft.items],
        input.events
      )
    )

  let seq = input.events.reduce((m, e) => Math.max(m, e.sequence), 0)

  const mut = (change: StateChange): boolean => {
    const err = applyOne(draft, change, false)
    if (err) {
      rejected.push({ change, error: err })
      return false
    }
    return true
  }

  /** 以引擎校验后的 effects 提交一条年度事件；事件 id/序号在此统一分配。 */
  const commit = (partial: {
    type: WorldEvent['type']
    title: string
    summary?: string
    narrative?: string
    importance?: number
    participantIds?: string[]
    factionIds?: string[]
    regionId?: string
    causeEventIds?: string[]
    effects?: StateChange[]
    visibility?: WorldEvent['visibility']
    source?: WorldEvent['source']
    dateLabel?: string
  }): WorldEvent | null => {
    seq += 1
    const eventId = idGen('evt')
    const applied: StateChange[] = []
    for (const c of partial.effects ?? []) {
      const resolved: StateChange = { ...c, value: resolvePlaceholders(c.value, eventId) }
      if (mut(resolved)) applied.push(resolved)
    }
    const event = WorldEventSchema.parse({
      id: eventId,
      worldId,
      year,
      sequence: seq,
      dateLabel: partial.dateLabel,
      type: partial.type,
      importance: partial.importance ?? 3,
      title: partial.title,
      summary: partial.summary ?? '',
      narrative: partial.narrative ?? partial.summary ?? '',
      participantIds: partial.participantIds ?? [],
      factionIds: partial.factionIds ?? [],
      regionId: partial.regionId,
      causeEventIds: partial.causeEventIds ?? [],
      effects: applied,
      visibility: partial.visibility ?? 'public',
      source: partial.source ?? 'simulation'
    })
    newEvents.push(event)
    return event
  }

  /** 在历史 + 本年新事件中寻找与给定角色相关的最近事件，构建因果链。 */
  const findCause = (ids: string[]): string[] => {
    const all = [...input.events, ...newEvents]
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i]
      if (e.participantIds.some((p) => ids.includes(p))) return [e.id]
      if (ids.some((id) => e.factionIds.includes(id))) return [e.id]
    }
    return []
  }

  // ---- 1. 神谕阶段：最早安全点（年度事务开头），独立代理逐角色分析后权威生效 ----
  for (const cmd of input.divine ?? []) {
    const eventId = idGen('evt')
    const dseq = seq + 1
    const dctx = { worldId, year, sequence: dseq, eventId, idGen }
    let agentAnalysis: DivineAnalysis | undefined
    if (model?.divineAnalyze) {
      try {
        const analyzed = await model.divineAnalyze({ year, rawText: cmd.rawText, state: draft, eventId })
        calls += 1
        if (analyzed?.tokens) tokensUsed += analyzed.tokens
        if (analyzed?.analysis) agentAnalysis = analyzed.analysis
        else modelFailures += 1
      } catch {
        // 独立代理不可用：离线规则分析器兜底，任何神谕仍权威生效且留痕
        modelFailures += 1
      }
    }
    const exec = executeDivine(draft, cmd.rawText, cmd.commandId, { ...dctx, analysis: agentAnalysis })
    divineResults.push(exec)
    if (exec.ok && exec.event) {
      draft = exec.state
      seq = dseq
      newEvents.push(exec.event)
      appliedCommandIds.push(cmd.commandId)
    } else {
      failedDivine.push({ commandId: cmd.commandId, error: exec.error ?? '神谕生效失败' })
    }
  }

  // ---- 2. 年首结算：年龄 / 寿元 ----
  for (const ch of draft.characters) {
    if (!ch.state.alive) continue
    if (typeof ch.profile.birthYear === 'number') {
      mut(setChange(`characters.${ch.id}.profile.age`, year - ch.profile.birthYear, '年度增龄'))
    } else if (typeof ch.profile.age === 'number') {
      mut(incChange(`characters.${ch.id}.profile.age`, 1, '年度增龄'))
    }
    const age =
      typeof ch.profile.age === 'number'
        ? ch.profile.age
        : ch.profile.birthYear
          ? year - ch.profile.birthYear
          : undefined
    const lifespan = effectiveLifespan(ch, draft)
    if (age !== undefined && lifespan && age >= lifespan) {
      commit({
        type: 'death',
        importance: 4,
        title: `${ch.name}寿元耗尽，坐化而去`,
        summary: `${ch.name}享年约${age}岁，寿元已尽。`,
        narrative: `岁月不饶人，${ch.name}的寿元在这一年走到尽头。${age}载修行，终成一抔黄土。`,
        participantIds: [ch.id],
        causeEventIds: findCause([ch.id]),
        effects: [
          setChange(`characters.${ch.id}.state.alive`, false, '寿元耗尽'),
          setChange(`characters.${ch.id}.state.deathYear`, year, '寿元耗尽'),
          setChange(`characters.${ch.id}.state.deathCause`, '寿元耗尽', '寿元耗尽'),
          setChange(`characters.${ch.id}.state.injury`, '寿元耗尽而终', '死亡')
        ],
        visibility: 'public'
      })
    } else if (age !== undefined && lifespan && age >= lifespan * 0.8 && rng.chance(0.04)) {
      commit({
        type: 'death',
        importance: 3,
        title: `${ch.name}染疾而终`,
        summary: `${ch.name}年约${age}岁，积劳成疾，未能熬过这一年。`,
        narrative: `入秋之后，${ch.name}身子渐衰，药石罔效，终在第 ${year} 年病榻上合了眼。`,
        participantIds: [ch.id],
        causeEventIds: findCause([ch.id]),
        effects: [
          setChange(`characters.${ch.id}.state.alive`, false, '病故'),
          setChange(`characters.${ch.id}.state.deathYear`, year, '病故'),
          setChange(`characters.${ch.id}.state.deathCause`, '病故', '病故'),
          setChange(`characters.${ch.id}.state.injury`, '病故', '死亡')
        ],
        visibility: 'public'
      })
    }
  }

  // ---- 2.5 血脉延续：相识且有情分的角色可能诞下后代，也可能终无子嗣 ----
  if (!input.skipActionAndCollision) {
    const birth = planBirth({ state: draft, year, rng, idGen, evolutionIntensity: config.evolutionIntensity })
    if (birth) {
      commit({
        type: 'birth',
        importance: 3,
        title: birth.title,
        summary: birth.summary,
        narrative: birth.narrative,
        participantIds: [birth.child.id, ...birth.parents.map((p) => p.id)],
        regionId: birth.child.locationRegionId,
        factionIds: [birth.child.affiliationId].filter(Boolean) as string[],
        causeEventIds: findCause(birth.parents.map((p) => p.id)),
        effects: birth.effects,
        visibility: 'public'
      })
    }
  }

  // ---- 3. 角色自主行动：AI-only 模式下每个角色由其独立 Agent 决定；引擎只校验并结算 ----
  const strict = input.requireCharacterAgents === true
  const aliveChars = input.skipActionAndCollision
    ? []
    : draft.characters.filter((c) => c.state.alive && c.agent.enabled)
  const proposalByChar = new Map<string, ActorProposal>()
  const encounterBias = new Map<string, { targetId: string; hostile: boolean }>()
  let boostForge = false
  let forgeCharacterId: string | undefined

  const applyProposal = (ch: Character, proposal: ActorProposal) => {
    if (proposal.action === 'move' && proposal.targetRegionId) {
      mut(setChange(`characters.${ch.id}.locationRegionId`, proposal.targetRegionId, '自主择路'))
      return
    }
    if (proposal.action === 'social' || proposal.action === 'attack') {
      if (proposal.targetCharacterId && getCharacter(draft, proposal.targetCharacterId)?.state.alive) {
        encounterBias.set(ch.id, { targetId: proposal.targetCharacterId, hostile: proposal.action === 'attack' })
      }
      if (proposal.text) {
        commit({
          type: 'action',
          importance: 2,
          title: `${ch.name}有意${proposal.text}`,
          summary: proposal.text,
          narrative: `${ch.name}打定主意：${proposal.text}`,
          participantIds: [ch.id],
          regionId: ch.locationRegionId,
          causeEventIds: findCause([ch.id]),
          visibility: 'private'
        })
      }
      return
    }
    if (proposal.action === 'forge') {
      boostForge = true
      forgeCharacterId = ch.id
    }
    // 修炼 / 突破：由角色 Agent 主动选择 cultivate 才尝试突破，结果仍由引擎裁定
    if (proposal.action === 'cultivate') {
      const ps = getPowerSystem(draft, ch.abilities.powerSystemId)
      const maxRank = ps && ps.realms.length > 0 ? ps.realms.length - 1 : 99
      const cur = realmRank(ch, draft)
      const chance = (ch.agent.importance === 'minor' ? 0.12 : 0.22) * (ch.state.injury ? 0.5 : 1) * 1.6
      if (cur < maxRank && rng.chance(chance)) {
        const newRank = cur + 1
        const realmLabel = ps?.realms[newRank]?.name ?? `第${newRank + 1}重`
        commit({
          type: 'breakthrough',
          importance: ch.agent.importance === 'major' ? 4 : 3,
          title: `${ch.name}突破至${realmLabel}`,
          summary: `${ch.name}闭关修炼，境界提升至${realmLabel}。`,
          narrative: `灵气运转，${ch.name}周身气息暴涨，终于冲破关隘，成就${realmLabel}之境。`,
          participantIds: [ch.id],
          regionId: ch.locationRegionId,
          causeEventIds: findCause([ch.id]),
          effects: [incChange(`characters.${ch.id}.abilities.realmIndex`, 1, '突破境界')],
          visibility: 'public'
        })
      }
    }
    if (proposal.text && proposal.action !== 'cultivate') {
      commit({
        type: 'action',
        importance: 2,
        title: `${ch.name}${proposal.text}`,
        summary: proposal.text,
        narrative: `${ch.name}决意：${proposal.text}`,
        participantIds: [ch.id],
        regionId: ch.locationRegionId,
        causeEventIds: findCause([ch.id]),
        visibility: 'private'
      })
    }
  }

  if (aliveChars.length && model?.decideActions) {
    const focus = strict
      ? aliveChars
      : aliveChars.filter((c) => c.agent.importance !== 'minor').slice(0, 5)
    if (focus.length) {
      const publicEvents = new Map(
        input.events
          .filter((e) => e.visibility === 'public' || e.visibility === 'divine')
          .map((e) => [e.id, e])
      )
      const actionCtx: ActionContext = {
        year,
        narrativeStyle: config.narrativeStyle,
        rules: [...(draft.rules ?? [])],
        regions: draft.regions.map((r) => ({
          id: r.id, name: r.name, status: r.status, danger: r.danger, adjacency: r.adjacency
        })),
        actors: focus.map((ch) => ({
          characterId: ch.id,
          name: ch.name,
          identity: ch.profile.identity ?? '',
          personality: ch.personality,
          mindset: ch.mindset,
          moral: ch.moral,
          goals: ch.goals.map((g) => g.text),
          realm: realmName(ch, draft),
          locationRegionId: ch.locationRegionId,
          affiliationId: ch.affiliationId,
          injury: ch.state.injury,
          inventory: ch.inventoryItemIds.map((iid) => getItem(draft, iid)?.name ?? iid),
          relations: relationsList(ch).map((r) => ({
            id: r.targetId,
            name: getCharacter(draft, r.targetId)?.name ?? r.targetId,
            affinity: r.affinity,
            label: r.label
          })),
          knownEvents: ch.memory.knownEventIds.slice(-6)
            .map((eid) => publicEvents.get(eid)?.title)
            .filter((t): t is string => !!t),
          temperature: ch.agent.temperature
        })),
        ...(strict && input.buildCharacterContexts
          ? { characterContexts: input.buildCharacterContexts(draft, [...input.events, ...newEvents], focus.map((c) => c.id), year) }
          : {})
      }
      try {
        const out = await model.decideActions(actionCtx)
        calls += 1
        if (out) {
          if (out.tokens) tokensUsed += out.tokens
          for (const p of out.proposals) {
            if (!focus.some((c) => c.id === p.characterId)) continue
            const ch = getCharacter(draft, p.characterId)
            if (p.action === 'move' && p.targetRegionId) {
              const cur = ch ? getRegion(draft, ch.locationRegionId) : undefined
              const dest = getRegion(draft, p.targetRegionId)
              // 禁止瞬移与进入废墟；最多沿相邻关系移动一跳
              if (!cur || !dest || !cur.adjacency.includes(dest.id) || dest.status === 'ruined') continue
            }
            if ((p.action === 'social' || p.action === 'attack') && p.targetCharacterId) {
              if (!getCharacter(draft, p.targetCharacterId)?.state.alive) continue
            }
            proposalByChar.set(p.characterId, p)
            if (p.action === 'forge') boostForge = true
          }
        } else {
          modelFailures += strict ? focus.length : 1
        }
      } catch {
        // AI-only 模式下显式记录每个角色 Agent 失败，绝不以规则策略冒充角色行为
        modelFailures += strict ? focus.length : 1
      }
    }
  } else if (strict && aliveChars.length) {
    modelFailures += aliveChars.length
  }

  if (strict) {
    // 角色行为完全来自各自 Agent；缺失提案的年份该角色静默，不产生随机移动/修炼/事件
    for (const ch of aliveChars) {
      const proposal = proposalByChar.get(ch.id)
      if (!proposal) { modelFailures += 1; continue }
      applyProposal(ch, proposal)
    }
  } else {
    for (const ch of aliveChars) {
      const roll = rng.next()
      const region = getRegion(draft, ch.locationRegionId)
      const proposal = proposalByChar.get(ch.id)

      // 受伤：优先休养
      if (ch.state.injury && roll < 0.5) {
        if (rng.chance(0.4)) {
          mut(removeChange(`characters.${ch.id}.state.injury`, undefined, '休养好转'))
        }
        continue
      }

      if (proposal) {
        applyProposal(ch, proposal)
        continue
      }

      // 离线规则基线（仅未要求 AI-only 的纯逻辑测试车道）：沿相邻关系移动，一年最多一跳
      if (region && region.adjacency.length > 0 && roll < 0.32) {
        const targetId = rng.pick(region.adjacency)
        const target = getRegion(draft, targetId)
        const canEnter =
          !!target && (target.status !== 'ruined' || rng.chance(0.3))
        if (canEnter) {
          mut(setChange(`characters.${ch.id}.locationRegionId`, targetId, '移动'))
        }
        continue
      }

      // 修炼 / 突破
      if (roll < 0.72) {
        const ps = getPowerSystem(draft, ch.abilities.powerSystemId)
        const maxRank = ps && ps.realms.length > 0 ? ps.realms.length - 1 : 99
        const cur = realmRank(ch, draft)
        const chance = (ch.agent.importance === 'minor' ? 0.12 : 0.22) * (ch.state.injury ? 0.5 : 1)
        if (cur < maxRank && rng.chance(chance)) {
          const newRank = cur + 1
          const realmLabel = ps?.realms[newRank]?.name ?? `第${newRank + 1}重`
          commit({
            type: 'breakthrough',
            importance: ch.agent.importance === 'major' ? 4 : 3,
            title: `${ch.name}突破至${realmLabel}`,
            summary: `${ch.name}闭关修炼，境界提升至${realmLabel}。`,
            narrative: `灵气运转，${ch.name}周身气息暴涨，终于冲破关隘，成就${realmLabel}之境。`,
            participantIds: [ch.id],
            regionId: ch.locationRegionId,
            causeEventIds: findCause([ch.id]),
            effects: [incChange(`characters.${ch.id}.abilities.realmIndex`, 1, '突破境界')],
            visibility: 'public'
          })
        }
        continue
      }
      // 其余：探索 / 闲置，不逐条产生事件（琐事聚合，控制噪声与成本）
    }
  }

  // ---- 4. 碰撞 / 相遇 / 冲突（引擎按境界、宝物、状态、关系、人数 + 随机裁定）----
  const groups = new Map<string, Character[]>()
  for (const ch of draft.characters) {
    if (!ch.state.alive || !ch.locationRegionId) continue
    const arr = groups.get(ch.locationRegionId) ?? []
    arr.push(ch)
    groups.set(ch.locationRegionId, arr)
  }

  for (const [regionId, group] of groups) {
    if (input.skipActionAndCollision || group.length < 2) continue

    // 模型明确提出的同区域相遇/冲突意图必须生效，不受随机相遇概率吞掉
    const biasedPair = (() => {
      for (const ch of group) {
        const bias = encounterBias.get(ch.id)
        if (!bias) continue
        const target = group.find((x) => x.id === bias.targetId)
        if (target && target.id !== ch.id) return { a: ch, b: target, hostile: bias.hostile }
      }
      return null
    })()
    // AI-only 模式下没有角色 Agent 提出社交/冲突意图就不发生随机相遇
    const socialScale = socialIntensity(config.evolutionIntensity)
    if (!biasedPair && (strict || !rng.chance(Math.min(0.85, 0.48 * socialScale)))) continue

    // 模型意图优先配对同区域目标；其余按「已相识/血脉/同门」加权抽样，
    // 陌生人仍有机会擦肩而过甚至终生不相识，不会因同处一地必然结交。
    let a: Character
    let b: Character | undefined
    let forcedHostile: boolean | undefined
    if (biasedPair) {
      a = biasedPair.a
      b = biasedPair.b
      forcedHostile = biasedPair.hostile
    } else {
      const pairs: Array<{ a: Character; b: Character }> = []
      const weights: number[] = []
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length; j++) {
          const x = group[i]
          const y = group[j]
          // 神谕明示「保持路人」的双方在自然相遇中几乎不会碰面
          if (x.relations?.[y.id]?.label === '路人' || y.relations?.[x.id]?.label === '路人') continue
          pairs.push({ a: x, b: y })
          let weight = isAcquainted(x, y) ? 6 * socialScale : 1
          if (isKin(x, y)) weight += 2
          if (x.affiliationId && x.affiliationId === y.affiliationId) weight += 2
          weights.push(weight)
        }
      }
      if (!pairs.length) continue
      const chosen = rng.weighted(pairs, weights)
      // 陌生人之间多数年份只是远远望见，有限概率才真正结识
      if (!isAcquainted(chosen.a, chosen.b) && !rng.chance(Math.min(0.9, 0.5 * socialScale))) continue
      a = chosen.a
      b = chosen.b
    }

    const region = getRegion(draft, regionId)
    const relAB = a.relations?.[b.id]
    const sameFaction = !!a.affiliationId && a.affiliationId === b.affiliationId
    const fRel = a.affiliationId
      ? getFaction(draft, a.affiliationId)?.relations?.[b.affiliationId ?? '']
      : undefined
    const hostile = forcedHostile ?? (
      strict ? false : (
        !sameFaction &&
        ((typeof fRel === 'number' && fRel < 0) ||
          (typeof relAB?.affinity === 'number' && relAB.affinity < -20) ||
          rng.chance(0.28))
      )
    )

    const cause = findCause([a.id, b.id])
    const factionIds = uniq([a.affiliationId, b.affiliationId].filter(Boolean) as string[])

    if (!hostile) {
      const aAff = relAB?.affinity ?? 0
      const bAff = b.relations?.[a.id]?.affinity ?? 0
      const aTrust = relAB?.trust ?? 0
      const bTrust = b.relations?.[a.id]?.trust ?? 0
      const firstMeet = !isAcquainted(a, b)
      const deltaAff = firstMeet ? rng.int(1, 4) : rng.int(3, 10)
      const deltaTrust = firstMeet ? rng.int(0, 2) : rng.int(2, 8)
      const effects: StateChange[] = [
        setChange(`characters.${a.id}.relations.${b.id}.affinity`, clampAffinity(aAff + deltaAff), firstMeet ? '初次相识' : '相遇结交'),
        setChange(`characters.${b.id}.relations.${a.id}.affinity`, clampAffinity(bAff + deltaAff), firstMeet ? '初次相识' : '相遇结交'),
        setChange(`characters.${a.id}.relations.${b.id}.trust`, clampAffinity(aTrust + deltaTrust), '相遇'),
        setChange(`characters.${b.id}.relations.${a.id}.trust`, clampAffinity(bTrust + deltaTrust), '相遇')
      ]
      if (firstMeet) {
        effects.push(
          setChange(`characters.${a.id}.relations.${b.id}.met`, true, '初次相识'),
          setChange(`characters.${b.id}.relations.${a.id}.met`, true, '初次相识')
        )
      }
      commit({
        type: 'encounter',
        importance: 2,
        title: firstMeet
          ? `${a.name}与${b.name}在${region?.name ?? '某地'}初次相识`
          : `${a.name}与${b.name}在${region?.name ?? '某地'}相遇`,
        summary: firstMeet
          ? '素昧平生，互通姓名，自此结下一点缘分。'
          : `${sameFaction ? '同门相聚' : '旧识重逢'}，相谈甚欢。`,
        narrative: firstMeet
          ? `${region?.name ?? '此地'}之中，${a.name}与${b.name}初次碰面。彼此互通姓名，略作寒暄，关系尚浅，来日是否深交仍未可知。`
          : `${region?.name ?? '此地'}之中，${a.name}与${b.name}再度相逢。${sameFaction ? '本是同门，自然亲近' : '旧识相见，渐生默契'}，彼此关系更近了几分。`,
        participantIds: [a.id, b.id],
        factionIds,
        regionId,
        causeEventIds: cause,
        effects,
        visibility: 'public'
      })
      continue
    }

    // 冲突裁定：战力 + 随机浮动；模型不决定胜负
    const sa = (powerScore(a, draft) * rng.int(80, 120)) / 100
    const sb = (powerScore(b, draft) * rng.int(80, 120)) / 100
    const aWins = sa >= sb
    const winner = aWins ? a : b
    const loser = aWins ? b : a
    const gap = Math.abs(sa - sb)
    const lethal = gap > 25 && rng.chance(0.45)

    const wAff = winner.relations?.[loser.id]?.affinity ?? 0
    const lAff = loser.relations?.[winner.id]?.affinity ?? 0
    const effects: StateChange[] = [
      setChange(`characters.${winner.id}.relations.${loser.id}.affinity`, clampAffinity(wAff - rng.int(8, 18)), '冲突结怨'),
      setChange(`characters.${loser.id}.relations.${winner.id}.affinity`, clampAffinity(lAff - rng.int(8, 18)), '冲突结怨')
    ]
    // 交手即相识（哪怕是仇敌），不再出现「打过一架却仍素昧平生」的矛盾
    if (!isAcquainted(winner, loser)) {
      effects.push(
        setChange(`characters.${winner.id}.relations.${loser.id}.met`, true, '冲突相识'),
        setChange(`characters.${loser.id}.relations.${winner.id}.met`, true, '冲突相识')
      )
    }

    let eventType: WorldEvent['type'] = 'conflict'
    let importance = 3
    let title = `${winner.name}与${loser.name}交手，${winner.name}占了上风`
    let narrative = `在${region?.name ?? '此地'}，${winner.name}与${loser.name}一言不合大打出手。一番较量，${winner.name}更胜一筹，${loser.name}落败而退。`

    if (lethal) {
      effects.push(setChange(`characters.${loser.id}.state.alive`, false, '战斗身亡'))
      effects.push(setChange(`characters.${loser.id}.state.deathYear`, year, '战斗身亡'))
      effects.push(setChange(`characters.${loser.id}.state.deathCause`, '战斗身亡', '战斗身亡'))
      effects.push(setChange(`characters.${loser.id}.state.injury`, '当场陨落', '死亡'))
      eventType = 'death'
      importance = 5
      title = `${winner.name}击杀${loser.name}`
      narrative = `战斗异常惨烈，${winner.name}与${loser.name}殊死相搏。最终${loser.name}不敌，当场陨落，${region?.name ?? '此地'}徒留一场因果。`

      const art = (loser.inventoryItemIds ?? [])
        .map((iid) => getItem(draft, iid))
        .find((it) => it && it.status === 'intact' && it.category === 'artifact')
      if (art && rng.chance(0.5)) {
        const destroy = rng.chance(0.5)
        effects.push(
          setChange(`items.${art.id}.status`, destroy ? 'destroyed' : 'lost', '战斗波及宝物')
        )
        if (destroy) {
          effects.push(setChange(`items.${art.id}.destroyedByEventId`, EVENT_ID_PLACEHOLDER, '毁灭因果事件'))
        }
      }
    } else {
      effects.push(setChange(`characters.${loser.id}.state.injury`, '交战受伤', '冲突'))
      importance = gap > 15 ? 4 : 3
    }

    commit({
      type: eventType,
      importance,
      title,
      summary: narrative.slice(0, 42),
      narrative,
      participantIds: [a.id, b.id],
      factionIds,
      regionId,
      causeEventIds: cause,
      effects,
      visibility: 'public'
    })
  }

  // ---- 5. 炼器 / 宝物出世（新宝物回写百科，带来源事件）----
  const intensity = config.evolutionIntensity
  const forgeChance = (intensity === 'conservative' ? 0.12 : intensity === 'radical' ? 0.45 : 0.28)
    * (boostForge ? 1.6 : 1)
  // AI-only 模式下只有角色 Agent 明确提出 forge 意图才可能炼出宝物
  if (!strict || boostForge) {
    if (strict || rng.chance(forgeChance)) {
    const candidates = strict
      ? draft.characters.filter((c) => c.id === forgeCharacterId && c.state.alive)
      : draft.characters.filter(
          (c) => c.state.alive && c.agent.importance !== 'minor' && (c.abilities.powerSystemId || c.affiliationId)
        )
    const maker = candidates.length ? rng.pick(candidates) : undefined
    if (maker) {
      const itemId = idGen('item')
      const newItem = {
        id: itemId,
        name: `${rng.pick(['青锋', '玄水', '赤焰', '紫云', '白露', '墨玉'])}${rng.pick(['剑', '印', '珠', '镜', '鼎', '符'])}`,
        category: (rng.chance(0.3) ? 'pill' : 'artifact') as 'pill' | 'artifact',
        rarity: rng.pick(['良品', '上品', '灵品', '宝品']),
        description: `${maker.name}于本年炼制而成。`,
        ability: '蕴含灵力',
        status: 'intact' as const,
        ownerCharacterId: maker.id,
        locationRegionId: maker.locationRegionId,
        createdByEventId: EVENT_ID_PLACEHOLDER,
        originEventId: EVENT_ID_PLACEHOLDER
      }
      commit({
        type: 'forge',
        importance: 3,
        title: `${maker.name}炼制出${newItem.name}`,
        summary: `一件${newItem.rarity}${newItem.category === 'pill' ? '丹药' : '宝物'}出世。`,
        narrative: `炉火通明，${maker.name}耗时日久，终于炼成${newItem.name}，灵光内敛，非同凡俗。`,
        participantIds: [maker.id],
        regionId: maker.locationRegionId,
        causeEventIds: findCause([maker.id]),
        effects: [
          addChange('items', newItem, '新宝物炼制'),
          addChange(`characters.${maker.id}.inventoryItemIds`, itemId, '宝物归炼制者')
        ],
        visibility: 'public'
      })
    }
    }
  }

  // ---- 6. 世界演化：势力兴亡（需因果 + 强度软上限；神谕灭门已在第 1 步处理）----
  let collapsesThisYear = 0
  for (const f of draft.factions) {
    if (f.status === 'destroyed') continue
    if (collapsesThisYear >= 1) break

    const leader = f.leaderId ? getCharacter(draft, f.leaderId) : undefined
    const members = uniq([...(f.memberIds ?? []), f.leaderId].filter(Boolean) as string[])
    const aliveMembers = members.filter((mid) => getCharacter(draft, mid)?.state.alive)
    const homeRuined = (f.regionIds ?? []).some((rid) => getRegion(draft, rid)?.status === 'ruined')
    const leaderDead = !!leader && !leader.state.alive

    const causeEvent = [...newEvents]
      .reverse()
      .find(
        (e) =>
          e.factionIds.includes(f.id) ||
          (!!e.regionId && (f.regionIds ?? []).includes(e.regionId))
      )
    const severeCause =
      !!causeEvent &&
      ['death', 'conflict', 'divine', 'destroy', 'worldchange'].includes(causeEvent.type)

    const intensityNum =
      typeof intensity === 'number'
        ? intensity
        : intensity === 'conservative'
          ? 0.35
          : intensity === 'radical'
            ? 0.85
            : 0.6

    const collapseCondition =
      (leaderDead && aliveMembers.length <= 1) || (homeRuined && aliveMembers.length <= 2)

    if (collapseCondition && severeCause && rng.chance(intensityNum)) {
      collapsesThisYear++
      commit({
        type: 'worldchange',
        importance: 5,
        title: `${f.name}覆灭`,
        summary: `${f.name}在连年动荡与重创之下土崩瓦解，成为历史。`,
        narrative: `曾经显赫一方的${f.name}终究没能撑过这一年。${leaderDead ? '领袖陨落、' : ''}${homeRuined ? '根基之地化为废墟、' : ''}人心离散，宗门基业一朝倾覆。`,
        factionIds: [f.id],
        regionId: f.regionIds?.[0],
        participantIds: aliveMembers,
        causeEventIds: [causeEvent!.id],
        effects: [
          setChange(`factions.${f.id}.status`, 'destroyed', '势力灭亡'),
          setChange(`factions.${f.id}.destroyedYear`, year, '灭亡年份'),
          setChange(`factions.${f.id}.destroyedByEventId`, causeEvent!.id, '灭亡因果事件')
        ],
        visibility: 'public'
      })
    } else if (
      (f.status === 'active' || f.status === 'declining') &&
      (leaderDead || homeRuined) &&
      severeCause &&
      rng.chance(0.5)
    ) {
      commit({
        type: 'faction',
        importance: 3,
        title: `${f.name}声势衰落`,
        summary: `${f.name}在打击下转入守势，实力大不如前。`,
        narrative: `重创之后，${f.name}元气大伤，势力范围收缩，呈现衰落之象。`,
        factionIds: [f.id],
        regionId: f.regionIds?.[0],
        causeEventIds: causeEvent ? [causeEvent.id] : [],
        effects: [setChange(`factions.${f.id}.status`, 'declining', '势力衰落')],
        visibility: 'public'
      })
    }
  }

  // ---- 7. 记忆与信息扩散（认知边界；P0 公开/神谕即时人人可知，私密仅参与者，势力内仅成员）----
  for (const ev of newEvents) {
    let knowIds: string[] = []
    if (ev.visibility === 'public' || ev.visibility === 'divine') {
      knowIds = draft.characters.filter((c) => c.state.alive).map((c) => c.id)
    } else if (ev.visibility === 'private') {
      knowIds = ev.participantIds
    } else if (ev.visibility === 'faction') {
      const set = new Set(ev.participantIds)
      for (const fid of ev.factionIds) {
        const f = getFaction(draft, fid)
        f?.memberIds.forEach((m) => set.add(m))
        if (f?.leaderId) set.add(f.leaderId)
      }
      knowIds = [...set]
    }
    for (const cid of uniq(knowIds)) {
      const ch = getCharacter(draft, cid)
      if (!ch || !ch.state.alive) continue
      if (!ch.memory.knownEventIds.includes(ev.id)) {
        mut(addChange(`characters.${cid}.memory.knownEventIds`, ev.id, '记忆事件'))
      }
    }
  }

  // ---- 8. 自动暂停信号（预算/模型失败由编排层补充）----
  if (newEvents.some((e) => e.source === 'divine')) autoPauseReasons.push('divine')
  if (config.autoPause?.characterDeath && newEvents.some((e) => e.type === 'death')) {
    autoPauseReasons.push('characterDeath')
  }
  if (config.autoPause?.majorEvent && newEvents.some((e) => e.importance >= 4)) {
    autoPauseReasons.push('majorEvent')
  }

  // ---- 9. 可选模型叙事增强：状态已由引擎裁定，模型仅润色重要事件文本；失败降级规则文案 ----
  if (model?.narrate) {
    // 推理型真实模型单次叙事可达数十秒，每年最多润色 2 条事件；
    // AI-only 的平静年份可能没有 importance>=3 的大事，此时取当年最重要的事件，保证编年史始终有正文。
    const candidates = newEvents.filter((e) => e.source !== 'divine')
    const major = candidates.filter((e) => e.importance >= 3).sort((a, b) => b.importance - a.importance)
    const targets = (major.length ? major : [...candidates].sort((a, b) => b.importance - a.importance || a.sequence - b.sequence)).slice(0, 2)
    for (const ev of targets) {
      try {
        const participants = ev.participantIds
          .map((pid) => getCharacter(draft, pid))
          .filter((c): c is Character => !!c)
        const out = await model.narrate({
          year,
          eventType: ev.type,
          title: ev.title,
          summary: ev.summary,
          state: draft,
          participants
        })
        calls += 1
        if (out) {
          if (out.tokens) tokensUsed += out.tokens
          if (out.title) ev.title = out.title
          if (out.summary) ev.summary = out.summary
          if (out.narrative) ev.narrative = out.narrative
        } else {
          modelFailures += 1
        }
      } catch {
        // 模型不可用：保留确定性规则叙事并计入失败信号，不影响已提交状态
        modelFailures += 1
      }
    }
  }

  // 连续失败信号（FR-4.7 / FR-10.4）：单次失败降级，年内连续两次及以上失败触发自动暂停
  if (modelFailures >= 2) autoPauseReasons.push('modelFailure')

  return {
    year,
    state: draft,
    events: newEvents,
    changes: newEvents.flatMap((e) => e.effects),
    divineResults,
    appliedCommandIds,
    failedDivine,
    tokensUsed,
    calls,
    modelFailures,
    autoPauseReasons,
    eventCursor: seq,
    rngState: String(rng.getState()),
    stateHash: hashState(draft),
    rejectedChanges: rejected
  }
}
