// DeepSeek Harness（dsh）运行时装配边界（对齐 ink-mind 的 cordis + dsh-llm + pi-ai 分层）。
// 凭据不进配置文件：宿主通过 CredentialProvider 提供解密后的 Key，配置只写引用名。
// 模型仅产出意图/叙事文本；所有状态变更由 shared 引擎校验结算。
import { Context } from '@deepseek-ai/cordis'
import * as dshLlm from '@deepseek-ai/dsh-llm'
import * as dshPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import * as dshCredentials from '@deepseek-ai/dsh-credentials'

const ROUTE_ID = 'worldweaver'
const CREDENTIAL_REF = 'WORLDWEAVER_API_KEY'

type CredentialProviderBase = InstanceType<typeof dshCredentials.CredentialProvider>

class WorldWeaverCredentialProvider extends (dshCredentials.CredentialProvider as unknown as new (ctx: Context) => CredentialProviderBase) {
  constructor(ctx: Context, private readonly apiKey: string) {
    super(ctx)
  }
  override async resolve(ref: dshCredentials.CredentialRef): Promise<{ value: string; source: string } | undefined> {
    return String(ref) === CREDENTIAL_REF && this.apiKey ? { value: this.apiKey, source: 'safeStorage' } : undefined
  }
  override async describe(ref: dshCredentials.CredentialRef): Promise<{ configured: boolean; writable: false }> {
    return { configured: String(ref) === CREDENTIAL_REF && !!this.apiKey, writable: false }
  }
  override async set(): Promise<void> { throw new Error('API Key 只能通过应用设置安全保存') }
  override async unset(): Promise<void> { throw new Error('API Key 只能通过应用设置清除') }
  override async readRecord(): Promise<undefined> { return undefined }
  override async describeRecord(): Promise<{ configured: false; writable: false }> {
    return { configured: false, writable: false }
  }
  override async listRecords(): Promise<readonly []> { return [] }
  override async modifyRecord(_key: never, mutate: (current: undefined) => Promise<undefined>): Promise<undefined> {
    return mutate(undefined)
  }
  override async deleteRecord(): Promise<void> { /* 无存储记录 */ }
}

export interface DshCompleteOptions {
  system?: string
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

export interface DshCompletion {
  text: string
  tokens: number
  model: string
}

export interface DshClient {
  complete(prompt: string, opts?: DshCompleteOptions): Promise<DshCompletion>
  listModels(): Promise<string[]>
  dispose(): Promise<void>
}

/** 规范化 OpenAI 兼容端点：补齐 /v1，去掉尾部斜杠。 */
export function normalizeBaseUrl(input: string): string {
  const url = (input || 'https://api.deepseek.com').trim().replace(/\/+$/, '')
  if (/\/v\d+$/.test(url)) return url
  return `${url}/v1`
}

function plugin<T>(p: T): T extends { default?: infer D } ? D : T {
  return ((p as { default?: unknown })?.default ?? p) as never
}

export async function createDshClient(opts: {
  apiKey: string
  baseURL: string
  model: string
}): Promise<DshClient> {
  if (!opts.model) throw new Error('缺少模型名称')
  const ctx = new Context()
  // 免密端点（如本机模型网关）不注册凭据引用，避免 dsh 因缺失密钥而拒发匿名请求。
  if (opts.apiKey) new WorldWeaverCredentialProvider(ctx, opts.apiKey)
  await ctx.plugin(plugin(dshLlm) as never, undefined as never)
  await ctx.plugin(plugin(dshPiAi) as never, {
    providers: {
      [ROUTE_ID]: {
        api: 'openai-completions',
        baseURL: normalizeBaseUrl(opts.baseURL),
        ...(opts.apiKey ? { apiKeyEnv: CREDENTIAL_REF } : {}),
        retryPolicy: { mode: 'normal', maxRetries: 1 },
        models: [{
          id: opts.model,
          name: opts.model,
          contextWindow: 128000,
          maxTokens: 8192
        }]
      }
    }
  } as never)

  return {
    async complete(prompt: string, cOpts: DshCompleteOptions = {}): Promise<DshCompletion> {
      let text = ''
      let tokens = 0
      let finishReason = 'unknown'
      const stream = ctx.llm.stream({
        provider: ROUTE_ID,
        model: opts.model,
        system: cOpts.system,
        temperature: cOpts.temperature,
        maxTokens: cOpts.maxTokens,
        signal: cOpts.signal,
        messages: [
          dshLlm.createUserMessage({
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'user' }
          })
        ]
      })
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'usage') {
          tokens = chunk.usage.totalTokens ?? (chunk.usage.inputTokens + chunk.usage.outputTokens)
        } else if (chunk.type === 'finish') finishReason = String(chunk.reason)
      }
      if (finishReason === 'error' || finishReason === 'aborted') {
        throw new Error(`模型调用未完成（${finishReason}）`)
      }
      return { text, tokens, model: opts.model }
    },
    async listModels(): Promise<string[]> {
      try {
        const models = await ctx.llm.listModels(ROUTE_ID)
        return models.map((m) => m.id)
      } catch (err) {
        console.warn('[dsh-harness] 模型列表不可用，沿用当前模型名:', err instanceof Error ? err.message : String(err))
        return [opts.model]
      }
    },
    async dispose(): Promise<void> {
      await ctx.fiber.dispose()
    }
  }
}
