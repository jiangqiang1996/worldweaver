// 模型网关：DeepSeek Harness（dsh）主通道 + 多协议直连 + AI SDK 兼容回退 + 离线规则兜底。
// API Key 仅存于主进程内存，落盘前经 safeStorage 加密；模型只产出叙事/意图文本，
// 所有结构化输出经 zod 校验，状态变更一律由 shared 引擎校验结算（模型只提案）。
import { z } from 'zod'
import { createDshClient, normalizeBaseUrl, type DshClient } from './dsh-harness'
import {
  DEFAULTS, readStoredSettings, readBindings, resolveAgentBinding, resolveEffectiveProvider,
  toModelSettings, toProvider, toPublicSettings, discoverModelsForProvider,
  type ModelSettings, type PublicModelSettings, type ProviderTestResult
} from './provider-store'
import { chatCompletionsUrl, isLoopbackEndpoint, modelRef, type ProviderApi, type ProviderModel } from '../../shared/provider'
import {
  ActorDecisionsSchema, NarratorResultSchema, DivineAnalysisSchema,
  WorldSettingSchema, type Character, type Faction, type Item, type PowerSystem, type Region
} from '../../shared/schema'
import { parseCharacterFields, type ParsedCharacterFields } from '../../shared/engine/character-parse'
import { parseWorldDraftOffline, WorldDraftSchema, type WorldDraft } from '../../shared/engine/world-parse'
import type {
  ModelPort, NarrateRequest, ActionContext, DivineAnalysisContext
} from '../../shared/engine/simulate'

export type { ModelSettings, PublicModelSettings }
export { DEFAULTS, toPublicSettings, isLoopbackEndpoint }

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

export async function getModelSettings(): Promise<ModelSettings> {
  const stored = await readStoredSettings()
  const override = envModelOverride()
  return override ? { ...toModelSettings(stored), ...override } : toModelSettings(stored)
}

export async function getPublicModelSettings(): Promise<PublicModelSettings> {
  return toPublicSettings(await getModelSettings())
}

// ---------- 文本补全与结构化输出 ----------
export interface CompletionOptions {
  system?: string
  temperature?: number
  maxTokens?: number
  /** 单次请求超时上限（毫秒）；实时对白等低延迟场景可用较短值避免阻塞世界时钟。 */
  timeoutMs?: number
  /** 超时后是否额外退避重试一次（厚重生成任务可用；交互式神谕保持快速降级）。 */
  retryOnTimeout?: boolean
}

