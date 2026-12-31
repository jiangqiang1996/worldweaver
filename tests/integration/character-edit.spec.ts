import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SimulationOrchestrator } from '../../src/main/simulation/orchestrator'

const state = { root: '' }
vi.mock('electron', () => ({
  app: { getPath: () => state.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.from(''),
    decryptString: () => ''
  }
}))

const { SimulationOrchestrator: OrchestratorClass } = await import('../../src/main/simulation/orchestrator')
const { defaultSetting } = await import('../../src/shared/engine/defaults')
const { hashState } = await import('../../src/shared/hash')
const { createMcpBackend } = await import('../../src/main/mcp/adapter')
const { callMcpTool } = await import('../../src/main/mcp/tools')

let root: string
let orch: SimulationOrchestrator
const pushes: unknown[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-char-'))
  state.root = root
  pushes.length = 0
  orch = new OrchestratorClass(root, (e) => pushes.push(e))
  await orch.init()
})
afterEach(async () => {
  await orch.dispose()
  await rm(root, { recursive: true, force: true })
})

async function createWorld() {
  return orch.createWorld({
    name: '角色编辑世界',
    setting: defaultSetting(),
    characters: [{
      raw: '张三，男，三十岁，青云宗大弟子，寿元四十载，性格沉稳，目标是精进修为。',
      character: {
        id: 'c_1', name: '张三', definitionRaw: '张三，男，三十岁，青云宗大弟子，寿元四十载',
        profile: { gender: '男', age: 30, birthYear: 70, identity: '青云宗大弟子' },
        personality: ['沉稳'], goals: [{ text: '精进修为', priority: 1 }],
        abilities: { realmIndex: 0, skills: [] }, inventoryItemIds: [], relations: {},
        state: { alive: true, lifespanYears: 40, tags: [] },
        memory: { knownEventIds: [], privateNotes: [], summary: '' },
        agent: { enabled: true, importance: 'major', temperature: 0.35 },
        lineage: { parentIds: [], childIds: [], generation: 1 },
        affiliationId: 'f_1', locationRegionId: 'r_1'
      }
    }],
    config: {
      startYear: 100, seed: 'edit-seed',
      autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    }
  })
}

describe('角色配置与温度、已故锁定', () => {
  it('创建世界保留角色 Agent 温度；编辑在世角色同步前沿快照与状态哈希', async () => {
    const created = await createWorld()
    const id = created.project.id
    expect(created.state.characters[0].agent.temperature).toBe(0.35)

    await orch.advance(id, 2)
    const updated = await orch.updateCharacter(id, 'c_1', {
      name: '张三改',
      profile: { identity: '青云宗长老' },
      agent: { temperature: 1.25, importance: 'normal' }
    })
    expect(updated.name).toBe('张三改')
    expect(updated.agent.temperature).toBe(1.25)
    expect(updated.profile.identity).toBe('青云宗长老')
    expect(updated.state.alive).toBe(true)

    const reloaded = await orch.loadWorld(id)
    expect(reloaded.state.characters[0].agent.temperature).toBe(1.25)
    const snap = await orch.getSnapshot(id, reloaded.project.frontier)
    expect(snap.stateHash).toBe(hashState(reloaded.state))
    expect(snap.state.characters[0].agent.temperature).toBe(1.25)
    expect(pushes.some((p) => (p as { reason?: string }).reason === 'character')).toBe(true)
  })

  it('寿元耗尽后角色置为已故，编辑请求被后端拒绝', async () => {
    const created = await createWorld()
    const id = created.project.id
    await orch.advance(id, 11) // 起始 30 岁，寿元 40，第 110 年坐化
    const dead = (await orch.loadWorld(id)).state.characters.find((c) => c.id === 'c_1')!
    expect(dead.state.alive).toBe(false)
    expect(dead.state.deathYear).toBe(110)
    expect(dead.state.deathCause).toBe('寿元耗尽')
    await expect(orch.updateCharacter(id, 'c_1', { name: '不该生效' }))
      .rejects.toThrow('已故角色不可编辑')
    expect((await orch.loadWorld(id)).state.characters[0].name).toBe('张三')
  })

  it('MCP world_character_update 支持温度配置，拒绝未知字段与已故角色', async () => {
    const created = await createWorld()
    const id = created.project.id
    const backend = createMcpBackend(() => orch)
    const ok = await callMcpTool('world_character_update', {
      worldId: id, characterId: 'c_1',
      patch: { agent: { temperature: 0.15 }, personality: ['沉稳', '护短'] }
    }, backend)
    expect(ok.isError).toBeFalsy()
    expect((await orch.loadWorld(id)).state.characters[0].agent.temperature).toBe(0.15)

    const bad = await callMcpTool('world_character_update', {
      worldId: id, characterId: 'c_1', patch: { state: { alive: false } }
    }, backend)
    expect(bad.isError).toBe(true)
    expect((await orch.loadWorld(id)).state.characters[0].state.alive).toBe(true)
  })

  it('角色设定与 MCP 均支持改写内心想法与善恶倾向，并同步前沿快照', async () => {
    const created = await createWorld()
    const id = created.project.id
    const updated = await orch.updateCharacter(id, 'c_1', {
      mindset: '内心变坏，暗中算计同门以夺镇山印',
      moral: 'evil'
    })
    expect(updated.mindset).toContain('内心变坏')
    expect(updated.moral).toBe('evil')

    const backend = createMcpBackend(() => orch)
    const ok = await callMcpTool('world_character_update', {
      worldId: id, characterId: 'c_1',
      patch: { mindset: '幡然悔悟，决意守护宗门', moral: 'good' }
    }, backend)
    expect(ok.isError).toBeFalsy()
    const reloaded = await orch.loadWorld(id)
    expect(reloaded.state.characters[0].mindset).toContain('幡然悔悟')
    expect(reloaded.state.characters[0].moral).toBe('good')
    const snap = await orch.getSnapshot(id, reloaded.project.frontier)
    expect(snap.stateHash).toBe(hashState(reloaded.state))
    expect(snap.state.characters[0].moral).toBe('good')
  })
})
