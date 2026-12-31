// 自然语言角色定义解析（纯逻辑、离线可用）。
// 把“张三，男，三十岁，外貌……，青云宗大弟子，性格……，目标……”这类一段话
// 解析为可编辑的角色草稿（id 由调用方/主进程分配）。LLM 不可用时的确定性兜底；
// 主进程模型网关也可先用 LLM 产出更结构化结果，失败回退本模块。
import type { Character, MoralAlignment } from '../schema'

export interface ParsedCharacterFields {
  name: string
  gender?: string
  age?: number
  appearance?: string
  identity?: string
  lifespanYears?: number
  personality: string[]
  /** 内心想法/心性描述（角色设定或神谕均可改写）。 */
  mindset?: string
  moral?: MoralAlignment
  goals: string[]
  definitionRaw: string
}

const NAME_LEAD_RE = /^[\s]*([一-龥]{2,4}?)(?:[，,。；;、\s]|是|男|女|$)/
const NAME_CALLED_RE = /(?:我叫|我是|名叫|名字是|姓名[:：]?)\s*([一-龥]{2,4})/
const GENDER_RE = /(男|女)/
const AGE_RE = /(?:年龄[:：]?\s*)?(\d{1,3}|[一二两三四五六七八九十百]+)\s*岁/
const APPEARANCE_RE = /(?:外貌|长相|面容|容貌|样貌)(?:是|为)?([^，。；;]+)/
const IDENTITY_RE =
  /([一-龥]{2,14}?(?:大弟子|弟子|掌门|宗主|长老|高手|门主|教主|城主|家主|少主|大师兄|师姐|师妹|师兄|散修|剑修|修士|真人|老祖|弟子))/
const PERSONALITY_RE = /性格(?:是|为)?([^，。；;]+)/
const MINDSET_RE = /(?:内心|心性|心思|想法|信念)(?:是|为|倾向)?([^，。；;]+)/
const GOAL_RE = /(?:目标是|目标为|立志|想要|希望|誓要)([^，。；;]+)/
const LIFESPAN_RE = /(?:寿元|阳寿|寿命)(?:约|为|有)?\s*(\d{1,3}|[一二两三四五六七八九十百]+)\s*(?:载|年)/

const CN_DIGITS: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9
}

/** 解析中文数字（三十、二十五、十八、一百二十）或阿拉伯数字。 */
export function parseAgeNumber(raw: string): number | undefined {
  if (/^\d{1,3}$/.test(raw)) return Number(raw)
  let total = 0
  let current = 0
  for (const ch of raw) {
    if (ch === '十') { current = (current || 1) * 10; total += current; current = 0 }
    else if (ch === '百') { current = (current || 1) * 100; total += current; current = 0 }
    else if (CN_DIGITS[ch] !== undefined) current = CN_DIGITS[ch]
    else return undefined
  }
  const age = total + current
  return age > 0 && age <= 999 ? age : undefined
}

function splitList(text: string): string[] {
  return text
    .split(/[、，,；;和与\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 仅抽取字段，不构造完整 Character（便于渲染层预览/编辑）。 */
export function parseCharacterFields(raw: string): ParsedCharacterFields {
  const text = (raw ?? '').trim()

  let name: string | undefined
  const called = NAME_CALLED_RE.exec(text)
  if (called?.[1]) name = called[1]
  if (!name) {
    const lead = NAME_LEAD_RE.exec(text)
    if (lead?.[1]) name = lead[1]
  }
  name = (name ?? '未命名角色').trim()

  const genderMatch = GENDER_RE.exec(text)
  const ageMatch = AGE_RE.exec(text)
  const appearanceMatch = APPEARANCE_RE.exec(text)
  const identityMatch = IDENTITY_RE.exec(text)
  const personalityMatch = PERSONALITY_RE.exec(text)
  const mindsetMatch = MINDSET_RE.exec(text)
  const goalMatch = GOAL_RE.exec(text)
  const lifespanMatch = LIFESPAN_RE.exec(text)
  const mindset = mindsetMatch?.[1]?.trim()
  const moral: MoralAlignment | undefined = /(?:向善|善良|仁厚|慈悲|变好|改邪归正|悔悟)/.test(mindset ?? '')
    ? 'good'
    : /(?:变坏|黑化|恶念|阴狠|歹毒|堕入魔道|心术不正)/.test(mindset ?? '')
      ? 'evil'
      : undefined

  return {
    name,
    gender: genderMatch?.[1],
    age: ageMatch ? parseAgeNumber(ageMatch[1]) : undefined,
    appearance: appearanceMatch?.[1]?.trim(),
    identity: identityMatch?.[1]?.trim(),
    lifespanYears: lifespanMatch ? parseAgeNumber(lifespanMatch[1]) : undefined,
    personality: personalityMatch ? splitList(personalityMatch[1]) : [],
    mindset,
    moral,
    goals: goalMatch ? [goalMatch[1].trim()] : [],
    definitionRaw: text
  }
}

/**
 * 解析一段话并返回完整 Character 草稿（id 暂为 c_tmp，由主进程/向导替换）。
 * 缺失字段填 schema 默认值；birthYear 留给主进程按起始年与年龄反推。
 */
export function parseCharacterText(raw: string): Character {
  const f = parseCharacterFields(raw)
  return {
    id: 'c_tmp',
    name: f.name,
    definitionRaw: f.definitionRaw,
    profile: {
      gender: f.gender,
      age: f.age,
      appearance: f.appearance,
      identity: f.identity,
      birthYear: undefined
    },
    personality: f.personality,
    mindset: f.mindset ?? '',
    moral: f.moral,
    goals: f.goals.map((text) => ({ text, priority: 1 })),
    abilities: { realmIndex: 0, skills: [] },
    inventoryItemIds: [],
    relations: {},
    state: { alive: true, lifespanYears: f.lifespanYears, tags: [] },
    memory: { knownEventIds: [], privateNotes: [], summary: '' },
    agent: { enabled: true, importance: 'normal' },
    lineage: { parentIds: [], childIds: [], generation: 1 },
    affiliationId: undefined,
    locationRegionId: undefined
  } as Character
}
