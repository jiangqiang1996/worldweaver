// 关系网与自我演化简报（纯逻辑，不依赖 Electron / fs / 时钟 / 全局随机）。
// 同一份派生数据同时供「关系网」「自我演化」视图与 E2E 断言使用，保证 UI 与引擎事实一致。
import type { RelationValue, WorldEvent, WorldState } from '../schema'
import { getCharacter } from './selectors'

/** 关系阶段：由是否已相识 + 好感/标签派生，不改动存档状态与状态哈希。 */
export type RelationStage = 'stranger' | 'acquainted' | 'familiar' | 'bonded' | 'rival' | 'hostile'

export const STAGE_LABEL: Record<RelationStage, string> = {
  stranger: '素昧平生',
  acquainted: '初识',
  familiar: '熟识',
  bonded: '挚交',
  rival: '嫌隙',
  hostile: '宿敌'
}

/** 是否显式标记为已相识（与 lineage.isAcquainted 的显式语义一致）。 */
export function hasMet(rel?: RelationValue): boolean {
  return rel?.met === true
}

export function relationStage(rel?: Partial<RelationValue>): RelationStage {
  if (!rel || rel.met !== true) return 'stranger'
  const label = rel.label ?? ''
  const affinity = rel.affinity ?? 0
  if (/宿敌|仇敌|死敌/.test(label) || affinity <= -40) return 'hostile'
  if (/嫌隙|不睦/.test(label) || affinity <= -15) return 'rival'
  if (/盟友|挚友|道侣|夫妻|师徒|父子|母女|父母|子女|手足/.test(label) || affinity >= 60) return 'bonded'
  if (affinity >= 25) return 'familiar'
  return 'acquainted'
}

export interface RelationActor {
  id: string
  name: string
  alive: boolean
  regionId?: string
  affiliationId?: string
  acquaintedCount: number
  strangerCount: number
  /** 与任何在世角色都未相识，可能被遗忘在故事之外。 */
  isolated: boolean
}

export interface RelationLink {
  aId: string
  bId: string
  aName: string
  bName: string
  affinity: number
  trust: number
  label?: string
  met: boolean
  /** 双向均记录相识；单向相识时按知情不对称标注。 */
  mutual: boolean
  stage: RelationStage
  interactions: number
  firstEventId?: string
  lastEventId?: string
}

export interface RelationGraph {
  actors: RelationActor[]
  links: RelationLink[]
  stats: {
    actors: number
    acquaintancePairs: number
    strangerPairs: number
    isolatedCharacters: number
    firstMeetings: number
    interactions: number
    averageAffinity: number
  }
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)

function effectSetsMet(ef: WorldEvent['effects'][number]): boolean {
  if (ef.path.endsWith('.met')) return ef.value === true
  if (ef.path.includes('.relations.')) {
    const v = ef.value as { met?: boolean } | null | undefined
    return !!v && typeof v === 'object' && v.met === true
  }
  return false
}

/** 初次相识：自然相遇、冲突交手或神谕牵线写入 met=true 的事件。 */
export function isFirstMeetEvent(ev: WorldEvent): boolean {
  return ev.effects.some(effectSetsMet)
}

/** 按关系对去重：每对角色只把首次写入 met=true 的事件计为初次相识，后续加深情谊不重复计数。 */
function firstMeetEventIds(events: readonly WorldEvent[]): Set<string> {
  const metPairs = new Set<string>()
  const ids = new Set<string>()
  for (const ev of events) {
    if (!isFirstMeetEvent(ev)) continue
    let fresh = false
    for (let i = 0; i < ev.participantIds.length; i++) {
      for (let j = i + 1; j < ev.participantIds.length; j++) {
        const key = pairKey(ev.participantIds[i], ev.participantIds[j])
        if (!metPairs.has(key)) { metPairs.add(key); fresh = true }
      }
    }
    if (fresh) ids.add(ev.id)
  }
  return ids
}

