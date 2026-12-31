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

  it('快进超过 500 年时不静默截断，完整推进至目标年份', { timeout: 120_000 }, async () => {
    const b = await createSample()
    const target = b.project.frontier + 505
    const reached = await orch.fastForward(b.project.id, target)
    expect(reached).toBe(target)
    const after = await orch.loadWorld(b.project.id)
    expect(after.project.frontier).toBe(target)
    expect(after.snapshotYears.at(-1)).toBe(target)
    expect(after.snapshotYears.length).toBe(506)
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

  it('私密神谕只向知情角色注入记忆与心性，落盘与回退保持一致', async () => {
    const b = await orch.createWorld({
      name: '认知边界世界', setting: defaultSetting(),
      characters: [
        {
          raw: '张三，男，三十岁，青云宗大弟子，内心向善',
          character: {
            id: 'c_a', name: '张三', definitionRaw: '张三，男，三十岁，青云宗大弟子',
            profile: { gender: '男', age: 30, identity: '青云宗大弟子' },
            personality: ['沉稳'], mindset: '心存善念', goals: [],
            abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
            state: { alive: true, tags: [] }, memory: { knownEventIds: [], privateNotes: [], summary: '' },
            agent: { enabled: true, importance: 'major' },
            lineage: { parentIds: ['c_father'], childIds: [], generation: 2 },
            affiliationId: 'f_1', locationRegionId: 'r_1'
          }
        },
        {
          raw: '张老汉，男，六十岁，张三之父',
          character: {
            id: 'c_father', name: '张老汉', definitionRaw: '张老汉，张三之父',
            profile: { gender: '男', age: 60, identity: '张三之父' },
            personality: [], mindset: '', goals: [],
            abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
            state: { alive: true, tags: [] }, memory: { knownEventIds: [], privateNotes: [], summary: '' },
            agent: { enabled: false, importance: 'minor' },
            lineage: { parentIds: [], childIds: ['c_a'], generation: 1 },
            affiliationId: 'f_1', locationRegionId: 'r_1'
          }
        },
        {
          raw: '李四，女，二十五岁，青云宗弟子',
          character: {
            id: 'c_b', name: '李四', definitionRaw: '李四，青云宗弟子',
            profile: { gender: '女', age: 25, identity: '青云宗弟子' },
            personality: [], mindset: '', goals: [],
            abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
            state: { alive: true, tags: [] }, memory: { knownEventIds: [], privateNotes: [], summary: '' },
            agent: { enabled: true, importance: 'normal' },
            lineage: { parentIds: [], childIds: [], generation: 2 },
            affiliationId: 'f_1', locationRegionId: 'r_1'
          }
        }
      ],
      config: {
        startYear: 100, seed: 'secret-seed',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
    const id = b.project.id
    await orch.fastForward(id, 101)
    const res = await orch.enqueueDivine(id, '张三的父亲张老汉昨夜离世，此事仅张三一人知晓，张三内心变坏')
    expect(res.applied, res.message).toBe(true)

    const after = await orch.loadWorld(id)
    const a = after.state.characters.find(c => c.id === 'c_a')!
    const father = after.state.characters.find(c => c.id === 'c_father')!
    const other = after.state.characters.find(c => c.id === 'c_b')!
    expect(father.state.alive).toBe(false)
    expect(a.memory.privateNotes.join(' ')).toContain('父亲')
    expect(a.mindset).toContain('内心变坏')
    expect(a.moral).toBe('evil')
    expect(other.memory.privateNotes).toEqual([])
    const divineEvent = after.events.find(e => e.source === 'divine')!
    expect(divineEvent.visibility).toBe('private')
    expect(divineEvent.participantIds).toEqual(['c_a'])
    expect(other.memory.knownEventIds).not.toContain(divineEvent.id)
    expect(a.memory.knownEventIds).toContain(divineEvent.id)
    expect(hashState(after.state)).toBe((await orch.getSnapshot(id, after.project.frontier)).stateHash)

    await orch.rewind(id, 100)
    const undone = await orch.loadWorld(id)
    expect(undone.state.characters.find(c => c.id === 'c_father')?.state.alive).toBe(true)
    expect(undone.state.characters.find(c => c.id === 'c_a')?.memory.privateNotes).toEqual([])
    expect(undone.commands.some(c => c.rawText.includes('仅张三一人知晓'))).toBe(false)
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

  it('配置更新校验：禁止修改起始年与重演计数，并拒绝非法配置', async () => {
    const b = await createSample()
    const id = b.project.id
    await expect(orch.updateConfig(id, { startYear: 101 })).rejects.toThrow('起始年份')
    await expect(orch.updateConfig(id, { rerollCount: 3 })).rejects.toThrow('重演计数')
    await expect(orch.updateConfig(id, { liveSpeed: -1 })).rejects.toThrow()
    const updated = await orch.updateConfig(id, { liveSpeed: 120 })
    expect(updated.liveSpeed).toBe(120)
    expect((await orch.loadWorld(id)).project.config.liveSpeed).toBe(120)
  })

  it('世界清单角色数与严格世界包导入校验', async () => {
    const b = await createSample()
    const id = b.project.id
    const list = await orch.listWorlds()
    expect(list).toHaveLength(1)
    expect(list[0].characterCount).toBe(3)

    const bundle = await orch.exportWorld(id)
    await expect(orch.importWorld({ ...bundle, schemaVersion: 999 })).rejects.toThrow('版本不受支持')
    await expect(orch.importWorld({ ...bundle, project: { ...(bundle.project as Record<string, unknown>), id: 'w_bad_events' }, events: [{ id: 'bad' }] })).rejects.toThrow('events[0]')
    await expect(orch.importWorld({ ...bundle, project: { ...(bundle.project as Record<string, unknown>), id: 'w_no_snap' }, snapshots: [] })).rejects.toThrow('缺少前沿')
    const badHash = { ...bundle, project: { ...(bundle.project as Record<string, unknown>), id: 'w_bad_hash' } }
    const frontierYear = (bundle.project as Record<string, unknown>).frontier
    const snapshots = (bundle.snapshots as Array<Record<string, unknown>>).map((s) =>
      s.year === frontierYear ? { ...s, stateHash: 'deadbeef' } : s
    )
    await expect(orch.importWorld({ ...badHash, snapshots })).rejects.toThrow('状态哈希不一致')
    const imported = await orch.importWorld({ ...bundle, project: { ...(bundle.project as Record<string, unknown>), id: 'w_imported' } })
    expect(imported).toBe('w_imported')
    expect((await orch.loadWorld(imported)).state.characters).toHaveLength(3)
  })

  it('崩溃恢复清理完整未来日志行、未来神谕与未来快照', async () => {
    const b = await createSample()
    const id = b.project.id
    await orch.fastForward(id, 103)
    const atomic = await import('../../src/main/storage/atomic')
    const projFile = join(root, 'worlds', id, 'project.json')
    const meta = ProjectMetaSchema.parse(JSON.parse(await readFile(projFile, 'utf8')))
    const lastEvent = JSON.parse((await readFile(join(root, 'worlds', id, 'events.jsonl'), 'utf8')).trim().split('\n').pop()!)
    await appendFile(join(root, 'worlds', id, 'events.jsonl'), JSON.stringify({ ...lastEvent, id: 'evt_future', year: 104 }) + '\n', 'utf8')
    await appendFile(join(root, 'worlds', id, 'divine.jsonl'), JSON.stringify({ id: 'cmd_future', rawText: '未来神谕', year: 104, createdAt: new Date().toISOString(), status: 'pending', eventIds: [] }) + '\n', 'utf8')
    await atomic.writeJsonAtomic(projFile, { ...meta, frontier: 105 })
    await atomic.writeJsonAtomic(join(root, 'worlds', id, 'snapshots', '104.json'), { year: 104, stateHash: 'deadbeef', state: {} })
    const recovered = await orch.loadWorld(id)
    expect(recovered.project.frontier).toBe(103)
    expect(recovered.events.every(e => e.year <= 103)).toBe(true)
    expect(recovered.commands.every(c => c.year <= 103)).toBe(true)
    expect(recovered.snapshotYears).not.toContain(104)
    expect(recovered.recoveryNote).toContain('未提交年份')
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
