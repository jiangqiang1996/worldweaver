import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

const state = vi.hoisted(() => ({
  root: '',
  encryptionAvailable: true,
  pushes: Array<{ channel: string; payload: any }>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => state.encryptionAvailable,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => {
      const text = b.toString('utf8')
      if (!text.startsWith('cipher:')) throw new Error('bad cipher')
      return text.replace(/^cipher:/, '')
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => handlers.set(channel, fn),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
    showSaveDialog: () => Promise.resolve({ canceled: true, filePath: '' })
  },
  BrowserWindow: {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => state.pushes.push({ channel, payload }) },
      setTitleBarOverlay: () => undefined
    }]
  }
}))

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()
const { IPC } = await import('../../src/shared/ipc-channels')
const { IpcController } = await import('../../src/main/ipc/handlers')

let root: string
let controller: InstanceType<typeof IpcController>

function call<T = any>(channel: string, payload?: unknown): Promise<{ ok: boolean; data?: T; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册频道 ${channel}`)
  return handler({}, payload) as Promise<{ ok: boolean; data?: T; error?: string }>
}

interface StubRequest { url: string; body: string; headers: Record<string, string | string[] | undefined> }
async function startStub(): Promise<{ server: Server; baseURL: string; requests: StubRequest[] }> {
  const requests: StubRequest[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
    const body = Buffer.concat(chunks).toString('utf8')
    requests.push({ url: req.url ?? '', body, headers: req.headers })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.endsWith('/models')) {
      res.end(JSON.stringify({ data: [
        { id: 'discovered-a', context_window: 64000, max_output_tokens: 2048 },
        { id: 'discovered-b' }
      ] }))
      return
    }
    if (req.url?.endsWith('/messages')) {
      res.end(JSON.stringify({
        id: 'msg-1', model: 'claude-stub', role: 'assistant',
        content: [{ type: 'text', text: '{"name":"沈清","personality":["沉静"],"goals":[]}' }],
        usage: { input_tokens: 10, output_tokens: 20 }
      }))
      return
    }
    const prompt = (JSON.parse(body || '{}') as { messages?: Array<{ content: string }> }).messages?.map(m => m.content).join(' ') ?? ''
    const content = prompt.includes('请只回复 JSON') ? '{"ok":true}' : '{"name":"沈清","personality":["沉静"],"goals":[]}'
    res.end(JSON.stringify({
      id: 'chatcmpl-1', object: 'chat.completion', created: 1,
      model: 'stub', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return { server, baseURL: `http://127.0.0.1:${port}/v1`, requests }
}
async function closeServer(server: Server) {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-providers-'))
  state.root = root
  state.encryptionAvailable = true
  state.pushes = []
  handlers.clear()
  controller = new IpcController()
  await controller.start()
})
afterEach(async () => {
  await controller.stop()
  if (defaultStub) await closeServer(defaultStub.server)
  defaultStub = undefined
  await rm(root, { recursive: true, force: true })
})
let defaultStub: Awaited<ReturnType<typeof startStub>> | undefined

