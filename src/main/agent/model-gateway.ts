// 模型网关：DeepSeek Harness（dsh）主通道 + AI SDK 兼容回退 + 离线规则兜底。
// API Key 仅存于主进程内存，落盘前经 safeStorage 加密；模型只产出叙事/意图文本，
// 所有结构化输出经 zod 校验，状态变更一律由 shared 引擎校验结算（模型只提案）。
import { app } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { readJsonFile, writeJsonAtomic } from '../storage/atomic'
import { encryptSecret, decryptSecret } from './safe-storage'
import { createDshClient, normalizeBaseUrl, type DshClient } from './dsh-harness'
import { ActorDecisionsSchema, NarratorResultSchema } from '../../shared/schema'
import { parseCharacterFields, type ParsedCharacterFields } from '../../shared/engine/character-parse'
import type { ModelPort, NarrateRequest, ActionContext, DivineContext } from '../../shared/engine/simulate'

export interface ModelSettings {
  provider: string
  baseURL: string
  /** 仅内存态，永远不落盘、不发给渲染层 */
  apiKey: string
  model: string
  temperature?: number
  maxTokens?: number
}

export interface PublicModelSettings extends Omit<ModelSettings, 'apiKey'> {
  hasApiKey: boolean
}

interface StoredModelSettings extends Omit<ModelSettings, 'apiKey'> {
  apiKeyCipher?: string
}

const DEFAULTS: Omit<ModelSettings, 'apiKey'> = {
  provider: 'deepseek',
  baseURL: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  temperature: 0.8,
  maxTokens: 900
}

function settingsFile(): string {
  return join(app.getPath('userData'), 'model-settings.json')
}

export function toPublicSettings(s: ModelSettings): PublicModelSettings {
  const { apiKey: _key, ...rest } = s
  return { ...rest, hasApiKey: !!s.apiKey }
}

/** 仅本机回环端点允许免密匿名访问；远端供应商无密钥时保持离线规则引擎，不发起无谓请求。 */
function isLoopbackEndpoint(baseURL: string): boolean {
  try {
    const host = new URL(normalizeBaseUrl(baseURL)).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/** 测试车道环境覆盖（仅当两项同时存在时生效；凭据仍只来自环境变量，不落盘）。 */
function envModelOverride(): Pick<ModelSettings, 'baseURL' | 'model' | 'apiKey'> | null {
  const baseURL = process.env.WORLDWEAVER_TEST_LLM_BASE_URL?.trim()
  const model = process.env.WORLDWEAVER_TEST_LLM_MODEL_ID?.trim()
  if (!baseURL || !model) return null
  return {
    baseURL,
    model,
    ...(process.env.WORLDWEAVER_TEST_LLM_API_KEY?.trim()
      ? { apiKey: process.env.WORLDWEAVER_TEST_LLM_API_KEY.trim() }
      : { apiKey: '' })
  }
}

async function readStoredModelSettings(): Promise<ModelSettings> {
  const stored = await readJsonFile<Partial<StoredModelSettings>>(settingsFile())
  let apiKey = ''
  if (stored?.apiKeyCipher) {
    try {
      apiKey = decryptSecret(stored.apiKeyCipher)
    } catch (err) {
      console.warn('[model-gateway] 读取加密 API Key 失败，请重新配置:', err instanceof Error ? err.message : err)
    }
  }
  const { apiKeyCipher: _cipher, ...rest } = stored ?? {}
  return { ...DEFAULTS, ...rest, apiKey }
}

export async function getModelSettings(): Promise<ModelSettings> {
  const stored = await readStoredModelSettings()
  const override = envModelOverride()
  return override ? { ...stored, ...override } : stored
}

export async function getPublicModelSettings(): Promise<PublicModelSettings> {
  return toPublicSettings(await getModelSettings())
}

/** 保存设置；传入空字符串 apiKey 表示清除，传入 undefined 表示保留原 Key。 */
export async function saveModelSettings(input: Partial<ModelSettings> & { apiKey?: string }): Promise<PublicModelSettings> {
  // 落盘必须基于磁盘设置，避免测试车道的 env 覆盖污染用户真实配置
  const stored = await readStoredModelSettings()
  const next: ModelSettings = { ...stored, ...input }
  if (input.apiKey !== undefined) next.apiKey = input.apiKey.trim()
  const { apiKey, ...rest } = next
  const file: StoredModelSettings = {
    ...rest,
    apiKeyCipher: apiKey ? encryptSecret(apiKey) : undefined
  }
  await writeJsonAtomic(settingsFile(), file)
  const effective: ModelSettings = { ...next, ...(envModelOverride() ?? {}) }
  currentSettingsCache = effective
  gateway?.dispose().catch((err) => console.warn('[model-gateway] 释放旧网关失败:', err instanceof Error ? err.message : String(err)))
  gateway = createGateway(effective)
  return toPublicSettings(effective)
}

// ---------- 文本补全与结构化输出 ----------
export interface CompletionOptions {
  system?: string
  temperature?: number
  maxTokens?: number
  /** 单次请求超时上限（毫秒）；实时对白等低延迟场景可用较短值避免阻塞世界时钟。 */
  timeoutMs?: number
}

export interface GenerateJsonOptions<T> {
  prompt: string
  system?: string
  schema: z.ZodType<T>
  temperature?: number
  maxTokens?: number
}

export interface ModelGateway {
  /** 用户在设置页配置的全局默认温度；未被角色 Agent 覆盖时使用。 */
  readonly defaultTemperature: number
  complete(prompt: string, opts?: CompletionOptions): Promise<{ text: string; tokens: number } | null>
  generateJSON<T>(opts: GenerateJsonOptions<T>): Promise<{ data: T; tokens: number } | null>
  testConnection(): Promise<{ ok: boolean; message: string; models: string[] }>
  dispose(): Promise<void>
}

const DEFAULT_TIMEOUT_MS = 75_000

/** 合并多个用户配置的温度：显式角色温度优先，多个角色取均值，全缺省时回退全局温度。 */
export function resolveAgentTemperature(temperatures: Array<number | undefined>, fallback: number): number {
  const valid = temperatures.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= 2)
  if (!valid.length) return fallback
  const avg = valid.reduce((sum, t) => sum + t, 0) / valid.length
  return Math.round(avg * 100) / 100
}

let gateway: ModelGateway | null = null

function extractJsonObject(text: string): unknown {
  const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return null
  }
}

