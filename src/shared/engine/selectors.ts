// 只读选择器：跨集合查找、关系/境界/战力派生、事件可见性与角色认知边界。
// 纯函数，不修改状态。
import type {
  Character, Faction, Item, PowerSystem, Region, WorldEvent, WorldState
} from '../schema'

export function findById<T extends { id: string }>(list: readonly T[], id?: string): T | undefined {
  if (!id) return undefined
  return list.find((x) => x.id === id)
}

export const getCharacter = (s: WorldState, id?: string): Character | undefined =>
  findById(s.characters, id)
export const getFaction = (s: WorldState, id?: string): Faction | undefined =>
  findById(s.factions, id)
export const getRegion = (s: WorldState, id?: string): Region | undefined =>
  findById(s.regions, id)
export const getItem = (s: WorldState, id?: string): Item | undefined => findById(s.items, id)
export const getPowerSystem = (s: WorldState, id?: string): PowerSystem | undefined =>
  findById(s.powerSystems, id)

export interface RelationEntry {
  targetId: string
  affinity: number
  trust: number
  label?: string
  met?: boolean
}

/** 关系记录（Record<targetId, rel>）转为数组，便于 UI 与遍历。 */
export function relationsList(char: Character | undefined): RelationEntry[] {
  if (!char?.relations) return []
  return Object.entries(char.relations).map(([targetId, v]) => ({
    targetId,
    affinity: v?.affinity ?? 0,
    trust: v?.trust ?? 0,
    label: v?.label,
    met: v?.met ?? false
  }))
}

/** 角色当前境界在体系序列中的下标（越界钳制）；无体系时返回 realmIndex。 */
export function realmRank(char: Character, state: WorldState): number {
  const idx = char.abilities?.realmIndex ?? 0
  const ps = getPowerSystem(state, char.abilities?.powerSystemId)
  if (!ps || ps.realms.length === 0) return Math.max(0, idx)
  return Math.max(0, Math.min(idx, ps.realms.length - 1))
}

export function realmName(char: Character, state: WorldState): string {
  const ps = getPowerSystem(state, char.abilities?.powerSystemId)
  const rank = realmRank(char, state)
  return ps?.realms[rank]?.name ?? `第${rank + 1}重`
}

/** 简单战力评估：境界 + 基础战力 + 宝物 + 伤势。引擎裁定用，模型不决定胜负。 */
export function powerScore(char: Character, state: WorldState): number {
  if (!char.state.alive) return 0
  const rank = realmRank(char, state)
  const realmPower = (rank + 1) * 10
  const base = typeof char.state.powerLevel === 'number' ? char.state.powerLevel : realmPower
  let score = base + rank * 5
  for (const itemId of char.inventoryItemIds ?? []) {
    const it = getItem(state, itemId)
    if (it && it.status === 'intact') score += it.category === 'artifact' ? 8 : 3
  }
  if (char.state.injury) score *= 0.7
  return score
}

/** 角色是否能知道某事件（认知边界）。公开/神谕异象人人可知；私密仅参与者；势力内仅成员。 */
export function canKnowEvent(char: Character, event: WorldEvent, state: WorldState): boolean {
  if (char.memory.knownEventIds.includes(event.id)) return true
  switch (event.visibility) {
    case 'public':
    case 'divine':
      return true
    case 'private':
      return event.participantIds.includes(char.id)
    case 'faction': {
      if (event.participantIds.includes(char.id)) return true
      const fid = char.affiliationId
      if (fid && event.factionIds.includes(fid)) return true
      for (const efid of event.factionIds) {
        const f = getFaction(state, efid)
        if (f && (f.leaderId === char.id || f.memberIds.includes(char.id))) return true
      }
      return false
    }
    default:
      return false
  }
}

/** 该角色可见的全部事件（按认知边界过滤）。 */
export function knownEventsFor(char: Character, events: readonly WorldEvent[], state: WorldState): WorldEvent[] {
  return events.filter((e) => canKnowEvent(char, e, state))
}
