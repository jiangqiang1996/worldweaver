// 本地工作空间与世界仓库（FR-11.1 / 11.2 / 11.3 / 8.4）。
// 纯文件 IO，不依赖 Electron，便于 Vitest 集成测试。
// 目录布局：
//   <workspace>/workspace.json
//   <workspace>/worlds/<worldId>/{project.json,setting.json,state.json,events.jsonl,divine.jsonl,snapshots/<year>.json}
// 年度事务以 project.json 的 frontier 推进为唯一提交点；先写事件/快照/状态，最后原子落盘 project.json。
import { join, basename } from 'node:path'
import { readJsonl, readJsonFile, writeJsonAtomic, writeJsonlAtomic, appendJsonl, ensureDir, deleteDir, deleteFile, listDir, pathExists } from './atomic'
import { hashState } from '../../shared/hash'
import {
  ProjectMetaSchema, WorldEventSchema, DivineCommandSchema, SnapshotSchema,
  WorldStateSchema, WorldSettingSchema, SCHEMA_VERSION,
  type DivineCommand, type ProjectMeta, type Snapshot, type WorldEvent,
  type WorldSetting, type WorldState, type WorldStats
} from '../../shared/schema'
import { toProjectMeta } from '../../shared/engine/world'
import type { WorldProject } from '../../shared/schema'

export interface WorkspaceMeta {
  schemaVersion: number
  createdAt: string
  name: string
}

export interface WorldSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  frontier: number
  startYear: number
  characterCount: number
  eventCount: number
  divineCount: number
  seed: string
  rerollCount: number
}

export interface WorldBundle {
  project: ProjectMeta
  setting: WorldSetting
  state: WorldState
  events: WorldEvent[]
  commands: DivineCommand[]
  snapshotYears: number[]
  recoveryNote?: string
}

export interface CommitYearInput {
  project: ProjectMeta
  state: WorldState
  events: WorldEvent[]
  commands: DivineCommand[]
  rngState: string
  tokensUsed: number
  calls: number
}

function worldDir(root: string, worldId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(worldId)) throw new Error(`非法世界 ID: ${worldId}`)
  return join(root, 'worlds', worldId)
}

function paths(root: string, worldId: string) {
  const dir = worldDir(root, worldId)
  return {
    dir,
    project: join(dir, 'project.json'),
    setting: join(dir, 'setting.json'),
    state: join(dir, 'state.json'),
    events: join(dir, 'events.jsonl'),
    divine: join(dir, 'divine.jsonl'),
    snapshots: join(dir, 'snapshots')
  }
}

export async function ensureWorkspace(root: string): Promise<void> {
  await ensureDir(join(root, 'worlds'))
  const metaPath = join(root, 'workspace.json')
  if (!(await pathExists(metaPath))) {
    await writeJsonAtomic(metaPath, {
      schemaVersion: SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      name: 'WorldWeaver Workspace'
    } satisfies WorkspaceMeta)
  }
}

export async function readWorkspaceMeta(root: string): Promise<WorkspaceMeta> {
  await ensureWorkspace(root)
  const meta = await readJsonFile<WorkspaceMeta>(join(root, 'workspace.json'))
  return meta ?? { schemaVersion: SCHEMA_VERSION, createdAt: new Date().toISOString(), name: 'WorldWeaver Workspace' }
}

async function readEvents(root: string, worldId: string): Promise<{ events: WorldEvent[]; invalidTail: boolean }> {
  const res = await readJsonl<unknown>(paths(root, worldId).events)
  const events: WorldEvent[] = []
  for (const raw of res.records) {
    const parsed = WorldEventSchema.safeParse(raw)
    if (parsed.success) events.push(parsed.data)
  }
  return { events, invalidTail: res.invalidTail || events.length !== res.records.length }
}

async function readCommands(root: string, worldId: string): Promise<{ commands: DivineCommand[]; invalidTail: boolean }> {
  const res = await readJsonl<unknown>(paths(root, worldId).divine)
  const commands: DivineCommand[] = []
  for (const raw of res.records) {
    const parsed = DivineCommandSchema.safeParse(raw)
    if (parsed.success) commands.push(parsed.data)
  }
  return { commands, invalidTail: res.invalidTail || commands.length !== res.records.length }
}

