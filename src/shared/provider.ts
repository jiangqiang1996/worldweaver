// 多供应商 / 自定义模型共享契约（主进程、预加载、渲染层单一真源）。
// 纯逻辑 + 官方常用供应商目录，无 Electron / Node 依赖，可直接单测。
import { z } from 'zod'

// ---------- 线协议与模型 ----------
export const PROVIDER_APIS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
] as const
export type ProviderApi = (typeof PROVIDER_APIS)[number]

export const PROVIDER_API_LABELS: Record<ProviderApi, string> = {
  'openai-completions': 'OpenAI Chat Completions（通用兼容）',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Generative AI'
}

export interface ProviderModel {
  /** 模型 ID（请求 wire 值） */
  id: string
  /** 展示名，缺省等同 id */
  name?: string
  /** 渲染端展示名（优先于 name） */
  label?: string
  /** 模型级线协议覆盖（同供应商多协议） */
  api?: ProviderApi
  /** 手写思考档位表（档位 → wire 拼写，仅 off 允许 null） */
  reasoningEfforts?: Record<string, string | null>
  /** 模型级 pi-ai compat（thinkingFormat 等 wire 开关） */
  compat?: Record<string, unknown>
  contextWindow?: number
  maxTokens?: number
}

export interface ProviderConfig {
  id: string
  name: string
  api: ProviderApi
  baseURL: string
  /** 仅主进程内存态，永不落盘明文、不发给渲染层 */
  apiKey: string
  enabled: boolean
  models: ProviderModel[]
  /** 自定义请求头（如 Azure api-version、OpenCode 会话头） */
  headers?: Record<string, string>
  /** 模型容量覆盖（按模型 ID 覆盖 contextWindow / maxTokens） */
  modelOverrides?: Record<string, { contextWindow?: number; maxTokens?: number }>
  /** 供应商级 pi-ai compat */
  compat?: Record<string, unknown>
  /** 目录条目的附加环境值（如 CLOUDFLARE_ACCOUNT_ID），按环境名解析，非密钥 */
  env?: Record<string, string>
  /** 是否来自官方目录（仅用于 UI 徽标，不影响路由） */
  catalog?: boolean
  keyOptional?: boolean
  keySupported?: boolean
  oauthSupported?: boolean
  requiresBaseUrl?: boolean
}

export type PublicProviderConfig = Omit<ProviderConfig, 'apiKey'> & { hasApiKey: boolean }

export interface CatalogModelInfo {
  id: string
  name: string
  api: ProviderApi
  reasoning: boolean
  contextWindow: number
  maxTokens: number
  reasoningEfforts?: Record<string, string | null>
}

export interface CatalogProvider {
  id: string
  name: string
  api: ProviderApi
  baseURL: string
  /** 免密/环境变量凭据可用（如 Ollama、LM Studio） */
  keyOptional?: boolean
  /** 常用模型预设（用户仍可自由增删或远程发现） */
  models: string[]
  /** pi-ai 目录模型全量元数据（只读目录，含能力徽标） */
  modelInfos?: readonly CatalogModelInfo[]
  keySupported?: boolean
  oauthSupported?: boolean
  requiresBaseUrl?: boolean
  envFields?: readonly CatalogEnvField[]
  helpUrl?: string
  note?: string
}

export interface CatalogEnvField {
  name: string
  label: string
  placeholder?: string
}

/** 官方目录条目的设置页展示形态（对齐 ink-mind CatalogProviderOption） */
export interface CatalogProviderOption {
  id: string
  name: string
  baseUrl?: string
  api?: string
  modelCount: number
  keyOptional: boolean
  keySupported: boolean
  oauthSupported: boolean
  requiresBaseUrl: boolean
  envFields: readonly CatalogEnvField[]
  helpUrl?: string
  configured: boolean
}

/** 按代理（助手 / 角色）绑定模型与偏好（对齐 ink-mind model-bindings.json） */
export interface ModelBindingEntry {
  agentId: string
  modelId: string | null
  thinkingLevel?: string
  temperature?: number
}

export interface ModelBindingsState {
  defaultModelId: string | null
  defaultThinkingLevel?: string
  bindings: ModelBindingEntry[]
}

export interface ModelBindingsPatch {
  defaultModelId?: string | null
  defaultThinkingLevel?: string
  bindings?: Array<{ agentId: string; modelId: string | null; thinkingLevel?: string; temperature?: number | null }>
}

/** 设置页供应商表单载荷（对齐 ink-mind ProviderFormData） */
export interface ProviderFormData {
  id?: string
  name: string
  apiKey?: string
  baseURL?: string
  api?: ProviderApi
  enabled?: boolean
  catalog?: boolean
  env?: Record<string, string>
  headers?: Record<string, string>
  modelOverrides?: Record<string, { contextWindow?: number; maxTokens?: number }>
  compat?: Record<string, unknown>
}

