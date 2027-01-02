// 神谕系统（纯逻辑）：任意自然语言 -> 独立代理/离线规则分析每个角色的影响与认知边界
// -> 权威状态变更 -> divine 事件。
// 1) 不设“无法解析即拒绝”的闸门：任何非空指令都生成权威事件与解释，原文全程留痕；
// 2) 影响按角色隔离写入：只对 knows=true 的角色注入记忆/knownEventIds，
//    例如「A 的父亲死了，仅 A 知道」只给 A 注入丧父记忆，其余角色毫不知情；
// 3) 角色内心想法/心性（mindset/moral）可由设定与神谕改写；
// 4) 神谕优先级高于世界规则：领域上限/归属校验放行（authoritative），
//    但结构合法性与原型污染防护仍然强制，且只能写 WorldState 内合法字段（FR-6.3 / FR-6.8）。
import type {
  Character, DivineAnalysis, DivineCharacterImpact, DivineIntent, DivineKind, Faction,
  Item, MoralAlignment, Region, StateChange, WorldEvent, WorldState
} from '../schema'
import { addChange, reduceChanges, removeChange, setChange } from './reducer'
import { getCharacter, getFaction, getItem, getRegion } from './selectors'

// 仅类型依赖 id 生成器；运行时由调用方注入，保持本模块不直接依赖 ids.ts 的实现细节。
export interface DivineCtx {
  worldId: string
  year: number
  sequence: number
  eventId: string
  idGen: (prefix: string) => string
  /** 独立神谕代理的分析结果；缺省时由离线规则分析器兜底。 */
  analysis?: DivineAnalysis
}

type DivineAction =
  | 'destroy' | 'kill' | 'set_mindset' | 'set_rule' | 'set_realm'
  | 'create_region' | 'create_item' | 'relation' | 'fact'
type RelationAction = 'meet' | 'bond' | 'avoid'

interface RelativeMention {
  owner: Character
  relative: Character
  relation: string
}

interface Recognition {
  action: DivineAction
  kind: DivineKind
  targetIds: string[]
  interpretation: string
  eventTitle: string
  eventNarrative: string
  factions: Faction[]
  regions: Region[]
  characters: Character[]
  items: Item[]
  /** 直接点名或经由血脉/亲属指代而死亡的角色。 */
  deathCharacters: Character[]
  /** 亲属指代：如「张三的父亲」-> { owner: 张三, relative: 父亲 }。 */
  relatives: RelativeMention[]
  /** 内心想法/心性改写目标与新值。 */
  mindsetCharacters: Character[]
  mindsetText?: string
  moral?: MoralAlignment
  /** 本条神谕是否所有在世角色均可知；否时按 privateNotes/knownEventIds 精确分配。 */
  publicKnowledge: boolean
  /** 明确知情（或应注入私有记忆）的角色 ID -> 记忆内容。 */
  privateNotes: Record<string, string>
  ruleText?: string
  realmName?: string
  relationAction?: RelationAction
  relationPair?: [Character, Character]
  newName?: string
  newCategory?: 'pill' | 'manual' | 'artifact'
}

const DESTROY_RE = /(毁灭|摧毁|覆灭|灭门|灭掉|灭了|剿灭|攻灭|夷为平地|夷平|抹去|抹掉|毁掉|毁了|踏平|血洗|夷灭)/
const DEATH_RE = /(死了|身死|陨落|身亡|遇害|病故|丧命|遇难|被杀|杀害|刺杀|处死|灭口|暴毙|归天|不在人世|离世|逝去)/
const BREAKTHROUGH_RE = /(突破|晋升|达到|成为|升入|晋入)/
const RULE_RE = /(从此|此后|从今往后|往后|再无|无人可以|无人能|不得|禁止|不可|不能|不许|天规|此界规则)/
const SECRECY_RE = /(仅|只有|唯独|单单|不让|别让|无人知晓|不为人知|悄悄|偷偷|暗中|私密|秘密|独自|私下|神不知鬼不觉)/
const EVIL_MINDSET_RE = /(内心变坏|变坏|黑化|心生恶念|生出恶念|堕入魔道|心术不正|阴狠|歹毒|起意害人|暗生歹念|转为邪恶|向恶)/
const GOOD_MINDSET_RE = /(内心变好|变好|向善|悔悟|幡然|改邪归正|改过自新|弃恶从善|心存善念|善心|转为善良|向善)/
const MINDSET_RE = /(内心|心性|心思|念头|想法|信念|变坏|变好|黑化|向善|悔悟|改邪归正)/
const REGION_NOUN = /(?:古城|城池|山脉|山谷|秘境|遗迹|大殿|神殿|山峰|岛屿|大陆|深渊|湖泊|森林|国度|禁地|宗门|山门)/
const ITEM_NOUN = /(?:神器|灵宝|宝物|丹药|功法|秘籍|长剑|宝刀|法印|宝珠|宝镜|神鼎|神甲|长剑|仙剑|魔刀|印|珠|镜|鼎|卷|书|甲|冠|剑|刀)/
const CREATE_VERB_RE = /(出现|降临|升起|浮现|矗立|形成|诞生|出世|赐下|赐予|赐|炼制出|凝聚出)/
const RELATION_MEET_RE = /(初次相识|相识|相遇|结交|结识|牵线|碰面|打交道)/
const RELATION_BOND_RE = /(情谊加深|关系加深|多往来|常来常往|结为盟友|结盟|亲近|交好|成为挚友|修好|感情更近)/
const RELATION_AVOID_RE = /(互不往来|保持路人|形同陌路|永不相识|不再相见|断绝来往|刻意避开|不相往来)/
const RELATIVE_NOUN = '(父亲|爹|母亲|娘|父|母|兄长|哥哥|弟弟|姐姐|妹妹|师尊|师父|妻子|丈夫|儿子|女儿)'
const RELATIVE_RE = new RegExp(`([\\u4e00-\\u9fa5A-Za-z0-9]{1,6})的${RELATIVE_NOUN}`, 'g')

