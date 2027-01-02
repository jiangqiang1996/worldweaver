import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

const state = vi.hoisted(() => ({
  root: '',
  pushes: Array<{ channel: string; payload: any }>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => {
      const text = b.toString('utf8')
      if (!text.startsWith('cipher:')) throw new Error('bad cipher')
      return text.replace(/^cipher:/, '')
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
      handlers.set(channel, fn)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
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

function call(channel: string, payload?: unknown): Promise<{ ok: boolean; data?: any; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册频道 ${channel}`)
  return handler({}, payload) as Promise<{ ok: boolean; data?: any; error?: string }>
}

async function startStubServer(): Promise<{ server: Server; port: number; requests: Array<{ url: string; body: string; auth: string }> }> {
  const requests: Array<{ url: string; body: string; auth: string }> = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array))
    requests.push({
      url: req.url ?? '',
      body: Buffer.concat(chunks).toString('utf8'),
      auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
    })
    const content = JSON.stringify({ name: '沈清', personality: ['沉静'], goals: ['寻得古卷'] })
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { stream?: boolean }
    if (req.url?.endsWith('/responses')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        id: 'resp-stub-1',
        object: 'response',
        created_at: 1_700_000_000,
        status: 'completed',
        model: 'stub-model',
        output: [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: content }] }],
        usage: { input_tokens: 20, output_tokens: 22, total_tokens: 42 }
      }))
    } else if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        id: 'chatcmpl-stub-1',
        object: 'chat.completion',
        created: 1_700_000_000,
        model: 'stub-model',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 22, total_tokens: 42 }
      }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  return { server, port: typeof addr === 'object' && addr ? addr.port : 0, requests }
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

async function httpStatus(url: string, headers: Record<string, string> = {}): Promise<number> {
  try {
    const res = await fetch(url, { headers: { ...headers, connection: 'close' }, signal: AbortSignal.timeout(2000) })
    await res.arrayBuffer()
    return res.status
  } catch {
    return 0
  }
}

async function freePort(): Promise<number> {
  const s = createServer()
  s.listen(0, '127.0.0.1')
  await once(s, 'listening')
  const port = (s.address() as { port: number }).port
  await closeServer(s)
  return port
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-chain-'))
  state.root = root
  state.pushes = []
  handlers.clear()
  controller = new IpcController()
  await controller.start()
})

afterEach(async () => {
  await controller.stop()
  await rm(root, { recursive: true, force: true })
})

describe('MCP 设置链路：监听地址 × 鉴权 × 令牌 × 端口 × 运行时服务', () => {
  it('从回环免鉴权切到局域网强制鉴权后，旧的无令牌调用被拒绝，重签令牌使旧令牌失效', async () => {
    const port = await freePort()
    const initial = await call(IPC.MCP_SETTINGS_SAVE, {
      enabled: true, host: '127.0.0.1', port, requireAuth: false
    })
    expect(initial.ok).toBe(true)
    expect(initial.data.running).toBe(true)
    expect(initial.data.hasToken).toBe(false)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`)).toBe(200)

    // 仅切换 host 会被原子拒绝，运行中的服务不受影响
    const rejected = await call(IPC.MCP_SETTINGS_SAVE, { host: '0.0.0.0' })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('必须启用 Bearer 令牌鉴权')
    expect(await httpStatus(`http://127.0.0.1:${port}/health`)).toBe(200)

    const secured = await call(IPC.MCP_SETTINGS_SAVE, { host: '0.0.0.0', requireAuth: true })
    expect(secured.ok).toBe(true)
    expect(secured.data.error).toBeUndefined()
    expect(secured.data.remoteAccess).toBe(true)
    expect(secured.data.hasToken).toBe(true)
    expect(secured.data.endpoint).toBe(`http://127.0.0.1:${port}/mcp`)
    const oldToken = secured.data.token as string
    expect(await httpStatus(`http://127.0.0.1:${port}/health`)).toBe(401)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: 'Bearer wrong-token-xyz' })).toBe(401)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: `Bearer ${oldToken}` })).toBe(200)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { 'x-worldweaver-token': oldToken })).toBe(200)

    const regenerated = await call(IPC.MCP_TOKEN_REGENERATE)
    expect(regenerated.ok).toBe(true)
    const newToken = regenerated.data.token as string
    expect(newToken).not.toBe(oldToken)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: `Bearer ${oldToken}` })).toBe(401)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: `Bearer ${newToken}` })).toBe(200)

    const disk = JSON.parse(await readFile(join(root, 'mcp-settings.json'), 'utf8'))
    expect(disk.tokenCipher).toBeTruthy()
    expect(disk.host).toBe('0.0.0.0')
    expect(disk.requireAuth).toBe(true)
    expect(JSON.stringify(disk)).not.toContain(newToken)

    const statusPushes = state.pushes.filter((p) => p.payload?.type === 'mcp:status')
    expect(statusPushes.length).toBeGreaterThanOrEqual(4)
    expect(statusPushes.every((p) => !('token' in p.payload.status))).toBe(true)

    const stopped = await call(IPC.MCP_SETTINGS_SAVE, { enabled: false })
    expect(stopped.data.running).toBe(false)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: `Bearer ${newToken}` })).toBe(0)
  })

  it('端口冲突时广播启动失败并保留令牌可见性，换用空闲端口后自动恢复且不丢设置', async () => {
    const occupied = createServer()
    occupied.listen(0, '127.0.0.1')
    await once(occupied, 'listening')
    const busyPort = (occupied.address() as { port: number }).port
    try {
      const failed = await call(IPC.MCP_SETTINGS_SAVE, {
        enabled: true, host: '127.0.0.1', port: busyPort, requireAuth: true
      })
      expect(failed.ok).toBe(true)
      expect(failed.data.running).toBe(false)
      expect(failed.data.error).toBeTruthy()
      expect(failed.data.hasToken).toBe(true)
      const lastPush = state.pushes.filter((p) => p.payload?.type === 'mcp:status').at(-1)?.payload.status
      expect(lastPush.running).toBe(false)
      expect(lastPush.error).toBe(failed.data.error)
      expect('token' in lastPush).toBe(false)

      const free = await freePort()
      const savedToken = failed.data.token as string
      const recovered = await call(IPC.MCP_SETTINGS_SAVE, { port: free })
      expect(recovered.ok).toBe(true)
      expect(recovered.data.running).toBe(true)
      expect(recovered.data.error).toBeUndefined()
      expect(recovered.data.token).toBe(savedToken)
      expect(recovered.data.endpoint).toBe(`http://127.0.0.1:${free}/mcp`)
      expect(await httpStatus(`http://127.0.0.1:${free}/health`, { Authorization: `Bearer ${savedToken}` })).toBe(200)
    } finally {
      await closeServer(occupied)
    }
  })

  it('令牌密文损坏时 fail-closed 不启动无鉴权服务，重签令牌后可恢复', async () => {
    const port = await freePort()
    await writeFile(join(root, 'mcp-settings.json'), JSON.stringify({
      enabled: true, host: '0.0.0.0', port, requireAuth: true, tokenCipher: 'broken:cipher'
    }), 'utf8')
    await controller.stop()
    state.pushes = []
    controller = new IpcController()
    await controller.start()

    // 密文损坏绝不能以空令牌启动鉴权服务（否则 requireAuth 形同虚设）
    expect(await httpStatus(`http://127.0.0.1:${port}/health`)).toBe(0)
    const status = state.pushes.filter((p) => p.payload?.type === 'mcp:status').at(-1)?.payload.status
    expect(status.running).toBe(false)
    expect(status.error).toContain('令牌')

    const restored = await call(IPC.MCP_SETTINGS_SAVE, { enabled: true, regenerateToken: true })
    expect(restored.ok).toBe(true)
    expect(restored.data.running).toBe(true)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`)).toBe(401)
    expect(await httpStatus(`http://127.0.0.1:${port}/health`, { Authorization: `Bearer ${restored.data.token}` })).toBe(200)
  })
})

