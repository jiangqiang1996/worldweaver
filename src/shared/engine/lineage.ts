// 血脉与相识关系（纯逻辑）：陌生人可能终生不相识，也可能逐渐熟识；
// 后代是否诞生、后代之间是否产生故事均由世界状态与随机源决定，不强行安排剧情。
import type { Character, StateChange, WorldState } from '../schema'
import { CharacterSchema, type RelationValue } from '../schema'
import type { Rng } from '../rng'
import type { IdGenerator } from '../ids'
import { addChange, setChange } from './reducer'
import { getCharacter, getPowerSystem, realmRank } from './selectors'

/** 旧存档中的关系记录没有 met 字段：存在有效关系值即视为已相识。 */
export function isAcquainted(a: Character | undefined, b: Character | undefined): boolean {
  if (!a || !b || a.id === b.id) return false
  if (isKin(a, b)) return true
  const rel = a.relations?.[b.id]
  if (!rel) return false
  if (typeof rel.met === 'boolean') return rel.met
  return rel.affinity !== 0 || rel.trust !== 0 || rel.label !== undefined
}

/** 直系或同父母的手足关系（血脉天然可考，但不一定相识）。 */
export function isKin(a: Character | undefined, b: Character | undefined): boolean {
  if (!a || !b || a.id === b.id) return false
  const ap = a.lineage?.parentIds ?? []
  const bp = b.lineage?.parentIds ?? []
  if (ap.includes(b.id) || bp.includes(a.id)) return true
  return ap.some((pid) => bp.includes(pid))
}

/** 角色寿元：显式设定优先，其次取当前境界在世界观体系中的寿元上限。 */
export function effectiveLifespan(ch: Character, state: WorldState): number | undefined {
  if (typeof ch.state.lifespanYears === 'number' && ch.state.lifespanYears > 0) return ch.state.lifespanYears
  const ps = getPowerSystem(state, ch.abilities?.powerSystemId)
  if (!ps || !ps.realms.length) return undefined
  const realm = ps.realms[realmRank(ch, state)]
  return typeof realm?.lifespanYears === 'number' && realm.lifespanYears > 0 ? realm.lifespanYears : undefined
}

const SURNAMES = ['云', '沈', '谢', '苏', '陆', '顾', '萧', '林', '楚', '叶', '姜', '白']
const GIVEN_NAMES = ['砚', '清', '微', '临', '知', '衡', '昭', '宁', '岚', '舟', '珩', '芷', '行', '辞']

function childName(a: Character, b: Character, state: WorldState, rng: Rng): string {
  const parent = rng.chance(0.5) ? a : b
  const surname = parent.name.slice(0, 1)
  const existing = new Set(state.characters.map((c) => c.name))
  for (let i = 0; i < 20; i++) {
    const candidate = `${surname}${rng.pick(GIVEN_NAMES)}`
    if (!existing.has(candidate)) return candidate
  }
  return `${surname}${rng.pick(SURNAMES)}${rng.pick(GIVEN_NAMES)}`
}

export interface BirthPlan {
  child: Character
  parents: [Character, Character]
  effects: StateChange[]
  title: string
  summary: string
  narrative: string
}