function uniq<T>(arr: T[]): T[] {
  return Array.from(new Set(arr))
}

function matchEntities<T extends { id: string; name: string }>(text: string, list: T[]): T[] {
  // 长名优先，避免短名遮蔽
  const sorted = [...list].sort((a, b) => b.name.length - a.name.length)
  return sorted.filter((e) => e.name && e.name.length >= 2 && text.includes(e.name))
}

/** 从「……出现/赐下 [一座/一件] [名为X的] <名词>」中抽取新实体名，剔除动词与量词。 */
function extractName(text: string, nounRe: RegExp): string | undefined {
  const clauses = text.split(/[，,。；;、！!？?\s]+/).filter(Boolean)
  for (const clause of clauses) {
    const verb = CREATE_VERB_RE.exec(clause)
    if (!verb || !nounRe.test(clause)) continue
    const after = clause.slice(verb.index + verb[0].length)

    const named = /(?:名为|叫作|名叫|叫)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14})/.exec(after)
    if (named) {
      // 「名为玄溟的神秘古城」→ 玄溟；「名为幽冥古城」→ 幽冥。
      // 优先按「的」截断，避免名称本身含名词字（如「太虚剑诀」中的「剑」）被误切。
      const withDe = /^([^的]{2,14})的/.exec(named[1])
      const clean = withDe
        ? withDe[1].trim()
        : named[1].split(new RegExp(`${nounRe.source}.*$`))[0].trim()
      if (clean.length >= 2) return clean
    }

    const m = new RegExp(`([\\u4e00-\\u9fa5A-Za-z0-9]{1,12}?${nounRe.source})`).exec(after)
    if (!m) continue
    const clean = m[1]
      .replace(/^(?:一座|一个|一片|一件|一柄|一枚|一卷|一尊|那座|那个|了|的)+/, '')
      .replace(/的$/, '')
      .trim()
    if (clean.length >= 2) return clean
  }
  return undefined
}

/** 宝物类别由指令名词与名称共同推断，避免「名为回春的丹药」被误判为法器。 */
function inferItemCategory(text: string, name: string): 'pill' | 'manual' | 'artifact' {
  if (/丹/.test(text) || /丹/.test(name)) return 'pill'
  if (/(功法|秘籍|剑诀|经|卷|书)/.test(text) || /(功|卷|书|经)/.test(name)) return 'manual'
  return 'artifact'
}

/**
 * 定位心性改写的目标角色：按分句取「让/使 X 内心变坏」或距「变坏/向善」最近的角色名，
 * 避免同一句中提及的旁人或亲属被误当成改心对象。
 */
function resolveMindsetTargets(text: string, state: WorldState): Character[] {
  const out: Character[] = []
  const clauses = text.split(/[，,。；;、！!？?\s]+/).filter(Boolean)
  for (const clause of clauses) {
    const shift = EVIL_MINDSET_RE.exec(clause) ?? GOOD_MINDSET_RE.exec(clause)
    if (!shift) continue
    const mentions = matchEntities(clause, state.characters)
      .map((c) => ({ c, at: clause.indexOf(c.name) }))
      .sort((a, b) => a.at - b.at)
    if (!mentions.length) {
      if (/(所有人|众人|世人|所有人内心|大家)/.test(clause)) {
        for (const c of state.characters.filter((x) => x.state.alive)) {
          if (!out.some((x) => x.id === c.id)) out.push(c)
        }
      }
      continue
    }
    const leading = /^(?:让|使|令|命令|赐)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,8})/.exec(clause)?.[1]
    const before = mentions.filter((m) => m.at < shift.index)
    const after = mentions.filter((m) => m.at >= shift.index + shift[0].length)
    const chosen = (leading && mentions.find((m) => m.c.name === leading)?.c)
      ?? before[before.length - 1]?.c
      ?? after[0]?.c
    if (chosen && !out.some((x) => x.id === chosen.id)) out.push(chosen)
  }
  return out
}

