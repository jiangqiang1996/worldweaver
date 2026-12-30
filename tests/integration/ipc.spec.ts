import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const state: {
  root: string
  pushes: unknown[]
  openDialog: (() => Promise<{ canceled: boolean; filePaths: string[] }>) | null
  saveDialog: (() => Promise<{ canceled: boolean; filePath: string }>) | null
  windows: Array<{ isDestroyed: () => boolean; webContents: { send: (channel: string, payload: unknown) => void }; setTitleBarOverlay: (opts: unknown) => void }>
} = {
  root: '',
  pushes: [],
  openDialog: null,
  saveDialog: null,
  windows: []
}

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()

vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^cipher:/, '')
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
    showOpenDialog: () => state.openDialog?.() ?? Promise.resolve({ canceled: true, filePaths: [] }),
    showSaveDialog: () => state.saveDialog?.() ?? Promise.resolve({ canceled: true, filePath: '' })
  },
  BrowserWindow: {
    getAllWindows: () => state.windows
  }
}))

const { IPC } = await import('../../src/shared/ipc-channels')
const { IpcController, broadcastPush } = await import('../../src/main/ipc/handlers')
type IpcControllerInstance = InstanceType<typeof IpcController>
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')

let root: string
let controller: IpcControllerInstance

function call(channel: string, payload?: unknown): Promise<{ ok: boolean; data?: any; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册 IPC 频道：${channel}`)
  return handler({}, payload) as Promise<{ ok: boolean; data?: any; error?: string }>
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-ipc-'))
  state.root = root
  state.pushes = []
  state.openDialog = null
  state.saveDialog = null
  state.windows = []
  handlers.clear()
  controller = new IpcController()
  await controller.start()
})

afterEach(async () => {
  await controller.stop()
  await rm(root, { recursive: true, force: true })
})

describe('主进程 IPC 白名单与信封语义', () => {
  it('start 注册全部非推送频道，stop 清理所有处理器，推送只发给存活窗口', async () => {
    for (const channel of Object.values(IPC)) {
      if (channel === IPC.PUSH) continue
      expect(handlers.has(channel), `缺少频道 ${channel}`).toBe(true)
    }
    const received: Array<[string, unknown]> = []
    state.windows = [
      { isDestroyed: () => false, webContents: { send: (c, p) => received.push([c, p]) }, setTitleBarOverlay: () => undefined },
      { isDestroyed: () => true, webContents: { send: () => { throw new Error('已销毁窗口不应收到推送') } }, setTitleBarOverlay: () => undefined }
    ]
    broadcastPush({ type: 'mcp:status', status: { enabled: false } as never })
    expect(received).toHaveLength(1)
    expect(received[0][0]).toBe(IPC.PUSH)
    expect(received[0][1]).toEqual({ type: 'mcp:status', status: { enabled: false } })

    await controller.stop()
    expect(handlers.size).toBe(0)
  })

  it('世界创建、推进、查询与未知世界错误经统一 IpcResult 信封传递', async () => {
    const created = await call(IPC.WORLDS_CREATE, {
      name: 'IPC 世界',
      setting: defaultSetting(),
      characters: sampleCharacterTexts().map(raw => ({ raw })),
      config: {
        startYear: 100,
        seed: 'ipc-seed',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
    expect(created.ok).toBe(true)
    const worldId = created.data.project.id as string

    const advanced = await call(IPC.WORLDS_ADVANCE, { worldId, years: 2 })
    expect(advanced.ok).toBe(true)
    expect(advanced.data).toBe(101)

    const loaded = await call(IPC.WORLDS_GET, { worldId })
    expect(loaded.ok).toBe(true)
    expect(loaded.data.project.frontier).toBe(101)

    const listed = await call(IPC.WORLDS_LIST)
    expect(listed.ok).toBe(true)
    expect(listed.data).toHaveLength(1)

    const missing = await call(IPC.WORLDS_GET, { worldId: 'w_missing' })
    expect(missing.ok).toBe(false)
    expect(missing.error).toBeTruthy()
  })

  it('世界包导出/导入走原生对话框，取消与确认均有明确结果', async () => {
    const created = await call(IPC.WORLDS_CREATE, {
      name: '导出世界',
      setting: defaultSetting(),
      characters: [],
      config: { startYear: 10, seed: 'export-seed' }
    })
    const worldId = created.data.project.id as string

    const canceled = await call(IPC.WORLDS_EXPORT, { worldId })
    expect(canceled).toEqual({ ok: true, data: { canceled: true } })

    const bundlePath = join(root, 'exported.worldweaver.json')
    state.saveDialog = () => Promise.resolve({ canceled: false, filePath: bundlePath })
    const exported = await call(IPC.WORLDS_EXPORT, { worldId })
    expect(exported.ok).toBe(true)
    expect(exported.data).toEqual({ canceled: false, filePath: bundlePath })
    const bundle = JSON.parse(await readFile(bundlePath, 'utf8'))
    expect(bundle.project.name).toBe('导出世界')

    const importCanceled = await call(IPC.WORLDS_IMPORT)
    expect(importCanceled).toEqual({ ok: true, data: { canceled: true } })

    // 零兼容导入禁止覆盖已存在 ID，需先删除原世界再严格校验导入
    const duplicate = await (async () => {
      state.openDialog = () => Promise.resolve({ canceled: false, filePaths: [bundlePath] })
      return call(IPC.WORLDS_IMPORT)
    })()
    expect(duplicate.ok).toBe(false)
    expect(duplicate.error).toContain('已存在')

    expect((await call(IPC.WORLDS_DELETE, { worldId })).ok).toBe(true)
    state.openDialog = () => Promise.resolve({ canceled: false, filePaths: [bundlePath] })
    const imported = await call(IPC.WORLDS_IMPORT)
    expect(imported.ok).toBe(true)
    expect(imported.data).toEqual({ canceled: false, worldId })
    const loaded = await call(IPC.WORLDS_GET, { worldId })
    expect(loaded.ok).toBe(true)
    expect(loaded.data.project.name).toBe('导出世界')
  })

  it('导入损坏世界包返回明确错误而非崩溃', async () => {
    const badPath = join(root, 'broken.json')
    await writeFile(badPath, '{"schemaVersion":999}', 'utf8')
    state.openDialog = () => Promise.resolve({ canceled: false, filePaths: [badPath] })
    const result = await call(IPC.WORLDS_IMPORT)
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('MCP 设置与令牌重签经 IPC 暴露，推送状态绝不含令牌明文', async () => {
    const pushed: unknown[] = []
    state.windows = [{
      isDestroyed: () => false,
      webContents: { send: (_channel, payload) => pushed.push(payload) },
      setTitleBarOverlay: () => undefined
    }]
    const initial = await call(IPC.MCP_SETTINGS_GET)
    expect(initial.ok).toBe(true)
    expect(initial.data.hasToken).toBe(false)

    const regenerated = await call(IPC.MCP_TOKEN_REGENERATE)
    expect(regenerated.ok).toBe(true)
    expect(regenerated.data.hasToken).toBe(true)
    expect(regenerated.data.token.length).toBeGreaterThan(16)
    const current = await call(IPC.MCP_SETTINGS_GET)
    expect(current.data.token).toBe(regenerated.data.token)
    const statusPushes = pushed.filter((p: any) => p?.type === 'mcp:status')
    expect(statusPushes.length).toBeGreaterThan(0)
    expect(statusPushes.every((p: any) => !('token' in p.status))).toBe(true)

    const invalid = await call(IPC.MCP_SETTINGS_SAVE, { host: '8.8.8.8' })
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain('不允许的监听地址')
  })

  it('标题栏覆盖按平台返回布尔值，工作空间切换持久化新根目录', async () => {
    const overlay = await call(IPC.TITLEBAR_SET_OVERLAY, { color: '#fff', symbolColor: '#000', height: 32 })
    expect(overlay.ok).toBe(true)
    expect(typeof overlay.data).toBe('boolean')

    const nextRoot = join(root, 'another-workspace')
    state.openDialog = () => Promise.resolve({ canceled: false, filePaths: [nextRoot] })
    const picked = await call(IPC.WORKSPACE_PICK)
    expect(picked.ok).toBe(true)
    expect(picked.data.root).toBe(nextRoot)
    expect((await call(IPC.WORKSPACE_GET)).data.root).toBe(nextRoot)
  })
})