function looksRateLimited(text: string): boolean {
  const low = text.toLowerCase()
  return low.includes('429') || low.includes('rate limit') || low.includes('rate_limit')
    || low.includes('freeusagelimiterror') || low.includes('usage limit') || low.includes('限流') || low.includes('速率限制')
}

function createGateway(settings: ModelSettings): ModelGateway {
  let dsh: DshClient | null = null
  let dshInit: Promise<DshClient | null> | null = null

  const getDsh = async (): Promise<DshClient | null> => {
    // 无密钥时绝不装配 dsh：pi-ai 的 provider-native 发现会拾取环境里的 OPENAI_API_KEY，
    // 把本机免密网关的请求错发到他处。免密模式走下方匿名直连。
    if (!settings.apiKey || !settings.model) return null
    if (dsh) return dsh
    if (!dshInit) {
      dshInit = createDshClient({
        apiKey: settings.apiKey,
        baseURL: settings.baseURL,
        model: settings.model
      }).then((c) => { dsh = c; return c }).catch((err) => {
        console.warn('[model-gateway] dsh harness 装配失败，回退 AI SDK:', err instanceof Error ? err.message : err)
        return null
      })
    }
    return dshInit
  }

  const completeViaSdk = async (prompt: string, opts: CompletionOptions) => {
    const [{ createOpenAI }, { generateText }] = await Promise.all([
      import('@ai-sdk/openai'),
      import('ai')
    ])
    // 免密端点（本机模型网关）没有真实密钥，AI SDK 要求非空 apiKey 字符串，用占位符跳过鉴权头构造。
    const client = createOpenAI({
      baseURL: settings.baseURL || DEFAULTS.baseURL,
      apiKey: settings.apiKey || 'anonymous'
    })
    const result = await generateText({
      model: client(settings.model),
      system: opts.system,
      prompt,
      temperature: opts.temperature ?? settings.temperature ?? 0.8,
      maxOutputTokens: opts.maxTokens ?? settings.maxTokens ?? 900,
      abortSignal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    })
    return { text: result.text ?? '', tokens: result.usage?.totalTokens ?? 0 }
  }

  /** 免密 OpenAI 兼容端点直连：不携带 Authorization 头，不依赖环境密钥。 */
  const completeAnonymous = async (prompt: string, opts: CompletionOptions) => {
    const url = `${normalizeBaseUrl(settings.baseURL)}/chat/completions`
    const payload = JSON.stringify({
      model: settings.model,
      ...(opts.system ? { messages: [{ role: 'system', content: opts.system }, { role: 'user', content: prompt }] } : { messages: [{ role: 'user', content: prompt }] }),
      temperature: opts.temperature ?? settings.temperature ?? 0.8,
      max_tokens: opts.maxTokens ?? settings.maxTokens ?? 900
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: payload,
          signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
        const body = await res.json() as {
          choices?: Array<{ message?: { content?: string } }>
          usage?: { total_tokens?: number }
        }
        const text = body.choices?.[0]?.message?.content ?? ''
        return { text, tokens: body.usage?.total_tokens ?? 0 }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // 429 / 5xx / 超时等瞬时故障做一次退避重试；确定性错误（4xx）立即降级
        const transient = looksRateLimited(msg) || /HTTP 5\d\d|aborted|timeout|fetch failed/i.test(msg)
        if (attempt === 1 || !transient) throw err
        await new Promise((r) => setTimeout(r, looksRateLimited(msg) ? 3000 : 1200))
      }
    }
    throw new Error('模型请求失败')
  }

  const complete = async (prompt: string, opts: CompletionOptions = {}) => {
    if (!settings.model) return null
    if (!settings.apiKey) {
      if (!isLoopbackEndpoint(settings.baseURL)) return null
      try {
        return await completeAnonymous(prompt, opts)
      } catch (err) {
        console.warn('[model-gateway] 免密端点调用失败，降级为规则引擎:', err instanceof Error ? err.message : String(err))
        return null
      }
    }
    const client = await getDsh()
    if (client) {
      try {
        const out = await client.complete(prompt, {
          system: opts.system,
          temperature: opts.temperature ?? settings.temperature ?? 0.8,
          maxTokens: opts.maxTokens ?? settings.maxTokens ?? 900,
          signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
        })
        if (out.text) return { text: out.text, tokens: out.tokens }
      } catch (err) {
        console.warn('[model-gateway] dsh harness 调用失败，回退 AI SDK:', err instanceof Error ? err.message : err)
      }
    }
    try {
      return await completeViaSdk(prompt, opts)
    } catch (err) {
      console.warn('[model-gateway] 模型调用失败，降级为规则引擎:', err instanceof Error ? err.message : err)
      return null
    }
  }

  return {
    defaultTemperature: settings.temperature ?? DEFAULTS.temperature ?? 0.8,
    complete,
    async generateJSON<T>(opts: GenerateJsonOptions<T>): Promise<{ data: T; tokens: number } | null> {
      const system = [
        opts.system ?? '你是严谨的 JSON 输出引擎。',
        '只输出一个合法 JSON 对象，不要输出 Markdown 代码围栏或任何解释。'
      ].join('\n')
      const out = await complete(opts.prompt, {
        system,
        temperature: opts.temperature ?? settings.temperature ?? DEFAULTS.temperature ?? 0.8,
        maxTokens: opts.maxTokens
      })
      if (!out) return null
      const parsed = extractJsonObject(out.text)
      const validated = opts.schema.safeParse(parsed)
      return validated.success ? { data: validated.data, tokens: out.tokens } : null
    },
    async testConnection() {
      if (!settings.model) return { ok: false, message: '尚未配置模型名称', models: [] }
      if (!settings.apiKey && !isLoopbackEndpoint(settings.baseURL)) {
        return { ok: false, message: '尚未配置 API Key（免密模式仅支持 127.0.0.1 / localhost 本机端点）', models: [] }
      }
      const client = await getDsh()
      let models = client ? await client.listModels() : [settings.model]
      if (!client && !settings.apiKey) {
        try {
          const res = await fetch(`${normalizeBaseUrl(settings.baseURL)}/models`, { signal: AbortSignal.timeout(8000) })
          if (res.ok) {
            const body = await res.json() as { data?: Array<{ id?: string }> }
            const ids = (body.data ?? []).map((m) => m.id).filter((x): x is string => !!x)
            if (ids.length) models = ids
          }
        } catch (err) {
          console.info('[model-gateway] /models 不可用，沿用当前模型名:', err instanceof Error ? err.message : String(err))
        }
      }
      // 推理型模型会先输出思考内容，maxTokens 过小会导致正文为空；留足 256 token。
      const out = await complete('请只回复 JSON：{"ok":true}', { system: '仅输出 JSON。', maxTokens: 256, temperature: 0 })
      if (!out || !out.text.includes('"ok":true')) {
        return { ok: false, message: '模型连接失败，请检查端点、模型名与密钥', models }
      }
      return { ok: true, message: `连接成功（${settings.model}${settings.apiKey ? '' : ' · 免密端点'}）`, models }
    },
    async dispose() {
      await dsh?.dispose().catch(() => undefined)
      dsh = null
      dshInit = null
    }
  }
}