/** 解析「A 的父亲/母亲/师尊…」这类亲属指代：血脉优先，其次姓氏 + 辈分 + 性别。 */
function resolveRelatives(text: string, state: WorldState): RelativeMention[] {
  const out: RelativeMention[] = []
  RELATIVE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RELATIVE_RE.exec(text)) !== null) {
    const [, ownerName, relation] = m
    const owner = state.characters.find((c) => c.name === ownerName)
    if (!owner) continue
    const genderHint = /父|爹|兄|哥|弟|夫|儿子/.test(relation) ? '男' : /母|娘|姐|妹|妻|女儿/.test(relation) ? '女' : undefined
    const elder = /父|母|爹|娘|师|兄|姐/.test(relation)
    const younger = /弟|妹|儿子|女儿/.test(relation)
    let target: Character | undefined

    if (elder) {
      const parents = owner.lineage.parentIds.map((id) => getCharacter(state, id)).filter((c): c is Character => !!c)
      target = parents.find((p) => !genderHint || p.profile.gender === genderHint) ?? parents[0]
      if (!target && relation === '师尊' || !target && relation === '师父') {
        target = state.characters.find((c) => c.id !== owner.id && c.affiliationId === owner.affiliationId && c.profile.age !== undefined && owner.profile.age !== undefined && c.profile.age > owner.profile.age)
      }
    } else if (younger) {
      const children = owner.lineage.childIds.map((id) => getCharacter(state, id)).filter((c): c is Character => !!c)
      target = children.find((p) => !genderHint || p.profile.gender === genderHint) ?? children[0]
    }
    if (!target) {
      const sameSurname = owner.name[0]
      target = state.characters.find((c) =>
        c.id !== owner.id &&
        c.name[0] === sameSurname &&
        (!genderHint || !c.profile.gender || c.profile.gender === genderHint) &&
        (elder
          ? (c.lineage.generation < owner.lineage.generation ||
            (c.profile.age !== undefined && owner.profile.age !== undefined && c.profile.age > owner.profile.age))
          : younger
            ? (c.lineage.generation > owner.lineage.generation ||
              (c.profile.age !== undefined && owner.profile.age !== undefined && c.profile.age < owner.profile.age))
            : false)
      )
    }
    if (target) out.push({ owner, relative: target, relation })
  }
  return out
}

