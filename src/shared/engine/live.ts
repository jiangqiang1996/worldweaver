// 上帝视角实时模拟纯核心（连续时间 + 空间移动 + 自主寻人对话）。
// 不访问 fs / Electron / 时钟 / 全局随机；所有随机性来自注入的 Rng，所有状态变更由引擎结算。
// 与年度引擎（simulate.ts）互补：实时层负责年内分钟级移动、相遇与对话；跨年时由年度事务结算年龄、突破、演化与神谕。
import type { Character, StateChange, WorldEvent, WorldState } from '../schema'
import { WorldEventSchema } from '../schema'
import type { Rng } from '../rng'
import { applyOne, cloneState, setChange } from './reducer'
import { getRegion } from './selectors'
import { isAcquainted, isKin } from './lineage'
import {
  buildDialogueContext, buildLiveContext,
  CharacterAgentUnavailableError,
  type CharacterAgentPort
} from './character-agent'

// ---------- 时间与倍率 ----------
export const MINUTES_PER_HOUR = 60
export const MINUTES_PER_DAY = 1440
export const MINUTES_PER_YEAR = 525_600 // 365 天
export const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export interface TimeScale {
  label: string
  minutesPerSecond: number
}

/** 真实 1 秒对应的世界时间；高倍速下自动聚合，仅展示代表性行动与对话。 */
export const TIME_SCALES: TimeScale[] = [
  { label: '1 分钟 / 秒', minutesPerSecond: 1 },
  { label: '1 小时 / 秒', minutesPerSecond: 60 },
  { label: '1 天 / 秒', minutesPerSecond: MINUTES_PER_DAY },
  { label: '1 月 / 秒', minutesPerSecond: 43_200 },
  { label: '1 年 / 秒', minutesPerSecond: MINUTES_PER_YEAR },
  { label: '100 年 / 秒', minutesPerSecond: MINUTES_PER_YEAR * 100 },
  { label: '1000 年 / 秒', minutesPerSecond: MINUTES_PER_YEAR * 1000 }
]

export function speedLabel(minutesPerSecond: number): string {
  const exact = TIME_SCALES.find((s) => s.minutesPerSecond === minutesPerSecond)
  if (exact) return exact.label
  if (minutesPerSecond < MINUTES_PER_HOUR) return `${Math.round(minutesPerSecond)} 分钟 / 秒`
  if (minutesPerSecond < MINUTES_PER_DAY) return `${Number((minutesPerSecond / MINUTES_PER_HOUR).toFixed(1))} 小时 / 秒`
  if (minutesPerSecond < MINUTES_PER_YEAR) return `${Number((minutesPerSecond / MINUTES_PER_DAY).toFixed(1))} 天 / 秒`
  return `${Number((minutesPerSecond / MINUTES_PER_YEAR).toFixed(1))} 年 / 秒`
}

export interface Vec2 { x: number; y: number }

export interface LiveClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dateLabel: string
  totalMinutes: number
}

export type LiveActivityKind =
  | 'idle' | 'move' | 'gather' | 'dialogue' | 'cultivate' | 'explore' | 'rest' | 'conflict' | 'divine'

export interface LiveActivity {
  id: string
  year: number
  dateLabel: string
  worldMinute: number
  characterId: string
  characterName: string
  kind: LiveActivityKind
  text: string
  targetCharacterId?: string
  regionId?: string
  x?: number
  y?: number
}

export interface DialogueLine {
  speakerId: string
  speakerName: string
  targetId?: string
  text: string
}

export interface LiveActorView {
  id: string
  name: string
  x: number
  y: number
  regionId?: string
  color: string
  kind: LiveActivityKind
  label: string
  targetCharacterId?: string
  trail: Vec2[]
  talking: boolean
  alive: boolean
}

export interface LiveConversationView {
  id: string
  participantIds: string[]
  regionId?: string
  x: number
  y: number
  startedMinute: number
  endsMinute: number
  active: boolean
  lines: DialogueLine[]
}

export interface LiveView {
  worldId: string
  running: boolean
  speed: number
  speedLabel: string
  clock: LiveClock
  regions: Array<{ id: string; name: string; x: number; y: number; status: string; adjacency: string[]; danger: number }>
  actors: LiveActorView[]
  conversations: LiveConversationView[]
  activities: LiveActivity[]
  stats: { totalActivities: number; totalDialogues: number; aggregated: boolean }
}

interface LiveActor {
  id: string
  x: number
  y: number
  regionId?: string
  targetX?: number
  targetY?: number
  targetRegionId?: string
  targetCharacterId?: string
  kind: LiveActivityKind
  label: string
  nextDecisionMinute: number
  conversationId?: string
  cooldownUntilMinute: number
  speed: number // 地图单位 / 世界小时
}

interface LiveConversation {
  id: string
  participantIds: string[]
  regionId?: string
  x: number
  y: number
  startedMinute: number
  endsMinute: number
  lines: DialogueLine[]
}

export interface LiveState {
  worldId: string
  startYear: number
  clock: LiveClock
  actors: Record<string, LiveActor>
  trails: Record<string, Vec2[]>
  conversations: LiveConversation[]
  activities: LiveActivity[] // 最新在前
  seq: number
  running: boolean
  speed: number
  totalActivities: number
  totalDialogues: number
  rngState: number
  initialized: boolean
}