export function getGateway(): ModelGateway {
  if (!gateway) gateway = createGateway(currentSettingsCache)
  return gateway
}

let currentSettingsCache: ModelSettings = { ...DEFAULTS, apiKey: '' }

/** 每次编排启动/设置变更后刷新网关配置（热重载凭据与模型）。 */
export async function refreshGateway(): Promise<ModelGateway> {
  currentSettingsCache = await getModelSettings()
  gateway?.dispose().catch((err) => console.warn('[model-gateway] 释放旧网关失败:', err instanceof Error ? err.message : String(err)))
  gateway = createGateway(currentSettingsCache)
  return gateway
}

export function createModelPort(gw: ModelGateway): ModelPort {
  return {
    async decideActions(ctx: ActionContext) {
      const prompt = [
        '你是世界模拟器中各角色的决策顾问。请依据每位角色自身的档案、目标、关系与已知事件，为其选择本年度的一项行动意图。',
        '不得编造角色不知道的信息；不得改变生死、境界、物品归属或直接改写世界状态；move 的 targetRegionId 必须来自该角色当前所在地的 adjacency 列表。',
        `年份：${ctx.year}｜叙事基调：${ctx.narrativeStyle}`,
        `世界公理：${ctx.rules.join('；') || '（无）'}`,
        `区域：${ctx.regions.map((r) => `${r.name}[${r.id}|${r.status}|险${r.danger}|邻:${r.adjacency.join(',')}]`).join('；')}`,
        `角色：${JSON.stringify(ctx.actors)}`,
        '只输出 JSON：{"proposals":[{"characterId":"...","action":"move|cultivate|social|explore|rest|attack|forge|trade|faction|idle","targetRegionId":"可选且必须相邻","targetCharacterId":"可选","text":"不超过30字的行动描述"}]}。'
      ].join('\n')
      const out = await gw.generateJSON({
        prompt,
        schema: ActorDecisionsSchema,
        temperature: resolveAgentTemperature(ctx.actors.map((a) => a.temperature), gw.defaultTemperature),
        maxTokens: 900
      })
      if (!out) return null
      return { proposals: out.data.proposals, tokens: out.tokens }
    },
    async narrate(req: NarrateRequest) {
      const who = req.participants.map((p) => `${p.name}（${p.profile?.identity ?? p.agent?.importance ?? '角色'}）`).join('、')
      const prompt = [
        '你是世界模拟器的编年史官。引擎已经裁定了本年度发生的事件与状态变化，你的任务只是把它润色成克制、有画面感的中文编年史叙事。',
        '严禁改变事件结果、生死、胜负、境界或物品归属；不要输出任何状态变更或工具调用；不要使用浮夸形容词、感叹号或现代网络语。',
        `年份：${req.year}`,
        `事件类型：${req.eventType}`,
        `既定标题：${req.title}`,
        `既定摘要：${req.summary}`,
        `涉及角色：${who || '（无）'}`,
        '请只返回 JSON：{"title":"不超过24字的标题","summary":"一两句摘要","narrative":"150-300字的正文"}。'
      ].join('\n')
      const out = await gw.generateJSON({
        prompt,
        schema: NarratorResultSchema,
        temperature: resolveAgentTemperature(
          req.participants.map((p) => p.agent?.temperature),
          gw.defaultTemperature
        ),
        maxTokens: 1100
      })
      if (out) return { ...out.data, tokens: out.tokens }
      return null
    },
    async divineText(ctx: DivineContext) {
      const prompt = [
        '你是世界模拟器的神谕解释器。把用户的自然语言指令归一为一条引擎可执行的权威陈述，只可使用下列形态之一：',
        '1) 毁灭 <已有的势力/区域/角色/宝物名>',
        '2) 让 <已有角色名> 突破至 <已有境界名>',
        '3) 出现一座名为 <名称> 的古城/秘境/山脉',
        '4) 出现一件名为 <名称> 的宝物/丹药/功法',
        '5) 从此 <一条世界规则>',
        '必须复用世界中已存在的实体名称，不得虚构目标；若用户意图无法归入上述形态，返回 {"text":"","interpretation":"无法执行的原因"}。',
        `第 ${ctx.year} 年世界实体：势力[${ctx.state.factions.map((f) => f.name).join('、')}] 区域[${ctx.state.regions.map((r) => r.name).join('、')}] 角色[${ctx.state.characters.map((c) => c.name).join('、')}] 宝物[${ctx.state.items.map((i) => i.name).join('、')}] 境界[${ctx.state.powerSystems.flatMap((p) => p.realms.map((r) => r.name)).join('、')}]`,
        `用户原文：${ctx.rawText}`,
        '只输出 JSON：{"text":"归一化后的可执行陈述","interpretation":"一句话解释"}。'
      ].join('\n')
      const Schema = z.object({ text: z.string().default(''), interpretation: z.string().default('') })
      const out = await gw.generateJSON({ prompt, schema: Schema, temperature: 0, maxTokens: 500 })
      if (!out || !out.data.text.trim()) return null
      return { text: out.data.text.trim(), interpretation: out.data.interpretation, tokens: out.tokens }
    }
  }
}

