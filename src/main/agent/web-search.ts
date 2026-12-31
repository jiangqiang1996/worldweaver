// 零凭据联网搜索 / 网页读取：参考 ink-mind 的 dsh-web seam 实现。
// 引擎链路：Bing HTML（zh-CN 默认）→ DuckDuckGo HTML → 自建 SearXNG JSON（若配置）。
// 所有助手（全局助手 / 项目级神谕助手）共用本模块，不注册任何需要密钥的外部搜索服务。
const MAX_RESULTS = 8
const TIMEOUT_MS = 15_000
const MAX_FETCH_CHARS = 12_000
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export interface WebSearchSource {
  url: string
  title: string
  snippet?: string
}

export interface WebSearchResult {
  query: string
  engine: 'bing' | 'ddg' | 'searxng' | 'none'
  sources: WebSearchSource[]
  /** 全部引擎失败时的说明，供助手如实告知用户，不伪造来源。 */
  error?: string
}

export interface WebFetchResult {
  url: string
  title?: string
  text: string
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&ensp;/g, ' ')
    .replace(/&emsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || !Number.isInteger(code) || code < 0 || code > 0x10ffff) return ''
  return String.fromCodePoint(code)
}

export function stripHtml(input: string): string {
  return decodeHtmlEntities(input.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeHref(raw: string, base = 'https://www.bing.com'): string | undefined {
  const href = decodeHtmlEntities(raw.trim())
  if (!href) return undefined
  try {
    const url = new URL(href, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (/(\.|^)bing\.com$/i.test(url.hostname) && url.pathname.startsWith('/ck/a')) {
      const u = url.searchParams.get('u')
      if (u && u.startsWith('a1')) {
        const decoded = Buffer.from(u.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
        if (/^https?:\/\//i.test(decoded)) return decoded
      }
    }
    return url.toString()
  } catch {
    return undefined
  }
}

/** 解析 Bing 搜索结果页（纯函数，可离线单测）。 */
export function parseBingHtml(html: string): WebSearchSource[] {
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  const heading = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/gi
  const matches = [...html.matchAll(heading)]
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index]!
    const url = normalizeHref(match[1] ?? '')
    const title = stripHtml(match[2] ?? '')
    if (!url || !title || seen.has(url)) continue
    seen.add(url)
    const nextStart = matches[index + 1]?.index ?? html.length
    const tail = html.slice((match.index ?? 0) + match[0].length, Math.min(nextStart, (match.index ?? 0) + match[0].length + 2400))
    const snippetMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(tail)
    const snippet = snippetMatch ? stripHtml(snippetMatch[1] ?? '') : undefined
    sources.push({ url, title, ...(snippet ? { snippet } : {}) })
    if (sources.length >= MAX_RESULTS) break
  }
  return sources
}

/** 解析 DuckDuckGo HTML/Lite 结果页（纯函数）。 */
export function parseDuckDuckGoHtml(html: string): WebSearchSource[] {
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  const link = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  const matches = [...html.matchAll(link)]
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index]!
    let raw = decodeHtmlEntities(match[1] ?? '').trim()
    if (raw.startsWith('//')) raw = `https:${raw}`
    try {
      const parsed = new URL(raw, 'https://duckduckgo.com')
      const uddg = parsed.searchParams.get('uddg')
      if (uddg) raw = uddg
    } catch {
      // 交给 normalizeHref 判定
    }
    const url = normalizeHref(raw, 'https://duckduckgo.com')
    const title = stripHtml(match[2] ?? '')
    if (!url || !title || /duckduckgo\.com$/i.test(new URL(url).hostname)) continue
    if (seen.has(url)) continue
    seen.add(url)
    const nextStart = matches[index + 1]?.index ?? html.length
    const tail = html.slice((match.index ?? 0) + match[0].length, Math.min(nextStart, (match.index ?? 0) + match[0].length + 2000))
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(tail)
    const snippet = snippetMatch ? stripHtml(snippetMatch[1] ?? '') : undefined
    sources.push({ url, title, ...(snippet ? { snippet } : {}) })
    if (sources.length >= MAX_RESULTS) break
  }
  return sources
}

/** 解析 SearXNG JSON 响应（纯函数）。 */
export function parseSearxngJson(payload: unknown): WebSearchSource[] {
  const results = payload && typeof payload === 'object' ? (payload as { results?: unknown }).results : undefined
  if (!Array.isArray(results)) return []
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  for (const item of results) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { url?: unknown; title?: unknown; content?: unknown }
    if (typeof rec.url !== 'string' || typeof rec.title !== 'string') continue
    const url = normalizeHref(rec.url)
    const title = rec.title.trim()
    if (!url || !title || seen.has(url)) continue
    seen.add(url)
    const snippet = typeof rec.content === 'string' ? rec.content.trim() : undefined
    sources.push({ url, title, ...(snippet ? { snippet } : {}) })
    if (sources.length >= MAX_RESULTS) break
  }
  return sources
}