/** 识别神谕意图并解析目标实体、亲属关系、知情范围（不产生状态变更）。 */
export function recognizeDivine(text: string, state: WorldState): Recognition {
  const factions = matchEntities(text, state.factions)
  const regions = matchEntities(text, state.regions)
  const characters = matchEntities(text, state.characters)
  const items = matchEntities(text, state.items)
  const relatives = DEATH_RE.test(text) || SECRECY_RE.test(text) ? resolveRelatives(text, state) : []
  const secrecy = SECRECY_RE.test(text)
  const targetIds = uniq([
    ...factions.map((f) => f.id),
    ...regions.map((r) => r.id),
    ...characters.map((c) => c.id),
    ...items.map((i) => i.id),
    ...relatives.map((r) => r.relative.id)
  ])

  const base = {
    targetIds, factions, regions, characters, items, relatives,
    deathCharacters: [], mindsetCharacters: [],
    publicKnowledge: !secrecy,
    privateNotes: {} as Record<string, string>
  }
  const destructive = DESTROY_RE.test(text) && (factions.length || regions.length || items.length || characters.length)

  // 1) 死亡 / 亲属离世：按血脉解析目标，并按认知边界分配私有记忆
  const deathCharacters: Character[] = []
  if (DEATH_RE.test(text)) {
    for (const r of relatives) {
      deathCharacters.push(r.relative)
      const note = `${r.owner.name}的${r.relation}${r.relative.name}于此时离世，${secrecy ? '此事仅自己知晓，未向外声张' : '消息传开'}。`
      base.privateNotes[r.owner.id] = note
    }
    if (!relatives.length) {
      for (const c of characters) deathCharacters.push(c)
    }
  }

  // 2) 内心想法 / 心性改写（善恶倾向）
  const evil = EVIL_MINDSET_RE.test(text)
  const good = GOOD_MINDSET_RE.test(text)
  const mindsetCharacters = MINDSET_RE.test(text) && (evil || good)
    ? resolveMindsetTargets(text, state)
    : []
  const moral: MoralAlignment | undefined = evil ? 'evil' : good ? 'good' : undefined
  const mindsetClause = text.split(/[，,。；;、！!？?\s]+/).find((c) => EVIL_MINDSET_RE.test(c) || GOOD_MINDSET_RE.test(c)) ?? text.trim()
  const mindsetText = mindsetCharacters.length ? mindsetClause.trim() : undefined
  for (const c of mindsetCharacters) {
    base.privateNotes[c.id] = base.privateNotes[c.id] ?? `${c.name}心念转变：${mindsetText}`
  }
  if (mindsetCharacters.length && !secrecy) {
    // 内心活动默认仅本人可知，除非原文明示公开宣告
    base.publicKnowledge = /公开|昭告|告知天下|众人皆知|宣布/.test(text)
  }

  // 3) 毁灭 / 摧毁（宗门、区域、宝物、角色）
  if (destructive) {
    const names = [...factions, ...regions, ...items, ...characters].map((e) => e.name)
    const interpreted = `神谕降灾：${uniq(names).join('、')} 将被毁灭/摧毁，相关势力、区域、成员与宝物状态联动结算。`
    return {
      ...base,
      action: 'destroy',
      kind: 'event',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      interpretation: interpreted,
      eventTitle: `神谕·${factions[0]?.name ?? regions[0]?.name ?? '天降异象'}之劫`,
      eventNarrative: `天降神谕，言出法随。${text}\n\n随着神谕落下，${uniq(names).join('、')} 遭遇灭顶之灾，因果在世界中蔓延。`
    }
  }

  // 4) 死亡（含亲属指代）
  if (deathCharacters.length) {
    const names = uniq(deathCharacters.map((c) => c.name))
    return {
      ...base,
      action: 'kill',
      kind: 'character',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      interpretation: secrecy
        ? `神谕密令：${names.join('、')} 离世；仅指定角色知情并注入私有记忆，其余角色不知情。`
        : `神谕定命：${names.join('、')} 于本年离世，相关因果按知情范围传播。`,
      eventTitle: `神谕·${names.join('、')}之殁`,
      eventNarrative: `${text}\n\n${names.join('、')} 的命数就此落定。${secrecy ? '此事被隐秘压下，唯有当事人心知肚明。' : '消息在世间流传，因果随之转动。'}`
    }
  }

  // 5) 内心想法改写
  if (mindsetCharacters.length) {
    const names = mindsetCharacters.map((c) => c.name)
    return {
      ...base,
      action: 'set_mindset',
      kind: 'character',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      interpretation: `神谕改心：${names.join('、')} 的内心想法转为「${moral === 'evil' ? '向恶' : '向善'}」，并写入各自私有记忆，不改变其他角色的认知。`,
      eventTitle: `神谕·${names.join('、')}心念转${moral === 'evil' ? '恶' : '善'}`,
      eventNarrative: `${text}\n\n一念既起，${names.join('、')} 的心性悄然改写；旁人若未被告知，便无从窥见这份 Change。`.replace('Change', '变化')
    }
  }

  // 5.5) 关系牵线 / 加深 / 保持路人（在 RULE_RE 之前，避免「从此互不往来」被误判为纯立法）
  if (characters.length >= 2) {
    const pair: [Character, Character] = [characters[0], characters[1]]
    const [a, b] = pair
    const notes = {
      ...base.privateNotes,
      [a.id]: base.privateNotes[a.id] ?? `神谕牵动与${b.name}的缘分：${text.trim()}`,
      [b.id]: base.privateNotes[b.id] ?? `神谕牵动与${a.name}的缘分：${text.trim()}`
    }
    const relBase = {
      ...base,
      privateNotes: notes,
      kind: 'relation' as const,
      action: 'relation' as const,
      relationPair: pair,
      deathCharacters, mindsetCharacters, mindsetText, moral
    }
    if (RELATION_AVOID_RE.test(text)) {
      return {
        ...relBase,
        relationAction: 'avoid',
        interpretation: `神谕疏离：${a.name}与${b.name}从此保持路人，互不相识、不再自然相遇。`,
        eventTitle: `神谕·${a.name}与${b.name}形同陌路`,
        eventNarrative: `${text}\n\n自此二人缘分被刻意隔阻断绝，纵然同处一地也多半擦肩而过。`
      }
    }
    if (RELATION_BOND_RE.test(text)) {
      return {
        ...relBase,
        relationAction: 'bond',
        interpretation: `神谕笃情：${a.name}与${b.name}往来渐密，好感与信任同步加深。`,
        eventTitle: `神谕·${a.name}与${b.name}情谊渐笃`,
        eventNarrative: `${text}\n\n二人自此频相往来，情谊在岁月中愈发笃定。`
      }
    }
    if (RELATION_MEET_RE.test(text)) {
      return {
        ...relBase,
        relationAction: 'meet',
        interpretation: `神谕牵线：${a.name}与${b.name}由此初次相识，结下浅浅缘分，来日深浅仍由演化决定。`,
        eventTitle: `神谕·${a.name}与${b.name}初次相识`,
        eventNarrative: `${text}\n\n因这一道机缘，${a.name}与${b.name}互通姓名，故事自此有了交汇的可能。`
      }
    }
  }

  // 6) 角色境界 / 突破
  if (characters.length && BREAKTHROUGH_RE.test(text)) {
    const ch = characters[0]
    let realmName: string | undefined
    for (const ps of state.powerSystems) {
      for (const r of ps.realms) {
        if (r.name && text.includes(r.name)) {
          realmName = r.name
          break
        }
      }
      if (realmName) break
    }
    if (realmName) {
      return {
        ...base,
        action: 'set_realm',
        kind: 'character',
        deathCharacters, mindsetCharacters, mindsetText, moral,
        realmName,
        interpretation: `神谕加持：${ch.name} 的修为将被直接提升至「${realmName}」境界，不受常规修炼进度限制。`,
        eventTitle: `神谕·${ch.name}突破${realmName}`,
        eventNarrative: `${text}\n\n神谕之力灌入 ${ch.name} 之身，境界壁垒应声而碎，直接成就 ${realmName}。`
      }
    }
  }

  // 7) 创造区域（古城 / 秘境 / 山脉 ...）
  if (CREATE_VERB_RE.test(text) && REGION_NOUN.test(text) && regions.length === 0) {
    const newName = extractName(text, REGION_NOUN) ?? '神谕秘境'
    return {
      ...base,
      action: 'create_region',
      kind: 'fact',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      newName,
      interpretation: `神谕创世：一处名为「${newName}」的区域凭空显现于世间，并与已有地域相连。`,
      eventTitle: `神谕·${newName}现世`,
      eventNarrative: `${text}\n\n神谕落下，天地造化，${newName} 自虚空中浮现，成为世界版图中新的所在。`
    }
  }

  // 8) 创造宝物 / 丹药 / 功法
  if (CREATE_VERB_RE.test(text) && ITEM_NOUN.test(text) && items.length === 0) {
    const newName = extractName(text, ITEM_NOUN) ?? '神谕至宝'
    const category = inferItemCategory(text, newName)
    return {
      ...base,
      action: 'create_item',
      kind: 'item',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      newName,
      newCategory: category,
      interpretation: `神谕赐宝：「${newName}」(${category}) 降临世间，等待有缘者得之。`,
      eventTitle: `神谕·${newName}出世`,
      eventNarrative: `${text}\n\n神谕赐下造化，${newName} 携无上威能现世，落入世界的因果长河。`
    }
  }

  // 9) 规则变更（从此无人可飞升 / 禁止 ...）
  if (RULE_RE.test(text)) {
    return {
      ...base,
      action: 'set_rule',
      kind: 'rule',
      deathCharacters, mindsetCharacters, mindsetText, moral,
      ruleText: text.trim(),
      interpretation: `神谕立法：世界规则被权威改写，新公理为「${text.trim()}」，优先级高于既有世界规则。`,
      eventTitle: '神谕·天规改写',
      eventNarrative: `${text}\n\n一道神谕响彻天地，世界的根本法则随之改变，此后此界皆遵此令。`
    }
  }

  // 10) 任意其它内容：不拒绝，作为权威事实/叙事生效，点名角色仍收到私有记忆
  for (const c of characters) {
    base.privateNotes[c.id] = base.privateNotes[c.id] ?? `神谕降临：${text.trim()}`
  }
  const short = text.trim().replace(/\s+/g, ' ').slice(0, 18)
  return {
    ...base,
    action: 'fact',
    kind: 'fact',
    deathCharacters, mindsetCharacters, mindsetText, moral,
    interpretation: `神谕记为权威事实：${text.trim()}`,
    eventTitle: `神谕·${short || '天意降世'}`,
    eventNarrative: `${text.trim()}\n\n此言已被天地记下，成为此后推演不可违逆的既定事实。`
  }
}

