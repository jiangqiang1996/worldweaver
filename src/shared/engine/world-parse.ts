// 自然语言世界观 / 角色 / 故事草案解析（纯逻辑、离线可测）。
// 用户可用一段话描述想创建的世界，由 AI（优先）或本模块（兜底）解析为
// 结构化 WorldSetting + Character[] + 模拟元信息；主进程引擎随后做严格 zod 校验与权威落盘。
import { z } from 'zod'
import {
  WorldSettingSchema, type Character, type Faction, type Item, type PowerSystem,
  type Region, type WorldSetting
} from '../schema'
import { parseCharacterFields } from './character-parse'

export const WorldDraftSchema = z.object({
  name: z.string().default('未命名世界'),
  startYear: z.number().int().min(1).max(99999).default(100),
  eraName: z.string().optional(),
  premise: z.string().default(''),
  tone: z.string().default('宏大、克制、因果分明'),
  narrativeStyle: z.string().default('古典仙侠，克制而有画面感'),
  rules: z.array(z.string()).default([]),
  setting: WorldSettingSchema,
  characters: z.array(z.object({ raw: z.string(), character: z.any() })).default([]),
  summary: z.string().default('')
})
export type WorldDraft = z.infer<typeof WorldDraftSchema>

const GENRE_STYLES: Array<{ re: RegExp; tone: string; style: string }> = [
  { re: /仙侠|修仙|灵气|筑基|金丹|元婴|飞升/, tone: '宏大、克制、因果分明', style: '古典仙侠，克制而有画面感' },
  { re: /科幻|星际|机甲|赛博|飞船|人工智能|AI/, tone: '冷峻、理性、技术细节扎实', style: '硬朗科幻，冷静克制' },
  { re: /武侠|江湖|门派|刀剑|侠客/, tone: '江湖本位、克制写实', style: '古典武侠，白描克制' },
  { re: /奇幻|魔法|巨龙|王国|精灵|矮人/, tone: '史诗感、因果分明', style: '史诗奇幻，厚重克制' },
  { re: /历史|王朝|朝堂|宫廷|郡县|帝王/, tone: '编年写实、权谋克制', style: '历史正剧，白描克制' },
  { re: /末世|废土|丧尸|灾变|幸存者/, tone: '苍凉、压抑、细节写实', style: '末世写实，冷硬克制' }
]

const REGION_SUFFIX = '之滨|之畔|之巅|山脉|山谷|山|城池|古城|城|湖泊|海|平原|原|森林|林|秘境|禁地|遗迹|神殿|大殿|殿|岛屿|岛|深渊|泽|关|镇|村|府|洲|大陆|域'
const FACTION_SUFFIX = '宗门|门派|世家|家族|侯府|教派|王朝|帝国|王国|联盟|商会|宗|门|派|教|会|盟|朝|国|阁|殿|司|院|军|团'
const ITEM_SUFFIX = '神器|灵宝|功法|秘籍|长剑|宝刀|宝珠|宝镜|神鼎|神甲|剑|刀|印|丹|珠|镜|鼎|甲|符|卷|书|经|诀|宝|器'
const BAD_NAME = /^(?:正道|邪道|魔道|大道|天道|左道|旁门)|(?:区域|领域|世界|天下|世间|人间|大陆|修仙|境界|势力|宝物|角色|故事|设定|规则|所有|各方|各大|其余|其他|当地|此处|一个|这个|那个|某个|这片|整片|整个|一片|一座|若干|如下|以下|分为|以及|其中|同时|而且|因此|随后|后来|此时|不得|禁止|不可|不能|必须|成为|拥有|得到|来到|前往|出现|诞生|建立)/

function uniq<T>(items: T[]): T[] {
  return Array.from(new Set(items))
}

function dedupeByName<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = item.name.trim()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const NAME_DELIMITER_RE = /[\s，。；;、：:（）()【】《》]|区域有|地点有|势力有|宝物有|拥有|包括|包含|设有|位于|坐落|名为|叫作|称为|与|和|及|有|是|为|在|座|片|个|设|建/g

function extractName(text: string, suffix: string, max = 6): string[] {
  const marked = text.replace(NAME_DELIMITER_RE, '、')
  const re = new RegExp(`(?:^|[\\s，。；;、：:（）()【】《》])\\s*([\\u4e00-\\u9fa5A-Za-z0-9·]{1,${max}})(?:${suffix})`, 'g')
  const found: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(marked)) !== null) {
    const tail = m[0].match(new RegExp(`(${suffix})$`))?.[0] ?? ''
    const name = `${m[1]}${tail}`.trim()
    if (name.length < 2 || BAD_NAME.test(name)) continue
    found.push(name)
  }
  return uniq(found)
}