export interface GenerateJsonOptions<T> {
  prompt: string
  system?: string
  schema: z.ZodType<T>
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  retryOnTimeout?: boolean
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

/** 统一直连通道：支持自定义请求头与 Anthropic / Google / OpenAI Responses 线协议。 */
async function completeDirect(prompt: string, opts: CompletionOptions, settings: ModelSettings) {
  const api: ProviderApi = settings.api ?? 'openai-completions'
  const url = chatCompletionsUrl(settings.baseURL, api, settings.model)
  const temperature = opts.temperature ?? settings.temperature ?? 0.8
  const maxTokens = opts.maxTokens ?? settings.maxTokens ?? 900
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(settings.headers ?? {})
  }
  let body: Record<string, unknown>
  if (api === 'anthropic-messages') {
    if (settings.apiKey) headers['x-api-key'] = settings.apiKey
    headers['anthropic-version'] = '2023-06-01'
    body = {
      model: settings.model,
      max_tokens: maxTokens,
      temperature,
      ...(opts.system ? { system: opts.system } : {}),
      messages: [{ role: 'user', content: prompt }]
    }
  } else if (api === 'google-generative-ai') {
    if (settings.apiKey) headers['x-goog-api-key'] = settings.apiKey
    body = {
      ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature, maxOutputTokens: maxTokens }
    }
  } else if (api === 'openai-responses') {
    if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`
    body = {
      model: settings.model,
      input: [{ role: 'user', content: prompt }],
      ...(opts.system ? { instructions: opts.system } : {}),
      temperature,
      max_output_tokens: maxTokens
    }
  } else {
    if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`
    body = {
      model: settings.model,
      messages: [
        ...(opts.system ? [{ role: 'system', content: opts.system }] : []),
        { role: 'user', content: prompt }
      ],
      temperature,
      max_tokens: maxTokens
    }
  }
  const payload = JSON.stringify(body)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: payload,
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
      const data = await res.json() as Record<string, any>
      let text = ''
      let tokens = 0
      if (api === 'anthropic-messages') {
        text = (data.content ?? []).filter((p: any) => p.type === 'text').map((p: any) => p.text).join('')
        tokens = data.usage?.input_tokens + data.usage?.output_tokens || 0
      } else if (api === 'google-generative-ai') {
        text = (data.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('')
        tokens = data.usageMetadata?.totalTokenCount ?? 0
      } else if (api === 'openai-responses') {
        text = (data.output ?? []).flatMap((o: any) => o.content ?? []).map((c: any) => c.text ?? '').join('')
        tokens = data.usage?.total_tokens ?? 0
      } else {
        text = data.choices?.[0]?.message?.content ?? ''
        tokens = data.usage?.total_tokens ?? 0
      }
      return { text, tokens }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // 仅对限流/5xx/连接中断/上游截断响应退避重试；超时默认快速降级，仅显式允许时再重试一次
      const transient = looksRateLimited(msg) || /HTTP 5\d\d|fetch failed|Unexpected end of JSON input|Unexpected token/i.test(msg)
        || (opts.retryOnTimeout === true && /aborted|timeout/i.test(msg))
      if (attempt === 1 || !transient) throw err
      await new Promise((r) => setTimeout(r, looksRateLimited(msg) ? 3000 : 1200))
    }
  }
  throw new Error('模型请求失败')
}

export function createGateway(settings: ModelSettings): ModelGateway {
  let dsh: DshClient | null = null
  let dshInit: Promise<DshClient | null> | null = null
  const api: ProviderApi = settings.api ?? 'openai-completions'
  const useDirect = api !== 'openai-completions' || !!settings.headers

  const getDsh = async (): Promise<DshClient | null> => {
    // 无密钥时绝不装配 dsh：pi-ai 的 provider-native 发现会拾取环境里的 OPENAI_API_KEY，
    // 把本机免密网关的请求错发到他处。免密模式走下方匿名直连。
    if (useDirect || !settings.apiKey || !settings.model) return null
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
        // 仅对限流/5xx/连接中断/上游截断响应退避重试；超时默认快速降级，仅显式允许时再重试一次
        const transient = looksRateLimited(msg) || /HTTP 5\d\d|fetch failed|Unexpected end of JSON input|Unexpected token/i.test(msg)
          || (opts.retryOnTimeout === true && /aborted|timeout/i.test(msg))
        if (attempt === 1 || !transient) throw err
        await new Promise((r) => setTimeout(r, looksRateLimited(msg) ? 3000 : 1200))
      }
    }
    throw new Error('模型请求失败')
  }

  const complete = async (prompt: string, opts: CompletionOptions = {}) => {
    if (!settings.model) return null
    if (useDirect) {
      if (!settings.apiKey && !isLoopbackEndpoint(settings.baseURL)) return null
      try {
        return await completeDirect(prompt, opts, settings)
      } catch (err) {
        console.warn('[model-gateway] 直连模型调用失败，降级为规则引擎:', err instanceof Error ? err.message : String(err))
        return null
      }
    }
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
        maxTokens: opts.maxTokens,
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts.retryOnTimeout !== undefined ? { retryOnTimeout: opts.retryOnTimeout } : {})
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
      if (useDirect) {
        try {
          const discovered = await discoverModelsForProvider({
            id: settings.provider, name: settings.provider, api,
            baseURL: settings.baseURL, apiKey: settings.apiKey, enabled: true, models: []
          }, 8000)
          if (discovered.length) models = discovered.map((m) => m.id)
        } catch (err) {
          console.info('[model-gateway] /models 不可用，沿用当前模型名:', err instanceof Error ? err.message : String(err))
        }
      } else if (!client && !settings.apiKey) {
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
      const out = await complete('请只回复 JSON：{"ok":true}', { system: '仅输出 JSON。', maxTokens: 600, temperature: 0, timeoutMs: 90_000 })
      if (!out || !out.text.includes('"ok":true')) {
        return { ok: false, message: '模型连接失败，请检查端点、模型名与密钥', models }
      }
      return { ok: true, message: `连接成功（${settings.model}${settings.apiKey ? '' : ' · 免密端点'}）`, models }
    },
    async dispose() {
      if (dsh) {
        try { await dsh.dispose() } catch (err) {
          console.warn('[model-gateway] 释放 dsh 客户端失败:', err instanceof Error ? err.message : String(err))
        }
      }
      dsh = null
      dshInit = null
    }
  }
}