/** 依据识别结果构建权威 StateChange[]（含灭门联动、死亡、心性改写与记忆注入）。 */
export function buildDivineChanges(
  rec: Recognition,
  state: WorldState,
  ctx: DivineCtx
): StateChange[] {
  const changes: StateChange[] = []
  const { year, eventId, idGen } = ctx

  switch (rec.action) {
    case 'destroy': {
      const destroyedFactionIds = new Set(rec.factions.map((f) => f.id))
      const ruinedRegionIds = new Set(rec.regions.map((r) => r.id))

      for (const f of rec.factions) {
        changes.push(setChange(`factions.${f.id}.status`, 'destroyed', '神谕毁灭势力'))
        changes.push(setChange(`factions.${f.id}.destroyedYear`, year, '神谕毁灭年份'))
        changes.push(setChange(`factions.${f.id}.destroyedByEventId`, eventId, '毁灭因果事件'))
        for (const rid of f.regionIds ?? []) ruinedRegionIds.add(rid)

        // 成员与领袖：宗门覆灭后流亡（解除归属 + 流亡标签），不强制死亡
        const memberIds = uniq([...(f.memberIds ?? []), f.leaderId].filter(Boolean) as string[])
        for (const cid of memberIds) {
          const ch = getCharacter(state, cid)
          if (!ch) continue
          changes.push(removeChange(`characters.${cid}.affiliationId`, undefined, '宗门覆灭，成员流亡'))
          changes.push(addChange(`characters.${cid}.state.tags`, '流亡', '宗门覆灭'))
        }
      }

      for (const rid of ruinedRegionIds) {
        const region = getRegion(state, rid)
        if (!region) continue
        changes.push(setChange(`regions.${rid}.status`, 'ruined', '神谕毁灭区域'))
        if (region.ownerFactionId && destroyedFactionIds.has(region.ownerFactionId)) {
          changes.push(removeChange(`regions.${rid}.ownerFactionId`, undefined, '归属势力已灭'))
        }
        for (const it of state.items) {
          if (it.locationRegionId === rid && it.status !== 'destroyed') {
            changes.push(setChange(`items.${it.id}.status`, 'destroyed', '区域毁灭波及宝物'))
            changes.push(setChange(`items.${it.id}.destroyedByEventId`, eventId, '毁灭因果事件'))
          }
        }
      }

      for (const f of rec.factions) {
        const memberSet = new Set(uniq([...(f.memberIds ?? []), f.leaderId].filter(Boolean) as string[]))
        for (const it of state.items) {
          if (it.status !== 'intact' && it.status !== 'sealed') continue
          const heldByMember = !!it.ownerCharacterId && memberSet.has(it.ownerCharacterId)
          const inHomeRegion = !!it.locationRegionId && (f.regionIds ?? []).includes(it.locationRegionId)
          if (!heldByMember && !inHomeRegion) continue
          if (it.locationRegionId && ruinedRegionIds.has(it.locationRegionId)) continue
          changes.push(setChange(`items.${it.id}.status`, 'lost', '宗门覆灭，宝物在动乱中遗失'))
        }
      }

      for (const c of rec.characters) {
        if (!rec.factions.some((f) => (f.memberIds ?? []).includes(c.id) || f.leaderId === c.id)) {
          changes.push(setChange(`characters.${c.id}.state.injury`, '遭神谕重创', '神谕直接降灾'))
        }
      }
      for (const it of rec.items) {
        if (it.status !== 'destroyed') {
          changes.push(setChange(`items.${it.id}.status`, 'destroyed', '神谕直接毁灭宝物'))
          changes.push(setChange(`items.${it.id}.destroyedByEventId`, eventId, '毁灭因果事件'))
        }
      }
      break
    }

    case 'kill': {
      for (const c of rec.deathCharacters) {
        if (!c.state.alive) continue
        changes.push(setChange(`characters.${c.id}.state.alive`, false, '神谕定命'))
        changes.push(setChange(`characters.${c.id}.state.deathYear`, year, '神谕定命'))
        changes.push(setChange(`characters.${c.id}.state.deathCause`, '神谕定命', '神谕定命'))
        changes.push(setChange(`characters.${c.id}.state.injury`, '神谕定命而殁', '神谕定命'))
      }
      break
    }

    case 'set_mindset': {
      for (const c of rec.mindsetCharacters) {
        if (rec.mindsetText) changes.push(setChange(`characters.${c.id}.mindset`, rec.mindsetText, '神谕改心'))
        if (rec.moral) changes.push(setChange(`characters.${c.id}.moral`, rec.moral, '神谕改心'))
        changes.push(addChange(`characters.${c.id}.state.tags`, rec.moral === 'evil' ? '心性转恶' : '心性向善', '神谕改心'))
      }
      break
    }

    case 'set_rule': {
      const rule = rec.ruleText ?? ''
      if (rule) changes.push(addChange('rules', `【神谕】${rule}`, '神谕立法'))
      break
    }

    case 'set_realm': {
      const ch = rec.characters[0]
      if (!ch || !rec.realmName) break
      let psId = ch.abilities.powerSystemId
      let realmIndex = -1
      for (const ps of state.powerSystems) {
        const idx = ps.realms.findIndex((r) => r.name === rec.realmName)
        if (idx >= 0) {
          if (!psId) psId = ps.id
          if (ps.id === psId || !ch.abilities.powerSystemId) {
            realmIndex = idx
            psId = ps.id
            break
          }
        }
      }
      if (realmIndex < 0) break
      if (!ch.abilities.powerSystemId && psId) {
        changes.push(setChange(`characters.${ch.id}.abilities.powerSystemId`, psId, '神谕指定修炼体系'))
      }
      changes.push(setChange(`characters.${ch.id}.abilities.realmIndex`, realmIndex, '神谕直接提升境界'))
      changes.push(addChange(`characters.${ch.id}.state.tags`, '神谕加持', '神谕提升'))
      break
    }

    case 'create_region': {
      const id = idGen('r')
      const firstRegion = state.regions[0]
      const region: Region = {
        id,
        name: rec.newName ?? '神谕秘境',
        description: '因神谕而凭空显现的神秘所在。',
        terrain: '未知',
        resources: [],
        danger: 5,
        adjacency: firstRegion ? [firstRegion.id] : [],
        status: 'normal',
        originEventId: eventId
      }
      changes.push(addChange('regions', region, '神谕创造区域'))
      if (firstRegion) {
        changes.push(addChange(`regions.${firstRegion.id}.adjacency`, id, '新区域与既有地域相连'))
      }
      break
    }

    case 'create_item': {
      const id = idGen('item')
      const item: Item = {
        id,
        name: rec.newName ?? '神谕至宝',
        category: rec.newCategory ?? 'artifact',
        rarity: '神赐',
        description: '由神谕赐下的宝物。',
        ability: '蕴含神谕之力',
        status: 'intact',
        originEventId: eventId,
        createdByEventId: eventId,
        locationRegionId: state.regions[0]?.id
      }
      changes.push(addChange('items', item, '神谕创造宝物'))
      break
    }

    case 'relation': {
      const pair = rec.relationPair
      if (pair) {
        const [a, b] = pair
        const clamp = (n: number) => Math.max(-100, Math.min(100, n))
        const relOf = (x: Character, y: Character) => getCharacter(state, x.id)?.relations?.[y.id]
        const ab = relOf(a, b)
        const ba = relOf(b, a)
        let aVal: { affinity: number; trust: number; met?: boolean; label?: string }
        let bVal: { affinity: number; trust: number; met?: boolean; label?: string }
        if (rec.relationAction === 'avoid') {
          aVal = { affinity: Math.min(ab?.affinity ?? 0, -10), trust: Math.min(ab?.trust ?? 0, -8), met: false, label: '路人' }
          bVal = { affinity: Math.min(ba?.affinity ?? 0, -10), trust: Math.min(ba?.trust ?? 0, -8), met: false, label: '路人' }
        } else if (rec.relationAction === 'bond') {
          const aAff = clamp((ab?.affinity ?? 0) + 25)
          const bAff = clamp((ba?.affinity ?? 0) + 25)
          aVal = {
            affinity: aAff, trust: clamp((ab?.trust ?? 0) + 20), met: true,
            label: aAff >= 60 ? '盟友' : '挚友'
          }
          bVal = {
            affinity: bAff, trust: clamp((ba?.trust ?? 0) + 20), met: true,
            label: bAff >= 60 ? '盟友' : '挚友'
          }
        } else {
          aVal = { affinity: Math.max(ab?.affinity ?? 0, 4), trust: Math.max(ab?.trust ?? 0, 2), met: true, label: ab?.label ?? '相识' }
          bVal = { affinity: Math.max(ba?.affinity ?? 0, 4), trust: Math.max(ba?.trust ?? 0, 2), met: true, label: ba?.label ?? '相识' }
        }
        changes.push(
          setChange(`characters.${a.id}.relations.${b.id}`, aVal, '神谕关系结算'),
          setChange(`characters.${b.id}.relations.${a.id}`, bVal, '神谕关系结算')
        )
      }
      break
    }

    default:
      break
  }

  // 叠加非主类的辅助影响：如「毁灭青云宗，张三内心变坏，仅张三知晓」
  if (rec.action !== 'set_mindset' && rec.mindsetCharacters.length) {
    for (const c of rec.mindsetCharacters) {
      if (rec.mindsetText) changes.push(setChange(`characters.${c.id}.mindset`, rec.mindsetText, '神谕改心'))
      if (rec.moral) changes.push(setChange(`characters.${c.id}.moral`, rec.moral, '神谕改心'))
      changes.push(addChange(`characters.${c.id}.state.tags`, rec.moral === 'evil' ? '心性转恶' : '心性向善', '神谕改心'))
    }
  }
  if (rec.action !== 'kill' && rec.deathCharacters.length) {
    for (const c of rec.deathCharacters) {
      if (!c.state.alive) continue
      changes.push(setChange(`characters.${c.id}.state.alive`, false, '神谕定命'))
      changes.push(setChange(`characters.${c.id}.state.deathYear`, year, '神谕定命'))
      changes.push(setChange(`characters.${c.id}.state.deathCause`, '神谕定命', '神谕定命'))
    }
  }
  return changes
}

