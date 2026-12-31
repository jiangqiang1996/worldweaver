import { describe, it, expect, vi } from 'vitest'
import {
  decodeHtmlEntities, formatSearchContext, parseBingHtml, parseDuckDuckGoHtml,
  parseSearxngJson, stripHtml, webFetch, webSearch
} from '../../src/main/agent/web-search'

function fakeFetch(html: string, ok = true, status = 200): typeof fetch {
  return vi.fn(async () => new Response(html, { status: ok ? status : (status === 200 ? 503 : status) })) as unknown as typeof fetch
}

describe('免密联网搜索：解析与降级', () => {
  it('HTML 实体解码与标签剥离处理常见搜索摘要', () => {
    expect(decodeHtmlEntities('&#x4e2d;&#25991;&amp;&quot;')).toBe('中文&"')
    expect(stripHtml('<script>x()</script><p>天地&#x4e4b;<b>初</b></p>')).toBe('天地之 初')
  })

  it('Bing HTML 解析标题、跳转链接与摘要并去重', () => {
    const html = `
      <li><h2><a href="/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS93b3JsZA" target="_blank">修仙 <em>世界观</em></a></h2>
      <p>灵脉与宗门设定 &amp; 编年史</p></li>
      <li><h2><a href="https://example.com/world">重复链接</a></h2><p>忽略</p></li>
      <li><h2><a href="https://foo.org/a">宗门考据</a></h2><p>青云宗原型</p></li>`
    const sources = parseBingHtml(html)
    expect(sources).toHaveLength(2)
    expect(sources[0]).toEqual({
      url: 'https://example.com/world', title: '修仙 世界观', snippet: '灵脉与宗门设定 & 编年史'
    })
    expect(sources[1].title).toBe('宗门考据')
  })

  it('DuckDuckGo 与 SearXNG 解析', () => {
    const ddg = parseDuckDuckGoHtml(`
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbaike.example%2Fitem">词条</a>
      <a class="result__snippet" href="#">释义片段</a>`)
    expect(ddg).toEqual([{ url: 'https://baike.example/item', title: '词条', snippet: '释义片段' }])
    const sx = parseSearxngJson({ results: [
      { url: 'https://a.org/1', title: '条目一', content: '内容一' },
      { url: 'https://a.org/2', title: '条目二' }
    ] })
    expect(sx).toHaveLength(2)
    expect(sx[0].snippet).toBe('内容一')
    expect(sx[1].snippet).toBeUndefined()
  })

  it('主引擎无结果时自动降级到下一引擎并格式化引用', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('bing.com')) return new Response('<html>无结果</html>', { status: 200 })
      if (url.includes('duckduckgo.com')) return new Response(
        '<a class="result__a" href="https://wiki.example/x">某朝官制</a><div class="result__snippet">六部与三省</div>',
        { status: 200 }
      )
      return new Response('', { status: 404 })
    }) as unknown as typeof fetch
    const result = await webSearch('古代官制', { fetchImpl })
    expect(result.engine).toBe('ddg')
    expect(result.sources[0].title).toBe('某朝官制')
    expect(formatSearchContext(result)).toContain('六部与三省')
  })

  it('全部引擎失败时如实返回错误且无伪造来源', async () => {
    const result = await webSearch('任意查询', { fetchImpl: fakeFetch('bad', false, 503) })
    expect(result.sources).toEqual([])
    expect(result.engine).toBe('none')
    expect(result.error).toContain('联网搜索暂不可用')
  })

  it('webFetch 提取正文并拒绝本机与内网地址', async () => {
    const fetched = await webFetch('https://example.com/article', {
      fetchImpl: fakeFetch('<html><head><title>史料</title></head><body><p>贞观年间设安西都护府。</p></body></html>')
    })
    expect(fetched.title).toBe('史料')
    expect(fetched.text).toContain('贞观年间设安西都护府')
    await expect(webFetch('http://127.0.0.1:3425/v1/models')).rejects.toThrow('不允许读取本机或内网地址')
    await expect(webFetch('http://192.168.1.5/admin')).rejects.toThrow('不允许读取本机或内网地址')
  })
})
