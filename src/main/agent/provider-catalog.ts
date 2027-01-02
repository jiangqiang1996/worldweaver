// 官方 pi-ai 内置目录（供应商 × 模型）的主进程唯一读取面（对齐 ink-mind / main/agent/provider-catalog.ts）。
// 目录全量来自 @earendil-works/pi-ai，世界织者不硬编码供应商/模型清单；
// 仅以覆盖层补充「哪些 Key 可留空、哪些要自定义端点、哪些要环境变量、Key 获取入口」等 UI 元信息，
// 再并入本机免密网关预设（本机测试车道 / Ollama / LM Studio）。
import { builtinProviders, getBuiltinModels, type BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import type { Model, Api } from '@earendil-works/pi-ai'
import {
  PROVIDER_APIS,
  type CatalogProvider,
  type CatalogProviderOption,
  type CatalogEnvField,
  type CatalogModelInfo,
  type ProviderApi
} from '../../shared/provider'

const SUPPORTED_APIS: readonly string[] = PROVIDER_APIS

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** 目录覆盖层：Key 可留空（本机/云凭据链/ADC）、必须自定义端点、附加环境字段、获取入口 */
const KEY_OPTIONAL = new Set([
  'ollama', 'lmstudio', 'local-gateway', 'vertex', 'google-vertex', 'azure', 'bedrock', 'amazon-bedrock'
])
const REQUIRES_BASE_URL = new Set(['azure', 'azure-openai'])
const ENV_FIELDS: Record<string, CatalogEnvField[]> = {
  'cloudflare-workers-ai': [{ name: 'CLOUDFLARE_ACCOUNT_ID', label: 'Cloudflare Account ID' }],
  azure: [{ name: 'AZURE_API_VERSION', label: 'Azure API Version', placeholder: '2024-10-21' }]
}
const HELP_URLS: Record<string, string> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  google: 'https://aistudio.google.com/apikey',
  moonshot: 'https://platform.moonshot.cn/console/api-keys',
  zhipu: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
  qwen: 'https://bailian.console.aliyun.com/#/api-key',
  openrouter: 'https://openrouter.ai/keys',
  ollama: 'https://ollama.com/download',
  lmstudio: 'https://lmstudio.ai/'
}

function toReasoningEfforts(model: Model<Api>): Record<string, string | null> | undefined {
  if (model.reasoning !== true) return undefined
  const map = model.thinkingLevelMap as Partial<Record<(typeof THINKING_LEVELS)[number], string | null>> | undefined
  const efforts: Record<string, string | null> = {}
  for (const level of THINKING_LEVELS) {
    const mapped = map?.[level]
    if (mapped === null) continue
    if ((level === 'xhigh' || level === 'max') && mapped === undefined) continue
    efforts[level] = level === 'off'
      ? (typeof mapped === 'string' ? mapped : null)
      : (typeof mapped === 'string' ? mapped : level)
  }
  return efforts
}

function apiOf(raw: unknown): ProviderApi {
  return typeof raw === 'string' && (SUPPORTED_APIS as readonly string[]).includes(raw)
    ? raw as ProviderApi
    : 'openai-completions'
}

function toModelInfo(model: Model<Api>): CatalogModelInfo {
  const api = apiOf(model.api)
  return {
    id: model.id,
    name: typeof model.name === 'string' && model.name ? model.name : model.id,
    api,
    reasoning: model.reasoning === true,
    contextWindow: Number.isInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : 0,
    maxTokens: Number.isInteger(model.maxTokens) && model.maxTokens > 0 ? model.maxTokens : 0,
    ...(toReasoningEfforts(model) ? { reasoningEfforts: toReasoningEfforts(model) } : {})
  }
}

/** 仅保留本应用线协议可消费的模型（避免把 bedrock-converse-stream 等未适配协议暴露成可选项） */
function selectableModels(providerId: BuiltinProvider): CatalogModelInfo[] {
  return getBuiltinModels(providerId)
    .filter((m) => (SUPPORTED_APIS as readonly string[]).includes(String(m.api)))
    .map(toModelInfo)
}

