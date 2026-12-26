/**
 * 真实模型测试接缝（参考 ink-mind tests/helpers/model-preflight.ts）：
 * 统一从环境变量读取车道配置，并由最小对话面冒烟判定通道是否可服务。
 * 凭据只来自 real-model-lane.mjs 注入的环境变量，绝不落入仓库或应用产物。
 */
export interface RealModelProfile {
  baseUrl: string
  apiKey: string
  modelId: string
}

export type LaneVerdict = 'ok' | 'limited' | 'unavailable'
export interface RealModelProbe { ready: boolean; reason: string }

/** 读取环境注入的真实模型档位；三项齐备（API Key 可空）才算配置完整。 */
export function readEnvRealModelProfile(): RealModelProfile | null {
  const baseUrl = (process.env.WORLDWEAVER_TEST_LLM_BASE_URL ?? '').trim()
  const modelId = (process.env.WORLDWEAVER_TEST_LLM_MODEL_ID ?? '').trim()
  if (!baseUrl || !modelId) return null
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: (process.env.WORLDWEAVER_TEST_LLM_API_KEY ?? '').trim(),
    modelId
  }
}

export function isRateLimitText(text: string): boolean {
  const lower = text.toLowerCase()
  return lower.includes('429')
    || lower.includes('rate limit')
    || lower.includes('rate_limit')
    || lower.includes('freeusagelimiterror')
    || lower.includes('usage limit')
    || lower.includes('too many requests')
    || lower.includes('速率限制')
    || lower.includes('限流')
    || lower.includes('额度已用尽')
}

export function isEnvironmentModelFailureText(text: string): boolean {
  const lower = text.toLowerCase()
  return isRateLimitText(text)
    || lower.includes('model is unavailable')
    || lower.includes('model not found')
    || lower.includes('not available in your region')
    || lower.includes('此服务在您所在地区不可用')
}

/** 冒烟请求体（极小输出，探测对话面可服务性）。 */
export function smokeInit(profile: RealModelProfile): RequestInit {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (profile.apiKey) headers.authorization = `Bearer ${profile.apiKey}`
  return {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: profile.modelId,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 16
    }),
    signal: AbortSignal.timeout(60_000)
  }
}

async function probeOnce(profile: RealModelProfile): Promise<LaneVerdict> {
  let res: Response
  try {
    res = await fetch(`${profile.baseUrl}/chat/completions`, smokeInit(profile))
  } catch {
    return 'unavailable'
  }
  if (res.ok) {
    await res.body?.cancel().catch(() => undefined)
    return 'ok'
  }
  const body = (await res.text().catch(() => '')).slice(0, 4096)
  if (res.status === 429 || isRateLimitText(body)) return 'limited'
  return 'unavailable'
}

const BACKOFF_MS = [2_000, 5_000, 10_000]
const CACHE_TTL_MS = 20_000
let cache: { at: number; probe: RealModelProbe } | null = null

/** 带限流退避 + 20s 进程级缓存的可服务判定。 */
export async function probeRealModel(profile: RealModelProfile): Promise<RealModelProbe> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS && cache.probe.ready) return cache.probe
  let verdict = await probeOnce(profile)
  for (const delay of BACKOFF_MS) {
    if (verdict !== 'limited') break
    await new Promise((done) => setTimeout(done, delay))
    verdict = await probeOnce(profile)
  }
  const probe: RealModelProbe = verdict === 'ok'
    ? { ready: true, reason: '' }
    : verdict === 'limited'
      ? { ready: false, reason: `${profile.modelId} 当前限流（速率上限）` }
      : { ready: false, reason: `${profile.baseUrl} 上的 ${profile.modelId} 不可服务` }
  cache = { at: Date.now(), probe }
  return probe
}