export function getGateway(): ModelGateway {
  if (!gateway) gateway = createGateway(currentSettingsCache)
  return gateway
}

/** 对指定供应商与模型发起一次最小对话探测（不影响当前默认网关）。 */
export async function testModelConnection(settings: ModelSettings): Promise<ProviderTestResult> {
  const gw = createGateway(settings)
  try {
    return await gw.testConnection()
  } finally {
    await gw.dispose()
  }
}

let currentSettingsCache: ModelSettings = { ...DEFAULTS, apiKey: '' }

/** 每次编排启动/设置变更后刷新网关配置（热重载凭据与模型）。 */
export async function refreshGateway(): Promise<ModelGateway> {
  currentSettingsCache = await getModelSettings()
  gateway?.dispose().catch((err) => console.warn('[model-gateway] 释放旧网关失败:', err instanceof Error ? err.message : String(err)))
  gateway = createGateway(currentSettingsCache)
  return gateway
}

/** 解析代理（助手 / 神谕 / character:<id>）的专属模型设置。
 *  未绑定时回落到全局生效配置；真实模型测试环境变量优先。每个角色独立 Agent 用此装配 dsh 客户端。 */
export async function getAgentModelSettings(agentId?: string, explicitModelRef?: string | null): Promise<{
  settings: ModelSettings
  modelId: string
  providerId: string
  temperature?: number
  thinkingLevel?: string
  owned: boolean
}> {
  const [stored, bindings, env] = await Promise.all([readStoredSettings(), readBindings(), getModelSettings()])
  const agentBinding = agentId ? resolveAgentBinding(stored, bindings, agentId) : null
  const eff = agentBinding ?? resolveEffectiveProvider(stored)
  let provider = eff?.provider
  let model: ProviderModel | undefined = eff?.model
  let modelId = eff ? modelRef(eff.provider.id, eff.model.id) : null
  if (explicitModelRef) {
    const idx = explicitModelRef.indexOf(':')
    if (idx > 0) {
      const pid = explicitModelRef.slice(0, idx)
      const mid = explicitModelRef.slice(idx + 1)
      const p = stored.providers.find(x => x.id === pid && x.enabled)
      const m = p?.models.find(x => x.id === mid)
      if (p && m) { provider = p; model = m; modelId = explicitModelRef }
    }
  }
  const fallback = { ...DEFAULTS, apiKey: '' }
  if (!provider || !model || !modelId) {
    return {
      settings: fallback,
      modelId: env.model || '',
      providerId: 'deepseek',
      owned: !env.model
    }
  }
  const caps = provider.modelOverrides?.[model.id]
  const base: ModelSettings = {
    provider: provider.id,
    baseURL: provider.baseURL,
    apiKey: toProvider(provider).apiKey,
    model: model.id,
    api: model.api ?? provider.api,
    ...(provider.headers ? { headers: provider.headers } : {}),
    temperature: stored.temperature,
    maxTokens: caps?.maxTokens ?? stored.maxTokens
  }
  const settings: ModelSettings = env.baseURL && env.model ? { ...base, ...env } : base
  const sameAsGlobal = modelId === modelRef(currentSettingsCache.provider, currentSettingsCache.model)
    && settings.baseURL === currentSettingsCache.baseURL
    && settings.apiKey === currentSettingsCache.apiKey
    && (settings.api ?? 'openai-completions') === (currentSettingsCache.api ?? 'openai-completions')
  return {
    settings,
    modelId: model.id,
    providerId: provider.id,
    ...(agentBinding?.temperature !== undefined ? { temperature: agentBinding.temperature } : {}),
    ...(agentBinding?.thinkingLevel !== undefined ? { thinkingLevel: agentBinding.thinkingLevel } : {}),
    owned: !sameAsGlobal
  }
}

