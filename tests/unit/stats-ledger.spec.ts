import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitYear, createWorld, loadWorld, persistRewind } from '../../src/main/storage/workspace'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { createProject } from '../../src/shared/engine/world'
import { ProjectMetaSchema, WorldEventSchema, WorldStateSchema, type WorldEvent } from '../../src/shared/schema'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-ledger-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeInitialWorld(id = 'w_ledger') {
  const setting = defaultSetting()
  const project = createProject({
    id, name: '账本世界', setting, characters: [],
    config: { startYear: 100, seed: 'ledger' }, startYear: 100,
    nowIso: '2026-01-01T00:00:00.000Z'
  })
  const { state: initialState, ...meta } = project
  return { project: ProjectMetaSchema.parse(meta), state: WorldStateSchema.parse(initialState) }
}

function makeEvents(year: number, count: number, startSequence = 1): WorldEvent[] {
  return Array.from({ length: count }, (_, i) =>
    WorldEventSchema.parse({
      id: `ev_${year}_${startSequence + i}`,
      worldId: 'w_ledger',
      year,
      sequence: startSequence + i,
      type: 'action',
      title: `第 ${year} 年事件 ${i + 1}`
    })
  )
}

describe('年度统计账本：单一提交点与回退截断', () => {
  it('commitYear 精确累加各年 token/调用/事件统计且返回落盘元数据', async () => {
    const { project, state } = makeInitialWorld()
    await createWorld(root, project)
    let current = project
    const yearly = [
      { year: 101, tokens: 12, calls: 2, events: 1 },
      { year: 102, tokens: 30, calls: 3, events: 2 },
      { year: 103, tokens: 8, calls: 1, events: 0 }
    ]
    for (const row of yearly) {
      current = await commitYear(root, 'w_ledger', {
        project: { ...current, frontier: row.year },
        state,
        events: makeEvents(row.year, row.events),
        commands: [],
        rngState: '123',
        tokensUsed: row.tokens,
        calls: row.calls
      })
    }
    const onDisk = ProjectMetaSchema.parse(JSON.parse(await readFile(join(root, 'worlds', 'w_ledger', 'project.json'), 'utf8')))
    expect(current.stats).toEqual(onDisk.stats)
    expect(current.stats.totalTokens).toBe(50)
    expect(current.stats.totalCalls).toBe(6)
    expect(current.stats.tokensByYear).toEqual({ '101': 12, '102': 30, '103': 8 })
    expect(current.stats.callsByYear).toEqual({ '101': 2, '102': 3, '103': 1 })
    expect(current.stats.eventsByYear).toEqual({ '101': 1, '102': 2, '103': 0 })
    const reloaded = await loadWorld(root, 'w_ledger')
    expect(reloaded.recoveryNote).toBeUndefined()
    expect(reloaded.project.stats).toEqual(onDisk.stats)
  })

  it('回退截断未来年份统计并重新计算总量，不保留被丢弃的 token/calls/events', async () => {
    const { project, state } = makeInitialWorld()
    await createWorld(root, project)
    let current = project
    for (const year of [101, 102, 103]) {
      current = await commitYear(root, 'w_ledger', {
        project: { ...current, frontier: year },
        state,
        events: makeEvents(year, 1),
        commands: [],
        rngState: '1',
        tokensUsed: year * 10,
        calls: 2
      })
      // 沿用 commitYear 返回值，确保跨年累计不丢账
      expect(current.stats.totalTokens).toBe([1010, 2030, 3060][year - 101])
    }
    await persistRewind(root, 'w_ledger', {
      project: { ...current, frontier: 101 },
      state,
      events: [],
      commands: []
    })
    const after = await loadWorld(root, 'w_ledger')
    expect(after.project.stats).toEqual({
      totalTokens: 1010,
      totalCalls: 2,
      tokensByYear: { '101': 1010 },
      callsByYear: { '101': 2 },
      eventsByYear: { '101': 1 }
    })
  })
})
