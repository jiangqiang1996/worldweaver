import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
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
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { deriveYearRng } = await import('../../src/shared/rng')
const { hashState } = await import('../../src/shared/hash')

const NO_PAUSE = { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }

let root: string
let orch: SimulationOrchestrator
let pushes: PushEvent[]
let emitHook: ((event: PushEvent) => void) | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-config-flow-'))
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

async function createSample(config: Record<string, unknown> = {}, setting = defaultSetting()) {
  return orch.createWorld({
    name: '配置联动世界',
    setting,
    characters: sampleCharacterTexts().map((raw) => ({ raw })),
    config: { seed: 'flow-seed', autoPause: NO_PAUSE, ...config }
  })
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('等待条件超时')
}

describe('预算 × 自动暂停 × 统计账本交叉矩阵', () => {
  it('hardStop 与 autoPause.budget 两者同时开启才熔断，年度/总量上限各自精确触发', async () => {
    const cases = [
      { name: '年度上限+双开', budgets: { perYearTokens: 0, totalTokens: 5_000_000, hardStop: true }, autoPause: { ...NO_PAUSE, budget: true }, expectPause: true, expectMsg: '年度 token 预算触顶' },
      { name: '年度上限+关闭autoPause.budget', budgets: { perYearTokens: 0, totalTokens: 5_000_000, hardStop: true }, autoPause: NO_PAUSE, expectPause: false },
      { name: '年度上限+关闭hardStop', budgets: { perYearTokens: 0, totalTokens: 5_000_000, hardStop: false }, autoPause: { ...NO_PAUSE, budget: true }, expectPause: false },
      { name: '总量上限+双开', budgets: { perYearTokens: 1_000_000, totalTokens: 0, hardStop: true }, autoPause: { ...NO_PAUSE, budget: true }, expectPause: true, expectMsg: '总 token 预算触顶' }
    ]
    for (const [i, c] of cases.entries()) {
      const b = await createSample({ startYear: 100, seed: `budget-${i}`, budgets: c.budgets, autoPause: c.autoPause })
      const id = b.project.id
      const reached = await orch.fastForward(id, 103)
      const status = orch.getRunStatus(id)
      const loaded = await orch.loadWorld(id)
      expect(reached, c.name).toBe(c.expectPause ? 100 : 103)
      expect(status.runState, c.name).toBe(c.expectPause ? 'paused' : 'idle')
      if (c.expectPause) expect(status.lastMessage).toContain(c.expectMsg)
      expect(loaded.project.frontier, c.name).toBe(reached)
      expect(Object.values(loaded.project.stats.eventsByYear).reduce((a, n) => a + n, 0), c.name).toBe(loaded.events.length)
      expect(loaded.snapshotYears.at(-1)).toBe(reached)
    }
  })

  it('入队神谕无条件在年份边界暂停，不受 autoPause.divine=false 抑制；回退后恢复运行态', async () => {
    const b = await createSample({
      startYear: 100,
      autoPause: { ...NO_PAUSE, divine: false }
    })
    const id = b.project.id
    let enqueued = false
    emitHook = (event) => {
      if (event.type === 'sim:progress' && event.runState === 'running' && !enqueued) {
        enqueued = true
        void orch.enqueueDivine(id, '从此此界禁止斗法')
      }
    }
    const reached = await orch.fastForward(id, 104)
    expect(enqueued).toBe(true)
    const after = await orch.loadWorld(id)
    const cmd = after.commands.find((c) => c.rawText === '从此此界禁止斗法')
    expect(cmd?.status).toBe('applied')
    expect(cmd?.year).toBe(reached)
    expect(orch.getRunStatus(id).runState).toBe('paused')
    expect(after.state.rules.some((r) => r.includes('【神谕】从此此界禁止斗法'))).toBe(true)

    await orch.rewind(id, reached - 1)
    expect(orch.getRunStatus(id).runState).toBe('idle')
    expect((await orch.loadWorld(id)).commands.some((c) => c.rawText === '从此此界禁止斗法')).toBe(false)
  })
})