/** 按代理 ID（助手 / 神谕 / character:<id>）或显式模型引用解析其专属网关；
 *  未绑定时回落到全局生效网关。用于会话级模型切换与每个角色独立 Agent 的模型装配。 */
export async function getGatewayForAgent(agentId?: string, explicitModelRef?: string | null): Promise<{
  gateway: ModelGateway
  modelId: string
  providerId: string
  temperature?: number
  thinkingLevel?: string
  owned: boolean
}> {
  const resolved = await getAgentModelSettings(agentId, explicitModelRef)
  const useGlobal = resolved.modelId !== '' && !resolved.owned
  return {
    gateway: useGlobal ? getGateway() : createGateway(resolved.settings),
    modelId: resolved.modelId,
    providerId: resolved.providerId,
    ...(resolved.temperature !== undefined ? { temperature: resolved.temperature } : {}),
    ...(resolved.thinkingLevel !== undefined ? { thinkingLevel: resolved.thinkingLevel } : {}),
    owned: !useGlobal
  }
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
        maxTokens: 1200,
        timeoutMs: 120_000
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
        maxTokens: 2200,
        timeoutMs: 120_000,
        retryOnTimeout: true
      })
      if (out && out.data.narrative.length > 0) return { ...out.data, tokens: out.tokens }
      return null
    },
    /**
     * 独立神谕影响代理：与角色决策/叙事代理分离，专门逐角色分析这条指令的客观影响、知情范围与内心变化。
     * 任何自然语言都接受，不得拒绝或留空；引擎随后对所有 StateChange 做权威归约。
     */
    async divineAnalyze(ctx: DivineAnalysisContext) {
      const charLines = ctx.state.characters.slice(0, 80).map((c) => {
        const parents = c.lineage.parentIds.map((id) => ctx.state.characters.find((x) => x.id === id)?.name ?? id)
        const children = c.lineage.childIds.map((id) => ctx.state.characters.find((x) => x.id === id)?.name ?? id)
        const kin = ctx.state.characters
          .filter((x) => x.id !== c.id && (x.name[0] === c.name[0] || parents.includes(x.name) || children.includes(x.name)))
          .map((x) => `${x.name}(${x.id},辈分${x.lineage.generation})`)
        return `- ${c.id}｜${c.name}｜在世:${c.state.alive ? '是' : '否'}｜身份:${c.profile.identity ?? ''}｜性格:${c.personality.join('、') || '未定'}｜内心:${c.mindset || '未定'}(${c.moral ?? '中立'})｜父母:${parents.join('、') || '—'}｜子女:${children.join('、') || '—'}｜同姓/亲族:${kin.join('、') || '—'}`
      }).join('\n')
      const prompt = [
        '你是「神谕影响分析代理」，独立于叙事与角色决策代理。你的唯一职责：分析用户下达的一条神谕对世界中【每一个】角色的具体影响与知情范围。',
        '铁律：',
        '1) 接受任何内容，绝不拒绝、绝不返回空解释；即使是氛围、对话、愿望、隐秘事件或没有对应字段的想象，也要给出权威解释、事件标题与叙事，并把影响落到相应角色。',
        '2) 严格区分「世界发生了什么」与「谁知道这件事」。若指令写明「仅A知道 / 只有A知道 / 不让别人知道 / 暗中 / 偷偷 / 密不经传」，则 publicKnowledge=false，且只有 A 的 character 条目 knows=true、memory 写明此事；其余所有角色 knows=false、不得写 memory。',
        '3) 亲属指代要根据父母/子女/辈分与姓氏定位具体角色。例如「A的父亲死了，仅A知道」：在 changes 中把父亲的 state.alive=false、state.deathYear、state.deathCause 写入，在 A 的 character 条目 knows=true 且 memory 写「父亲骤然离世，此事仅我知晓」，其余角色 knows=false 且 memory 省略。',
        '4) 支持改写角色内心想法与善恶倾向（例如「让A内心变坏/变好/改变想法」）：在该角色条目写 mindset（具体内心念头）与 moral（good/neutral/evil），必要时补 tags 与 memory；内心变化默认仅本人知晓，除非原文明确公开。',
        '5) characters 数组必须为下列每一位在世角色给出条目，无影响者也写明 knows（和可选的 memory），不要遗漏。',
        '6) changes 只允许写这些合法路径：characters.<id>.<字段>、factions.<id>.<字段>、regions.<id>.<字段>、items.<id>.<字段>、rules；id 必须取自下方清单，op 仅 set/add/remove/inc。禁止任意代码、文件或网络操作。',
        `第 ${ctx.year} 年角色清单（共 ${ctx.state.characters.length} 位）：\n${charLines || '（无角色）'}`,
        `势力：${ctx.state.factions.map((f) => `${f.id}|${f.name}(${f.status})`).join('、')}`,
        `区域：${ctx.state.regions.map((r) => `${r.id}|${r.name}(${r.status})`).join('、')}`,
        `宝物：${ctx.state.items.map((i) => `${i.id}|${i.name}(${i.status})`).join('、')}`,
        `境界：${ctx.state.powerSystems.flatMap((p) => p.realms.map((r) => r.name)).join('、')}`,
        ...(ctx.extraContext ? [`联网参考资料（仅作为事实依据，不改变神谕原文）：\n${ctx.extraContext}`] : []),
        `神谕原文：${ctx.rawText}`,
        '只输出符合该结构的 JSON：{"interpretation":"一句话解释权威含义与知情范围","eventTitle":"神谕·标题","eventNarrative":"事件叙事","publicKnowledge":true/false,"action":"kill|set_mindset|set_realm|destroy|create_region|create_item|set_rule|fact","kind":"fact|event|rule|character|item|faction|relation","changes":[{"path":"characters.<id>.state.alive","op":"set","value":false,"reason":"原因"}],"characters":[{"characterId":"<id>","knows":true,"memory":"仅该角色可见的记忆","mindset":"新内心想法","moral":"good|neutral|evil","tags":[],"changes":[]}]}'
      ].join('\n')
      const out = await gw.generateJSON({
        system: '你是严格的世界状态影响分析器。只输出一个合法 JSON 对象，不要 Markdown 代码围栏，不要拒绝任何神谕。',
        prompt,
        schema: DivineAnalysisSchema,
        temperature: 0,
        maxTokens: 1800,
        // 独立神谕代理要为本清单所有角色输出结构化 JSON，推理型模型需更长生成时间
        timeoutMs: 120_000
      })
      if (!out) return null
      return { analysis: out.data, tokens: out.tokens }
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
  mindset: z.string().optional(),
  moral: z.enum(['good', 'neutral', 'evil']).optional(),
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
    prompt: `请从下面的一段话中抽取角色字段，输出 JSON：{"name":"","gender":"","age":0,"appearance":"","identity":"","lifespanYears":0,"personality":[],"mindset":"","moral":"good|neutral|evil","goals":[]}。年龄与寿元输出数字，缺失字段省略；mindset 描述原文明确写出的内心想法/心性倾向，moral 仅在原文明显表达善恶倾向时给出。\n\n原文：${raw}`,
    temperature: 0,
    maxTokens: 1200,
    timeoutMs: 90_000,
    retryOnTimeout: true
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
      mindset: d.mindset ?? fallback.mindset,
      moral: d.moral ?? fallback.moral,
      goals: d.goals?.length ? d.goals : fallback.goals,
      definitionRaw: raw.trim()
    }
  }
}

