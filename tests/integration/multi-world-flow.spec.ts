import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator, PushEvent } from '../../src/main/simulation/orchestrator'

const electronState = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => electronState.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { createMcpBackend } = await import('../../src/main/mcp/adapter')
const { callMcpTool } = await import('../../src/main/mcp/tools')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { hashState } = await import('../../src/shared/hash')
const { ProjectMetaSchema } = await import('../../src/shared/schema')

const NO_PAUSE = { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }

let root: string
let orch: SimulationOrchestrator
let pushes: PushEvent[]
let emitHook: ((event: PushEvent) => void) | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-multi-'))
  electronState.root = root
  pushes = []
  emitHook = undefined
  orch = new OrchestratorClass(root, (event) => { pushes.push(event); emitHook?.(event) })
  await orch.init()
})

afterEach(async () => {
  await orch.dispose()
  await rm(root, { recursive: true, force: true })
})

async function createSample(name: string, config: Record<string, unknown> = {}) {
  return orch.createWorld({
    name,
    setting: defaultSetting(),
    characters: sampleCharacterTexts().map((raw) => ({ raw })),
    config: { seed: `${name}-seed`, autoPause: NO_PAUSE, ...config }
  })
}

async function waitFor(predicate: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('等待条件超时')
}

describe('多世界运行态隔离与 MCP/编排器同构入口', () => {
  it('不同起始年/配置的世界共享编排器时前沿、统计、运行态与推送严格隔离', async () => {
    const a = await createSample('甲界', { startYear: 10, liveSpeed: 60 })
    const b = await createSample('乙界', { startYear: 20, liveSpeed: 120 })
    const c = await createSample('丙界', { startYear: 30, liveSpeed: 180 })
    expect((await orch.listWorlds()).map((w) => w.id).sort())
      .toEqual([a.project.id, b.project.id, c.project.id].sort())

    expect(await orch.advance(a.project.id, 2)).toBe(11)
    expect(await orch.advance(b.project.id, 4)).toBe(23)
    await orch.rewind(b.project.id, 22)
    await orch.startLive(c.project.id, 5_256_000)
    await waitFor(() => pushes.some((e) => e.type === 'world:updated' && e.worldId === c.project.id && e.reason === 'live:year'))
    await orch.stopLive(c.project.id)

    const la = await orch.loadWorld(a.project.id)
    const lb = await orch.loadWorld(b.project.id)
    const lc = await orch.loadWorld(c.project.id)
    expect(la.project.frontier).toBe(11)
    expect(la.project.startYear).toBe(10)
    expect(la.project.config.liveSpeed).toBe(60)
    expect(lb.project.frontier).toBe(22)
    expect(lb.project.config.rerollCount).toBe(1)
    expect(lb.project.config.liveSpeed).toBe(120)
    expect(lc.project.frontier).toBeGreaterThan(30)
    expect(lc.project.config.liveSpeed).toBe(180)
    expect(la.events.every((e) => e.worldId === a.project.id)).toBe(true)
    expect(lb.events.every((e) => e.worldId === b.project.id)).toBe(true)
    expect(lc.events.every((e) => e.worldId === c.project.id)).toBe(true)
    expect(orch.getRunStatus(a.project.id).runState).toBe('idle')
    expect(orch.getLiveView(a.project.id)).toBeNull()
    expect(orch.getLiveView(c.project.id)).toBeNull()

    const worldPushes = pushes.filter((e) => e.type === 'world:updated')
    expect(worldPushes.some((e) => e.worldId === a.project.id && e.reason === 'advance')).toBe(true)
    expect(worldPushes.some((e) => e.worldId === b.project.id && e.reason === 'rewind')).toBe(true)
    expect(worldPushes.some((e) => e.worldId === c.project.id && e.reason === 'live:year')).toBe(true)
    expect(worldPushes.every((e) => e.worldId !== 'w_unknown')).toBe(true)
  })

  it('MCP 后端与编排器共享同一世界状态，严格配置更新不绕过不可变字段', async () => {
    const a = await createSample('MCP甲', { startYear: 10 })
    const b = await createSample('MCP乙', { startYear: 100 })
    const backend = createMcpBackend(() => orch)

    const statsA = await callMcpTool('world_stats', { worldId: a.project.id }, backend)
    const statsB = await callMcpTool('world_stats', { worldId: b.project.id }, backend)
    expect(statsA.isError).toBeUndefined()
    expect(JSON.parse(statsA.content[0].text).startYear).toBe(10)
    expect(JSON.parse(statsB.content[0].text).startYear).toBe(100)

    const beforeCfg = (await orch.loadWorld(a.project.id)).project.config
    const okCfg = await callMcpTool('world_config_update', {
      worldId: a.project.id,
      config: {
        narrativeStyle: '冷淡纪年体',
        budgets: { perYearTokens: 3000 },
        autoPause: { budget: true }
      }
    }, backend)
    expect(okCfg.isError).toBeUndefined()
    // 局部更新只能改动指定字段及其嵌套子字段，其余种子/开关/速度保持原值
    expect((await orch.loadWorld(a.project.id)).project.config).toEqual({
      ...beforeCfg,
      narrativeStyle: '冷淡纪年体',
      budgets: { ...beforeCfg.budgets, perYearTokens: 3000 },
      autoPause: { ...beforeCfg.autoPause, budget: true }
    })
    expect((await orch.loadWorld(b.project.id)).project.config.narrativeStyle).not.toBe('冷淡纪年体')

    for (const bad of [{ startYear: 999 }, { rerollCount: 42 }, { unknownField: 1 }, { budgets: { unknown: 1 } }]) {
      const rejected = await callMcpTool('world_config_update', { worldId: a.project.id, config: bad }, backend)
      expect(rejected.isError, JSON.stringify(bad)).toBe(true)
    }
    expect((await orch.loadWorld(a.project.id)).project.config.startYear).toBe(10)
    expect((await orch.loadWorld(a.project.id)).project.config.rerollCount).toBe(0)

    const advanced = await callMcpTool('world_advance', { worldId: a.project.id, years: 2 }, backend)
    expect(advanced.isError).toBeUndefined()
    expect(advanced.content[0].text).toBe('11')
    expect((await orch.loadWorld(a.project.id)).project.frontier).toBe(11)
    expect((await orch.loadWorld(b.project.id)).project.frontier).toBe(99)
  })

  it('运行中禁止删除世界，实时运行中删除会先落盘实时状态再清理目录', async () => {
    const a = await createSample('删除甲', { startYear: 10 })
    let deleteSettled = false
    let deleteError: unknown
    emitHook = (event) => {
      if (event.type === 'sim:progress' && event.runState === 'running' && !deleteSettled) {
        deleteSettled = true
        orch.deleteWorld(a.project.id).catch((e) => { deleteError = e })
      }
    }
    await orch.fastForward(a.project.id, 20)
    expect(deleteError).toBeInstanceOf(Error)
    expect((deleteError as Error).message).toContain('请先暂停或取消模拟后再删除世界')
    expect((await orch.loadWorld(a.project.id)).project.frontier).toBeGreaterThanOrEqual(9)

    const b = await createSample('删除乙', { startYear: 30, liveSpeed: 5_256_000 })
    await orch.startLive(b.project.id)
    await waitFor(() => pushes.some((e) => e.type === 'world:updated' && e.reason === 'live:year'))
    await orch.deleteWorld(b.project.id)
    expect(orch.getLiveView(b.project.id)).toBeNull()
    expect((await orch.listWorlds()).some((w) => w.id === b.project.id)).toBe(false)
    await expect(orch.loadWorld(b.project.id)).rejects.toThrow('project.json 缺失或损坏')
  })
})