export interface AdvanceLiveInput {
  live: LiveState
  state: WorldState
  worldId: string
  deltaMinutes: number
  rng: Rng
  /** 角色独立 Agent 端口：每个角色自己决定行动与说出对白。 */
  characterAgent?: CharacterAgentPort
  /** AI-only 模式：角色行为必须来自 Agent，失败即抛错暂停，不降级为规则对白/随机行动。 */
  requireAgents?: boolean
  /** 角色 Agent 认知边界内的历史事件（标题），用于构建记忆上下文。 */
  history?: ReadonlyArray<{ id: string; title: string }>
  narrativeStyle?: string
}

export interface AdvanceLiveResult {
  state: WorldState
  live: LiveState
  events: WorldEvent[]
  activities: LiveActivity[]
  tokensUsed: number
  calls: number
  /** 本轮已走完的年份（实时推进停在下一个年份边界，交由年度事务结算）。 */
  completedYears: number[]
}

const TALK_RADIUS = 30
/** 角色 Agent 可见并主动寻访的半径；跨区域相邻角色也可据此结缘。 */
const NEARBY_RADIUS = 420
/** AI-only 下每个角色两次模型决策的最小真实时间间隔，避免高倍速下请求风暴。 */
const STRICT_DECISION_REAL_SECONDS = 1.2
/** AI-only 下同一角色两次对话之间的最小真实时间间隔。 */
const STRICT_CONVERSATION_COOLDOWN_REAL_SECONDS = 4
const TRAIL_LIMIT = 48
const ACTIVITY_LIMIT = 160
const CONVERSATION_LIMIT = 24