/** 离线确定性兜底分析器：无模型或模型失效时仍保证每条神谕生效并逐角色写入影响。 */
export function fallbackDivineAnalysis(rawText: string, state: WorldState, ctx: DivineCtx): DivineAnalysis {
  const rec = recognizeDivine(rawText, state)
  const changes = buildDivineChanges(rec, state, ctx)
  const knowDefault = rec.publicKnowledge
  const characters: DivineCharacterImpact[] = state.characters.map((c) => ({
    characterId: c.id,
    knows: knowDefault || !!rec.privateNotes[c.id] || rec.mindsetCharacters.some((m) => m.id === c.id),
    memory: rec.privateNotes[c.id],
    tags: [],
    changes: []
  }))
  return {
    interpretation: rec.interpretation,
    eventTitle: rec.eventTitle,
    eventNarrative: rec.eventNarrative,
    publicKnowledge: knowDefault,
    action: rec.action,
    kind: rec.kind,
    changes,
    characters
  }
}

/** 将代理输出中的实体名归一化为 ID，避免「characters.张三.xxx」这类路径被结构校验拒绝。 */
function canonicalizeId(idOrName: string, state: WorldState): string | undefined {
  const trim = idOrName.trim()
  const all = [
    ...state.characters, ...state.factions, ...state.regions, ...state.items, ...state.powerSystems
  ]
  const exact = all.find((e) => e.id === trim || e.name === trim)
  if (exact) return exact.id
  const sorted = [...all].sort((a, b) => b.name.length - a.name.length)
  const named = sorted.find((e) => e.name.length >= 2 && trim.includes(e.name))
  return named?.id
}