/** 官方常用供应商目录：仅提供快捷预设，任意自定义 OpenAI 兼容端点均可手工添加。 */
export const PROVIDER_CATALOG: readonly CatalogProvider[] = [
  {
    id: 'deepseek', name: 'DeepSeek', api: 'openai-completions', baseURL: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'], helpUrl: 'https://platform.deepseek.com/api_keys'
  },
  {
    id: 'openai', name: 'OpenAI', api: 'openai-completions', baseURL: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o4-mini'], helpUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'anthropic', name: 'Anthropic Claude', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-5'], helpUrl: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'google', name: 'Google Gemini', api: 'google-generative-ai', baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'], helpUrl: 'https://aistudio.google.com/apikey'
  },
  {
    id: 'moonshot', name: '月之暗面 Kimi', api: 'openai-completions', baseURL: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'], helpUrl: 'https://platform.moonshot.cn/console/api-keys'
  },
  {
    id: 'zhipu', name: '智谱 GLM', api: 'openai-completions', baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.5', 'glm-4.5-flash', 'glm-4-plus'], helpUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys'
  },
  {
    id: 'qwen', name: '通义千问 DashScope', api: 'openai-completions', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-235b-a22b'], helpUrl: 'https://bailian.console.aliyun.com/#/api-key'
  },
  {
    id: 'siliconflow', name: '硅基流动 SiliconFlow', api: 'openai-completions', baseURL: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-32B', 'THUDM/GLM-4-32B-0414'], helpUrl: 'https://cloud.siliconflow.cn/account/ak'
  },
  {
    id: 'openrouter', name: 'OpenRouter', api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5', 'deepseek/deepseek-chat'], helpUrl: 'https://openrouter.ai/keys'
  },
  {
    id: 'groq', name: 'Groq', api: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'mixtral-8x7b-32768'], helpUrl: 'https://console.groq.com/keys'
  },
  {
    id: 'mistral', name: 'Mistral AI', api: 'openai-completions', baseURL: 'https://api.mistral.ai/v1',
    models: ['mistral-large-latest', 'mistral-small-latest'], helpUrl: 'https://console.mistral.ai/api-keys'
  },
  {
    id: 'xai', name: 'xAI Grok', api: 'openai-completions', baseURL: 'https://api.x.ai/v1',
    models: ['grok-3-mini', 'grok-3'], helpUrl: 'https://console.x.ai/'
  },
  {
    id: 'ollama', name: 'Ollama（本机）', api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1',
    keyOptional: true, models: ['qwen3:8b', 'llama3.2'], note: '本机服务免密直连，可点击「获取模型」自动拉取已安装模型。'
  },
  {
    id: 'lmstudio', name: 'LM Studio（本机）', api: 'openai-completions', baseURL: 'http://127.0.0.1:1234/v1',
    keyOptional: true, models: ['local-model'], note: '本机服务免密直连。'
  },
  {
    id: 'local-gateway', name: '本地免密网关', api: 'openai-completions', baseURL: 'http://127.0.0.1:3425/v1',
    keyOptional: true, models: ['commandcode/stealth/crux-alpha:free'], note: '仅 127.0.0.1 / localhost 端点允许无密钥直连。'
  }
]

export function findCatalogProvider(id: string): CatalogProvider | undefined {
  return PROVIDER_CATALOG.find(p => p.id === id)
}

