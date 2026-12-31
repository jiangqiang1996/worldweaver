import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

const electronState = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => electronState.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^cipher:/, '')
  }
}))

const {
  refreshGateway, getGateway, getPublicModelSettings
} = await import('../../src/main/agent/model-gateway')
const {
  normalizeStoredSettings, applyProviderUpsert, writeStoredSettings, readStoredSettings, toPublicProvider
} = await import('../../src/main/agent/provider-store')

const ENV_KEYS = [
  'WORLDWEAVER_TEST_LLM_BASE_URL', 'WORLDWEAVER_TEST_LLM_MODEL_ID', 'WORLDWEAVER_TEST_LLM_API_KEY'
] as const
let root: string
let savedEnv: Record<string, string | undefined> = {}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-gateway-'))
  electronState.root = root
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  await getGateway().dispose()
  await rm(root, { recursive: true, force: true })
})

describe('模型网关：匿名直连、超时与结构化输出', () => {
  it('免密回环端点直连匿名请求，generateJSON 从代码围栏提取并校验 JSON', async () => {
    process.env.WORLDWEAVER_TEST_LLM_BASE_URL = 'http://127.0.0.1:3425/v1'
    process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = 'crux-alpha:free'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({
      choices: [{ message: { content: '```json\n{"name":"张三","age":30}\n```' } }],
      usage: { total_tokens: 9 }
    }))
    const gw = await refreshGateway()
    const res = await gw.generateJSON({
      prompt: '抽取角色',
      schema: z.object({ name: z.string(), age: z.number() })
    })
    expect(res).toEqual({ data: { name: '张三', age: 30 }, tokens: 9 })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:3425/v1/chat/completions')
    expect(init.headers).toEqual({ 'content-type': 'application/json' })
    expect(JSON.parse(String(init.body)).model).toBe('crux-alpha:free')
  })

  it('单次请求超时不重复耗尽预算，429 限流退避重试后降级返回 null', async () => {
    process.env.WORLDWEAVER_TEST_LLM_BASE_URL = 'http://127.0.0.1:3425/v1'
    process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = 'crux-alpha:free'
    const timeouts: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      timeouts.push(ms)
      return AbortSignal.abort(new DOMException('The operation was aborted', 'AbortError'))
    })
    const gw = await refreshGateway()
    expect(await gw.complete('测试', { timeoutMs: 150 })).toBeNull()
    expect(timeouts).toEqual([150])
    timeouts.length = 0
    expect(await gw.complete('测试', { timeoutMs: 150, retryOnTimeout: true })).toBeNull()
    expect(timeouts).toEqual([150, 150])
    timeouts.length = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('rate limited', { status: 429 }))
    expect(await gw.complete('测试', { timeoutMs: 150 })).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(timeouts).toEqual([150, 150])
  })

  it('远端供应商未配置密钥时 fail-closed，不发起网络请求', async () => {
    process.env.WORLDWEAVER_TEST_LLM_BASE_URL = 'https://api.example.com/v1'
    process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = 'example-model'
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const gw = await refreshGateway()
    expect(await gw.complete('测试')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect((await gw.testConnection()).ok).toBe(false)
  })

  it('API Key 仅以系统加密密文落盘，公开设置只暴露是否配置', async () => {
    const next = applyProviderUpsert(normalizeStoredSettings(undefined), {
      id: 'deepseek', name: 'DeepSeek', api: 'openai-completions',
      baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-123',
      enabled: true, models: [{ id: 'deepseek-chat' }]
    })
    const saved = await writeStoredSettings(next)
    expect(toPublicProvider(saved.providers[0]).hasApiKey).toBe(true)
    expect(JSON.stringify(toPublicProvider(saved.providers[0]))).not.toContain('sk-secret-123')
    const raw = await readFile(join(root, 'model-settings.json'), 'utf8')
    expect(raw).not.toContain('sk-secret-123')
    const stored = JSON.parse(raw) as { providers: Array<{ apiKeyCipher: string }> }
    expect(Buffer.from(stored.providers[0].apiKeyCipher, 'base64').toString('utf8')).toBe('cipher:sk-secret-123')
    expect((await readStoredSettings()).providers[0].apiKeyCipher).toBe(stored.providers[0].apiKeyCipher)
    expect((await getPublicModelSettings()).hasApiKey).toBe(true)
  })
})