const LlmCharacterFieldsSchema = z.object({
  name: z.string().optional(),
  gender: z.string().optional(),
  age: z.number().optional(),
  appearance: z.string().optional(),
  identity: z.string().optional(),
  lifespanYears: z.number().optional(),
  personality: z.array(z.string()).optional(),
  goals: z.array(z.string()).optional()
})

/** 使用模型增强一段话角色解析，失败时回退确定性规则解析，不丢失原文。 */
export async function parseCharacterWithModel(
  raw: string,
  gw?: ModelGateway
): Promise<{ fields: ParsedCharacterFields; usedModel: boolean }> {
  const fallback = parseCharacterFields(raw)
  if (!gw) return { fields: fallback, usedModel: false }
  const out = await gw.generateJSON({
    schema: LlmCharacterFieldsSchema,
    system: '你是角色档案解析器。只从用户原文抽取信息，不得编造原文没有的字段；只输出 JSON。',
    prompt: `请从下面的一段话中抽取角色字段，输出 JSON：{"name":"","gender":"","age":0,"appearance":"","identity":"","lifespanYears":0,"personality":[],"goals":[]}。年龄与寿元输出数字，缺失字段省略。\n\n原文：${raw}`,
    temperature: 0,
    maxTokens: 400
  })
  if (!out) return { fields: fallback, usedModel: false }
  const d = out.data
  return {
    usedModel: true,
    fields: {
      name: d.name || fallback.name,
      gender: d.gender ?? fallback.gender,
      age: typeof d.age === 'number' ? d.age : fallback.age,
      appearance: d.appearance ?? fallback.appearance,
      identity: d.identity ?? fallback.identity,
      lifespanYears: typeof d.lifespanYears === 'number' ? d.lifespanYears : fallback.lifespanYears,
      personality: d.personality?.length ? d.personality : fallback.personality,
      goals: d.goals?.length ? d.goals : fallback.goals,
      definitionRaw: raw.trim()
    }
  }
}