interface CatalogStatic {
  id: string
  name: string
  baseURL?: string
  api: ProviderApi
  models: readonly CatalogModelInfo[]
  keySupported: boolean
  oauthSupported: boolean
}

let catalogCache: readonly CatalogProvider[] | null = null

function buildCatalog(): CatalogProvider[] {
  const map = new Map<string, CatalogProvider>()
  for (const provider of builtinProviders()) {
    const models = selectableModels(provider.id as BuiltinProvider)
    // 目录条目无本应用可消费的模型或仅 OAuth（尚无登录通道）时不进入设置选择器
    if (!models.length || provider.auth.apiKey === undefined) continue
    const keyOptional = KEY_OPTIONAL.has(provider.id)
    map.set(provider.id, {
      id: provider.id,
      name: typeof provider.name === 'string' && provider.name ? provider.name : provider.id,
      api: apiOf(models[0].api),
      baseURL: (typeof provider.baseUrl === 'string' && provider.baseUrl ? provider.baseUrl : '') || 'https://api.openai.com/v1',
      models: models.map(m => m.id),
      modelInfos: models,
      keySupported: provider.auth.apiKey !== undefined,
      oauthSupported: provider.auth.oauth !== undefined,
      keyOptional,
      requiresBaseUrl: REQUIRES_BASE_URL.has(provider.id),
      envFields: ENV_FIELDS[provider.id] ?? [],
      helpUrl: HELP_URLS[provider.id]
    })
  }
  // 本机免密网关（真实模型测试车道与本地 Ollama/LM Studio）
  const localGateways: CatalogProvider[] = [
    {
      id: 'local-gateway', name: '本地免密网关', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:3425/v1', models: ['commandcode/stealth/crux-alpha:free'],
      keyOptional: true, keySupported: true, envFields: [],
      note: '仅 127.0.0.1 / localhost 端点允许无密钥直连。'
    },
    {
      id: 'ollama', name: 'Ollama（本机）', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b', 'llama3.2'],
      keyOptional: true, keySupported: true, envFields: [], helpUrl: HELP_URLS.ollama,
      note: '本机服务免密直连，可点击「获取模型」自动拉取已安装模型。'
    },
    {
      id: 'lmstudio', name: 'LM Studio（本机）', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:1234/v1', models: ['local-model'],
      keyOptional: true, keySupported: true, envFields: [],
      note: '本机服务免密直连。'
    }
  ]
  for (const entry of localGateways) {
    if (!map.has(entry.id)) map.set(entry.id, entry)
  }
  return [...map.values()]
}

export function listCatalogProviders(): readonly CatalogProvider[] {
  catalogCache ??= buildCatalog()
  return catalogCache
}

export function getCatalogProvider(id: string): CatalogProvider | undefined {
  return listCatalogProviders().find(p => p.id === id)
}

/** 可选性：支持 apiKey 认证（OAuth-only 暂不开放）且自带至少一个可用模型 */
export function catalogProviderSelectable(p: CatalogProvider): boolean {
  return p.keySupported !== false && p.models.length > 0
}

export function toCatalogOptions(configuredIds: ReadonlySet<string>): CatalogProviderOption[] {
  return listCatalogProviders()
    .filter(catalogProviderSelectable)
    .map(p => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseURL,
      api: p.api,
      modelCount: p.models.length,
      keyOptional: p.keyOptional === true,
      keySupported: p.keySupported !== false,
      oauthSupported: p.oauthSupported === true,
      requiresBaseUrl: p.requiresBaseUrl === true,
      envFields: p.envFields ?? [],
      helpUrl: p.helpUrl,
      configured: configuredIds.has(p.id)
    }))
}

export function catalogModelExists(providerId: string, modelId: string): boolean {
  return getCatalogProvider(providerId)?.models.includes(modelId) ?? false
}