/** 按世界观与亲缘关系确定性规划一次诞生；不满足条件或概率未命中时返回 null。 */
export function planBirth(input: {
  state: WorldState
  year: number
  rng: Rng
  idGen: IdGenerator
  evolutionIntensity: 'conservative' | 'balanced' | 'radical' | number
}): BirthPlan | null {
  const { state, year, rng, idGen } = input
  const intensity = input.evolutionIntensity === 'conservative' ? 0.6
    : input.evolutionIntensity === 'radical' ? 1.4 : 1
  const childCountOf = new Map<string, number>()
  for (const ch of state.characters) {
    for (const pid of ch.lineage?.parentIds ?? []) {
      childCountOf.set(pid, (childCountOf.get(pid) ?? 0) + 1)
    }
  }

  const eligible = state.characters.filter((ch) => {
    if (!ch.state.alive) return false
    const age = ch.profile.age ?? (typeof ch.profile.birthYear === 'number' ? year - ch.profile.birthYear : undefined)
    if (age === undefined || age < 18 || age > 45) return false
    const lifespan = effectiveLifespan(ch, state)
    if (lifespan && age > lifespan * 0.55) return false
    if ((ch.lineage?.generation ?? 1) > 4) return false
    if ((childCountOf.get(ch.id) ?? 0) >= 3) return false
    return true
  })
  if (eligible.length < 2) return null

  const pairs: Array<[Character, Character]> = []
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i]
      const b = eligible[j]
      if (isKin(a, b)) continue
      if (!isAcquainted(a, b)) continue
      const rel = a.relations?.[b.id]
      if ((rel?.affinity ?? 0) < 12) continue
      if (a.profile.gender && b.profile.gender && a.profile.gender === b.profile.gender) continue
      pairs.push([a, b])
    }
  }
  if (!pairs.length) return null

  // 每对每年仅一次低概率判定，且全年最多诞生一名后代：血脉延续是偶然，不是必然。
  const [a, b] = rng.pick(pairs)
  const affinity = a.relations?.[b.id]?.affinity ?? 0
  const chance = 0.06 * intensity * (1 + Math.max(0, affinity) / 100)
  if (!rng.chance(chance)) return null

  const childId = idGen('character')
  const gender = rng.chance(0.5) ? '男' : '女'
  const name = childName(a, b, state, rng)
  const generation = Math.max(a.lineage?.generation ?? 1, b.lineage?.generation ?? 1) + 1
  const parentA = a.profile.gender === '男' ? a : b
  const parentB = a.profile.gender === '男' ? b : a
  const child = CharacterSchema.parse({
    id: childId,
    name,
    definitionRaw: `${name}，${gender}，${parentA.name}与${parentB.name}所生。`,
    profile: {
      gender,
      age: 0,
      birthYear: year,
      identity: `${parentA.profile.identity || parentA.name}之后`,
      background: `${parentA.name}与${parentB.name}的子女，生于第 ${year} 年。`
    },
    personality: [],
    goals: [],
    abilities: {
      powerSystemId: a.abilities?.powerSystemId ?? b.abilities?.powerSystemId,
      path: a.abilities?.path ?? b.abilities?.path,
      realmIndex: 0,
      skills: []
    },
    affiliationId: a.affiliationId ?? b.affiliationId,
    locationRegionId: a.locationRegionId ?? b.locationRegionId,
    inventoryItemIds: [],
    relations: {
      [a.id]: { affinity: 50, trust: 40, label: '父母', met: true },
      [b.id]: { affinity: 50, trust: 40, label: '父母', met: true }
    },
    state: { alive: true, tags: [] },
    memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'minor' },
    lineage: { parentIds: [a.id, b.id], childIds: [], generation }
  })

  const parentRelation: RelationValue = { affinity: 55, trust: 45, label: '子女', met: true }
  const effects: StateChange[] = [
    addChange('characters', child, '血脉诞生'),
    setChange(`characters.${a.id}.lineage.childIds`, [...(a.lineage?.childIds ?? []), childId], '血脉延续'),
    setChange(`characters.${b.id}.lineage.childIds`, [...(b.lineage?.childIds ?? []), childId], '血脉延续'),
    setChange(`characters.${a.id}.relations.${childId}`, parentRelation, '亲子'),
    setChange(`characters.${b.id}.relations.${childId}`, parentRelation, '亲子')
  ]

  // 既有手足之间仅建立可考的亲缘标签；是否相识取决于共同成长环境，不默认熟识。
  const siblings = new Set(
    [...(a.lineage?.childIds ?? []), ...(b.lineage?.childIds ?? [])].filter((id) => id !== childId)
  )
  for (const sid of siblings) {
    const sib = getCharacter(state, sid)
    if (!sib) continue
    const sharedHome = !!child.locationRegionId && sib.locationRegionId === child.locationRegionId
    effects.push(
      setChange(`characters.${childId}.relations.${sid}`, {
        affinity: 20, trust: 12, label: '手足', met: sharedHome
      }, '手足谱系'),
      setChange(`characters.${sid}.relations.${childId}`, {
        affinity: 20, trust: 12, label: '手足', met: sharedHome
      }, '手足谱系')
    )
  }

  return {
    child,
    parents: [a, b],
    effects,
    title: `${a.name}与${b.name}诞下${child.name}`,
    summary: `${a.name}与${b.name}在第 ${year} 年有了${gender === '男' ? '子' : '女'}${child.name}。`,
    narrative: `第 ${year} 年，${a.name}与${b.name}迎来了${child.name}。新生一脉自此列入族谱，来日是否与旁人交织，尚未可知。`
  }
}