describe('liveSpeed × 实时跨年 × 统计账本 × 暂停/调速持久化', () => {
  it('live_start 显式速度仅作用于运行时，live_speed 才写回配置并在重启实时模拟后恢复', async () => {
    const b = await createSample({ startYear: 100, liveSpeed: 60 })
    const id = b.project.id
    const started = await orch.startLive(id, 1440)
    expect(started.speed).toBe(1440)
    expect((await orch.loadWorld(id)).project.config.liveSpeed).toBe(60)

    const changed = await orch.setLiveSpeed(id, 43_200)
    expect(changed?.speed).toBe(43_200)
    expect((await orch.loadWorld(id)).project.config.liveSpeed).toBe(43_200)

    await orch.stopLive(id)
    const resumed = await orch.startLive(id)
    expect(resumed.speed).toBe(43_200)
    expect(resumed.clock.year).toBe(101)

    const clamped = await orch.setLiveSpeed(id, -10)
    expect(clamped?.speed).toBe(60)
    expect((await orch.loadWorld(id)).project.config.liveSpeed).toBe(60)
    await orch.setLiveSpeed(id, Number.POSITIVE_INFINITY)
    expect((await orch.loadWorld(id)).project.config.liveSpeed).toBe(60)
    await orch.stopLive(id)
  })

  it('实时跨年结算把对白与年度事件统一计入同一前沿年份，事件游标与统计账本严格一致', async () => {
    const b = await createSample({ startYear: 100, liveSpeed: 5_256_000 })
    const id = b.project.id
    const startYear = b.project.frontier // 99
    await orch.startLive(id)
    expect(orch.getLiveView(id)?.clock.year).toBe(startYear + 1)

    // 10 年/秒，100ms tick 约推进 1 年；通过推送事件等待跨年提交完成，避免在事务中途并发 loadWorld
    await waitFor(() => pushes.some((e) => e.type === 'world:updated' && e.reason === 'live:year'))
    expect((await orch.getLiveView(id))?.clock.year).toBeGreaterThan(startYear + 1)
    await orch.stopLive(id)

    const after = await orch.loadWorld(id)
    expect(after.recoveryNote).toBeUndefined()
    expect(after.project.frontier).toBeGreaterThan(startYear + 1)
    expect(pushes.some((e) => e.type === 'world:updated' && e.reason === 'live:year')).toBe(true)
    expect(pushes.some((e) => e.type === 'sim:progress' && e.runState === 'running' && e.worldId === id)).toBe(true)

    const stats = after.project.stats
    expect(after.events.every((e) => e.year <= after.project.frontier)).toBe(true)
    expect(after.events.every((e, i) => i === 0 || e.sequence > after.events[i - 1].sequence)).toBe(true)
    expect(after.events.at(-1)?.sequence).toBe(
      Math.max(...after.events.map((e) => e.sequence), ...after.commands.map(() => 0))
    )
    const sumTokens = Object.values(stats.tokensByYear).reduce((a, n) => a + n, 0)
    const sumCalls = Object.values(stats.callsByYear).reduce((a, n) => a + n, 0)
    const sumEvents = Object.values(stats.eventsByYear).reduce((a, n) => a + n, 0)
    expect(stats.totalTokens).toBe(sumTokens)
    expect(stats.totalCalls).toBe(sumCalls)
    expect(sumEvents).toBe(after.events.length)
    expect(after.snapshotYears).toContain(after.project.frontier)
    const snap = await orch.getSnapshot(id, after.project.frontier)
    expect(snap.stateHash).toBe(hashState(after.state))
    expect(snap.eventCursor).toBe(after.events.at(-1)?.sequence)
  })
})

describe('rerollBehavior × rewind × 重采样随机流', () => {
  it('rerollToFrontier 回退后自动重演到原前沿，历史不变而未来重新派生，统计同步截断', async () => {
    const b = await createSample({
      startYear: 50, seed: 'reroll-seed',
      rerollBehavior: 'rerollToFrontier'
    })
    const id = b.project.id
    await orch.fastForward(id, 54)
    const before = await orch.loadWorld(id)
    const beforeHash = hashState((await orch.getSnapshot(id, 52)).state)

    // 只读回看不截断未来、不改动前沿与统计
    const peek = await orch.getSnapshot(id, 52)
    expect(peek.year).toBe(52)
    expect((await orch.loadWorld(id)).project.frontier).toBe(54)

    const rerolled = await orch.rewind(id, 52)
    expect(rerolled.oldFrontier).toBe(54)
    expect(rerolled.frontier).toBe(54)
    expect(rerolled.rerolledTo).toBe(54)
    expect(rerolled.rerollCount).toBe(1)
    expect(rerolled.snapshotHash).toBe(beforeHash)

    const after = await orch.loadWorld(id)
    expect(after.project.config.rerollCount).toBe(1)
    expect(after.project.config.rerollSalt).toBeTruthy()
    expect(after.project.config.seed).toBe('reroll-seed')
    expect(after.events.filter((e) => e.year <= 52)).toEqual(before.events.filter((e) => e.year <= 52))
    expect(deriveYearRng('reroll-seed', 53, 1, after.project.config.rerollSalt).getState())
      .not.toBe(deriveYearRng('reroll-seed', 53, 0, '').getState())

    // 关闭自动重演的回退应真实停在过去年份并清除未来统计
    const manual = await orch.rewind(id, 52, { rerollToFrontier: false })
    expect(manual.frontier).toBe(52)
    expect(manual.rerollCount).toBe(2)
    const truncated = await orch.loadWorld(id)
    expect(truncated.project.frontier).toBe(52)
    expect(truncated.events.every((e) => e.year <= 52)).toBe(true)
    expect(Object.keys(truncated.project.stats.tokensByYear).every((y) => Number(y) <= 52)).toBe(true)
    expect(truncated.snapshotYears.every((y) => y <= 52)).toBe(true)
    expect(truncated.project.stats.totalTokens)
      .toBe(Object.values(truncated.project.stats.tokensByYear).reduce((a, n) => a + n, 0))
    await expect(orch.rewind(id, 49)).rejects.toThrow('起始年')
    expect((await orch.updateConfig(id, { rerollBehavior: 'stay' })).rerollBehavior).toBe('stay')
  })
})