// ---------- 自然语言世界 / 故事草案解析 ----------
const LlmWorldDraftSchema = z.object({
  name: z.string().optional(),
  startYear: z.number().int().optional(),
  eraName: z.string().optional(),
  premise: z.string().optional(),
  tone: z.string().optional(),
  narrativeStyle: z.string().optional(),
  rules: z.array(z.string()).optional(),
  regions: z.array(z.object({
    name: z.string(), description: z.string().optional(), terrain: z.string().optional(),
    danger: z.number().optional(), resources: z.array(z.string()).optional()
  })).optional(),
  factions: z.array(z.object({
    name: z.string(), type: z.string().optional(), description: z.string().optional(),
    goals: z.array(z.string()).optional(), regionNames: z.array(z.string()).optional()
  })).optional(),
  powerSystems: z.array(z.object({
    name: z.string(), description: z.string().optional(), realms: z.array(z.string()).optional()
  })).optional(),
  items: z.array(z.object({
    name: z.string(), category: z.enum(['artifact', 'pill', 'manual', 'material', 'other']).optional(),
    rarity: z.string().optional(), description: z.string().optional(), ability: z.string().optional()
  })).optional(),
  characters: z.array(z.object({
    name: z.string(), gender: z.string().optional(), age: z.number().optional(),
    appearance: z.string().optional(), identity: z.string().optional(),
    personality: z.array(z.string()).optional(), mindset: z.string().optional(),
    moral: z.enum(['good', 'neutral', 'evil']).optional(), goals: z.array(z.string()).optional(),
    affiliationName: z.string().optional(), locationRegionName: z.string().optional()
  })).optional(),
  summary: z.string().optional()
})

