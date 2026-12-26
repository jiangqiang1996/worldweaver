import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, appendFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator } from '../../src/main/simulation/orchestrator'
import type { WorldEvent } from '../../src/shared/schema'

const state = { root: '' }
vi.mock('electron', () => ({
  app: {
    getPath: () => state.root,
    isPackaged: false
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.from(''),
    decryptString: () => ''
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { defaultSetting, sampleCharacterTexts } = await import('../../src/shared/engine/defaults')
const { hashState } = await import('../../src/shared/hash')
const { ProjectMetaSchema } = await import('../../src/shared/schema')

let root: string
let orch: SimulationOrchestrator
const pushes: unknown[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-test-'))
  state.root = root
  pushes.length = 0
  orch = new OrchestratorClass(root, (e) => pushes.push(e))
  await orch.init()
})
afterEach(async () => {
  await orch.dispose()
  await rm(root, { recursive: true, force: true })
})

async function createSample() {
  return orch.createWorld({
    name: '测试世界',
    setting: defaultSetting(),
    characters: sampleCharacterTexts().map(raw => ({ raw })),
    config: {
      startYear: 100,
      seed: 'test-seed',
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    }
  })
}

describe('WorldWeaver 主进程集成（离线规则引擎）', () => {
  it('AC-1 创建世界与一段话角色解析、归一化对齐', async () => {
    const b = await createSample()
    expect(b.project.frontier).toBe(99)
    expect(b.state.characters).toHaveLength(3)
    expect(b.state.regions).toHaveLength(3)
    expect(b.state.factions).toHaveLength(2)
    expect(b.state.powerSystems).toHaveLength(1)
    expect(b.state.items).toHaveLength(3)
    const zhang = b.state.characters[0]
    expect(zhang.name).toBe('张三')
    expect(zhang.profile.gender).toBe('男')
    expect(zhang.profile.age).toBe(30)
    expect(zhang.profile.birthYear).toBe(70)
    expect(zhang.affiliationId).toBe('f_1')
    expect(zhang.locationRegionId).toBe('r_1')
    expect(zhang.definitionRaw).toContain('青云宗大弟子')
  })

  it('AC-2 快进 10 年生成可读事件并可持久化重开', async () => {
    const b = await createSample()
    await orch.fastForward(b.project.id, 109)
    const after = await orch.loadWorld(b.project.id)
    expect(after.project.frontier).toBe(109)
    expect(after.events.length).toBeGreaterThan(5)
    expect(after.snapshotYears).toEqual(Array.from({ length: 11 }, (_, i) => 99 + i))
    const snap109 = JSON.parse(await readFile(join(root, 'worlds', b.project.id, 'snapshots', '109.json'), 'utf8'))
    expect(snap109.stateHash).toBe(hashState(after.state))
    expect(after.state.characters[0].profile.age).toBe(39)
  })

  it('AC-3 回退重演不变式：历史哈希不变、未来清除、重新采样无空洞', async () => {
    const b = await createSample()
    const id = b.project.id
    await orch.fastForward(id, 109)
    const before = await orch.loadWorld(id)
    const beforeEvents: WorldEvent[] = before.events.filter(e => e.year <= 104)
    const snap104 = JSON.parse(await readFile(join(root, 'worlds', id, 'snapshots', '104.json'), 'utf8'))
    const r = await orch.rewind(id, 104)
    expect(r.rerollCount).toBe(1)
    expect(r.snapshotHash).toBe(snap104.stateHash)
    const rewound = await orch.loadWorld(id)
    expect(rewound.project.frontier).toBe(104)
    expect(rewound.events.every(e => e.year <= 104)).toBe(true)
    expect(rewound.events.length).toBe(beforeEvents.length)
    expect(hashState(rewound.state)).toBe(snap104.stateHash)
    await orch.fastForward(id, 109)
    const rerolled = await orch.loadWorld(id)
    expect(rerolled.project.frontier).toBe(109)
    expect(rerolled.snapshotYears).toEqual(Array.from({ length: 11 }, (_, i) => 99 + i))
    expect(rerolled.project.config.rerollCount).toBe(1)
  })

  it('AC-4 神谕权威生效与回退撤销', async () => {
    const b = await createSample()
    const id = b.project.id
    await orch.fastForward(id, 102)
    const res = await orch.enqueueDivine(id, '天降陨石毁灭青云宗和后山禁地')
    expect(res.applied).toBe(true)
    const after = await orch.loadWorld(id)
    expect(after.state.factions.find(f => f.id === 'f_1')?.status).toBe('destroyed')
    expect(after.state.regions.find(r => r.id === 'r_2')?.status).toBe('ruined')
    expect(after.events.some(e => e.source === 'divine' && e.type === 'divine')).toBe(true)
    expect(after.commands.some(c => c.status === 'applied')).toBe(true)
    await orch.rewind(id, 101)
    const undone = await orch.loadWorld(id)
    expect(undone.state.factions.find(f => f.id === 'f_1')?.status).toBe('active')
    expect(undone.commands.every(c => c.year <= 101)).toBe(true)
  })

  it('FR-5.3 回退边界保护', async () => {
    const b = await createSample()
    await orch.fastForward(b.project.id, 101)
    await expect(orch.rewind(b.project.id, 99)).rejects.toThrow()
    await expect(orch.rewind(b.project.id, 105)).rejects.toThrow()
  })

  it('AC-6 崩溃恢复：截断尾部半行与未提交年份', async () => {
    const b = await createSample()
    const id = b.project.id
    await orch.fastForward(id, 103)
    const evFile = join(root, 'worlds', id, 'events.jsonl')
    await appendFile(evFile, '{"id":"evt_broken","half":', 'utf8')
    const projFile = join(root, 'worlds', id, 'project.json')
    const meta = ProjectMetaSchema.parse(JSON.parse(await readFile(projFile, 'utf8')))
    await import('../../src/main/storage/atomic').then(m => m.writeJsonAtomic(projFile, { ...meta, frontier: 105 }))
    await import('../../src/main/storage/atomic').then(m => m.writeJsonAtomic(join(root, 'worlds', id, 'snapshots', '104.json'), { year: 104, stateHash: 'deadbeef', state: {} }))
    const recovered = await orch.loadWorld(id)
    expect(recovered.project.frontier).toBe(103)
    expect(recovered.recoveryNote).toBeTruthy()
    expect(recovered.events.every(e => e.year <= 103)).toBe(true)
  })

  it('上帝视角实时模拟：启动、调速、行动/对话落盘、暂停与回退协同', async () => {
    const b = await createSample()
    const id = b.project.id
    const frame = await orch.startLive(id, 43200) // 1 月 / 秒
    expect(frame.running).toBe(true)
    expect(frame.actors).toHaveLength(3)
    expect(frame.regions.every((r) => typeof r.x === 'number')).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 1400))
    const mid = orch.getLiveView(id)!
    expect(mid.clock.totalMinutes).toBeGreaterThan(1000)
    expect(mid.stats.totalActivities).toBeGreaterThan(0)
    expect(mid.stats.totalDialogues).toBeGreaterThan(0)

    const paused = await orch.pauseLive(id)
    expect(paused?.running).toBe(false)
    const slowed = await orch.setLiveSpeed(id, 60)
    expect(slowed?.speed).toBe(60)

    const reloaded = await orch.loadWorld(id)
    expect(reloaded.state.characters.every((c) => !!c.position && !!c.activity)).toBe(true)
    expect(reloaded.events.some((e) => !!e.dateLabel)).toBe(true)
    expect(pushes.some((p: any) => p.type === 'live:frame')).toBe(true)

    await orch.stopLive(id)
    await orch.fastForward(id, 101)
    await orch.rewind(id, 100)
    expect((await orch.loadWorld(id)).project.frontier).toBe(100)
  })
})