describe('多供应商 IPC 链路：零兼容、加密、模型发现、默认模型与网关路由', () => {
  it('默认供应商就绪；旧版单供应商配置直接拒绝，重新配置后立即恢复', async () => {
    const initial = await call(IPC.PROVIDERS_GET)
    expect(initial.ok).toBe(true)
    expect(initial.data!.providers).toHaveLength(1)
    expect(initial.data!.providers[0].id).toBe('deepseek')
    expect(initial.data!.defaultModelId).toBe('deepseek:deepseek-chat')
    expect(initial.data!.catalog.length).toBeGreaterThanOrEqual(12)

    await writeFile(join(root, 'model-settings.json'), JSON.stringify({
      provider: 'deepseek', baseURL: 'https://api.deepseek.com/v1',
      model: 'deepseek-reasoner', apiKeyCipher: 'cipher:sk-legacy'
    }), 'utf8')
    const rebuiltDefault = await call(IPC.PROVIDERS_GET)
    expect(rebuiltDefault.ok).toBe(true)
    expect(rebuiltDefault.data!.defaultModelId).toBe('deepseek:deepseek-chat')
    expect(rebuiltDefault.data!.notice).toContain('已按当前格式重建')

    const rebuilt = await call(IPC.PROVIDER_SAVE, {
      id: 'deepseek', name: 'DeepSeek', api: 'openai-completions',
      baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-fresh',
      enabled: true, models: [{ id: 'deepseek-reasoner' }]
    })
    expect(rebuilt.ok).toBe(true)
    expect(rebuilt.data!.defaultModelId).toBe('deepseek:deepseek-reasoner')
    expect(rebuilt.data!.providers[0].hasApiKey).toBe(true)
    expect(rebuilt.data!.notice).toBeUndefined()
    expect(JSON.stringify(rebuilt.data)).not.toContain('sk-fresh')
    expect((await call(IPC.PROVIDERS_GET)).ok).toBe(true)
  })

  it('自定义供应商与 Anthropic 供应商并存：密钥独立加密、模型发现、默认模型切换与协议路由', async () => {
    const stub = await startStub()
    defaultStub = stub

    const alpha = await call(IPC.PROVIDER_SAVE, {
      id: 'alpha', name: 'Alpha Gateway', api: 'openai-completions',
      baseURL: stub.baseURL, apiKey: '  sk-alpha-1  ', enabled: true,
      models: [{ id: 'alpha-model' }], headers: { 'x-ww-test': 'yes' }
    })
    expect(alpha.ok).toBe(true)
    expect(alpha.data!.providers).toHaveLength(2)
    const alphaCfg = alpha.data!.providers.find((p: any) => p.id === 'alpha')
    expect(alphaCfg.hasApiKey).toBe(true)
    expect(alphaCfg.catalog).toBeUndefined()
    expect(JSON.stringify(alpha.data)).not.toContain('sk-alpha-1')
    const raw = JSON.parse(await readFile(join(root, 'model-settings.json'), 'utf8'))
    expect(raw.providers).toHaveLength(2)
    expect(JSON.stringify(raw)).not.toContain('sk-alpha-1')
    expect(Buffer.from(raw.providers.find((p: any) => p.id === 'alpha').apiKeyCipher, 'base64').toString('utf8'))
      .toBe('cipher:sk-alpha-1')
    expect(alpha.data!.defaultModelId).toBe('deepseek:deepseek-chat')

    // 模型发现归一
    const discovered = await call<any[]>(IPC.MODELS_DISCOVER, { providerId: 'alpha' })
    expect(discovered.ok).toBe(true)
    expect(discovered.data).toEqual([
      { id: 'discovered-a', name: 'discovered-a', contextWindow: 64000, maxTokens: 2048 },
      { id: 'discovered-b', name: 'discovered-b' }
    ])
    expect(stub.requests.some(r => r.url === '/v1/models' && r.headers.authorization === 'Bearer sk-alpha-1')).toBe(true)

    // 编辑 alpha 加入发现的模型，且不传 apiKey 时保留原密钥
    const updated = await call(IPC.PROVIDER_SAVE, {
      id: 'alpha', name: 'Alpha Gateway', api: 'openai-completions',
      baseURL: stub.baseURL, enabled: true,
      models: [{ id: 'alpha-model' }, ...discovered.data!], headers: { 'x-ww-test': 'yes' }
    })
    expect(updated.data!.providers.find((p: any) => p.id === 'alpha').models).toHaveLength(3)
    expect(updated.data!.providers.find((p: any) => p.id === 'alpha').hasApiKey).toBe(true)

    // 第二个供应商走 Anthropic 线协议，并切换为默认模型
    await call(IPC.PROVIDER_SAVE, {
      id: 'beta', name: 'Beta Claude', api: 'anthropic-messages',
      baseURL: stub.baseURL, apiKey: 'sk-beta-2', enabled: true,
      models: [{ id: 'claude-stub' }]
    })
    const bound = await call(IPC.DEFAULT_MODEL_SET, { defaultModelId: 'beta:claude-stub' })
    expect(bound.data!.effective).toEqual({ providerId: 'beta', modelId: 'claude-stub' })
    expect((await call(IPC.SETTINGS_GET)).data!.provider).toBe('beta')
    expect((await call(IPC.SETTINGS_GET)).data!.api).toBe('anthropic-messages')

    // 角色解析立即走新默认的 Anthropic 协议（含专用头）
    const parsed = await call(IPC.WORLDS_PARSE_CHARACTERS, { texts: ['沈清，性情沉静'] })
    expect(parsed.data![0].usedModel).toBe(true)
    expect(parsed.data![0].fields.name).toBe('沈清')
    const msgReq = stub.requests.find(r => r.url === '/v1/messages')
    expect(msgReq).toBeTruthy()
    expect(msgReq!.headers['x-api-key']).toBe('sk-beta-2')
    expect(msgReq!.headers['anthropic-version']).toBe('2023-06-01')

    // 指定供应商连接测试不影响默认模型
    const tested = await call(IPC.MODEL_TEST, { providerId: 'alpha', modelId: 'alpha-model' })
    expect(tested.data!.ok).toBe(true)
    expect(tested.data!.message).toContain('alpha-model')
    expect(stub.requests.some(r => r.url === '/v1/chat/completions' && r.headers['x-ww-test'] === 'yes')).toBe(true)
    expect((await call(IPC.SETTINGS_GET)).data!.model).toBe('claude-stub')

    // 停用默认供应商后按顺序回落到首个启用模型（deepseek），再停用则落到 alpha
    const disabled = await call(IPC.PROVIDER_ENABLE, { id: 'beta', enabled: false })
    expect(disabled.data!.effective?.providerId).toBe('deepseek')
    const disabledDefault = await call(IPC.PROVIDER_ENABLE, { id: 'deepseek', enabled: false })
    expect(disabledDefault.data!.effective?.providerId).toBe('alpha')
    expect(disabledDefault.data!.defaultModelId).toBe('alpha:alpha-model')

    // 删除 alpha 后回落至剩余启用模型，配置仍自洽
    const deleted = await call(IPC.PROVIDER_DELETE, { id: 'alpha' })
    expect(deleted.data!.providers.map((p: any) => p.id)).toEqual(['deepseek', 'beta'])
    expect(deleted.data!.effective).toBeNull()
    expect((await call(IPC.PROVIDERS_GET)).data!.providers).toHaveLength(2)
  })

  it('safeStorage 不可用时拒绝保存新密钥且不破坏已有配置', async () => {
    await call(IPC.PROVIDER_SAVE, {
      id: 'alpha', name: 'Alpha', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', apiKey: 'sk-keep', enabled: true, models: [{ id: 'm1' }]
    })
    const before = await readFile(join(root, 'model-settings.json'), 'utf8')
    state.encryptionAvailable = false
    expect((await call(IPC.PROVIDERS_GET)).data!.keyStorageAvailable).toBe(false)
    const rejected = await call(IPC.PROVIDER_SAVE, {
      id: 'alpha', name: 'Alpha', api: 'openai-completions',
      baseURL: 'http://127.0.0.1:9999/v1', apiKey: 'sk-new', enabled: true, models: [{ id: 'm1' }]
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('系统加密存储不可用')
    expect(await readFile(join(root, 'model-settings.json'), 'utf8')).toBe(before)
  })

  it('非法供应商标识或端点在写入前被拒绝', async () => {
    const badId = await call(IPC.PROVIDER_SAVE, {
      id: 'bad id', name: 'Bad', api: 'openai-completions',
      baseURL: 'https://api.example.com/v1', models: []
    })
    expect(badId.ok).toBe(false)
    const badUrl = await call(IPC.PROVIDER_SAVE, {
      id: 'good', name: 'Good', api: 'openai-completions',
      baseURL: 'file:///etc/passwd', models: []
    })
    expect(badUrl.ok).toBe(false)
    expect((await call(IPC.PROVIDERS_GET)).data!.providers).toHaveLength(1)
  })
})