async function readSnapshot(root: string, worldId: string, year: number): Promise<Snapshot | undefined> {
  const raw = await readJsonFile<unknown>(join(paths(root, worldId).snapshots, `${year}.json`))
  const parsed = SnapshotSchema.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

async function listSnapshotYears(root: string, worldId: string): Promise<number[]> {
  const files = await listDir(paths(root, worldId).snapshots)
  return files
    .filter((f) => /^-?\d+\.json$/.test(f))
    .map((f) => Number(f.replace(/\.json$/, '')))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
}

/** 列出世界库概览（按最近编辑时间倒序）。 */
export async function listWorlds(root: string): Promise<WorldSummary[]> {
  await ensureWorkspace(root)
  const dirs = await listDir(join(root, 'worlds'))
  const summaries: WorldSummary[] = []
  for (const id of dirs) {
    const p = paths(root, id)
    const raw = await readJsonFile<unknown>(p.project)
    const parsed = ProjectMetaSchema.safeParse(raw)
    if (!parsed.success) continue
    const ev = await readEvents(root, id)
    const dv = await readCommands(root, id)
    const proj = parsed.data
    summaries.push({
      id: proj.id,
      name: proj.name,
      createdAt: proj.createdAt,
      updatedAt: proj.updatedAt,
      frontier: proj.frontier,
      startYear: proj.startYear,
      characterCount: 0, // 由 loadWorld 加载 state 后可得；列表页不强制读大状态
      eventCount: ev.events.length,
      divineCount: dv.commands.length,
      seed: proj.config.seed,
      rerollCount: proj.config.rerollCount
    })
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** 创建新世界：写入初始设定/状态/基线与空日志。 */
export async function createWorld(root: string, project: WorldProject): Promise<void> {
  const p = paths(root, project.id)
  await ensureDir(p.snapshots)
  const meta = toProjectMeta(project)
  const state = WorldStateSchema.parse(project.state ?? {
    regions: project.setting.regions,
    factions: project.setting.factions,
    powerSystems: project.setting.powerSystems,
    items: project.setting.items,
    characters: [],
    rules: project.setting.rules
  })
  const baseline: Snapshot = {
    year: project.frontier,
    eventCursor: 0,
    rngState: '',
    stateHash: hashState(state),
    state
  }
  await writeJsonAtomic(p.setting, project.setting)
  await writeJsonAtomic(p.state, state)
  await writeJsonAtomic(join(p.snapshots, `${baseline.year}.json`), baseline)
  await writeJsonlAtomic(p.events, [])
  await writeJsonlAtomic(p.divine, [])
  await writeJsonAtomic(p.project, meta)
}

/**
 * 加载并校验世界；若发现崩溃残留（尾部半行、未提交年份事件/快照、stateHash 不一致），
 * 自动恢复到最后一个一致的年度快照，并在 recoveryNote 中说明。
 */
export async function loadWorld(root: string, worldId: string): Promise<WorldBundle> {
  const p = paths(root, worldId)
  const project = ProjectMetaSchema.safeParse(await readJsonFile<unknown>(p.project))
  if (!project.success) throw new Error(`世界 ${worldId} 的 project.json 缺失或损坏，无法打开。`)
  const setting = WorldSettingSchema.safeParse(await readJsonFile<unknown>(p.setting))
  if (!setting.success) throw new Error(`世界 ${worldId} 的 setting.json 缺失或损坏，无法打开。`)

  const notes: string[] = []
  let ev = await readEvents(root, worldId)
  let dv = await readCommands(root, worldId)
  if (ev.invalidTail) {
    notes.push('events.jsonl 尾部存在崩溃残留，已截断到最后一个完整事件。')
    ev = { events: ev.events.filter((e) => e.year <= project.data.frontier), invalidTail: false }
    await writeJsonlAtomic(p.events, ev.events)
  }
  if (dv.invalidTail) {
    notes.push('divine.jsonl 尾部存在崩溃残留，已截断到最后一条完整神谕。')
    dv = { commands: dv.commands.filter((c) => c.year <= project.data.frontier), invalidTail: false }
    await writeJsonlAtomic(p.divine, dv.commands)
  }

  let snapshotYears = await listSnapshotYears(root, worldId)
  let frontier = project.data.frontier
  let stateRaw = await readJsonFile<unknown>(p.state)
  let stateParsed = WorldStateSchema.safeParse(stateRaw)
  let consistent = false

  // 提交点校验：前沿必须有快照，且 state.json 与快照哈希一致
  const frontierSnap = await readSnapshot(root, worldId, frontier)
  if (frontierSnap && stateParsed.success && frontierSnap.stateHash === hashState(stateParsed.data)) {
    consistent = true
  } else {
    // 向前回溯寻找最后一个一致的快照
    const candidates = snapshotYears.filter((y) => y <= frontier).sort((a, b) => b - a)
    let chosen: Snapshot | undefined
    for (const y of candidates) {
      const s = await readSnapshot(root, worldId, y)
      if (s && s.stateHash === hashState(s.state)) { chosen = s; break }
    }
    if (!chosen) throw new Error(`世界 ${worldId} 未找到任何一致的年度快照，请从备份恢复。`)
    frontier = chosen.year
    stateParsed = WorldStateSchema.safeParse(chosen.state)
    if (!stateParsed.success) throw new Error(`快照 ${chosen.year} 状态校验失败。`)
    notes.push(`检测到未完整提交的年份或损坏状态，已恢复到第 ${frontier} 年末的一致快照。`)
    consistent = false
  }

  let events = ev.events.filter((e) => e.year <= frontier)
  let commands = dv.commands.filter((c) => c.year <= frontier)

  if (!consistent) {
    await writeJsonlAtomic(p.events, events)
    await writeJsonlAtomic(p.divine, commands)
    await writeJsonAtomic(p.state, stateParsed.data)
    await writeJsonAtomic(p.project, {
      ...project.data,
      frontier,
      updatedAt: new Date().toISOString()
    })
    for (const y of snapshotYears) {
      if (y > frontier) await deleteFile(join(p.snapshots, `${y}.json`))
    }
    snapshotYears = snapshotYears.filter((y) => y <= frontier)
  }

  return {
    project: { ...project.data, frontier },
    setting: setting.data,
    state: stateParsed.data,
    events,
    commands,
    snapshotYears,
    recoveryNote: notes.length ? notes.join(' ') : undefined
  }
}

/** 年度事务提交：事件 -> 神谕 -> 快照 -> 状态 -> project.json(提交点)。 */
export async function commitYear(root: string, worldId: string, input: CommitYearInput): Promise<void> {
  const p = paths(root, worldId)
  const { project, events, commands, rngState, tokensUsed, calls } = input
  // 规范化状态后计算哈希，保证「落盘 JSON -> Zod 解析 -> 再哈希」稳定一致（避免默认值差异触发误恢复）。
  const state = WorldStateSchema.parse(input.state)
  await appendJsonl(p.events, events)
  await appendJsonl(p.divine, commands)

  const snapshot: Snapshot = {
    year: project.frontier,
    eventCursor: events.reduce((m, e) => Math.max(m, e.sequence), 0),
    rngState,
    stateHash: hashState(state),
    state
  }
  await writeJsonAtomic(join(p.snapshots, `${project.frontier}.json`), snapshot)
  await writeJsonAtomic(p.state, state)

  const stats: WorldStats = {
    ...project.stats,
    totalTokens: project.stats.totalTokens + tokensUsed,
    totalCalls: project.stats.totalCalls + calls,
    tokensByYear: {
      ...project.stats.tokensByYear,
      [String(project.frontier)]: (project.stats.tokensByYear[String(project.frontier)] ?? 0) + tokensUsed
    },
    eventsByYear: {
      ...project.stats.eventsByYear,
      [String(project.frontier)]: (project.stats.eventsByYear[String(project.frontier)] ?? 0) + events.length
    }
  }
  const next: ProjectMeta = {
    ...project,
    frontier: project.frontier,
    updatedAt: new Date().toISOString(),
    stats
  }
  await writeJsonAtomic(p.project, next)
}

/** 回退：截断未来事件/神谕/快照并恢复目标年状态（project.json 最后原子落盘）。 */
export async function persistRewind(root: string, worldId: string, input: {
  project: ProjectMeta
  state: WorldState
  events: WorldEvent[]
  commands: DivineCommand[]
}): Promise<void> {
  const p = paths(root, worldId)
  await writeJsonlAtomic(p.events, input.events)
  await writeJsonlAtomic(p.divine, input.commands)
  await writeJsonAtomic(p.state, WorldStateSchema.parse(input.state))
  for (const y of await listSnapshotYears(root, worldId)) {
    if (y > input.project.frontier) await deleteFile(join(p.snapshots, `${y}.json`))
  }
  await writeJsonAtomic(p.project, { ...input.project, updatedAt: new Date().toISOString() })
}

/** 持久化神谕队列（新增/状态变更）；通过原子重写 divine.jsonl 保证无半行。 */
export async function saveCommands(root: string, worldId: string, commands: DivineCommand[]): Promise<void> {
  await writeJsonlAtomic(paths(root, worldId).divine, commands)
}

/** 更新项目元数据（配置/名称/统计等），不动 state 与日志。 */
export async function saveProjectMeta(root: string, worldId: string, project: ProjectMeta): Promise<void> {
  await writeJsonAtomic(paths(root, worldId).project, { ...project, updatedAt: new Date().toISOString() })
}

export async function deleteWorld(root: string, worldId: string): Promise<void> {
  await deleteDir(worldDir(root, worldId))
}

export async function worldExists(root: string, worldId: string): Promise<boolean> {
  return pathExists(paths(root, worldId).project)
}

/** 导出世界为可读 JSON 包（含设定、角色、事件、神谕与快照，用于备份/迁移）。 */
export async function exportWorldBundle(root: string, worldId: string): Promise<Record<string, unknown>> {
  const bundle = await loadWorld(root, worldId)
  const snapshots: Snapshot[] = []
  for (const y of bundle.snapshotYears) {
    const s = await readSnapshot(root, worldId, y)
    if (s) snapshots.push(s)
  }
  return {
    format: 'worldweaver-bundle',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...bundle,
    snapshots
  }
}

/** 导入世界包（仅接受本格式且 schemaVersion 兼容）。 */
export async function importWorldBundle(root: string, payload: unknown): Promise<string> {
  if (!payload || typeof payload !== 'object') throw new Error('世界包格式无效')
  const obj = payload as Record<string, unknown>
  if (obj.format !== 'worldweaver-bundle') throw new Error('不是 WorldWeaver 世界包')
  const project = ProjectMetaSchema.safeParse(obj.project)
  const setting = WorldSettingSchema.safeParse(obj.setting)
  const state = WorldStateSchema.safeParse(obj.state)
  if (!project.success || !setting.success || !state.success) throw new Error('世界包字段校验失败')
  const id = project.data.id
  if (await worldExists(root, id)) throw new Error(`世界 ${id} 已存在，无法覆盖导入`)
  const events = Array.isArray(obj.events)
    ? obj.events.map((e) => WorldEventSchema.safeParse(e)).filter((r) => r.success).map((r) => (r as { data: WorldEvent }).data)
    : []
  const commands = Array.isArray(obj.commands)
    ? obj.commands.map((c) => DivineCommandSchema.safeParse(c)).filter((r) => r.success).map((r) => (r as { data: DivineCommand }).data)
    : []
  const p = paths(root, id)
  await ensureDir(p.snapshots)
  await writeJsonAtomic(p.setting, setting.data)
  await writeJsonAtomic(p.state, state.data)
  await writeJsonlAtomic(p.events, events)
  await writeJsonlAtomic(p.divine, commands)
  const snapshots = Array.isArray(obj.snapshots) ? obj.snapshots : []
  for (const raw of snapshots) {
    const s = SnapshotSchema.safeParse(raw)
    if (s.success) await writeJsonAtomic(join(p.snapshots, `${s.data.year}.json`), s.data)
  }
  await writeJsonAtomic(p.project, project.data)
  return id
}

/** 工作空间内防止多实例并发写（单实例锁文件）。 */
export async function acquireWorkspaceLock(root: string, pid: number): Promise<{ release: () => Promise<void> }> {
  await ensureWorkspace(root)
  const lockFile = join(root, '.lock')
  const existing = await readJsonFile<{ pid: number }>(lockFile)
  if (existing && typeof existing.pid === 'number' && existing.pid !== pid) {
    let alive = false
    try {
      process.kill(existing.pid, 0)
      alive = true
    } catch { /* 进程已退出 */ }
    if (alive) throw new Error(`工作空间正被另一 WorldWeaver 实例（PID ${existing.pid}）占用，请先关闭它。`)
  }
  await writeJsonAtomic(lockFile, { pid })
  return {
    release: async () => {
      const cur = await readJsonFile<{ pid: number }>(lockFile)
      if (cur?.pid === pid) await deleteFile(lockFile)
    }
  }
}

export function worldIdFromDir(dir: string): string {
  return basename(dir)
}
