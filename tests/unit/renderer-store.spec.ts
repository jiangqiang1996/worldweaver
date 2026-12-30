import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorldStore } from '../../src/renderer/stores/world'

type PushHandler = (event: any) => () => void

const storeApi = {
  onPush: vi.fn<PushHandler>(),
  workspace: { get: vi.fn(), pick: vi.fn() },
  settings: { get: vi.fn(), save: vi.fn(), testModel: vi.fn() },
  mcp: { get: vi.fn(), save: vi.fn(), regenerateToken: vi.fn() },
  titlebar: { setOverlay: vi.fn() },
  worlds: {
    list: vi.fn(), get: vi.fn(), status: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(),
    advance: vi.fn(), fastForward: vi.fn(), pause: vi.fn(), cancel: vi.fn(),
    rewind: vi.fn(), divine: vi.fn(), config: vi.fn(), snapshot: vi.fn(), exportBundle: vi.fn(),
    importBundle: vi.fn(), chronicle: vi.fn(), chapter: vi.fn()
  },
  live: { start: vi.fn(), pause: vi.fn(), speed: vi.fn(), view: vi.fn() }
}

const ok = <T>(data: T) => ({ ok: true as const, data })

function bundle(id: string, frontier: number) {
  return {
    project: { id, name: `世界 ${id}`, frontier, startYear: 100, config: { startYear: 100 } },
    setting: {},
    state: { characters: [], regions: [], factions: [] },
    events: [],
    commands: [],
    snapshotYears: [frontier]
  }
}

function status(id: string, frontier: number) {
  return { runState: 'idle', currentYear: frontier, targetYear: frontier, pendingDivine: 0, worldId: id }
}

let pushHandler: PushHandler

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  const mem = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) }
  })
  storeApi.onPush.mockImplementation((handler) => {
    pushHandler = handler
    return () => undefined
  })
  vi.stubGlobal('window', { worldweaver: storeApi })
  storeApi.worlds.list.mockResolvedValue(ok([]))
  storeApi.settings.get.mockResolvedValue(ok({}))
  storeApi.mcp.get.mockResolvedValue(ok({}))
  storeApi.workspace.get.mockResolvedValue(ok({ root: 'C:/worlds', meta: {} }))
})