function extractRealms(text: string): string[] {
  const explicit = /(?:境界|修为|等级|序列|阶位)\s*(?:分为|依次为|是|为|共)?\s*[:：]?\s*([^\n。；;，,]+(?:、[^\n。；;，,]+){1,})/.exec(text)
  if (explicit?.[1]) {
    const realms = explicit[1].split(/[、,，→>/]+/).map((s) => s.trim()).filter(Boolean)
    if (realms.length >= 2) return realms.slice(0, 8)
  }
  const known = [
    ['炼气', '筑基', '金丹', '元婴', '化神', '渡劫', '大乘'],
    ['后天', '先天', '宗师', '大宗师', '化境'],
    ['一阶', '二阶', '三阶', '四阶', '五阶'],
    ['青铜', '白银', '黄金', '铂金', '钻石'],
    ['初境', '中境', '高境', '巅峰']
  ]
  for (const seq of known) {
    const present = seq.filter((r) => text.includes(r))
    if (present.length >= 2) return present
  }
  return []
}

function inferItemCategory(name: string, raw: string): Item['category'] {
  if (/丹|药|丸/.test(name) || /丹药|灵丹/.test(raw)) return 'pill'
  if (/功法|秘籍|剑诀|经|卷|书|诀/.test(name) || /功法|秘籍|剑诀/.test(raw)) return 'manual'
  if (/材料|矿石|灵石|寒铁/.test(name)) return 'material'
  if (/剑|刀|印|珠|镜|鼎|甲|符|宝|器/.test(name)) return 'artifact'
  return 'other'
}

function inferGenre(text: string): { tone: string; narrativeStyle: string } {
  for (const g of GENRE_STYLES) {
    if (g.re.test(text)) return { tone: g.tone, narrativeStyle: g.style }
  }
  return { tone: '宏大、克制、因果分明', narrativeStyle: '克制写实，因果分明' }
}

function extractRules(text: string): string[] {
  const rules: string[] = []
  for (const line of text.split(/[\n；;。]+/)) {
    const t = line.trim()
    if (!t) continue
    const labeled = /^(?:规则|公理|天规|铁律|法则|设定)\s*[:：]\s*(.+)$/.exec(t)
    if (labeled?.[1]) rules.push(labeled[1].trim())
    else if (/(?:不得|禁止|不可|不能|必须|只能|唯有|天道|规则|公理|铁律)/.test(t) && t.length <= 80) rules.push(t)
  }
  return uniq(rules).slice(0, 8)
}

function extractCharacterSegments(text: string): string[] {
  const lines = text.split(/[\n]+/).map((s) => s.trim()).filter(Boolean)
  const segments: string[] = []
  const charCue = /(?:男|女|\d{1,3}岁|[一二两三四五六七八九十]+岁|性格|内心|心性|目标|立志|弟子|掌门|宗主|长老|少主|剑修|修士|侠客|将军|皇帝|国王|名叫|我叫|身份|职业)/
  const labeledPrefix = /^(?:规则|公理|天规|铁律|法则|设定|世界观|背景|名称|世界名|年份|纪元)\s*[:：]/
  const charListPrefix = /^(?:角色|人物|主要角色|登场角色|角色列表|人物列表)\s*(?:有|包括|包含|如下|为|：|:)?\s*/
  const namedStart = /(?<=^|[，,。；;、\s有是为])(?=[\u4e00-\u9fa5]{2,4}[，,](?:男|女|[一二两三四五六七八九十\d]+\s*岁))/
  for (const line of lines) {
    if (labeledPrefix.test(line)) continue
    const clauses = line.split(/[。；;]+/).map((s) => s.trim()).filter(Boolean)
    for (const clause of clauses) {
      const normalized = clause.replace(charListPrefix, '')
      // 一句里可能先交代世界观再连续列出角色：「创建《玄黄纪》，起始100年，张三，男……；李四，女……」
      const parts = normalized.split(namedStart).map((s) => s.replace(/^[，,、\s]+/, '').trim()).filter(Boolean)
      for (const part of parts.length > 1 ? parts : [normalized]) {
        if (!charCue.test(part)) continue
        if (part.length > 160 || part.length < 4) continue
        if (!namedStart.test(part) && !/(?:性格|内心|心性|目标|立志|名叫|我叫|弟子|掌门|宗主|长老|少主|剑修|修士|侠客|将军|皇帝|国王)/.test(part)) continue
        segments.push(part)
      }
    }
  }
  return uniq(segments).slice(0, 12)
}