// ---------- 模型引用（providerId:modelId） ----------
export function modelRef(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`
}
export function parseModelRef(ref: string | null | undefined): { providerId: string; modelId: string } | null {
  if (typeof ref !== 'string' || !ref) return null
  const idx = ref.indexOf(':')
  if (idx <= 0 || idx === ref.length - 1) return null
  return { providerId: ref.slice(0, idx), modelId: ref.slice(idx + 1) }
}

// ---------- 端点归一（门户与 wire 路径不双拼） ----------
const WIRE_SUFFIXES: Readonly<Record<ProviderApi, readonly string[]>> = {
  'openai-completions': ['/chat/completions'],
  'openai-responses': ['/responses'],
  'anthropic-messages': ['/messages'],
  'google-generative-ai': ['']
}

export function stripTrailingSlashes(input: string): string {
  return (typeof input === 'string' ? input : '').trim().replace(/\/+$/, '')
}

/** 去除用户误贴的完整 wire 路径，得到 API 根；非字符串返回空串。 */
export function normalizeBaseUrl(input: unknown, api: ProviderApi = 'openai-completions'): string {
  if (typeof input !== 'string') return ''
  let base = stripTrailingSlashes(input)
  if (!base) return ''
  for (const suffix of WIRE_SUFFIXES[api] ?? WIRE_SUFFIXES['openai-completions']) {
    if (suffix && base.length > suffix.length && base.endsWith(suffix)) {
      base = stripTrailingSlashes(base.slice(0, -suffix.length))
    }
  }
  return base
}

/** 拼接对话请求完整 URL（base 已是完整 wire 路径时直接使用）。 */
export function chatCompletionsUrl(baseURL: string, api: ProviderApi, modelId?: string): string {
  const base = stripTrailingSlashes(baseURL)
  if (api === 'anthropic-messages') return base.endsWith('/messages') ? base : `${base}/messages`
  if (api === 'openai-responses') return base.endsWith('/responses') ? base : `${base}/responses`
  if (api === 'google-generative-ai') {
    const root = base.endsWith('/v1beta') ? base.slice(0, -'/v1beta'.length) : base
    return `${stripTrailingSlashes(root)}/v1beta/models/${encodeURIComponent(modelId || '')}:generateContent`
  }
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

/** 模型清单端点候选计算（按序探测，首个可读清单者胜出）。 */
export function modelListEndpointPlan(baseURL: string, api: ProviderApi): { urls: string[]; listKey: 'data' | 'models' } {
  const base = normalizeBaseUrl(baseURL, api) || stripTrailingSlashes(baseURL)
  const dedupe = (urls: string[]) => [...new Set(urls.filter(Boolean))]
  if (api === 'anthropic-messages') {
    const root = stripTrailingSlashes(base).replace(/\/v1$/, '')
    return { urls: dedupe([`${root}/v1/models`]), listKey: 'data' }
  }
  if (api === 'google-generative-ai') {
    const root = stripTrailingSlashes(base).replace(/\/v1beta$/, '')
    return { urls: dedupe([`${root}/v1beta/models`]), listKey: 'models' }
  }
  return { urls: dedupe([`${base}/models`]), listKey: 'data' }
}

// ---------- 表单校验 ----------
const ReasoningEffortsSchema = z.record(
  z.string(),
  z.union([z.string().trim().min(1), z.null()])
).refine((v) => {
  const allowed = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  const entries = Object.entries(v)
  if (entries.some(([k, val]) => !allowed.has(k) || (val === null && k !== 'off'))) return false
  return entries.length === 0 || entries.some(([k]) => k !== 'off')
}, '思考档位表不合法（限 pi-ai 七档，非 off 档须填 wire 值且至少含一个非 off 档）')

export const ProviderModelInputSchema = z.object({
  id: z.string().trim().min(1, '模型 ID 不能为空').max(200),
  name: z.string().trim().max(200).optional(),
  label: z.string().trim().max(200).optional(),
  api: z.enum(PROVIDER_APIS).optional(),
  reasoningEfforts: ReasoningEffortsSchema.optional(),
  compat: z.record(z.string(), z.unknown()).optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional()
})

export const ProviderInputSchema = z.object({
  id: z.string().trim().min(1, '供应商标识不能为空').max(80)
    .regex(/^[A-Za-z0-9_.@-]+$/, '供应商标识仅允许字母、数字、点、下划线、@ 与连字符'),
  name: z.string().trim().min(1, '供应商名称不能为空').max(120),
  api: z.enum(PROVIDER_APIS).default('openai-completions'),
  baseURL: z.string().trim().min(1, '端点不能为空').max(1000)
    .refine((v) => { try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' } catch { return false } },
      '端点必须是合法的 http/https 地址'),
  apiKey: z.string().max(4000).optional(),
  enabled: z.boolean().default(true),
  models: z.array(ProviderModelInputSchema).max(500).default([]),
  headers: z.record(z.string().trim().min(1), z.string()).optional(),
  modelOverrides: z.record(z.string().trim().min(1), z.object({
    contextWindow: z.number().int().positive().optional(),
    maxTokens: z.number().int().positive().optional()
  })).optional(),
  compat: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string().trim().min(1), z.string()).optional(),
  catalog: z.boolean().optional(),
  keyOptional: z.boolean().optional(),
  keySupported: z.boolean().optional(),
  oauthSupported: z.boolean().optional(),
  requiresBaseUrl: z.boolean().optional()
})
export type ProviderInput = z.infer<typeof ProviderInputSchema>

/** 仅本机回环端点允许免密匿名访问。 */
export function isLoopbackEndpoint(baseURL: string): boolean {
  try {
    const host = new URL(normalizeBaseUrl(baseURL)).hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}