async function fetchText(url: string, headers: Record<string, string>, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<string> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const res = await fetchImpl(url, { headers, signal: combined })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.text()
}

/** 联网搜索：多引擎降级，零凭据；全部失败时返回带 error 的空结果而不抛异常。 */
export async function webSearch(
  query: string,
  opts: { maxResults?: number; searxngInstances?: string[]; signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<WebSearchResult> {
  const q = query.trim()
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? MAX_RESULTS, MAX_RESULTS))
  if (!q) return { query: q, engine: 'none', sources: [] }
  const fetchImpl = opts.fetchImpl ?? fetch
  const engines: Array<{ engine: WebSearchResult['engine']; run: () => Promise<WebSearchSource[]> }> = []
  for (const instance of opts.searxngInstances ?? []) {
    const base = instance.replace(/\/+$/, '')
    engines.push({
      engine: 'searxng',
      run: async () => {
        const text = await fetchText(
          `${base}/search?q=${encodeURIComponent(q)}&format=json`,
          { 'user-agent': USER_AGENT, accept: 'application/json' },
          opts.signal, fetchImpl
        )
        return parseSearxngJson(JSON.parse(text) as unknown)
      }
    })
  }
  engines.push({
    engine: 'bing',
    run: async () => parseBingHtml(await fetchText(
      `https://www.bing.com/search?q=${encodeURIComponent(q)}&mkt=zh-CN&setlang=zh`,
      { 'user-agent': USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', accept: 'text/html,application/xhtml+xml' },
      opts.signal, fetchImpl
    ))
  })
  engines.push({
    engine: 'ddg',
    run: async () => parseDuckDuckGoHtml(await fetchText(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      { 'user-agent': USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9', accept: 'text/html' },
      opts.signal, fetchImpl
    ))
  })
  const failures: string[] = []
  for (const item of engines) {
    if (opts.signal?.aborted) return { query: q, engine: 'none', sources: [], error: '搜索已取消' }
    try {
      const sources = await item.run()
      if (sources.length) return { query: q, engine: item.engine, sources: sources.slice(0, maxResults) }
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err))
    }
  }
  return {
    query: q,
    engine: 'none',
    sources: [],
    error: failures.length ? `联网搜索暂不可用：${failures.join('；')}` : '未检索到相关结果'
  }
}

/** 读取公开网页正文（拒绝本机/内网地址，防止助手借联网能力探测本地服务）。 */
export async function webFetch(
  url: string,
  opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<WebFetchResult> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('无效的网页地址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http/https 网页')
  const host = parsed.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host.endsWith('.local')
    || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)
    || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    throw new Error('出于安全考虑，不允许读取本机或内网地址')
  }
  const html = await fetchText(parsed.toString(), {
    'user-agent': USER_AGENT,
    accept: 'text/html,application/xhtml+xml,text/plain'
  }, opts.signal, opts.fetchImpl ?? fetch)
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const text = stripHtml(html).slice(0, MAX_FETCH_CHARS)
  return { url: parsed.toString(), ...(title ? { title: stripHtml(title) } : {}), text }
}

/** 把搜索来源格式化为可直接注入模型上下文的引用块。 */
export function formatSearchContext(result: WebSearchResult): string {
  if (!result.sources.length) return result.error ? `联网搜索失败：${result.error}` : '联网搜索无结果。'
  return result.sources.map((s, i) =>
    `[${i + 1}] ${s.title}\nURL: ${s.url}${s.snippet ? `\n摘要: ${s.snippet}` : ''}`
  ).join('\n\n')
}