describe('供应商配置 → IPC → 网关热重载的数据流', () => {
  it('保存供应商并绑定默认模型后角色解析立即走新模型，密钥仅加密落盘且公开设置不泄露明文', async () => {
    const stub = await startStubServer()
    try {
      const saved = await call(IPC.PROVIDER_SAVE, {
        id: 'chain', name: 'Chain Stub', api: 'openai-completions',
        baseURL: `http://127.0.0.1:${stub.port}/v1`,
        models: [{ id: 'stub-model' }], apiKey: '  sk-chain-secret  '
      })
      expect(saved.ok).toBe(true)
      const cfg = saved.data.providers.find((p: any) => p.id === 'chain')
      expect(cfg.hasApiKey).toBe(true)
      expect(JSON.stringify(saved.data)).not.toContain('sk-chain-secret')
      const raw = await readFile(join(root, 'model-settings.json'), 'utf8')
      expect(raw).not.toContain('sk-chain-secret')
      expect(Buffer.from(JSON.parse(raw).providers.find((p: any) => p.id === 'chain').apiKeyCipher, 'base64')
        .toString('utf8')).toBe('cipher:sk-chain-secret')

      const bound = await call(IPC.DEFAULT_MODEL_SET, { defaultModelId: 'chain:stub-model' })
      expect(bound.ok).toBe(true)
      const gen = await call(IPC.GENERATION_DEFAULTS_SET, { temperature: 0.2, maxTokens: 700 })
      expect(gen.ok).toBe(true)
      expect((await call(IPC.SETTINGS_GET)).data.hasApiKey).toBe(true)

      // 热重载后无需重启即可经新端点调用模型解析角色
      const parsed = await call(IPC.WORLDS_PARSE_CHARACTERS, { texts: ['沈清，性情沉静，志在寻得古卷'] })
      expect(parsed.ok).toBe(true)
      expect(parsed.data[0].usedModel).toBe(true)
      expect(parsed.data[0].fields.name).toBe('沈清')
      expect(stub.requests.length).toBeGreaterThan(0)
      expect(stub.requests.some((r) => r.url.startsWith('/v1/'))).toBe(true)
      expect(stub.requests.every((r) => r.auth === 'Bearer sk-chain-secret')).toBe(true)
      expect(JSON.parse(stub.requests[0].body).model).toBe('stub-model')

      // 清空密钥后回落到匿名直连，不再向远端携带 apiKey
      const beforeClear = stub.requests.length
      await call(IPC.PROVIDER_SAVE, {
        id: 'chain', name: 'Chain Stub', api: 'openai-completions',
        baseURL: `http://127.0.0.1:${stub.port}/v1`, models: [{ id: 'stub-model' }], apiKey: ''
      })
      expect((await call(IPC.SETTINGS_GET)).data.hasApiKey).toBe(false)
      expect((await call(IPC.WORLDS_PARSE_CHARACTERS, { texts: ['沈清，性情沉静'] })).data[0].usedModel).toBe(true)
      const afterClear = stub.requests.slice(beforeClear)
      expect(afterClear.length).toBeGreaterThan(0)
      expect(afterClear.every((r) => r.auth === '' && r.url === '/v1/chat/completions')).toBe(true)
      expect(JSON.parse(afterClear[0].body).max_tokens).toBe(1200)
      expect((await call(IPC.SETTINGS_GET)).data.temperature).toBe(0.2)
    } finally {
      await closeServer(stub.server)
    }
  })

  it('远端供应商未配置密钥时模型测试 fail-closed，并给出明确原因', async () => {
    await call(IPC.PROVIDER_SAVE, {
      id: 'remote', name: 'Remote', api: 'openai-completions',
      baseURL: 'https://api.example.com/v1', models: [{ id: 'example-model' }], apiKey: ''
    })
    await call(IPC.DEFAULT_MODEL_SET, { defaultModelId: 'remote:example-model' })
    const tested = await call(IPC.MODEL_TEST)
    expect(tested.ok).toBe(true)
    expect(tested.data.ok).toBe(false)
    expect(tested.data.message).toContain('尚未配置 API Key')
    expect(tested.data.models).toEqual([])
  })
})
