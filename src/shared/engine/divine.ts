// 神谕系统（纯逻辑）：自然语言 -> 结构化意图 -> 权威状态变更 -> divine 事件。
// 规则解析器离线可测，覆盖 FR-6.6 典型指令；主进程模型网关可先用 LLM 解析，失败回退本模块。
// 神谕优先级高于世界规则：领域上限/归属校验放行（authoritative），但结构合法性与
// 原型污染防护仍然强制，且只能写 WorldState 内合法字段（FR-6.3 / FR-6.8）。
import type {
  Character, DivineIntent, DivineKind, Faction, Item, Region, StateChange,
  WorldEvent, WorldState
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
}

type DivineAction =
  | 'destroy' | 'set_rule' | 'set_realm' | 'create_region' | 'create_item'
  | 'unknown'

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
  ruleText?: string
  realmName?: string
  newName?: string
  newCategory?: 'pill' | 'manual' | 'artifact'
}

const DESTROY_RE = /(毁灭|摧毁|覆灭|灭门|灭掉|灭了|剿灭|攻灭|夷为平地|夷平|抹去|毁掉|毁了|踏平|血洗|夷灭)/
const BREAKTHROUGH_RE = /(突破|晋升|达到|成为|升入|晋入)/
const RULE_RE = /(从此|此后|从今往后|往后|再无|无人可以|无人能|不得|禁止|不可|不能|不许|天规|此界规则)/
const REGION_NOUN = /(?:古城|城池|山脉|山谷|秘境|遗迹|大殿|神殿|山峰|岛屿|大陆|深渊|湖泊|森林|国度|禁地|宗门|山门)/
const ITEM_NOUN = /(?:神器|灵宝|宝物|丹药|功法|秘籍|长剑|宝刀|法印|宝珠|宝镜|神鼎|神甲|长剑|仙剑|魔刀|印|珠|镜|鼎|卷|书|甲|冠|剑|刀)/
const CREATE_VERB_RE = /(出现|降临|升起|浮现|矗立|形成|诞生|出世|赐下|赐予|赐|炼制出|凝聚出)/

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