function normalizeChange(change: StateChange, state: WorldState): StateChange {
  const segs = (change.path ?? '').split('.').filter(Boolean)
  if (segs.length < 2) return change
  const prefix = segs[0]
  if (['characters', 'factions', 'regions', 'items', 'powerSystems'].includes(prefix)) {
    const id = canonicalizeId(segs[1], state)
    if (id && id !== segs[1]) segs[1] = id
    if (prefix === 'characters' && segs[2] === 'relations' && segs.length >= 4) {
      const relId = canonicalizeId(segs[3], state)
      if (relId && relId !== segs[3]) segs[3] = relId
    }
  }
  return { ...change, path: segs.join('.') }
}

/** 合并离线规则分析与独立代理分析：代理优先解释与认知，确定性规则补足结构变更。 */
function composeAnalysis(rawText: string, state: WorldState, ctx: DivineCtx, agent?: DivineAnalysis): {
  analysis: DivineAnalysis
  rec: Recognition
} {
  const rec = recognizeDivine(rawText, state)
  const fallback = fallbackDivineAnalysis(rawText, state, ctx)
  if (!agent) return { analysis: fallback, rec }

  const baseImpacts = new Map<string, DivineCharacterImpact>()
  for (const imp of fallback.characters) {
    const cid = canonicalizeId(imp.characterId, state)
    if (cid) baseImpacts.set(cid, imp)
  }
  for (const imp of agent.characters) {
    const cid = canonicalizeId(imp.characterId, state)
    if (!cid) continue
    const prev = baseImpacts.get(cid)
    const merged: DivineCharacterImpact = {
      characterId: cid,
      knows: imp.knows ?? (agent.publicKnowledge ? (prev?.knows ?? true) : false),
      ...(imp.memory ?? prev?.memory ? { memory: imp.memory ?? prev?.memory } : {}),
      ...(imp.mindset ?? prev?.mindset ? { mindset: imp.mindset ?? prev?.mindset } : {}),
      ...(imp.moral ?? prev?.moral ? { moral: imp.moral ?? prev?.moral } : {}),
      tags: uniq([...(prev?.tags ?? []), ...(imp.tags ?? [])]),
      changes: [...(prev?.changes ?? []), ...(imp.changes ?? [])]
    }
    baseImpacts.set(cid, merged)
  }
  // 未出现在代理列表中的角色沿用代理 publicKnowledge，避免私有神谕泄漏给所有人
  for (const c of state.characters) {
    if (!baseImpacts.has(c.id)) {
      baseImpacts.set(c.id, {
        characterId: c.id,
        knows: agent.publicKnowledge,
        tags: [],
        changes: []
      })
    }
  }
  return {
    rec,
    analysis: {
      interpretation: agent.interpretation || fallback.interpretation,
      eventTitle: agent.eventTitle || fallback.eventTitle,
      eventNarrative: agent.eventNarrative || fallback.eventNarrative,
      publicKnowledge: agent.publicKnowledge && ![...baseImpacts.values()].some((i) => !i.knows),
      action: agent.action ?? fallback.action,
      kind: agent.kind ?? fallback.kind,
      changes: [...fallback.changes, ...agent.changes],
      characters: [...baseImpacts.values()]
    }
  }
}