/** 由当前世界状态与事件日志推导完整关系网与统计。 */
export function buildRelationGraph(state: WorldState, events: readonly WorldEvent[]): RelationGraph {
  const actors = state.characters.map((c) => ({
    id: c.id,
    name: c.name,
    alive: c.state.alive,
    regionId: c.locationRegionId,
    affiliationId: c.affiliationId,
    acquaintedCount: 0,
    strangerCount: 0,
    isolated: false
  }))
  const byId = new Map(actors.map((a) => [a.id, a]))
  const links: RelationLink[] = []
  const seen = new Set<string>()
  let firstMeetings = 0
  const firstMeets = firstMeetEventIds(events)
  const eventsByPair = new Map<string, WorldEvent[]>()
  for (const ev of events) {
    if (firstMeets.has(ev.id)) firstMeetings += 1
    for (let i = 0; i < ev.participantIds.length; i++) {
      for (let j = i + 1; j < ev.participantIds.length; j++) {
        const key = pairKey(ev.participantIds[i], ev.participantIds[j])
        const list = eventsByPair.get(key) ?? []
        list.push(ev)
        eventsByPair.set(key, list)
      }
    }
  }

  for (const ch of state.characters) {
    for (const [targetId, rel] of Object.entries(ch.relations ?? {})) {
      const other = getCharacter(state, targetId)
      if (!other || ch.id === targetId) continue
      const key = pairKey(ch.id, targetId)
      if (seen.has(key)) continue
      seen.add(key)

      const back = other.relations?.[ch.id]
      const aMet = hasMet(rel)
      const bMet = hasMet(back)
      const met = aMet || bMet
      const affinity = Math.round(
        back ? ((rel?.affinity ?? 0) + (back.affinity ?? 0)) / 2 : (rel?.affinity ?? 0)
      )
      const trust = Math.round(
        back ? ((rel?.trust ?? 0) + (back.trust ?? 0)) / 2 : (rel?.trust ?? 0)
      )
      const explicitLabel = rel?.label ?? back?.label
      const stage = relationStage({ met, affinity, trust, label: explicitLabel })
      if (!met && explicitLabel !== '路人') continue

      const related = eventsByPair.get(key) ?? []
      const a = byId.get(ch.id)!
      const b = byId.get(targetId)!
      if (met) { a.acquaintedCount += 1; b.acquaintedCount += 1 }
      else { a.strangerCount += 1; b.strangerCount += 1 }
      links.push({
        aId: a.id, bId: b.id, aName: a.name, bName: b.name,
        affinity, trust, label: explicitLabel, met, mutual: aMet && bMet, stage,
        interactions: related.length,
        firstEventId: related[0]?.id,
        lastEventId: related[related.length - 1]?.id
      })
    }
  }

  for (const a of actors) a.isolated = a.alive && a.acquaintedCount === 0

  const alive = actors.filter((a) => a.alive)
  const possiblePairs = (alive.length * (alive.length - 1)) / 2
  const acquaintedPairs = links.filter((l) => l.met).length
  const avgAff = links.filter((l) => l.met)
  const averageAffinity = avgAff.length
    ? Math.round(avgAff.reduce((s, l) => s + l.affinity, 0) / avgAff.length)
    : 0

  return {
    actors,
    links: links.sort((x, y) => Number(y.met) - Number(x.met) || Math.abs(y.affinity) - Math.abs(x.affinity)),
    stats: {
      actors: alive.length,
      acquaintancePairs: acquaintedPairs,
      strangerPairs: Math.max(0, possiblePairs - acquaintedPairs),
      isolatedCharacters: alive.filter((a) => a.isolated).length,
      firstMeetings,
      interactions: links.reduce((s, l) => s + l.interactions, 0),
      averageAffinity
    }
  }
}

export interface EvolutionMilestone {
  id: string
  year: number
  type: WorldEvent['type']
  title: string
  summary: string
  participantIds: string[]
  actorNames: string[]
  /** 该事件是否标志两人初次相识。 */
  firstMeet: boolean
}

