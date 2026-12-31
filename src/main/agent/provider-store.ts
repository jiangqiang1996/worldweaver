// 多供应商配置的持久化单一真源：model-settings.json 采用零兼容格式，旧版单供应商配置直接拒绝。
// 每个供应商的 API Key 独立经 safeStorage 加密落盘，渲染层只见 hasApiKey。
import { app } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonAtomic } from '../storage/atomic'
import { encryptSecret, decryptSecret, isEncryptionAvailable } from './safe-storage'
import {
  PROVIDER_CATALOG, PROVIDER_APIS, findCatalogProvider, modelRef, parseModelRef,
  modelListEndpointPlan, parseDiscoveredModels, stripTrailingSlashes,
  type ProviderApi, type ProviderModel, type ProviderConfig, type PublicProviderConfig,
  type CatalogProvider, type ProviderInput, ProviderInputSchema
} from '../../shared/provider'
import { z } from 'zod'

export const DEFAULTS = {
  provider: 'deepseek',
  baseURL: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  temperature: 0.8,
  maxTokens: 900
} as const

export interface ModelSettings {
  provider: string
  baseURL: string
  /** 仅内存态，永远不落盘、不发给渲染层 */
  apiKey: string
  model: string
  api?: ProviderApi
  headers?: Record<string, string>
  temperature?: number
  maxTokens?: number
}

export interface PublicModelSettings extends Omit<ModelSettings, 'apiKey'> {
  hasApiKey: boolean
}

export interface StoredProvider {
  id: string
  name: string
  api: ProviderApi
  baseURL: string
  apiKeyCipher?: string
  enabled: boolean
  models: ProviderModel[]
  headers?: Record<string, string>
  catalog?: boolean
}

export interface StoredSettings {
  temperature: number
  maxTokens: number
  providers: StoredProvider[]
  defaultModelId: string | null
}

export interface PublicProviderState {
  providers: PublicProviderConfig[]
  defaultModelId: string | null
  catalog: readonly CatalogProvider[]
  temperature: number
  maxTokens: number
  keyStorageAvailable: boolean
  effective: { providerId: string; modelId: string } | null
  /** 运行时生效模型（含仅本地测试车道的环境变量覆盖）；不在磁盘配置中 */
  runtime?: PublicModelSettings
  /** 旧版/损坏配置被直接重建时的提示，不迁移任何旧字段 */
  notice?: string
}

export interface ProviderTestResult {
  ok: boolean
  message: string
  models: string[]
}

const ProviderModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional()
})

const StoredProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  api: z.enum(PROVIDER_APIS as unknown as readonly [ProviderApi, ...ProviderApi[]]),
  baseURL: z.string().min(1),
  apiKeyCipher: z.string().min(1).optional(),
  enabled: z.boolean(),
  models: z.array(ProviderModelSchema),
  headers: z.record(z.string(), z.string()).optional(),
  catalog: z.boolean().optional()
})

const StoredSettingsSchema = z.object({
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().min(64),
  providers: z.array(StoredProviderSchema).min(1),
  defaultModelId: z.string().min(1).nullable()
}).strict()

export function settingsFile(): string {
  return join(app.getPath('userData'), 'model-settings.json')
}

/** 内存中的待加密明文标记；读取-修改-写入事务内有效，绝不落盘。 */
const EPHEMERAL_PREFIX = 'ephemeral:'

function markEphemeralKey(plain: string): string {
  return `${EPHEMERAL_PREFIX}${plain}`
}

function isEphemeralKey(value: string | undefined): boolean {
  return !!value?.startsWith(EPHEMERAL_PREFIX)
}

function unmarkEphemeralKey(value: string): string {
  return value.slice(EPHEMERAL_PREFIX.length)
}

function safeDecrypt(cipher: string | undefined): string {
  if (!cipher) return ''
  if (isEphemeralKey(cipher)) return unmarkEphemeralKey(cipher)
  try {
    return decryptSecret(cipher)
  } catch (err) {
    console.warn('[provider-store] 读取加密 API Key 失败，请重新配置:', err instanceof Error ? err.message : err)
    return ''
  }
}

/** 取第一个启用供应商的第一个模型（无默认模型引用时）。 */
function resolveFirstModel(providers: readonly StoredProvider[]): string | null {
  for (const p of providers) {
    if (p.enabled && p.models.length) return modelRef(p.id, p.models[0].id)
  }
  return null
}

/** 解析当前生效的供应商与模型（默认模型优先，否则首个启用模型）。 */
export function resolveEffectiveProvider(stored: StoredSettings): { provider: StoredProvider; model: ProviderModel | null } | null {
  const ref = parseModelRef(stored.defaultModelId)
  if (ref) {
    const provider = stored.providers.find(p => p.id === ref.providerId && p.enabled)
    const model = provider?.models.find(m => m.id === ref.modelId)
    if (provider && model) return { provider, model }
  }
  const first = stored.providers.find(p => p.enabled && p.models.length)
  return first ? { provider: first, model: first.models[0] } : null
}