export interface DivineExecution {
  ok: boolean
  error?: string
  state: WorldState
  commandId: string
  event?: WorldEvent
  intent?: DivineIntent
  eventIds: string[]
  affectedCharacterIds: string[]
  affectedFactionIds: string[]
  affectedRegionId?: string
}

/**
 * 在年度事务的神谕阶段执行一条神谕：独立代理分析（或离线规则兜底）-> 归一化
 * -> 权威归约 -> 按知情人注入记忆与认知边界 -> 生成 divine 事件。
 * 任何非空自然语言都权威生效，原文、解释与影响全程留痕；结构非法的单条变更会被忽略而非整条拒绝。
 */
export function executeDivine(
  state: WorldState,
  rawText: string,
  commandId: string,
  ctx: DivineCtx
): DivineExecution {
  const text = (rawText ?? '').trim()
  if (!text) {
    return {
      ok: false, error: '神谕内容不能为空', state, commandId,
      eventIds: [], affectedCharacterIds: [], affectedFactionIds: []
    }
  }
  const { analysis, rec } = composeAnalysis(text, state, ctx, ctx.analysis)
  const impacts = new Map<string, DivineCharacterImpact>()
  for (const imp of analysis.characters) {
    const cid = canonicalizeId(imp.characterId, state)
    if (cid) impacts.set(cid, imp)
  }

  const aliveIds = state.characters.filter((c) => c.state.alive).map((c) => c.id)
  const knowIds = aliveIds.filter((cid) => impacts.get(cid)?.knows !== false)
  const publicKnowledge = knowIds.length > 0 && knowIds.length === aliveIds.length
  const knownSet = new Set(knowIds)

  const rawChanges: StateChange[] = [
    ...analysis.changes,
    // 逐角色写入私有记忆、内心想法、标签与知情事件
    ...state.characters.flatMap((c): StateChange[] => {
      const imp = impacts.get(c.id)
      if (!imp) return []
      const out: StateChange[] = []
      if (c.state.alive && knownSet.has(c.id)) {
        if (imp.memory?.trim()) {
          out.push(addChange(`characters.${c.id}.memory.privateNotes`, `第${ctx.year}年·${imp.memory.trim()}`, '神谕私有记忆'))
        }
        out.push(addChange(`characters.${c.id}.memory.knownEventIds`, ctx.eventId, '神谕认知'))
      }
      if (imp.mindset?.trim()) {
        out.push(setChange(`characters.${c.id}.mindset`, imp.mindset.trim(), '神谕改心'))
      }
      if (imp.moral) {
        out.push(setChange(`characters.${c.id}.moral`, imp.moral, '神谕改心'))
      }
      for (const tag of imp.tags ?? []) {
        out.push(addChange(`characters.${c.id}.state.tags`, tag, '神谕影响'))
      }
      for (const ch of imp.changes ?? []) out.push(ch)
      return out
    })
  ].map((c) => normalizeChange(c, state))

  const { state: next, applied, rejected } = reduceChanges(state, rawChanges, { authoritative: true })
  if (rejected.length) {
    console.info('[WorldWeaver] 神谕忽略无效变更:', rejected.map((r) => `${r.change.path}: ${r.error}`).join('；'))
  }

  const affectedCharacterIds = uniq([
    ...rec.targetIds.filter((id) => state.characters.some((c) => c.id === id)),
    ...rec.relatives.map((r) => r.relative.id),
    ...[...impacts.entries()].filter(([, imp]) =>
      imp.memory || imp.mindset || imp.moral || (imp.tags?.length ?? 0) > 0 || (imp.changes?.length ?? 0) > 0
    ).map(([cid]) => cid)
  ])
  const affectedFactionIds = rec.factions.map((f) => f.id)
  const affectedRegionId = rec.regions[0]?.id ?? rec.factions[0]?.regionIds?.[0]

  const knowSummary = publicKnowledge
    ? '所有在世角色均知晓'
    : `仅 ${knowIds.map((id) => getCharacter(next, id)?.name ?? id).join('、') || '无人'} 知晓`
  const interpretation = `${analysis.interpretation || `神谕权威生效：${text}`}（${knowSummary}；原文：${text}）`
  const intent: DivineIntent = {
    kind: analysis.kind ?? rec.kind,
    hard: true,
    targetIds: rec.targetIds,
    scope: knowSummary,
    interpretation,
    action: analysis.action ?? rec.action,
    changes: applied,
    eventTitle: analysis.eventTitle || rec.eventTitle,
    eventNarrative: analysis.eventNarrative || rec.eventNarrative
  }

  const event: WorldEvent = {
    id: ctx.eventId,
    worldId: ctx.worldId,
    year: ctx.year,
    sequence: ctx.sequence,
    dateLabel: '神谕',
    type: 'divine',
    importance: 5,
    title: intent.eventTitle || '神谕降临',
    summary: interpretation,
    narrative: `${text}\n\n${intent.eventNarrative || ''}`.trim(),
    participantIds: publicKnowledge ? aliveIds : knowIds,
    factionIds: affectedFactionIds,
    regionId: affectedRegionId,
    causeEventIds: [],
    effects: applied,
    visibility: publicKnowledge ? 'public' : 'private',
    source: 'divine',
    commandId
  }

  return {
    ok: true,
    state: next,
    event,
    intent,
    eventIds: [ctx.eventId],
    commandId,
    affectedCharacterIds,
    affectedFactionIds,
    affectedRegionId
  }
}

// 重新导出选择器，便于编排层从单一模块取用
export { getCharacter, getFaction, getItem, getRegion }