describe('渲染层状态与主进程推送协同', () => {
  it('跨世界推送不污染当前世界，且 live:frame 不串世界', async () => {
    const store = useWorldStore()
    storeApi.worlds.get.mockImplementation(async ({ worldId }: { worldId: string }) => ok(bundle(worldId, 105)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 105)))
    await store.openWorld('w_1')
    expect(store.currentWorldId).toBe('w_1')

    await store.applyPush({ type: 'sim:error', worldId: 'w_2', message: '别的世界报错' })
    expect(store.lastError).toBe('')

    await store.applyPush({ type: 'live:frame', worldId: 'w_2', frame: { worldId: 'w_2', running: true } as any })
    expect(store.liveFrame).toBeNull()

    await store.applyPush({ type: 'live:frame', worldId: 'w_1', frame: { worldId: 'w_1', running: true } as any })
    expect(store.liveFrame?.worldId).toBe('w_1')
  })

  it('并发打开世界与过期刷新只接受最后一次结果', async () => {
    const store = useWorldStore()
    let resolveFirst!: (value: any) => void
    storeApi.worlds.get.mockImplementation(({ worldId }: { worldId: string }) => {
      if (worldId === 'w_1') return new Promise((resolve) => { resolveFirst = resolve })
      return Promise.resolve(ok(bundle(worldId, 120)))
    })
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 120)))

    const first = store.openWorld('w_1')
    await store.openWorld('w_2')
    resolveFirst(ok(bundle('w_1', 105)))
    await first

    expect(store.currentWorldId).toBe('w_2')
    expect(store.frontier).toBe(120)
  })

  it('sim:progress 增量合并事件，非运行态触发完整刷新', async () => {
    const store = useWorldStore()
    const b = bundle('w_1', 100)
    storeApi.worlds.get.mockResolvedValue(ok(b))
    storeApi.worlds.status.mockResolvedValue(ok(status('w_1', 100)))
    await store.openWorld('w_1')
    const refreshBefore = storeApi.worlds.get.mock.calls.length

    await store.applyPush({
      type: 'sim:progress', worldId: 'w_1', runState: 'idle', currentYear: 101, targetYear: 101,
      tokensUsed: 0, message: '第 101 年完成',
      events: [{ id: 'evt_1', year: 101, sequence: 1 } as any]
    })

    expect(store.frontier).toBe(101)
    expect(store.bundle?.events).toHaveLength(1)
    expect(storeApi.worlds.get.mock.calls.length).toBe(refreshBefore + 1)
  })

  it('world:updated 仅刷新当前世界，mcp:status 更新运行状态且不含令牌', async () => {
    const store = useWorldStore()
    storeApi.worlds.get.mockImplementation(async ({ worldId }: { worldId: string }) => ok(bundle(worldId, 105)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 105)))
    await store.openWorld('w_1')
    const before = storeApi.worlds.get.mock.calls.length

    await store.applyPush({ type: 'world:updated', worldId: 'w_2', reason: 'created' })
    expect(storeApi.worlds.get.mock.calls.length).toBe(before)

    await store.applyPush({ type: 'world:updated', worldId: 'w_1', reason: 'renamed' })
    expect(storeApi.worlds.get.mock.calls.length).toBe(before + 1)

    await store.applyPush({ type: 'mcp:status', status: { running: true, endpoint: 'http://127.0.0.1:3939/mcp' } as any })
    expect(store.mcpSettings?.running).toBe(true)
    expect(store.mcpSettings?.endpoint).toBe('http://127.0.0.1:3939/mcp')
  })

  it('神谕与回退失败会暴露明确错误，删除当前世界会清空工作台状态', async () => {
    const store = useWorldStore()
    storeApi.worlds.get.mockImplementation(async ({ worldId }: { worldId: string }) => ok(bundle(worldId, 105)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 105)))
    await store.openWorld('w_1')

    storeApi.worlds.divine.mockResolvedValueOnce(ok({ applied: true, queued: false, message: '神谕已生效' }))
    const res = await store.divine('天降陨石')
    expect(res?.applied).toBe(true)
    expect(store.notice).toBe('神谕已生效')

    storeApi.worlds.rewind.mockRejectedValueOnce(new Error('模拟正在运行'))
    await expect(store.rewind(100)).rejects.toThrow('模拟正在运行')
    expect(store.lastError).toBe('模拟正在运行')

    storeApi.worlds.delete.mockResolvedValueOnce(ok(undefined))
    await store.deleteWorld('w_1')
    expect(store.currentWorldId).toBe('')
    expect(store.liveFrame).toBeNull()
  })

  it('推演与快进失败向上抛出并写入 lastError，避免工作台静默吞异常', async () => {
    const store = useWorldStore()
    storeApi.worlds.get.mockImplementation(async ({ worldId }: { worldId: string }) => ok(bundle(worldId, 105)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 105)))
    await store.openWorld('w_1')

    storeApi.worlds.advance.mockRejectedValueOnce(new Error('年度预算已触顶'))
    await expect(store.advance(1)).rejects.toThrow('年度预算已触顶')
    expect(store.lastError).toBe('年度预算已触顶')

    storeApi.worlds.fastForward.mockRejectedValueOnce(new Error('目标年份超出上限'))
    await expect(store.fastForward(999)).rejects.toThrow('目标年份超出上限')
    expect(store.lastError).toBe('目标年份超出上限')
  })

  it('创建世界同步新世界运行态，外部删除当前世界推送清空工作台', async () => {
    const store = useWorldStore()
    storeApi.worlds.get.mockImplementation(async ({ worldId }: { worldId: string }) => ok(bundle(worldId, 100)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 100)))
    await store.openWorld('w_1')
    store.runStatus.runState = 'paused'

    storeApi.worlds.create.mockResolvedValueOnce(ok(bundle('w_new', 100)))
    storeApi.worlds.status.mockImplementation(async ({ worldId }: { worldId: string }) => ok(status(worldId, 100)))
    await store.createWorld({ name: '新世界' } as any)
    expect(store.currentWorldId).toBe('w_new')
    expect(store.runStatus.runState).toBe('idle')

    await store.applyPush({ type: 'world:updated', worldId: 'w_new', reason: 'deleted' })
    expect(store.currentWorldId).toBe('')
    expect(store.lastError).toBe('')
  })

  it('主题切换持久化到 localStorage', () => {
    const store = useWorldStore()
    store.setTheme('dark')
    expect(store.theme).toBe('dark')
    expect(localStorage.getItem('ww-theme')).toBe('dark')
  })
})