/** 将磁盘对象严格解析为当前格式；旧版单供应商配置直接拒绝，不做迁移。 */
export function normalizeStoredSettings(raw: unknown): StoredSettings {
  const cat = findCatalogProvider(DEFAULTS.provider)!
  const fallback: StoredSettings = {
    temperature: DEFAULTS.temperature,
    maxTokens: DEFAULTS.maxTokens,
    providers: [{
      id: cat.id, name: cat.name, api: cat.api, baseURL: cat.baseURL,
      enabled: true, models: cat.models.slice(0, 1).map(id => ({ id })), catalog: true
    }],
    defaultModelId: modelRef(cat.id, cat.models[0])
  }
  if (raw === null || raw === undefined) return fallback
  const parsed = StoredSettingsSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error('模型配置格式不受支持，请在设置页重新配置供应商（零兼容策略，不迁移旧配置）。')
  }
  const stored = parsed.data
  const refs = new Set(stored.providers.filter(p => p.enabled).flatMap(p => p.models.map(m => modelRef(p.id, m.id))))
  if (stored.defaultModelId !== null && !refs.has(stored.defaultModelId)) {
    throw new Error('默认模型引用无效，请在设置页重新选择默认模型。')
  }
  return stored
}

export function toModelSettings(stored: StoredSettings): ModelSettings {
  const eff = resolveEffectiveProvider(stored)
  return {
    provider: eff?.provider.id ?? DEFAULTS.provider,
    baseURL: eff?.provider.baseURL ?? DEFAULTS.baseURL,
    apiKey: safeDecrypt(eff?.provider.apiKeyCipher),
    model: eff?.model?.id ?? '',
    api: eff?.provider.api ?? 'openai-completions',
    ...(eff?.provider.headers ? { headers: eff.provider.headers } : {}),
    temperature: stored.temperature,
    maxTokens: stored.maxTokens
  }
}

export function toPublicSettings(s: ModelSettings): PublicModelSettings {
  const { apiKey: _key, ...rest } = s
  return { ...rest, hasApiKey: !!s.apiKey }
}

export function toProvider(stored: StoredProvider): ProviderConfig {
  return {
    id: stored.id,
    name: stored.name,
    api: stored.api,
    baseURL: stored.baseURL,
    apiKey: safeDecrypt(stored.apiKeyCipher),
    enabled: stored.enabled,
    models: stored.models,
    ...(stored.headers ? { headers: stored.headers } : {}),
    ...(stored.catalog ? { catalog: true } : {})
  }
}

export function toPublicProvider(stored: StoredProvider): PublicProviderConfig {
  return {
    id: stored.id,
    name: stored.name,
    api: stored.api,
    baseURL: stored.baseURL,
    enabled: stored.enabled,
    models: stored.models,
    ...(stored.headers ? { headers: stored.headers } : {}),
    ...(stored.catalog ? { catalog: true } : {}),
    hasApiKey: !!safeDecrypt(stored.apiKeyCipher)
  }
}

let lastRebuildNotice: string | undefined

export const REBUILD_NOTICE = '检测到不受支持的旧版模型配置，已按当前格式重建，请重新配置供应商与密钥。'

export function toProviderState(stored: StoredSettings, runtime?: PublicModelSettings): PublicProviderState {
  const eff = resolveEffectiveProvider(stored)
  return {
    providers: stored.providers.map(toPublicProvider),
    defaultModelId: eff ? modelRef(eff.provider.id, eff.model!.id) : null,
    catalog: PROVIDER_CATALOG,
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    keyStorageAvailable: isEncryptionAvailable(),
    effective: eff ? { providerId: eff.provider.id, modelId: eff.model!.id } : null,
    ...(runtime ? { runtime } : {}),
    ...(lastRebuildNotice ? { notice: lastRebuildNotice } : {})
  }
}

/** 严格读取当前格式配置；旧版/损坏配置不迁移，直接原子重建为默认配置并给出提示。 */
export async function readStoredSettings(): Promise<StoredSettings> {
  const raw = await readJsonFile<unknown>(settingsFile())
  try {
    return normalizeStoredSettings(raw)
  } catch (err) {
    const fallback = normalizeStoredSettings(undefined)
    await writeJsonAtomic(settingsFile(), fallback)
    lastRebuildNotice = REBUILD_NOTICE
    console.warn('[provider-store] 模型配置格式不受支持，已重建为默认配置：', err instanceof Error ? err.message : err)
    return fallback
  }
}

/** 串行化读-改-写，避免并发 IPC 保存互相覆盖。 */
let writeQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn)
  writeQueue = next.catch(() => undefined)
  return next
}

/** 原子落盘：所有待加密明文先经 safeStorage 加密，失败时整单拒绝且不修改磁盘。 */
export function writeStoredSettings(stored: StoredSettings): Promise<StoredSettings> {
  return serialized(async () => {
    const encrypted = stored.providers.map((p) => isEphemeralKey(p.apiKeyCipher)
      ? { ...p, apiKeyCipher: encryptSecret(unmarkEphemeralKey(p.apiKeyCipher!)) }
      : p)
    const file: StoredSettings = {
      temperature: stored.temperature,
      maxTokens: stored.maxTokens,
      providers: encrypted,
      defaultModelId: stored.defaultModelId
    }
    await writeJsonAtomic(settingsFile(), file)
    lastRebuildNotice = undefined
    return { ...stored, providers: encrypted }
  })
}