describe('导出/导入/回退/实时/崩溃恢复的完整数据流转', () => {
  it('导出世界包 → 删除 → 导入 → 回退 → 实时重启后配置、统计、快照与连续坐标完整闭环', async () => {
    const b = await createSample('闭环世界', { startYear: 40, seed: 'loop-seed', liveSpeed: 60 })
    const id = b.project.id
    await orch.fastForward(id, 43)
    const applied = await orch.enqueueDivine(id, '从此此界禁止斗法')
    expect(applied.applied).toBe(true)
    await orch.startLive(id, 5_256_000)
    await waitFor(() => pushes.some((e) => e.type === 'world:updated' && e.reason === 'live:year'))
    await orch.stopLive(id)

    const before = await orch.loadWorld(id)
    const bundle = await orch.exportWorld(id)
    expect(bundle.format).toBe('worldweaver-bundle')
    await orch.deleteWorld(id)
    const importedId = await orch.importWorld(bundle)
    expect(importedId).toBe(id)
    const restored = await orch.loadWorld(id)
    expect(restored.project.frontier).toBe(before.project.frontier)
    expect(restored.project.config).toEqual(before.project.config)
    expect(restored.project.stats).toEqual(before.project.stats)
    expect(restored.events).toEqual(before.events)
    expect(restored.commands).toEqual(before.commands)
    expect(restored.state).toEqual(before.state)
    expect(restored.snapshotYears).toEqual(before.snapshotYears)

    await expect(orch.importWorld(bundle)).rejects.toThrow('已存在')

    const target = 41
    const expectedHash = hashState((await orch.getSnapshot(id, target)).state)
    const rewound = await orch.rewind(id, target)
    expect(rewound.snapshotHash).toBe(expectedHash)
    expect(rewound.rerollCount).toBe(1)
    const afterRewind = await orch.loadWorld(id)
    expect(afterRewind.events.every((e) => e.year <= target)).toBe(true)
    expect(afterRewind.commands.every((c) => c.year <= target)).toBe(true)
    expect(Object.keys(afterRewind.project.stats.tokensByYear).every((y) => Number(y) <= target)).toBe(true)

    const live = await orch.startLive(id)
    expect(live.actors.length).toBe(afterRewind.state.characters.length)
    expect(live.actors.every((a) => Number.isFinite(a.x) && Number.isFinite(a.y))).toBe(true)
    await orch.stopLive(id)
    expect(await orch.advance(id, 1)).toBe(target + 2)
  })

  it('崩溃残留未来日志/快照时，只读回看、崩溃恢复与回退各自按不变式处理', async () => {
    const b = await createSample('恢复世界', { startYear: 10 })
    const id = b.project.id
    await orch.fastForward(id, 14)
    const snapshot12 = await orch.getSnapshot(id, 12)
    const original = await orch.loadWorld(id)

    const dir = join(root, 'worlds', id)
    const projPath = join(dir, 'project.json')
    const meta = ProjectMetaSchema.parse(JSON.parse(await readFile(projPath, 'utf8')))
    const futureEvent = { ...original.events[0], id: 'evt_future_crash', year: 15, sequence: 9999 }
    await appendFile(join(dir, 'events.jsonl'), `${JSON.stringify(futureEvent)}\n`, 'utf8')
    await writeFile(join(dir, 'snapshots', '15.json'), JSON.stringify({
      year: 15, eventCursor: 9999, rngState: '', stateHash: 'deadbeef', state: original.state
    }), 'utf8')
    await writeJsonAtomicCompat(projPath, { ...meta, frontier: 15 })

    // 只读回看不受崩溃残留影响
    expect((await orch.getSnapshot(id, 12)).stateHash).toBe(snapshot12.stateHash)

    const recovered = await orch.loadWorld(id)
    expect(recovered.recoveryNote).toContain('恢复到第 14 年末')
    expect(recovered.recoveryNote).toContain('已清除未提交年份残留的事件与神谕记录')
    expect(recovered.recoveryNote).toContain('已清除未提交年份的残留快照')
    expect(recovered.project.frontier).toBe(14)
    expect(recovered.events.every((e) => e.year <= 14)).toBe(true)
    expect(recovered.snapshotYears.every((y) => y <= 14)).toBe(true)
    expect(pushes.some((e) => e.type === 'world:updated' && e.reason === 'recovery')).toBe(true)

    const rewound = await orch.rewind(id, 12)
    expect(rewound.snapshotHash).toBe(snapshot12.stateHash)
    expect((await orch.loadWorld(id)).events.filter((e) => e.year <= 12))
      .toEqual(original.events.filter((e) => e.year <= 12))
  })
})

async function writeJsonAtomicCompat(path: string, data: unknown): Promise<void> {
  const { writeJsonAtomic } = await import('../../src/main/storage/atomic')
  await writeJsonAtomic(path, data)
}