/** 识别神谕意图并解析目标实体（不产生状态变更）。 */
export function recognizeDivine(text: string, state: WorldState): Recognition {
  const factions = matchEntities(text, state.factions)
  const regions = matchEntities(text, state.regions)
  const characters = matchEntities(text, state.characters)
  const items = matchEntities(text, state.items)
  const targetIds = uniq([
    ...factions.map((f) => f.id),
    ...regions.map((r) => r.id),
    ...characters.map((c) => c.id),
    ...items.map((i) => i.id)
  ])

  const base = {
    targetIds,
    factions,
    regions,
    characters,
    items
  }

  // 1) 毁灭 / 摧毁（宗门、区域、宝物、角色）
  if (DESTROY_RE.test(text) && (factions.length || regions.length || items.length || characters.length)) {
    const names = [...factions, ...regions, ...items, ...characters].map((e) => e.name)
    return {
      ...base,
      action: 'destroy',
      kind: 'event',
      interpretation: `神谕降灾：${uniq(names).join('、')} 将被毁灭/摧毁，相关势力、区域、成员与宝物状态联动结算。`,
      eventTitle: `神谕·${factions[0]?.name ?? regions[0]?.name ?? '天降异象'}之劫`,
      eventNarrative: `天降神谕，言出法随。${text}\n\n随着神谕落下，${uniq(names).join('、')} 遭遇灭顶之灾，因果在世界中蔓延。`
    }
  }

  // 2) 角色境界 / 突破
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
        realmName,
        interpretation: `神谕加持：${ch.name} 的修为将被直接提升至「${realmName}」境界，不受常规修炼进度限制。`,
        eventTitle: `神谕·${ch.name}突破${realmName}`,
        eventNarrative: `${text}\n\n神谕之力灌入 ${ch.name} 之身，境界壁垒应声而碎，直接成就 ${realmName}。`
      }
    }
  }

  // 3) 创造区域（古城 / 秘境 / 山脉 ...）
  if (CREATE_VERB_RE.test(text) && REGION_NOUN.test(text) && regions.length === 0) {
    const newName = extractName(text, REGION_NOUN) ?? '神谕秘境'
    return {
      ...base,
      action: 'create_region',
      kind: 'fact',
      newName,
      interpretation: `神谕创世：一处名为「${newName}」的区域凭空显现于世间，并与已有地域相连。`,
      eventTitle: `神谕·${newName}现世`,
      eventNarrative: `${text}\n\n神谕落下，天地造化，${newName} 自虚空中浮现，成为世界版图中新的所在。`
    }
  }

  // 4) 创造宝物 / 丹药 / 功法
  if (CREATE_VERB_RE.test(text) && ITEM_NOUN.test(text) && items.length === 0) {
    const newName = extractName(text, ITEM_NOUN) ?? '神谕至宝'
    const category = inferItemCategory(text, newName)
    return {
      ...base,
      action: 'create_item',
      kind: 'item',
      newName,
      newCategory: category,
      interpretation: `神谕赐宝：「${newName}」(${category}) 降临世间，等待有缘者得之。`,
      eventTitle: `神谕·${newName}出世`,
      eventNarrative: `${text}\n\n神谕赐下造化，${newName} 携无上威能现世，落入世界的因果长河。`
    }
  }

  // 5) 规则变更（从此无人可飞升 / 禁止 ...）
  if (RULE_RE.test(text)) {
    return {
      ...base,
      action: 'set_rule',
      kind: 'rule',
      ruleText: text.trim(),
      interpretation: `神谕立法：世界规则被权威改写，新公理为「${text.trim()}」，优先级高于既有世界规则。`,
      eventTitle: '神谕·天规改写',
      eventNarrative: `${text}\n\n一道神谕响彻天地，世界的根本法则随之改变，此后此界皆遵此令。`
    }
  }

  return {
    ...base,
    action: 'unknown',
    kind: 'fact',
    interpretation: '未能将该指令解析为可执行的结构化世界变更。',
    eventTitle: '',
    eventNarrative: ''
  }
}

/** 依据识别结果构建权威 StateChange[]（含灭门联动：区域、成员流亡、宝物）。 */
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

      // 宗门 / 势力灭亡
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

      // 区域废墟化；若其归属势力一并被灭，则解除归属
      for (const rid of ruinedRegionIds) {
        const region = getRegion(state, rid)
        if (!region) continue
        changes.push(setChange(`regions.${rid}.status`, 'ruined', '神谕毁灭区域'))
        if (region.ownerFactionId && destroyedFactionIds.has(region.ownerFactionId)) {
          changes.push(removeChange(`regions.${rid}.ownerFactionId`, undefined, '归属势力已灭'))
        }
        // 直接被毁区域内的宝物：损毁
        for (const it of state.items) {
          if (it.locationRegionId === rid && it.status !== 'destroyed') {
            changes.push(setChange(`items.${it.id}.status`, 'destroyed', '区域毁灭波及宝物'))
            changes.push(setChange(`items.${it.id}.destroyedByEventId`, eventId, '毁灭因果事件'))
          }
        }
      }

      // 覆灭势力成员携带 / 宗门所在地的其余宝物：在混乱中遗失（联动，可被后续寻回）
      for (const f of rec.factions) {
        const memberSet = new Set(uniq([...(f.memberIds ?? []), f.leaderId].filter(Boolean) as string[]))
        for (const it of state.items) {
          if (it.status !== 'intact' && it.status !== 'sealed') continue
          const heldByMember = !!it.ownerCharacterId && memberSet.has(it.ownerCharacterId)
          const inHomeRegion = !!it.locationRegionId && (f.regionIds ?? []).includes(it.locationRegionId)
          if (!heldByMember && !inHomeRegion) continue
          if (it.locationRegionId && ruinedRegionIds.has(it.locationRegionId)) continue // 已按损毁处理
          changes.push(setChange(`items.${it.id}.status`, 'lost', '宗门覆灭，宝物在动乱中遗失'))
        }
      }

      // 被点名但不属于任何势力/区域的角色或宝物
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
      return changes
    }

    case 'set_rule': {
      const rule = rec.ruleText ?? ''
      if (rule) changes.push(addChange('rules', `【神谕】${rule}`, '神谕立法'))
      return changes
    }

    case 'set_realm': {
      const ch = rec.characters[0]
      if (!ch || !rec.realmName) return changes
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
      if (realmIndex < 0) return changes
      if (!ch.abilities.powerSystemId && psId) {
        changes.push(setChange(`characters.${ch.id}.abilities.powerSystemId`, psId, '神谕指定修炼体系'))
      }
      changes.push(setChange(`characters.${ch.id}.abilities.realmIndex`, realmIndex, '神谕直接提升境界'))
      changes.push(addChange(`characters.${ch.id}.state.tags`, '神谕加持', '神谕提升'))
      return changes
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
      return changes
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
      return changes
    }

    default:
      return changes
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
 * 在年度事务的神谕阶段执行一条神谕：识别 -> 构建变更 -> 权威归约 -> 生成 divine 事件。
 * 若无法识别为合法变更，返回 ok:false 且不改状态（命令标记 failed，原文保留）。
 */