function pendingKey(apiKey: string | undefined, existing?: Pick<StoredProvider, 'apiKeyCipher'>): string | undefined {
  if (apiKey === undefined) return existing?.apiKeyCipher
  const trimmed = apiKey.trim()
  return trimmed ? markEphemeralKey(trimmed) : undefined
}

/** 新增或更新一个供应商。 */
export function applyProviderUpsert(stored: StoredSettings, input: ProviderInput): StoredSettings {
  const parsed = ProviderInputSchema.parse(input)
  const idx = stored.providers.findIndex(p => p.id === parsed.id)
  const existing = idx >= 0 ? stored.providers[idx] : undefined
  const catalog = findCatalogProvider(parsed.id)
  const cipher = pendingKey(parsed.apiKey, existing)
  const record: StoredProvider = {
    id: parsed.id,
    name: parsed.name,
    api: parsed.api,
    baseURL: parsed.baseURL,
    enabled: parsed.enabled,
    models: parsed.models,
    ...(parsed.headers ? { headers: parsed.headers } : {}),
    ...(parsed.catalog === true || (!existing && catalog) ? { catalog: true } : {}),
    ...(cipher ? { apiKeyCipher: cipher } : {})
  }
  const providers = [...stored.providers]
  if (idx >= 0) providers[idx] = record
  else providers.push(record)
  const defaultModelId = stored.defaultModelId && parseModelRef(stored.defaultModelId)?.providerId !== parsed.id
    ? stored.defaultModelId
    : (record.models.length ? modelRef(record.id, record.models[0].id) : resolveFirstModel(providers))
  return { ...stored, providers, defaultModelId }
}

/** 删除供应商；悬空默认模型自动回落到其余启用模型。 */
export function applyProviderDelete(stored: StoredSettings, id: string): StoredSettings {
  const providers = stored.providers.filter(p => p.id !== id)
  if (providers.length === stored.providers.length) throw new Error('供应商不存在')
  const defaultModelId = parseModelRef(stored.defaultModelId)?.providerId === id
    ? resolveFirstModel(providers)
    : stored.defaultModelId
  return { ...stored, providers, defaultModelId }
}

export function applyProviderEnable(stored: StoredSettings, id: string, enabled: boolean): StoredSettings {
  const idx = stored.providers.findIndex(p => p.id === id)
  if (idx < 0) throw new Error('供应商不存在')
  const providers = [...stored.providers]
  providers[idx] = { ...providers[idx], enabled }
  const defaultModelId = parseModelRef(stored.defaultModelId)?.providerId === id && !enabled
    ? resolveFirstModel(providers)
    : stored.defaultModelId
  return { ...stored, providers, defaultModelId }
}

export function applyDefaultModel(stored: StoredSettings, ref: string | null): StoredSettings {
  if (ref === null) {
    return { ...stored, defaultModelId: resolveFirstModel(stored.providers) }
  }
  const parsed = parseModelRef(ref)
  if (!parsed) throw new Error('默认模型格式无效，应为「供应商标识:模型 ID」')
  const provider = stored.providers.find(p => p.id === parsed.providerId && p.enabled)
  if (!provider) throw new Error('供应商不存在或已停用')
  if (!provider.models.some(m => m.id === parsed.modelId)) throw new Error('模型不存在于该供应商')
  return { ...stored, defaultModelId: ref }
}

export function applyGenerationDefaults(stored: StoredSettings, patch: { temperature?: number; maxTokens?: number }): StoredSettings {
  return {
    ...stored,
    temperature: patch.temperature ?? stored.temperature,
    maxTokens: patch.maxTokens ?? stored.maxTokens
  }
}

/** 从远端 /models 发现模型清单（自动按线协议选择端点与鉴权头）。 */
export async function discoverModelsForProvider(provider: ProviderConfig, timeoutMs = 12_000): Promise<ProviderModel[]> {
  const plan = modelListEndpointPlan(provider.baseURL, provider.api)
  let lastError: unknown = null
  for (const url of plan.urls) {
    const headers: Record<string, string> = { accept: 'application/json', ...(provider.headers ?? {}) }
    if (provider.api === 'anthropic-messages') {
      if (provider.apiKey) headers['x-api-key'] = provider.apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else if (provider.api !== 'google-generative-ai' && provider.apiKey) {
      headers.authorization = `Bearer ${provider.apiKey}`
    }
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`)
        // 401/403/429/5xx 属鉴权或上游故障，不做路径试探
        if (res.status !== 404) throw lastError
        continue
      }
      const body = await res.json() as unknown
      const models = parseDiscoveredModels(body, plan.listKey)
      if (models.length) return models
      lastError = new Error('模型清单为空或格式无法识别')
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('HTTP 404')) continue
      lastError = err
      break
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError ?? '未知错误')
  throw new Error(`获取模型失败（${stripTrailingSlashes(provider.baseURL)}）：${reason}`)
}