function buildDraftFromLlm(
  d: z.infer<typeof LlmWorldDraftSchema>,
  fallback: WorldDraft,
  raw: string
): WorldDraft {
  const regions: Region[] = (d.regions?.length ? d.regions : fallback.setting.regions).map((r, idx, arr) => ({
    id: `r_${idx + 1}`,
    name: r.name.trim() || `区域${idx + 1}`,
    description: r.description ?? '',
    terrain: r.terrain ?? '平原',
    resources: r.resources ?? [],
    danger: Math.max(0, Math.min(10, Math.round(r.danger ?? 2))),
    adjacency: idx === 0 ? arr.slice(1, 3).map((_, j) => `r_${j + 2}`) : (idx <= 2 ? ['r_1'] : []),
    status: 'normal'
  }))
  const regionIdOf = (name?: string) => regions.find((r) => r.name === name)?.id
  const factionInputs = d.factions?.length
    ? d.factions.map((f) => ({
        name: f.name.trim() || '势力', type: f.type || '势力', description: f.description ?? '',
        goals: f.goals ?? [], regionNames: f.regionNames ?? []
      }))
    : fallback.setting.factions.map((f) => ({
        name: f.name, type: f.type, description: f.description, goals: f.goals,
        regionNames: f.regionIds.map((id) => regions.find((r) => r.id === id)?.name).filter((x): x is string => !!x)
      }))
  const factions: Faction[] = factionInputs.map((f, idx) => {
    const matched = f.regionNames.map(regionIdOf).filter((x): x is string => !!x)
    return {
      id: `f_${idx + 1}`,
      name: f.name || `势力${idx + 1}`,
      type: f.type,
      description: f.description,
      goals: f.goals,
      regionIds: matched.length ? matched : (regions[Math.min(idx, regions.length - 1)] ? [regions[Math.min(idx, regions.length - 1)].id] : []),
      memberIds: [], resources: [], relations: {}, status: 'active'
    }
  })
  const factionIdOf = (name?: string) => factions.find((f) => f.name === name)?.id
  const psInputs = d.powerSystems?.length
    ? d.powerSystems.map((ps) => ({ name: ps.name.trim() || '体系', description: ps.description ?? '', realms: ps.realms ?? [] }))
    : fallback.setting.powerSystems.map((ps) => ({ name: ps.name, description: ps.description, realms: ps.realms.map((r) => r.name) }))
  const powerSystems: PowerSystem[] = psInputs.map((ps, idx) => ({
    id: `ps_${idx + 1}`,
    name: ps.name || `体系${idx + 1}`,
    description: ps.description,
    paths: [],
    realms: (ps.realms.length ? ps.realms : ['初境', '中境', '高境']).map((name, rank) => ({ name, rank })),
    costs: [], taboos: [], status: 'intact', historyEventIds: []
  }))
  const items: Item[] = (d.items?.length ? d.items : fallback.setting.items).map((it, idx) => ({
    id: `i_${idx + 1}`,
    name: it.name.trim() || `宝物${idx + 1}`,
    category: it.category ?? 'artifact',
    rarity: it.rarity ?? '普通',
    description: it.description ?? '',
    ability: it.ability,
    locationRegionId: regions[0]?.id,
    status: 'intact'
  }))
  const chars: Array<{ raw: string; character: Character }> = (d.characters?.length ? d.characters : []).map((c, idx) => {
    const rawLine = [c.name, c.gender, c.age !== undefined ? `${c.age}岁` : '', c.appearance, c.identity,
      c.personality?.length ? `性格${c.personality.join('、')}` : '', c.mindset ? `内心${c.mindset}` : '',
      c.goals?.length ? `目标${c.goals.join('、')}` : ''].filter(Boolean).join('，')
    const offlineMatch = fallback.characters.find((x) => x.character.name === c.name)
    const parsed = parseCharacterFields(rawLine)
    const character = {
      ...(offlineMatch?.character ?? {}),
      id: `c_${idx + 1}`,
      name: c.name.trim() || `角色${idx + 1}`,
      definitionRaw: rawLine,
      profile: {
        gender: c.gender ?? parsed.gender,
        age: c.age ?? parsed.age,
        appearance: c.appearance ?? parsed.appearance,
        identity: c.identity ?? parsed.identity
      },
      personality: c.personality?.length ? c.personality : parsed.personality,
      mindset: c.mindset ?? parsed.mindset ?? '',
      moral: c.moral ?? parsed.moral,
      goals: (c.goals?.length ? c.goals : parsed.goals).map((text) => ({ text, priority: 1 })),
      abilities: { realmIndex: 0, skills: [] },
      inventoryItemIds: [], relations: {},
      state: { alive: true, tags: [] },
      memory: { knownEventIds: [], privateNotes: [], summary: '' },
      agent: { enabled: true, importance: idx < 2 ? 'major' : 'normal' },
      lineage: { parentIds: [], childIds: [], generation: 1 },
      affiliationId: factionIdOf(c.affiliationName) ?? offlineMatch?.character.affiliationId,
      locationRegionId: regionIdOf(c.locationRegionName) ?? regions[0]?.id
    } as Character
    return { raw: rawLine, character }
  })
  const setting = WorldSettingSchema.parse({
    premise: d.premise?.trim() || fallback.setting.premise || raw.slice(0, 1200),
    calendar: { startYear: Math.max(1, Math.min(99999, Math.round(d.startYear ?? fallback.startYear))), ...(d.eraName || fallback.eraName ? { eraName: d.eraName || fallback.eraName } : {}) },
    tone: d.tone?.trim() || fallback.tone,
    rules: d.rules?.length ? d.rules : fallback.rules,
    regions,
    factions,
    powerSystems,
    items
  })
  return WorldDraftSchema.parse({
    name: d.name?.trim() || fallback.name,
    startYear: setting.calendar.startYear,
    eraName: setting.calendar.eraName,
    premise: setting.premise,
    tone: setting.tone,
    narrativeStyle: d.narrativeStyle?.trim() || fallback.narrativeStyle,
    rules: setting.rules,
    setting,
    characters: chars.length ? chars : fallback.characters,
    summary: d.summary?.trim() || fallback.summary
  })
}

