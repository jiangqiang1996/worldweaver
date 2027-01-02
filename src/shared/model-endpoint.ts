// 模型清单端点候选计算：归一 baseURL 后按线协议族补出族根候选。
// pi-ai 的 baseURL 是 API 根，SDK 请求时自行追加 wire 路径；用户贴完整路径时归一避免双拼 404。
// 无 Electron / Node 依赖，可直接单测。

const WIRE_SUFFIXES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'openai-completions': Object.freeze(['/chat/completions']),
  'openai-responses': Object.freeze(['/responses']),
  'anthropic-messages': Object.freeze(['/messages']),
})

const PROTOCOL_FAMILY_SEGMENTS: ReadonlySet<string> = new Set(['openai', 'anthropic', 'google'])
const VERSION_SEGMENT = /^v\d+[a-z]*$/

function normalizePiBaseUrl(baseUrl: unknown, api?: unknown): string {
  if (typeof baseUrl !== 'string') return ''
  let base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) return ''
  const keys = typeof api === 'string' && Object.hasOwn(WIRE_SUFFIXES, api) ? [api] : ['openai-completions']
  for (const key of keys) {
    for (const suffix of WIRE_SUFFIXES[key]) {
      if (base.length > suffix.length && base.endsWith(suffix)) {
        base = base.slice(0, -suffix.length).replace(/\/+$/, '')
      }
    }
  }
  return base
}

/** 把「族根 API 根」从「族目录 API 根」里取出来；无族目录形态返回空串 */
function stripProtocolFamilySegment(baseUrl: string): string {
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : ''
  if (!trimmed) return ''
  let url: URL
  try { url = new URL(trimmed) } catch { return '' }
  const segments = url.pathname.split('/').filter(segment => segment !== '')
  if (segments.length < 2) return ''
  const version = segments[segments.length - 1] as string
  const family = segments[segments.length - 2] as string
  if (!VERSION_SEGMENT.test(version)) return ''
  if (!PROTOCOL_FAMILY_SEGMENTS.has(family.toLowerCase())) return ''
  const kept = [...segments.slice(0, -2), version]
  return `${url.protocol}//${url.host}/${kept.join('/')}`
}

function dedupeUrls(urls: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const url of urls) {
    if (!url || seen.has(url)) continue
    seen.add(url)
    out.push(url)
  }
  return out
}

/** 模型清单端点候选计算：主端点 + 协议族根候选 */
export function modelListEndpointPlanV2(baseUrl: string, api?: unknown): { urls: string[]; listKey: 'data' | 'models' } {
  const normalized = normalizePiBaseUrl(baseUrl, api)
  const base = (normalized || (typeof baseUrl === 'string' ? baseUrl : '')).trim().replace(/\/+$/, '')
  const familyRoot = stripProtocolFamilySegment(base)
  const familyCandidate = familyRoot ? `${familyRoot}/models` : ''
  if (api === 'anthropic-messages') {
    const root = base.endsWith('/v1') ? base.slice(0, -3).replace(/\/+$/, '') : base
    return { urls: dedupeUrls([`${root}/v1/models`, familyCandidate]), listKey: 'data' }
  }
  if (api === 'google-generative-ai') {
    const root = base.endsWith('/v1beta') ? base.slice(0, -'/v1beta'.length).replace(/\/+$/, '') : base
    return { urls: dedupeUrls([`${root}/v1beta/models`, familyCandidate]), listKey: 'models' }
  }
  return { urls: dedupeUrls([`${base}/models`, familyCandidate]), listKey: 'data' }
}