describe('startYear 基线 × 神谕提前生效 × 实时首年', () => {
  it('setting.calendar.startYear 决定起始年与前沿，未开演时的神谕推进到起始年并留痕', async () => {
    const setting = defaultSetting()
    setting.calendar.startYear = 200
    const b = await createSample({}, setting)
    const id = b.project.id
    expect(b.project.startYear).toBe(200)
    expect(b.project.config.startYear).toBe(200)
    expect(b.project.frontier).toBe(199)
    expect((await orch.listWorlds()).find((w) => w.id === id)?.startYear).toBe(200)
    await expect(orch.rewind(id, 199)).rejects.toThrow('起始年')

    const res = await orch.enqueueDivine(id, '从此此界禁止斗法')
    expect(res.applied).toBe(true)
    const after = await orch.loadWorld(id)
    expect(after.project.frontier).toBe(200)
    const cmd = after.commands.find((c) => c.rawText === '从此此界禁止斗法')
    expect(cmd?.year).toBe(200)
    expect(cmd?.status).toBe('applied')
    expect(after.events.find((e) => e.source === 'divine')?.year).toBe(200)
    expect(after.snapshotYears).toContain(200)

    const live = await orch.startLive(id)
    expect(live.clock.year).toBe(201)
    await orch.stopLive(id)

    const override = defaultSetting()
    override.calendar.startYear = 200
    const explicit = await createSample({ startYear: 300 }, override)
    expect(explicit.project.startYear).toBe(300)
    expect(explicit.project.frontier).toBe(299)
  })
})

describe('实时模拟 × 神谕 × 年度事务的连续数据流转', () => {
  it('实时运行中下达神谕先落盘实时事件，再在当前前沿权威生效且序号连续', async () => {
    const b = await createSample({ startYear: 100, liveSpeed: 5_256_000 })
    const id = b.project.id
    await orch.startLive(id)
    await waitFor(() => pushes.some((e) => e.type === 'world:updated' && e.reason === 'live:year'))

    const divine = await orch.enqueueDivine(id, '从此此界禁止斗法')
    expect(divine.applied).toBe(true)
    expect(orch.getLiveView(id)).toBeNull()
    const afterDivine = await orch.loadWorld(id)
    expect(afterDivine.state.rules.some((r) => r.includes('【神谕】从此此界禁止斗法'))).toBe(true)
    expect(afterDivine.events.at(-1)?.source).toBe('divine')
    expect(afterDivine.events.at(-1)?.year).toBe(afterDivine.project.frontier)
    expect(afterDivine.recoveryNote).toBeUndefined()

    const frontier = afterDivine.project.frontier
    const cursor = afterDivine.events.at(-1)?.sequence ?? 0
    expect(await orch.advance(id, 1)).toBe(frontier + 1)
    const final = await orch.loadWorld(id)
    expect(final.project.frontier).toBe(frontier + 1)
    expect(final.events.slice(0, afterDivine.events.length)).toEqual(afterDivine.events)
    expect(final.events.slice(afterDivine.events.length).every((e) => e.sequence > cursor)).toBe(true)
    expect((await orch.getSnapshot(id, final.project.frontier)).eventCursor)
      .toBe(final.events.at(-1)?.sequence)
  })
})