export function executeDivine(
  state: WorldState,
  rawText: string,
  commandId: string,
  ctx: DivineCtx
): DivineExecution {
  const rec = recognizeDivine(rawText, state)

  if (rec.action === 'unknown') {
    return {
      ok: false,
      error: '无法将该指令解析为可执行的世界变更。请尝试更具体的表述，例如：“天降陨石毁灭青云宗”。原文已保留，可修改后重发。',
      state,
      commandId,
      eventIds: [],
      affectedCharacterIds: [],
      affectedFactionIds: []
    }
  }

  const changes = buildDivineChanges(rec, state, ctx)
  const { state: next, applied, rejected } = reduceChanges(state, changes, { authoritative: true })

  // 权威模式下仅结构非法会被拒（目标不存在 / 非法路径 / 原型键）
  const structuralReject = rejected.filter((r) => r.error.includes('不存在') || r.error.includes('非法') || r.error.includes('未知'))
  if (structuralReject.length > 0) {
    return {
      ok: false,
      error: `神谕生效失败：${structuralReject.map((r) => r.error).join('；')}`,
      state,
      commandId,
      eventIds: [],
      affectedCharacterIds: [],
      affectedFactionIds: []
    }
  }

  const affectedCharacterIds = uniq([
    ...rec.characters.map((c) => c.id),
    ...rec.factions.flatMap((f) => [...(f.memberIds ?? []), f.leaderId].filter(Boolean) as string[]),
    ...rec.regions.flatMap((r) =>
      next.characters.filter((c) => c.locationRegionId === r.id).map((c) => c.id)
    )
  ])
  const affectedFactionIds = rec.factions.map((f) => f.id)
  const affectedRegionId = rec.regions[0]?.id ?? rec.factions[0]?.regionIds?.[0]

  const intent: DivineIntent = {
    kind: rec.kind,
    hard: true,
    targetIds: rec.targetIds,
    interpretation: rec.interpretation,
    action: rec.action,
    changes: applied,
    eventTitle: rec.eventTitle,
    eventNarrative: rec.eventNarrative
  }

  const event: WorldEvent = {
    id: ctx.eventId,
    worldId: ctx.worldId,
    year: ctx.year,
    sequence: ctx.sequence,
    dateLabel: '神谕',
    type: 'divine',
    importance: 5,
    title: rec.eventTitle || '神谕降临',
    summary: rec.interpretation,
    narrative: rec.eventNarrative || rawText,
    participantIds: affectedCharacterIds,
    factionIds: affectedFactionIds,
    regionId: affectedRegionId,
    causeEventIds: [],
    effects: applied,
    visibility: 'divine',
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