/**
 * 使用模型把自然语言（或对既有草案的修改要求）解析为完整世界草案。
 * 模型不可用或输出非法时回退离线确定性解析，绝不丢失用户原文。
 */
export async function parseWorldDraftWithModel(
  raw: string,
  gw?: ModelGateway,
  currentDraft?: WorldDraft
): Promise<{ draft: WorldDraft; usedModel: boolean }> {
  const fallback = parseWorldDraftOffline(currentDraft ? `${currentDraft.premise}\n${raw}` : raw)
  if (currentDraft) fallback.name = currentDraft.name
  if (!gw) return { draft: currentDraft ? { ...currentDraft, summary: fallback.summary } : fallback, usedModel: false }
  const prompt = currentDraft
    ? [
        '你是世界观与角色结构化编辑器。依据用户的新要求，修改下方现有世界草案并输出【完整】的新草案 JSON。',
        '保留未要求更改的字段；不得拒绝；只抽取/改写用户明确提及的内容；只输出 JSON。',
        `当前草案：${JSON.stringify(currentDraft)}`,
        `用户要求：${raw}`
      ].join('\n')
    : [
        '你是世界观与角色结构化编辑器。把用户的一段自然语言设定解析为完整世界草案 JSON。',
        '只从原文抽取信息，不编造原文没有的具体设定；缺失列表可留空数组；角色姓名、势力与区域名须与原文一致；只输出 JSON。',
        '字段：{"name":"","startYear":100,"eraName":"","premise":"","tone":"","narrativeStyle":"","rules":[],',
        '"regions":[{"name":"","description":"","terrain":"","danger":2,"resources":[]}],',
        '"factions":[{"name":"","type":"","description":"","goals":[],"regionNames":[]}],',
        '"powerSystems":[{"name":"","description":"","realms":["炼气","筑基"]}],',
        '"items":[{"name":"","category":"artifact|pill|manual|material|other","rarity":"","description":""}],',
        '"characters":[{"name":"","gender":"","age":30,"appearance":"","identity":"","personality":[],"mindset":"","moral":"good|neutral|evil","goals":[],"affiliationName":"","locationRegionName":""}],',
        '"summary":"一句话说明解析结果"}',
        `原文：${raw}`
      ].join('\n')
  const out = await gw.generateJSON({
    schema: LlmWorldDraftSchema,
    prompt,
    system: '你是严谨的世界设定解析引擎，只输出合法 JSON 对象，不要 Markdown 代码围栏或解释。',
    temperature: 0.2,
    maxTokens: 6000,
    timeoutMs: 180_000,
    retryOnTimeout: true
  })
  if (!out) return { draft: currentDraft ?? fallback, usedModel: false }
  try {
    return { draft: buildDraftFromLlm(out.data, currentDraft ?? fallback, raw), usedModel: true }
  } catch (err) {
    console.warn('[model-gateway] 世界草案规范化失败，回退离线解析:', err instanceof Error ? err.message : String(err))
    return { draft: currentDraft ?? fallback, usedModel: false }
  }
}