function attachFactionType(name: string): Faction['type'] {
  if (/宗|门|派/.test(name)) return '宗门'
  if (/教|会/.test(name)) return '教派'
  if (/朝|国|帝国|王朝/.test(name)) return '王朝'
  if (/家|族|侯府/.test(name)) return '家族'
  if (/盟|商/.test(name)) return '联盟'
  return '势力'
}

/**
 * 离线确定性解析：即使模型不可用也能把自然语言落成合法世界草案。
 * 仅抽取原文明确出现的信息，不编造情节；实体字段按 schema 默认值补齐。
 */
export function parseWorldDraftOffline(text: string): WorldDraft {
  const raw = (text ?? '').trim()
  const genre = inferGenre(raw)
  const titleMatch = /《([^》]{2,30})》/.exec(raw)
    ?? /(?:世界名称|世界名|故事名|项目名|名为|叫作|叫)\s*[:：]?\s*([^\s，。；、,]{2,24})/.exec(raw)
  const firstClause = raw.split(/[，。；;\n]/)[0]?.trim() ?? ''
  const name = titleMatch?.[1]?.trim()
    || (firstClause.length >= 2 && firstClause.length <= 18 && !/[。；;\n]/.test(firstClause) ? firstClause : '自然语言世界')

  const yearMatch = /(?:起始(?:年份)?|第)\s*[:：]?\s*(\d{1,5})\s*年/.exec(raw)
    ?? /(\d{1,5})\s*年(?:开始|起|初)/.exec(raw)
  const startYear = yearMatch ? Math.max(1, Math.min(99999, Number(yearMatch[1]))) : 100
  const eraMatch = /([一-龥]{2,4})(?:纪|历)/.exec(raw)
    ?? /纪元(?:名|为|叫)?\s*[:：]?\s*([一-龥A-Za-z0-9]{2,8})/.exec(raw)
  const eraName = eraMatch?.[1]
  const rules = extractRules(raw)

  const regionNames = dedupeByName(extractName(raw, REGION_SUFFIX).map((n) => ({ name: n }))).slice(0, 8).map((r) => r.name)
  const factionNames = dedupeByName(extractName(raw, FACTION_SUFFIX).map((n) => ({ name: n }))).slice(0, 8).map((f) => f.name)
  const itemNames = dedupeByName(extractName(raw, ITEM_SUFFIX).map((n) => ({ name: n }))).slice(0, 8).map((i) => i.name)
  const realms = extractRealms(raw)

  const factions: Faction[] = factionNames.map((fname, idx) => {
    const sentence = raw.split(/[。；;\n]/).find((s) => s.includes(fname)) ?? ''
    return {
      id: `f_${idx + 1}`,
      name: fname,
      type: attachFactionType(fname),
      description: sentence.trim().slice(0, 100),
      goals: [], regionIds: [], memberIds: [], resources: [], relations: {}, status: 'active'
    }
  })
  const regions: Region[] = (regionNames.length ? regionNames : ['初始之地']).map((rname, idx, arr) => {
    const sentence = raw.split(/[。；;\n]/).find((s) => s.includes(rname)) ?? ''
    const owner = factions.find((f) => sentence.includes(f.name) || rname.includes(f.name.slice(0, 2)))
    return {
      id: `r_${idx + 1}`,
      name: rname,
      description: sentence.trim().slice(0, 100),
      terrain: /海|岛|滨/.test(rname) ? '海岸' : /山|峰/.test(rname) ? '山地' : /谷|林/.test(rname) ? '山谷' : '平原',
      resources: [],
      danger: /禁地|秘境|遗迹|深渊/.test(rname) ? 5 : 2,
      adjacency: idx === 0 ? arr.slice(1, 3).map((_, j) => `r_${j + 2}`) : (idx <= 2 ? ['r_1'] : []),
      ...(owner ? { ownerFactionId: owner.id } : {}),
      status: 'normal'
    }
  })
  for (const f of factions) {
    const owned = regions.filter((r) => r.ownerFactionId === f.id).map((r) => r.id)
    if (owned.length) f.regionIds = owned
    else f.regionIds = [regions[Math.min(factions.indexOf(f), regions.length - 1)].id]
  }

  const powerSystems: PowerSystem[] = (/(?:修仙|修为|境界|炼气|筑基|金丹|元婴|斗气|魔法|异能|序列|等级|武道|先天)/.test(raw) || realms.length)
    ? [{
        id: 'ps_1',
        name: /魔法/.test(raw) ? '魔法体系' : /斗气/.test(raw) ? '斗气体系' : /武道|江湖|侠/.test(raw) ? '武道体系' : '修仙体系',
        description: genre.tone,
        paths: [],
        realms: (realms.length ? realms : ['初境', '中境', '高境']).map((rname, rank) => ({ name: rname, rank })),
        costs: [], taboos: [], status: 'intact', historyEventIds: []
      }]
    : []

  const items: Item[] = itemNames.map((iname, idx) => ({
    id: `i_${idx + 1}`,
    name: iname,
    category: inferItemCategory(iname, raw),
    rarity: '普通',
    description: raw.split(/[。；;\n]/).find((s) => s.includes(iname))?.trim().slice(0, 100) ?? '',
    status: 'intact'
  }))

  const segments = extractCharacterSegments(raw)
  const chars: Array<{ raw: string; character: Character }> = segments.map((seg, idx) => {
    const fields = parseCharacterFields(seg)
    const faction = factions.find((f) => seg.includes(f.name))
    const region = regions.find((r) => seg.includes(r.name))
    const character: Character = {
      id: `c_${idx + 1}`,
      name: fields.name,
      definitionRaw: seg,
      profile: {
        gender: fields.gender, age: fields.age, appearance: fields.appearance,
        identity: fields.identity ?? (faction ? `${faction.name}成员` : undefined)
      },
      personality: fields.personality,
      mindset: fields.mindset ?? '',
      moral: fields.moral,
      goals: fields.goals.map((text) => ({ text, priority: 1 })),
      abilities: { realmIndex: 0, skills: [] },
      inventoryItemIds: [],
      relations: {},
      state: { alive: true, lifespanYears: fields.lifespanYears, tags: [] },
      memory: { knownEventIds: [], privateNotes: [], summary: '' },
      agent: { enabled: true, importance: idx < 2 ? 'major' : 'normal' },
      lineage: { parentIds: [], childIds: [], generation: 1 },
      ...(faction ? { affiliationId: faction.id } : {}),
      locationRegionId: region?.id ?? regions[0]?.id
    } as Character
    return { raw: seg, character }
  })

  // 至少提供一个角色，保证由对话创建的世界可直接进入模拟
  if (!chars.length) {
    const leadFaction = factions[0]
    const fallbackName = '无名旅人'
    chars.push({
      raw: `${fallbackName}，${leadFaction ? `${leadFaction.name}弟子` : '游离于世的旅人'}`,
      character: {
        id: 'c_1',
        name: fallbackName,
        definitionRaw: `${fallbackName}，${leadFaction ? `${leadFaction.name}弟子` : '游离于世的旅人'}`,
        profile: { gender: undefined, age: undefined, identity: leadFaction ? `${leadFaction.name}弟子` : '旅人' },
        personality: [], mindset: '', goals: [],
        abilities: { realmIndex: 0, skills: [] },
        inventoryItemIds: [], relations: {},
        state: { alive: true, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'major' },
        lineage: { parentIds: [], childIds: [], generation: 1 },
        ...(leadFaction ? { affiliationId: leadFaction.id } : {}),
        locationRegionId: regions[0]?.id
      } as Character
    })
  }

  const setting: WorldSetting = WorldSettingSchema.parse({
    premise: raw.slice(0, 1200),
    calendar: { startYear, ...(eraName ? { eraName } : {}) },
    tone: genre.tone,
    rules,
    regions,
    factions,
    powerSystems,
    items
  })

  return {
    name,
    startYear,
    eraName,
    premise: setting.premise,
    tone: genre.tone,
    narrativeStyle: genre.narrativeStyle,
    rules,
    setting,
    characters: chars,
    summary: `已解析「${name}」：${regions.length} 区域、${factions.length} 势力、${powerSystems.length} 体系、${items.length} 宝物、${chars.length} 位角色。`
  }
}
