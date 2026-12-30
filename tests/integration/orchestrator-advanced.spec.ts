import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator } from '../../src/main/simulation/orchestrator'

const state = { root: '' }
vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { writeJsonAtomic } = await import('../../src/main/storage/atomic')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { ProjectMetaSchema } = await import('../../src/shared/schema')

let root: string
let orch: SimulationOrchestrator
let emitHook: ((event: any) => void) | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-adv-'))
  state.root = root
  emitHook = undefined
  orch = new OrchestratorClass(root, (event) => emitHook?.(event))
  await orch.init()
})
afterEach(async () => {
  await orch.dispose()
  await rm(root, { recursive: true, force: true })
})

async function createSample(config: Record<string, unknown> = {}) {
  return orch.createWorld({
    name: '高级编排测试', setting: defaultSetting(),
    characters: sampleCharacterTexts().map((raw) => ({ raw })),
    config: { startYear: 100, seed: 'adv-seed', ...config }
  })
}

describe('编排器预算熔断、神谕队列与崩溃统计恢复', () => {
  it('年度预算硬熔断在年度事务完成后立即暂停，已提交年份统计完整', async () => {
    const b = await createSample({
      budgets: { perYearTokens: 0, totalTokens: 5_000_000, hardStop: true },
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: true, modelFailure: false }
    })
    const reached = await orch.fastForward(b.project.id, 105)
    expect(reached).toBe(100)
    const status = await orch.getRunStatus(b.project.id)
    expect(status.runState).toBe('paused')
    expect(status.lastMessage).toContain('年度 token 预算触顶')
    const after = await orch.loadWorld(b.project.id)
    expect(after.project.frontier).toBe(100)
    expect(after.snapshotYears).toEqual([99, 100])
    expect(after.project.stats.eventsByYear['100']).toBeDefined()
  })

  it('运行中神谕在年份边界入队并权威生效，回退到生效前完整撤销', async () => {
    const b = await createSample({
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    })
    const id = b.project.id
    let queued: { applied: boolean; queued: boolean; message: string } | undefined
    let enqueuePromise: Promise<void> | undefined
    emitHook = (event) => {
      if (event.type === 'sim:progress' && event.runState === 'running' && !enqueuePromise) {
        enqueuePromise = orch.enqueueDivine(id, '从此此界禁止斗法').then((r) => { queued = r })
      }
    }
    const frontier = await orch.fastForward(id, 103)
    expect(enqueuePromise).toBeDefined()
    expect(queued?.queued).toBe(true)
    const status = await orch.getRunStatus(id)
    const after = await orch.loadWorld(id)
    const divine = after.commands.filter((c) => c.rawText === '从此此界禁止斗法')
    expect(divine).toHaveLength(1)
    expect(divine[0].status).toBe('applied')
    // 入队神谕在下一个年份边界权威生效；未到目标年则立即自动暂停，前沿停在生效年份。
    expect(divine[0].year).toBe(frontier)
    expect(frontier).toBeGreaterThanOrEqual(102)
    expect(frontier).toBeLessThanOrEqual(103)
    expect(status.runState).toBe(frontier < 103 ? 'paused' : 'idle')
    expect(after.state.rules.some((r) => r.includes('【神谕】从此此界禁止斗法'))).toBe(true)

    await orch.rewind(id, divine[0].year - 1)
    const undone = await orch.loadWorld(id)
    expect(undone.commands.some((c) => c.rawText === '从此此界禁止斗法')).toBe(false)
    expect(undone.state.rules.some((r) => r.includes('【神谕】从此此界禁止斗法'))).toBe(false)
  })

  it('崩溃恢复截断未来日志时同步截断未来年份统计并重算总量', async () => {
    const { truncateStatsToYear } = await import('../../src/main/storage/workspace')
    const b = await createSample({
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    })
    const id = b.project.id
    await orch.fastForward(id, 103)
    const before = await orch.loadWorld(id)
    const projected = truncateStatsToYear(before.project.stats, 100)
    expect(Object.keys(projected.tokensByYear)).toEqual(['100'])
    expect(projected.totalTokens).toBe(before.project.stats.tokensByYear['100'])
    expect(projected.totalCalls).toBe(before.project.stats.callsByYear['100'])

    // 模拟未提交年份 104 的统计随崩溃残留在 project.json 中，恢复时必须截断并重算总量
    const projFile = join(root, 'worlds', id, 'project.json')
    const meta = ProjectMetaSchema.parse(JSON.parse(await readFile(projFile, 'utf8')))
    const stats = {
      totalTokens: 140,
      totalCalls: 14,
      tokensByYear: { '100': 10, '101': 20, '102': 30, '103': 40, '104': 40 },
      callsByYear: { '100': 1, '101': 2, '102': 3, '103': 4, '104': 4 },
      eventsByYear: { '100': 1, '101': 1, '102': 1, '103': 1, '104': 1 }
    }
    await writeJsonAtomic(projFile, { ...meta, frontier: 106, stats })
    await writeJsonAtomic(join(root, 'worlds', id, 'snapshots', '104.json'), { year: 104, stateHash: 'deadbeef', state: {} })
    const recovered = await orch.loadWorld(id)
    expect(recovered.project.frontier).toBe(103)
    expect(recovered.project.stats.tokensByYear['104']).toBeUndefined()
    expect(recovered.project.stats.totalTokens).toBe(100)
    expect(recovered.project.stats.totalCalls).toBe(10)
  })
})