const ACTOR_COLORS = [
  '#7a4a3a', '#3f6250', '#8a6b3d', '#4d5f73', '#9a3b2c',
  '#6b5b6e', '#556b4b', '#8a5a44', '#4a6367', '#6f5a3c'
]

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function dateFromTotalMinutes(startYear: number, totalMinutes: number): LiveClock {
  const year = startYear + Math.floor(totalMinutes / MINUTES_PER_YEAR)
  let minuteOfYear = totalMinutes - Math.floor(totalMinutes / MINUTES_PER_YEAR) * MINUTES_PER_YEAR
  let month = 1
  while (month <= 12 && minuteOfYear >= MONTH_DAYS[month - 1] * MINUTES_PER_DAY) {
    minuteOfYear -= MONTH_DAYS[month - 1] * MINUTES_PER_DAY
    month++
  }
  const day = Math.floor(minuteOfYear / MINUTES_PER_DAY) + 1
  const hour = Math.floor((minuteOfYear % MINUTES_PER_DAY) / MINUTES_PER_HOUR)
  const minute = Math.floor(minuteOfYear % MINUTES_PER_HOUR)
  const dateLabel = `第${year}年${month}月${day}日 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return { year, month, day, hour, minute, dateLabel, totalMinutes }
}

function yearStartMinute(startYear: number, year: number): number {
  return (year - startYear) * MINUTES_PER_YEAR
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** 按邻接关系做确定性力导向布局，写入 state.regions 的 x/y（0..1000 平面）。 */
export function layoutRegions(state: WorldState, rng: Rng): WorldState {
  const regions = state.regions
  if (!regions.length) return state
  if (regions.every((r) => typeof r.x === 'number' && typeof r.y === 'number')) return state

  const n = regions.length
  const idx = new Map(regions.map((r, i) => [r.id, i]))
  const pos: Vec2[] = regions.map((r, i) => {
    if (typeof r.x === 'number' && typeof r.y === 'number') return { x: r.x, y: r.y }
    const angle = (i / n) * Math.PI * 2
    return { x: 500 + Math.cos(angle) * 300 + (rng.next() - 0.5) * 40, y: 340 + Math.sin(angle) * 200 + (rng.next() - 0.5) * 40 }
  })
  const edges: Array<[number, number]> = []
  for (let i = 0; i < n; i++) {
    for (const adj of regions[i].adjacency) {
      const j = idx.get(adj)
      if (j !== undefined && j !== i) edges.push([i, j])
    }
  }

  for (let iter = 0; iter < 45; iter++) {
    const force: Vec2[] = pos.map(() => ({ x: 0, y: 0 }))
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.max(12, dist(pos[i], pos[j]))
        const rep = 42_000 / (d * d)
        const dx = (pos[i].x - pos[j].x) / d
        const dy = (pos[i].y - pos[j].y) / d
        force[i].x += dx * rep; force[i].y += dy * rep
        force[j].x -= dx * rep; force[j].y -= dy * rep
      }
    }
    for (const [i, j] of edges) {
      const d = Math.max(12, dist(pos[i], pos[j]))
      const pull = (d - 230) * 0.04
      const dx = (pos[j].x - pos[i].x) / d
      const dy = (pos[j].y - pos[i].y) / d
      force[i].x += dx * pull; force[i].y += dy * pull
      force[j].x -= dx * pull; force[j].y -= dy * pull
    }
    for (let i = 0; i < n; i++) {
      pos[i].x = clamp(pos[i].x + clamp(force[i].x, -30, 30), 90, 910)
      pos[i].y = clamp(pos[i].y + clamp(force[i].y, -30, 30), 80, 600)
    }
  }
  return {
    ...state,
    regions: state.regions.map((r, i) => ({ ...r, x: Math.round(pos[i].x), y: Math.round(pos[i].y) }))
  }
}

/** 初始化实时世界：布局区域、为角色分配连续坐标与活动意图。 */
export function initLiveState(input: {
  worldId: string
  state: WorldState
  startYear: number
  speed: number
  eventSequence: number
  rng: Rng
}): { state: WorldState; live: LiveState } {
  let state = layoutRegions(input.state, input.rng)
  const regionPos = new Map(state.regions.map((r) => [r.id, { x: r.x ?? 500, y: r.y ?? 340 }]))
  const clock = dateFromTotalMinutes(input.startYear, 0)

  const actors: Record<string, LiveActor> = {}
  const trails: Record<string, Vec2[]> = {}
  state = {
    ...state,
    characters: state.characters.map((ch, i) => {
      const rp = (ch.locationRegionId ? regionPos.get(ch.locationRegionId) : undefined) ?? { x: 500, y: 340 }
      const angle = (i / Math.max(1, state.characters.length)) * Math.PI * 2
      const position = ch.position ?? {
        x: Math.round(rp.x + Math.cos(angle) * 16 + (input.rng.next() - 0.5) * 10),
        y: Math.round(rp.y + Math.sin(angle) * 16 + (input.rng.next() - 0.5) * 10)
      }
      actors[ch.id] = {
        id: ch.id,
        x: position.x,
        y: position.y,
        regionId: ch.locationRegionId,
        kind: 'idle',
        label: '静候世事',
        nextDecisionMinute: input.rng.int(0, 60),
        cooldownUntilMinute: 0,
        speed: input.rng.int(22, 38)
      }
      trails[ch.id] = [position]
      return { ...ch, position, activity: { kind: 'idle', label: '静候世事' } }
    })
  }

  const live: LiveState = {
    worldId: input.worldId,
    startYear: input.startYear,
    clock,
    actors,
    trails,
    conversations: [],
    activities: [],
    seq: input.eventSequence,
    running: false,
    speed: input.speed,
    totalActivities: 0,
    totalDialogues: 0,
    rngState: input.rng.getState(),
    initialized: true
  }
  return { state, live }
}

function defaultDialogue(ctx: { a: Character; b: Character; regionName: string; affinity: number; sameFaction: boolean; acquainted: boolean; topic: string }, rng: Rng): string[] {
  const { a, b, regionName, affinity, sameFaction, acquainted, topic } = ctx
  if (!acquainted) {
    const aLine = rng.pick([
      `这位是${b.name}？在下${a.name}，素昧平生，幸会。`,
      `${b.name}，看装束似非此地人氏？在下${a.name}，初次相见。`,
      `在下${a.name}，与${b.name}初次碰面，不知${topic}一事可有所闻？`
    ])
    const bLine = rng.pick([
      `（${b.personality[0] ?? '坦然'}）${a.name}，幸会，我也初来${regionName}。`,
      `${a.name}，久仰。今日初遇，${topic}倒确实略有耳闻。`,
      `在下${b.name}，既是有缘相逢，${topic}一事不妨各叙所见。`
    ])
    return [aLine, bLine]
  }

  const greeting = affinity > 25
    ? rng.pick([`${b.name}，终于又见着你`, `${b.name}，我正想寻你`, `${b.name}，许久未见，别来无恙`])
    : affinity < -20
      ? rng.pick([`${b.name}，怎么又是你`, `哼，${b.name}，你我话不投机`, `${b.name}，此处不是你该来的地方`])
      : rng.pick([`${b.name}，你也到${regionName}来了`, `这位是${b.name}？幸会`, `${b.name}，在此偶遇，倒是巧`])

  const aLine = sameFaction
    ? rng.pick([
        `${greeting}。${topic}一事，你我同门，须得合计。`,
        `${greeting}。${topic}一事，我意已决，不知你以为如何？`,
        `${greeting}。宗门近事纷杂，${topic}恐生变数。`
      ])
    : affinity < -20
      ? rng.pick([
        `${greeting}。${topic}的账，迟早要算清。`,
        `${greeting}。莫要再插手${topic}，否则休怪我无情。`,
        `${greeting}。道不同不相为谋，${topic}上各走各路。`
      ])
      : rng.pick([
        `${greeting}。听闻${topic}，不知你可有消息？`,
        `${greeting}。我观${regionName}近来气机有异，或与${topic}相关。`,
        `${greeting}。若论${topic}，我愿与你互通有无。`
      ])

  const bTone = b.personality[0] ?? '坦然'
  const bLine = affinity < -20
    ? rng.pick([
        `${a.name}，${topic}之事不必再提，你我各凭本事。`,
        `（${bTone}）${a.name}，话既说到这份上，便不必再客气。`,
        `${a.name}，若要动手，我也未必惧你。`
      ])
    : rng.pick([
        `${a.name}，${topic}我亦有所耳闻，不妨联手一探。`,
        `（${bTone}）${a.name}说得有理，此事确需从长计议。`,
        `${a.name}，我正欲往${regionName}深处一观，可愿同行？`
      ])

  const tail = rng.chance(0.45)
    ? [rng.pick([
        `${a.name}颔首，二人约定择日再会。`,
        `二人又在${regionName}停驻片刻，方才各自离去。`,
        `一番交谈过后，两人交换了各自所知的消息。`
      ])]
    : []
  return [aLine, bLine, ...tail]
}

function topicFor(ch: Character, rng: Rng): string {
  if (ch.goals.length) return rng.pick(ch.goals).text
  if (ch.profile.identity) return `${ch.profile.identity}的事务`
  return rng.pick(['界中异动', '灵脉消长', '宗门近况', '旧年因果', '前路去处'])
}

/** 推进实时世界。返回本轮产生的新事件、行动流与是否到达年份边界。 */
export async function advanceLive(input: AdvanceLiveInput): Promise<AdvanceLiveResult> {
  const { live, worldId, rng } = input
  const strict = input.requireAgents === true
  if (strict && !input.characterAgent) {
    throw new CharacterAgentUnavailableError('', '系统', 'AI-only 模式未装配角色 Agent')
  }
  let state = cloneState(input.state)
  const newEvents: WorldEvent[] = []
  const batchActivities: LiveActivity[] = []
  let tokensUsed = 0
  let calls = 0

  const totalDelta = clamp(input.deltaMinutes, 0, MINUTES_PER_YEAR * 600)
  if (totalDelta <= 0) {
    return { state, live, events: [], activities: [], tokensUsed: 0, calls: 0, completedYears: [] }
  }

  // 自适应分辨率：精细阶段最多 12 子步 / 单步 ≤ 8 世界小时；高倍速下聚合展示。
  const steps = clamp(Math.ceil(totalDelta / 480), 1, 12)
  const rawStep = totalDelta / steps
  const startYear = live.startYear
  const completedYears: number[] = []
  let representativeUsed = false
  // 活动与事件的时间戳取当前子步的精确世界分钟，而非步首时钟。
  let currentMinute = live.clock.totalMinutes

  const pushActivity = (a: Omit<LiveActivity, 'id' | 'year' | 'dateLabel' | 'worldMinute'>): LiveActivity => {
    live.seq++
    const clock = dateFromTotalMinutes(startYear, currentMinute)
    const act: LiveActivity = {
      ...a,
      id: `act_${live.seq}`,
      year: clock.year,
      dateLabel: clock.dateLabel,
      worldMinute: Math.round(currentMinute)
    }
    live.activities.unshift(act)
    if (live.activities.length > ACTIVITY_LIMIT) live.activities.length = ACTIVITY_LIMIT
    live.totalActivities++
    batchActivities.push(act)
    return act
  }

  const makeEvent = (partial: {
    type: WorldEvent['type']
    title: string
    summary: string
    narrative: string
    participantIds: string[]
    regionId?: string
    effects?: StateChange[]
    importance?: number
    dateLabel?: string
  }): WorldEvent => {
    live.seq++
    const clock = dateFromTotalMinutes(startYear, currentMinute)
    const ev = WorldEventSchema.parse({
      id: `evt_${live.seq}`,
      worldId,
      year: clock.year,
      sequence: live.seq,
      dateLabel: partial.dateLabel ?? clock.dateLabel,
      worldMinute: Math.round(currentMinute),
      type: partial.type,
      importance: partial.importance ?? 2,
      title: partial.title,
      summary: partial.summary,
      narrative: partial.narrative,
      participantIds: partial.participantIds,
      regionId: partial.regionId,
      effects: partial.effects ?? [],
      visibility: 'public',
      source: 'simulation'
    })
    for (const c of partial.effects ?? []) {
      const err = applyOne(state, c, false)
      if (err) ev.effects = ev.effects.filter((x) => x !== c)
    }
    newEvents.push(ev)
    return ev
  }

  const startConversation = async (aid: string, bid: string, minute: number): Promise<void> => {
    const a = live.actors[aid]
    const b = live.actors[bid]
    if (!a || !b || a.conversationId || b.conversationId) return
    const chA = state.characters.find((c) => c.id === aid)
    const chB = state.characters.find((c) => c.id === bid)
    if (!chA || !chB || !chA.state.alive || !chB.state.alive) return

    const region = state.regions.find((r) =>
      dist({ x: r.x ?? 500, y: r.y ?? 340 }, { x: a.x, y: a.y }) < 130
    ) ?? getRegion(state, chA.locationRegionId)
    const regionName = region?.name ?? '此地'
    const affinity = chA.relations?.[bid]?.affinity ?? 0
    const acquainted = isAcquainted(chA, chB)
    const topic = topicFor(rng.chance(0.5) ? chA : chB, rng)
    const clock = dateFromTotalMinutes(startYear, minute)
    const events = input.history ?? []
    const narrativeStyle = input.narrativeStyle ?? ''
    let lines: string[] | null = null
    const deltas: [number, number] = [0, 0]
    if (strict) {
      // AI-only：每个角色由自己的 Agent 依次发言，双方根据已发生对话决定内容与是否继续
      const history: string[] = []
      const texts: string[] = []
      const order = [aid, bid, aid, bid]
      for (let turn = 0; turn < order.length; turn++) {
        const speakerId = order[turn]
        const listenerId = speakerId === aid ? bid : aid
        const chSpeaker = speakerId === aid ? chA : chB
        const tctx = buildDialogueContext(
          state, events, speakerId, listenerId, clock.year, regionName, topic, history, turn, narrativeStyle
        )
        let out: Awaited<ReturnType<CharacterAgentPort['speak']>>
        try {
          out = await input.characterAgent!.speak(tctx)
        } catch (err) {
          throw new CharacterAgentUnavailableError(speakerId, chSpeaker.name, err instanceof Error ? err.message : String(err))
        }
        calls += 1
        if (!out) throw new CharacterAgentUnavailableError(speakerId, chSpeaker.name, '对白输出为空或格式非法')
        tokensUsed += out.tokens ?? 0
        texts.push(out.speech.text)
        history.push(`${chSpeaker.name}：「${out.speech.text}」`)
        if (speakerId === aid) deltas[0] += out.speech.affinityDelta ?? 0
        else deltas[1] += out.speech.affinityDelta ?? 0
        if (turn >= 1 && !out.speech.continueConversation) break
      }
      if (texts.length < 2) throw new CharacterAgentUnavailableError(aid, chA.name, '对话至少需要双方各说一句')
      lines = texts
    } else {
      lines = defaultDialogue({
        regionName, a: chA, b: chB, affinity, acquainted, topic,
        sameFaction: !!chA.affiliationId && chA.affiliationId === chB.affiliationId
      }, rng)
    }

    const dialogueLines: DialogueLine[] = (lines ?? []).map((text, i) => ({
      speakerId: i % 2 === 0 ? aid : bid,
      speakerName: i % 2 === 0 ? chA.name : chB.name,
      targetId: i % 2 === 0 ? bid : aid,
      text
    }))
    live.seq++
    const cid = `conv_${live.seq}`
    const duration = strict ? 25 + dialogueLines.length * 15 : rng.int(25, 90)
    const conv: LiveConversation = {
      id: cid,
      participantIds: [aid, bid],
      regionId: region?.id ?? chA.locationRegionId,
      x: Math.round((a.x + b.x) / 2),
      y: Math.round((a.y + b.y) / 2),
      startedMinute: minute,
      endsMinute: minute + duration,
      lines: dialogueLines
    }
    live.conversations.push(conv)
    if (live.conversations.length > CONVERSATION_LIMIT) live.conversations.splice(0, live.conversations.length - CONVERSATION_LIMIT)
    live.totalDialogues++

    a.conversationId = cid; a.targetX = undefined; a.targetY = undefined; a.targetCharacterId = undefined; a.kind = 'dialogue'; a.label = `与${chB.name}交谈`
    b.conversationId = cid; b.targetX = undefined; b.targetY = undefined; b.targetCharacterId = undefined; b.kind = 'dialogue'; b.label = `与${chA.name}交谈`

    // AI-only 模式下好感变化来自双方 Agent 对白自报的态度，不掷骰子决定关系
    const delta = strict ? 0 : affinity < -20 ? -rng.int(1, 3) : acquainted ? rng.int(2, 6) : rng.int(1, 3)
    const effA = clamp((chA.relations?.[bid]?.affinity ?? 0) + (strict ? clamp(deltas[0], -10, 10) : delta), -100, 100)
    const effB = clamp((chB.relations?.[aid]?.affinity ?? 0) + (strict ? clamp(deltas[1], -10, 10) : delta), -100, 100)
    const narrative = dialogueLines.map((l) => `${l.speakerName}：「${l.text}」`).join('\n')
    const effects = [
      setChange(`characters.${aid}.relations.${bid}.affinity`, effA, acquainted ? '交谈' : '初次相识'),
      setChange(`characters.${bid}.relations.${aid}.affinity`, effB, acquainted ? '交谈' : '初次相识')
    ]
    if (!acquainted) {
      effects.push(
        setChange(`characters.${aid}.relations.${bid}.met`, true, '初次相识'),
        setChange(`characters.${bid}.relations.${aid}.met`, true, '初次相识')
      )
    }
    makeEvent({
      type: 'dialogue',
      importance: 2,
      title: acquainted
        ? `${chA.name}与${chB.name}在${regionName}对话`
        : `${chA.name}与${chB.name}在${regionName}初次相识`,
      summary: dialogueLines[0]?.text ?? '',
      narrative,
      participantIds: [aid, bid],
      regionId: conv.regionId,
      effects
    })
    for (const line of dialogueLines) {
      pushActivity({
        characterId: line.speakerId,
        characterName: line.speakerName,
        kind: 'dialogue',
        text: `「${line.text}」`,
        targetCharacterId: line.targetId,
        regionId: conv.regionId,
        x: conv.x,
        y: conv.y
      })
    }
  }

  for (let step = 0; step < steps; step++) {
    const yearBoundary = yearStartMinute(startYear, live.clock.year + 1)
    const remaining = totalDelta - step * rawStep
    if (remaining <= 0) break
    let stepMinutes = Math.min(rawStep, remaining)
    let hitBoundary = false
    if (live.clock.totalMinutes + stepMinutes >= yearBoundary) {
      stepMinutes = Math.max(0, yearBoundary - live.clock.totalMinutes)
      hitBoundary = true
    }
    if (stepMinutes <= 0) {
      // 正好停在年份边界：交由年度事务结算
      break
    }
    const targetMinute = live.clock.totalMinutes + stepMinutes
    currentMinute = targetMinute
    live.clock = dateFromTotalMinutes(startYear, targetMinute)
    const actors = Object.values(live.actors)
    const alive = new Set(state.characters.filter((c) => c.state.alive && c.agent.enabled).map((c) => c.id))

    // 1. 结束到期对话
    for (const conv of live.conversations) {
      if (!conv.endsMinute || targetMinute < conv.endsMinute) continue
      // 对话事件在上文 crafting 时已生成；此处仅解除占用
      for (const pid of conv.participantIds) {
        const a = live.actors[pid]
        if (a) {
          a.conversationId = undefined
          a.kind = 'idle'
          a.label = '驻足片刻'
          a.cooldownUntilMinute = strict
            ? targetMinute + Math.max(240, Math.round(live.speed * STRICT_CONVERSATION_COOLDOWN_REAL_SECONDS))
            : targetMinute + rng.int(240, 720)
          a.nextDecisionMinute = strict
            ? targetMinute + Math.max(120, Math.round(live.speed * STRICT_DECISION_REAL_SECONDS))
            : targetMinute + rng.int(10, 60)
        }
      }
    }
    // 清理过期对话（保留最近若干条供界面回看）
    live.conversations = live.conversations.filter((c) => c.endsMinute > targetMinute || targetMinute - c.endsMinute < 240)
    if (live.conversations.length > CONVERSATION_LIMIT) {
      live.conversations.splice(0, live.conversations.length - CONVERSATION_LIMIT)
    }

    // AI-only：已在交谈半径内的角色先由各自 Agent 开场，避免先为空闲角色逐个请求决策再对话
    if (strict) {
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i]
        if (!alive.has(a.id) || a.conversationId || targetMinute < a.cooldownUntilMinute) continue
        for (let j = i + 1; j < actors.length; j++) {
          const b = actors[j]
          if (!alive.has(b.id) || b.conversationId || targetMinute < b.cooldownUntilMinute) continue
          if (dist(a, b) <= TALK_RADIUS) {
            await startConversation(a.id, b.id, targetMinute)
            break
          }
        }
      }
    }

    // 2. 逐个角色决策与移动
    for (const actor of actors) {
      if (!alive.has(actor.id)) continue
      const ch = state.characters.find((c) => c.id === actor.id)
      if (!ch) continue
      if (actor.conversationId) continue

      // 决策：AI-only 模式下由该角色自己的 Agent 决定；否则使用离线规则基线
      if (targetMinute >= actor.nextDecisionMinute && !actor.targetX) {
        if (strict) {
          const clock = dateFromTotalMinutes(startYear, targetMinute)
          const nearby = actors
            .filter((o) => o.id !== actor.id && alive.has(o.id) && dist(actor, o) <= NEARBY_RADIUS)
            .map((o) => {
              const otherCh = state.characters.find((c) => c.id === o.id)
              return {
                id: o.id,
                name: otherCh?.name ?? o.id,
                x: Math.round(o.x),
                y: Math.round(o.y),
                regionId: o.regionId,
                affinity: ch.relations?.[o.id]?.affinity ?? 0,
                acquainted: isAcquainted(ch, otherCh),
                busy: !!o.conversationId
              }
            })
          const ctx = buildLiveContext(
            state, input.history ?? [], actor.id, clock,
            { x: Math.round(actor.x), y: Math.round(actor.y) }, nearby, input.narrativeStyle ?? ''
          )
          let out: Awaited<ReturnType<CharacterAgentPort['decideLive']>>
          try {
            out = await input.characterAgent!.decideLive(ctx)
          } catch (err) {
            throw new CharacterAgentUnavailableError(actor.id, ch.name, err instanceof Error ? err.message : String(err))
          }
          calls += 1
          if (!out) throw new CharacterAgentUnavailableError(actor.id, ch.name, '实时行动意图为空或格式非法')
          tokensUsed += out.tokens ?? 0
          const intent = out.intent
          const curRegion = getRegion(state, ch.locationRegionId)
          actor.nextDecisionMinute = targetMinute + Math.max(120, Math.round(live.speed * STRICT_DECISION_REAL_SECONDS))
          actor.kind = intent.kind
          actor.label = intent.label
          actor.targetCharacterId = undefined
          actor.targetRegionId = undefined
          actor.targetX = undefined
          actor.targetY = undefined
          if (intent.kind === 'gather' && intent.targetCharacterId) {
            const t = live.actors[intent.targetCharacterId]
            if (t && alive.has(t.id) && !t.conversationId) {
              actor.targetCharacterId = t.id
              actor.targetX = t.x
              actor.targetY = t.y
            } else {
              actor.kind = 'idle'
              actor.label = '静候来日'
            }
          } else if (intent.kind === 'move' && intent.targetRegionId) {
            const dest = getRegion(state, intent.targetRegionId)
            if (dest && curRegion?.adjacency.includes(dest.id) && dest.status !== 'ruined') {
              actor.targetRegionId = dest.id
              actor.targetX = clamp((dest.x ?? 500) + (rng.next() - 0.5) * 34, 60, 940)
              actor.targetY = clamp((dest.y ?? 340) + (rng.next() - 0.5) * 34, 60, 640)
            } else {
              actor.kind = 'idle'
              actor.label = '止步不前'
            }
          }
          pushActivity({
            characterId: actor.id, characterName: ch.name, kind: actor.kind,
            text: intent.label,
            targetCharacterId: actor.targetCharacterId,
            regionId: actor.targetRegionId ?? ch.locationRegionId,
            x: Math.round(actor.x), y: Math.round(actor.y)
          })
        } else {
          const others = actors.filter((o) =>
            o.id !== actor.id && alive.has(o.id) && !o.conversationId && targetMinute >= o.cooldownUntilMinute
          )
          const roll = rng.next()
          if (others.length && roll < 0.36) {
            // 优先选择关系较近或同势力者
            const weights = others.map((o) => {
              const other = state.characters.find((c) => c.id === o.id)
              const acquainted = isAcquainted(ch, other)
              const rel = ch.relations?.[o.id]?.affinity ?? 0
              const same = ch.affiliationId && other?.affiliationId === ch.affiliationId
              // 陌生人极少主动寻访，熟人/血脉/同门才常相往来
              return (acquainted ? 3 : 0.15) + Math.max(0, rel) / 30 + (same ? 1.5 : 0) + (isKin(ch, other) ? 1 : 0)
            })
            const chosen = rng.weighted(others, weights)
            actor.targetCharacterId = chosen.id
            actor.targetX = chosen.x
            actor.targetY = chosen.y
            actor.kind = 'gather'
            actor.label = `动身寻访${state.characters.find((c) => c.id === chosen.id)?.name ?? '故人'}`
            pushActivity({
              characterId: actor.id, characterName: ch.name, kind: 'gather',
              text: `${actor.label}（往${getRegion(state, chosen.regionId)?.name ?? '前方'}）`,
              targetCharacterId: chosen.id,
              x: Math.round(actor.x), y: Math.round(actor.y)
            })
          } else if (roll < 0.72 && state.regions.length) {
            const curRegion = getRegion(state, ch.locationRegionId)
            const candidates = curRegion?.adjacency.length
              ? curRegion.adjacency.map((id) => getRegion(state, id)).filter((r): r is NonNullable<typeof r> => !!r)
              : state.regions
            const dest = rng.pick(candidates.length ? candidates : state.regions)
            actor.targetRegionId = dest.id
            actor.targetX = clamp((dest.x ?? 500) + (rng.next() - 0.5) * 34, 60, 940)
            actor.targetY = clamp((dest.y ?? 340) + (rng.next() - 0.5) * 34, 60, 640)
            actor.targetCharacterId = undefined
            actor.kind = 'move'
            actor.label = `前往${dest.name}`
            pushActivity({
              characterId: actor.id, characterName: ch.name, kind: 'move',
              text: `${ch.name}启程前往${dest.name}`,
              regionId: dest.id,
              x: Math.round(actor.x), y: Math.round(actor.y)
            })
          } else {
            const local = rng.pick([
              { kind: 'cultivate' as const, label: '打坐吐纳，参悟功法' },
              { kind: 'explore' as const, label: '踏勘周遭，寻访机缘' },
              { kind: 'rest' as const, label: '歇息调息，静待来日' }
            ])
            actor.kind = local.kind
            actor.label = local.label
            actor.nextDecisionMinute = targetMinute + rng.int(90, 300)
            pushActivity({
              characterId: actor.id, characterName: ch.name, kind: local.kind,
              text: `${ch.name}${local.label}`,
              regionId: ch.locationRegionId,
              x: Math.round(actor.x), y: Math.round(actor.y)
            })
          }
        }
      }

      // 追踪目标角色（动态追击）
      if (actor.targetCharacterId) {
        const t = live.actors[actor.targetCharacterId]
        if (t && alive.has(t.id) && !t.conversationId) {
          actor.targetX = t.x
          actor.targetY = t.y
        } else {
          actor.targetCharacterId = undefined
          actor.targetX = undefined
          actor.targetY = undefined
        }
      }

      // 移动结算
      if (actor.targetX !== undefined && actor.targetY !== undefined) {
        const d = dist(actor, { x: actor.targetX, y: actor.targetY })
        const travel = actor.speed * (stepMinutes / 60)
        if (d <= travel || d < 4) {
          actor.x = actor.targetX
          actor.y = actor.targetY
          actor.nextDecisionMinute = strict
            ? Math.max(actor.nextDecisionMinute, targetMinute + Math.max(120, Math.round(live.speed * STRICT_DECISION_REAL_SECONDS)))
            : targetMinute + rng.int(10, 45)
          if (actor.targetRegionId) {
            const dest = getRegion(state, actor.targetRegionId)
            actor.label = `抵达${dest?.name ?? '目的地'}`
            pushActivity({
              characterId: actor.id, characterName: ch.name, kind: 'move',
              text: `${ch.name}抵达${dest?.name ?? '目的地'}`,
              regionId: actor.targetRegionId,
              x: Math.round(actor.x), y: Math.round(actor.y)
            })
            // 位置随移动更新（不瞬移：沿路径到达目标区域）
            actor.regionId = actor.targetRegionId
            const idx = state.characters.findIndex((c) => c.id === actor.id)
            if (idx >= 0) {
              state.characters[idx] = { ...state.characters[idx], locationRegionId: actor.targetRegionId }
            }
          }
          actor.targetX = undefined; actor.targetY = undefined; actor.targetRegionId = undefined
        } else {
          const ratio = travel / d
          actor.x += (actor.targetX - actor.x) * ratio
          actor.y += (actor.targetY - actor.y) * ratio
          if (!actor.kind || actor.kind === 'idle') { actor.kind = 'move'; actor.label = '行路中' }
        }
        const trail = live.trails[actor.id] ?? []
        const last = trail[trail.length - 1]
        if (!last || dist(last, actor) > 6) {
          trail.push({ x: Math.round(actor.x), y: Math.round(actor.y) })
          if (trail.length > TRAIL_LIMIT) trail.shift()
          live.trails[actor.id] = trail
        }
      }
    }

    // 3. 相遇检测：同处一地且无冷却的角色开启对话
    let startedHere = 0
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i]
      if (!alive.has(a.id) || a.conversationId || targetMinute < a.cooldownUntilMinute) continue
      for (let j = i + 1; j < actors.length; j++) {
        const b = actors[j]
        if (!alive.has(b.id) || b.conversationId || targetMinute < b.cooldownUntilMinute) continue
        const byA = state.characters.find((c) => c.id === a.id)
        const byB = state.characters.find((c) => c.id === b.id)
        if (strict) {
          // AI-only：物理接近即开场，台词与好感变化全部来自双方各自的 Agent，不掷骰子制造相识
          if (dist(a, b) <= TALK_RADIUS) {
            await startConversation(a.id, b.id, targetMinute)
            startedHere++
            break
          }
        } else {
          const meets = isAcquainted(byA, byB) ? 0.7 : 0.22
          if (dist(a, b) <= TALK_RADIUS && rng.chance(meets)) {
            await startConversation(a.id, b.id, targetMinute)
            startedHere++
            break
          }
        }
      }
    }
    // 高倍速下角色单步位移很大，容易越过彼此；每次推进最多补一次代表性相遇。
    // AI-only 模式下只补本步物理距离处于可见范围内的一对，不按熟人权重随机拉人对话。
    if (startedHere === 0 && !representativeUsed && stepMinutes >= 240 && actors.length >= 2) {
      const free = actors.filter((a) => alive.has(a.id) && !a.conversationId && targetMinute >= a.cooldownUntilMinute)
      if (strict) {
        let closest: [typeof free[number], typeof free[number]] | null = null
        let best = NEARBY_RADIUS
        for (let i = 0; i < free.length; i++) {
          for (let j = i + 1; j < free.length; j++) {
            const d = dist(free[i], free[j])
            if (d <= best) { best = d; closest = [free[i], free[j]] }
          }
        }
        if (closest) {
          const [a, b] = closest
          const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
          a.x = mid.x - 8; a.y = mid.y
          b.x = mid.x + 8; b.y = mid.y
          await startConversation(a.id, b.id, targetMinute)
          representativeUsed = true
        }
      } else if (free.length >= 2) {
        const charById = (id: string) => state.characters.find((c) => c.id === id)
        const knownPairs: Array<[typeof free[number], typeof free[number]]> = []
        const strangerPairs: Array<[typeof free[number], typeof free[number]]> = []
        for (let i = 0; i < free.length; i++) {
          for (let j = i + 1; j < free.length; j++) {
            const pair: [typeof free[number], typeof free[number]] = [free[i], free[j]]
            ;(isAcquainted(charById(free[i].id), charById(free[j].id)) ? knownPairs : strangerPairs).push(pair)
          }
        }
        const pool = knownPairs.length ? knownPairs : rng.chance(0.3) ? strangerPairs : []
        if (pool.length) {
          const [a, b] = rng.pick(pool)
          const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
          a.x = mid.x - 8; a.y = mid.y
          b.x = mid.x + 8; b.y = mid.y
          await startConversation(a.id, b.id, targetMinute)
          representativeUsed = true
        }
      }
    }

    // 4. 年份边界交由年度事务结算
    if (hitBoundary) {
      completedYears.push(live.clock.year - 1)
      break
    }
  }

  // 同步连续坐标与活动到 WorldState（随年度快照保存，回退自动恢复）
  state = {
    ...state,
    characters: state.characters.map((ch) => {
      const a = live.actors[ch.id]
      if (!a) return ch
      return {
        ...ch,
        position: { x: Math.round(a.x), y: Math.round(a.y) },
        activity: { kind: a.kind, label: a.label, targetCharacterId: a.targetCharacterId }
      }
    })
  }
  live.rngState = rng.getState()
  return { state, live, events: newEvents, activities: batchActivities, tokensUsed, calls, completedYears }
}

/** 构建上帝视角渲染帧（轻量只读 DTO）。 */
export function toLiveView(input: {
  live: LiveState
  state: WorldState
  worldId: string
  running: boolean
}): LiveView {
  const { live, state } = input
  return {
    worldId: input.worldId,
    running: input.running,
    speed: live.speed,
    speedLabel: speedLabel(live.speed),
    clock: live.clock,
    regions: state.regions.map((r) => ({
      id: r.id, name: r.name, x: r.x ?? 500, y: r.y ?? 340,
      status: r.status, adjacency: r.adjacency, danger: r.danger
    })),
    actors: state.characters.map((ch, i) => {
      const a = live.actors[ch.id]
      return {
        id: ch.id,
        name: ch.name,
        x: Math.round(a?.x ?? ch.position?.x ?? 500),
        y: Math.round(a?.y ?? ch.position?.y ?? 340),
        regionId: a?.regionId ?? ch.locationRegionId,
        color: ACTOR_COLORS[i % ACTOR_COLORS.length],
        kind: (a?.kind ?? 'idle') as LiveActivityKind,
        label: a?.label ?? '静候世事',
        targetCharacterId: a?.targetCharacterId,
        trail: (live.trails[ch.id] ?? []).slice(),
        talking: !!a?.conversationId,
        alive: ch.state.alive
      }
    }),
    conversations: live.conversations.slice(-12).map((c) => ({
      ...c, active: c.endsMinute >= live.clock.totalMinutes
    })),
    activities: live.activities.slice(0, 80),
    stats: {
      totalActivities: live.totalActivities,
      totalDialogues: live.totalDialogues,
      aggregated: live.speed >= MINUTES_PER_YEAR
    }
  }
}