export interface EvolutionDigest {
  startYear: number
  frontier: number
  yearsSimulated: number
  counts: {
    events: number
    firstMeetings: number
    encounters: number
    conflicts: number
    births: number
    breakthroughs: number
    forges: number
    worldChanges: number
    deaths: number
    divine: number
  }
  firstMeetings: EvolutionMilestone[]
  shifts: EvolutionMilestone[]
  milestones: EvolutionMilestone[]
  byYear: Array<{ year: number; events: number; firstMeetings: number; milestones: number }>
  isolatedCharacters: string[]
}

const MILESTONE_TYPES = new Set<WorldEvent['type']>([
  'birth', 'breakthrough', 'forge', 'worldchange', 'faction', 'destroy', 'death', 'divine'
])

function toMilestone(ev: WorldEvent, nameOf: (id: string) => string, firstMeet: boolean): EvolutionMilestone {
  return {
    id: ev.id,
    year: ev.year,
    type: ev.type,
    title: ev.title,
    summary: ev.summary,
    participantIds: ev.participantIds,
    actorNames: ev.participantIds.map(nameOf),
    firstMeet
  }
}

/** 由事件日志推导自我演化简报：相识、关系转折、格局里程碑与长期路人观察。 */
export function buildEvolutionDigest(
  state: WorldState,
  events: readonly WorldEvent[],
  startYear: number,
  frontier: number
): EvolutionDigest {
  const nameOf = (id: string) => getCharacter(state, id)?.name ?? id
  const counts: EvolutionDigest['counts'] = {
    events: events.length, firstMeetings: 0, encounters: 0, conflicts: 0,
    births: 0, breakthroughs: 0, forges: 0, worldChanges: 0, deaths: 0, divine: 0
  }
  const firstMeetings: EvolutionMilestone[] = []
  const shifts: EvolutionMilestone[] = []
  const milestones: EvolutionMilestone[] = []
  const yearMap = new Map<number, { year: number; events: number; firstMeetings: number; milestones: number }>()
  const firstMeets = firstMeetEventIds(events)

  for (const ev of events) {
    const bucket = yearMap.get(ev.year) ?? { year: ev.year, events: 0, firstMeetings: 0, milestones: 0 }
    bucket.events += 1
    const firstMeet = firstMeets.has(ev.id)
    const isShift = firstMeet || ev.effects.some((ef) => ef.path.includes('.relations.'))

    if (firstMeet) { counts.firstMeetings += 1; bucket.firstMeetings += 1 }
    if (ev.type === 'encounter') counts.encounters += 1
    if (ev.type === 'conflict') counts.conflicts += 1
    if (ev.type === 'birth') counts.births += 1
    if (ev.type === 'breakthrough') counts.breakthroughs += 1
    if (ev.type === 'forge') counts.forges += 1
    if (ev.type === 'worldchange' || ev.type === 'faction' || ev.type === 'destroy') counts.worldChanges += 1
    if (ev.type === 'death') counts.deaths += 1
    if (ev.source === 'divine') counts.divine += 1

    if (firstMeet) firstMeetings.push(toMilestone(ev, nameOf, true))
    if (firstMeet || isShift) shifts.push(toMilestone(ev, nameOf, firstMeet))
    if (MILESTONE_TYPES.has(ev.type)) { milestones.push(toMilestone(ev, nameOf, firstMeet)); bucket.milestones += 1 }
    yearMap.set(ev.year, bucket)
  }

  const graph = buildRelationGraph(state, events)
  return {
    startYear,
    frontier,
    yearsSimulated: Math.max(0, frontier - startYear + 1),
    counts,
    firstMeetings,
    shifts,
    milestones,
    byYear: [...yearMap.values()].sort((a, b) => a.year - b.year),
    isolatedCharacters: graph.actors.filter((a) => a.isolated).map((a) => a.name)
  }
}
