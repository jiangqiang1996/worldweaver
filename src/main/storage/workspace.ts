// 本地工作空间与世界仓库（FR-11.1 / 11.2 / 11.3 / 8.4）。
// 纯文件 IO，不依赖 Electron，便于 Vitest 集成测试。
// 目录布局：
//   <workspace>/workspace.json
//   <workspace>/worlds/<worldId>/{project.json,setting.json,state.json,events.jsonl,divine.jsonl,snapshots/<year>.json}
// 年度事务以 project.json 的 frontier 推进为唯一提交点；先写事件/快照/状态，最后原子落盘 project.json。
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ZodType } from 'zod'
import { readJsonl, readJsonFile, writeJsonAtomic, writeJsonlAtomic, appendJsonl, ensureDir, deleteDir, deleteFile, listDir, pathExists } from './atomic'
import { hashState } from '../../shared/hash'
import {
  ProjectMetaSchema, WorldEventSchema, DivineCommandSchema, SnapshotSchema,
  WorldStateSchema, WorldSettingSchema, CharacterSchema, SCHEMA_VERSION,
  type CharacterPatch, type DivineCommand, type ProjectMeta, type Snapshot,
  type WorldEvent, type WorldSetting, type WorldState, type WorldStats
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
  /** 截至该年末的累计事件序号（跨批次）；省略时退回本批次最大序号。 */
  eventCursor?: number
  tokensUsed: number
  calls: number
}

/** 截断未来年份统计并重算总量（崩溃恢复与回退共用同一账本规则）。 */
export function truncateStatsToYear(stats: WorldStats, year: number): WorldStats {
  const keep = (rec: Record<string, number>) =>
    Object.fromEntries(Object.entries(rec).filter(([y]) => Number(y) <= year))
  const tokensByYear = keep(stats.tokensByYear)
  const callsByYear = keep(stats.callsByYear)
  const eventsByYear = keep(stats.eventsByYear)
  return {
    totalTokens: Object.values(tokensByYear).reduce((sum, n) => sum + n, 0),
    totalCalls: Object.values(callsByYear).reduce((sum, n) => sum + n, 0),
    tokensByYear,
    callsByYear,
    eventsByYear
  }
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
    const stateRaw = await readJsonFile<unknown>(p.state)
    const state = WorldStateSchema.safeParse(stateRaw)
    const proj = parsed.data
    summaries.push({
      id: proj.id,
      name: proj.name,
      createdAt: proj.createdAt,
      updatedAt: proj.updatedAt,
      frontier: proj.frontier,
      startYear: proj.startYear,
      characterCount: state.success ? state.data.characters.length : 0,
      eventCount: ev.events.length,
      divineCount: dv.commands.length,
      seed: proj.config.seed,
      rerollCount: proj.config.rerollCount
    })
  }
  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/**
 * 按世界串行化「读+崩溃修复」与「年度提交/回退/元数据写入」。
 * main 进程是唯一写者，但 IPC 读取（worlds.get）与 MCP 请求可与年度事务并发；
 * 若无此锁，loadWorld 会把 commitYear 已追加但尚未提交 project.json 的在途年份日志/快照
 * 误判为崩溃残留并物理截断，导致重演/快进丢失已提交年份。
 */
const worldLocks = new Map<string, Promise<void>>()

function withWorldLock<T>(worldId: string, fn: () => Promise<T>): Promise<T> {
  const prev = worldLocks.get(worldId) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const tail = prev.then(() => gate)
  worldLocks.set(worldId, tail)
  return prev.then(async () => {
    try {
      return await fn()
    } finally {
      release()
      if (worldLocks.get(worldId) === tail) worldLocks.delete(worldId)
    }
  })
}

/** 创建新世界：写入初始设定/状态/基线与空日志。 */
export async function createWorld(root: string, project: WorldProject): Promise<void> {
  return withWorldLock(project.id, () => createWorldUnlocked(root, project))
}

async function createWorldUnlocked(root: string, project: WorldProject): Promise<void> {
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
  return withWorldLock(worldId, () => loadWorldUnlocked(root, worldId))
}

async function loadWorldUnlocked(root: string, worldId: string): Promise<WorldBundle> {
  const p = paths(root, worldId)
  const project = ProjectMetaSchema.safeParse(await readJsonFile<unknown>(p.project))
  if (!project.success) throw new Error(`世界 ${worldId} 的 project.json 缺失或损坏，无法打开。`)
  const setting = WorldSettingSchema.safeParse(await readJsonFile<unknown>(p.setting))
  if (!setting.success) throw new Error(`世界 ${worldId} 的 setting.json 缺失或损坏，无法打开。`)

  const notes: string[] = []
  let ev = await readEvents(root, worldId)
  let dv = await readCommands(root, worldId)
  if (ev.invalidTail) notes.push('events.jsonl 尾部存在崩溃残留，已截断到最后一个完整事件。')
  if (dv.invalidTail) notes.push('divine.jsonl 尾部存在崩溃残留，已截断到最后一条完整神谕。')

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

  // 提交点之后写入的完整 JSON 行同样属于未提交年份，必须物理清除，否则后续推进会重放未来事件
  const events = ev.events.filter((e) => e.year <= frontier)
  const commands = dv.commands.filter((c) => c.year <= frontier)
  const hasFutureLogs =
    ev.invalidTail || dv.invalidTail ||
    events.length !== ev.events.length || commands.length !== dv.commands.length
  if (hasFutureLogs) {
    notes.push('已清除未提交年份残留的事件与神谕记录。')
    await writeJsonlAtomic(p.events, events)
    await writeJsonlAtomic(p.divine, commands)
  }
  const futureSnapshots = snapshotYears.filter((y) => y > frontier)
  if (futureSnapshots.length) {
    notes.push('已清除未提交年份的残留快照。')
    for (const y of futureSnapshots) await deleteFile(join(p.snapshots, `${y}.json`))
  }
  snapshotYears = snapshotYears.filter((y) => y <= frontier)

  const stats = truncateStatsToYear(project.data.stats, frontier)
  if (!consistent) {
    await writeJsonAtomic(p.state, stateParsed.data)
    await writeJsonAtomic(p.project, {
      ...project.data,
      frontier,
      stats,
      updatedAt: new Date().toISOString()
    })
  }

  return {
    project: { ...project.data, frontier, stats },
    setting: setting.data,
    state: stateParsed.data,
    events,
    commands,
    snapshotYears,
    recoveryNote: notes.length ? notes.join(' ') : undefined
  }
}

/**
 * 年度事务提交：事件 -> 神谕 -> 快照 -> 状态 -> project.json(提交点)。
 * 返回本次实际落盘的 ProjectMeta（含累加后的统计），调用方必须沿用返回值，禁止另行累加统计。
 */
export async function commitYear(root: string, worldId: string, input: CommitYearInput): Promise<ProjectMeta> {
  return withWorldLock(worldId, () => commitYearUnlocked(root, worldId, input))
}

async function commitYearUnlocked(root: string, worldId: string, input: CommitYearInput): Promise<ProjectMeta> {
  const p = paths(root, worldId)
  const { project, events, commands, rngState, tokensUsed, calls } = input
  // 规范化状态后计算哈希，保证「落盘 JSON -> Zod 解析 -> 再哈希」稳定一致（避免默认值差异触发误恢复）。
  const state = WorldStateSchema.parse(input.state)
  await appendJsonl(p.events, events)
  await appendJsonl(p.divine, commands)

  const snapshot: Snapshot = {
    year: project.frontier,
    eventCursor: input.eventCursor ?? events.reduce((m, e) => Math.max(m, e.sequence), 0),
    rngState,
    stateHash: hashState(state),
    state
  }
  await writeJsonAtomic(join(p.snapshots, `${project.frontier}.json`), snapshot)
  await writeJsonAtomic(p.state, state)

  const yearKey = String(project.frontier)
  const stats: WorldStats = {
    totalTokens: project.stats.totalTokens + tokensUsed,
    totalCalls: project.stats.totalCalls + calls,
    tokensByYear: {
      ...project.stats.tokensByYear,
      [yearKey]: (project.stats.tokensByYear[yearKey] ?? 0) + tokensUsed
    },
    callsByYear: {
      ...project.stats.callsByYear,
      [yearKey]: (project.stats.callsByYear[yearKey] ?? 0) + calls
    },
    eventsByYear: {
      ...project.stats.eventsByYear,
      [yearKey]: (project.stats.eventsByYear[yearKey] ?? 0) + events.length
    }
  }
  const next: ProjectMeta = {
    ...project,
    frontier: project.frontier,
    updatedAt: new Date().toISOString(),
    stats
  }
  await writeJsonAtomic(p.project, next)
  return next
}

/**
 * 编辑在世角色档案（含 Agent 温度）。与前沿快照同步更新，保证 state.json 与前沿 stateHash 一致；
 * 已故角色一律拒绝编辑，生死与血脉不通过此入口改写。
 */
export async function updateCharacter(
  root: string,
  worldId: string,
  characterId: string,
  patch: CharacterPatch
): Promise<WorldState> {
  return withWorldLock(worldId, () => updateCharacterUnlocked(root, worldId, characterId, patch))
}

async function updateCharacterUnlocked(
  root: string,
  worldId: string,
  characterId: string,
  patch: CharacterPatch
): Promise<WorldState> {
  const p = paths(root, worldId)
  const project = ProjectMetaSchema.safeParse(await readJsonFile<unknown>(p.project))
  if (!project.success) throw new Error(`世界 ${worldId} 的 project.json 缺失或损坏，无法编辑角色。`)
  const snapshot = await readSnapshot(root, worldId, project.data.frontier)
  const stateParsed = WorldStateSchema.safeParse(await readJsonFile<unknown>(p.state))
  if (!snapshot || !stateParsed.success || snapshot.stateHash !== hashState(stateParsed.data)) {
    throw new Error('前沿快照与当前状态不一致，请先重新打开世界完成恢复后再编辑角色。')
  }
  const idx = stateParsed.data.characters.findIndex((c) => c.id === characterId)
  if (idx < 0) throw new Error(`角色 ${characterId} 不存在。`)
  const current = stateParsed.data.characters[idx]
  if (!current.state.alive) throw new Error('已故角色不可编辑。')

  const merged = CharacterSchema.parse({
    ...current,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.definitionRaw !== undefined ? { definitionRaw: patch.definitionRaw } : {}),
    ...(patch.profile ? { profile: { ...current.profile, ...patch.profile } } : {}),
    ...(patch.personality !== undefined ? { personality: patch.personality } : {}),
    ...(patch.mindset !== undefined ? { mindset: patch.mindset } : {}),
    ...(patch.moral !== undefined ? { moral: patch.moral } : {}),
    ...(patch.goals !== undefined ? { goals: patch.goals } : {}),
    agent: { ...current.agent, ...(patch.agent ?? {}) },
    state: { ...current.state, ...(patch.state ?? {}) }
  })

  const characters = [...stateParsed.data.characters]
  characters[idx] = merged
  const next = WorldStateSchema.parse({ ...stateParsed.data, characters })
  await writeJsonAtomic(join(p.snapshots, `${project.data.frontier}.json`), {
    ...snapshot,
    stateHash: hashState(next),
    state: next
  })
  await writeJsonAtomic(p.state, next)
  await writeJsonAtomic(p.project, { ...project.data, updatedAt: new Date().toISOString() })
  return next
}

/** 回退：截断未来事件/神谕/快照与未来统计，并恢复目标年状态（project.json 最后原子落盘）。 */
export async function persistRewind(root: string, worldId: string, input: {
  project: ProjectMeta
  state: WorldState
  events: WorldEvent[]
  commands: DivineCommand[]
}): Promise<void> {
  return withWorldLock(worldId, () => persistRewindUnlocked(root, worldId, input))
}

async function persistRewindUnlocked(root: string, worldId: string, input: {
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
  const stats = truncateStatsToYear(input.project.stats, input.project.frontier)
  await writeJsonAtomic(p.project, { ...input.project, stats, updatedAt: new Date().toISOString() })
}

/** 更新项目元数据（配置/名称/统计等），不动 state 与日志。 */
export async function saveProjectMeta(root: string, worldId: string, project: ProjectMeta): Promise<void> {
  return withWorldLock(worldId, () => saveProjectMetaUnlocked(root, worldId, project))
}

async function saveProjectMetaUnlocked(root: string, worldId: string, project: ProjectMeta): Promise<void> {
  await writeJsonAtomic(paths(root, worldId).project, { ...project, updatedAt: new Date().toISOString() })
}

export async function deleteWorld(root: string, worldId: string): Promise<void> {
  return withWorldLock(worldId, () => deleteDir(worldDir(root, worldId)))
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

/** 导入世界包（严格校验本格式与版本，任何非法条目直接拒绝，不做静默丢弃）。 */
export async function importWorldBundle(root: string, payload: unknown): Promise<string> {
  const idOf = (obj: unknown): string => {
    if (!obj || typeof obj !== 'object') return '__invalid__'
    const p = (obj as Record<string, unknown>).project
    return p && typeof p === 'object' && typeof (p as Record<string, unknown>).id === 'string'
      ? String((p as Record<string, unknown>).id) : '__invalid__'
  }
  return withWorldLock(idOf(payload), () => importWorldBundleUnlocked(root, payload))
}

async function importWorldBundleUnlocked(root: string, payload: unknown): Promise<string> {
  if (!payload || typeof payload !== 'object') throw new Error('世界包格式无效')
  const obj = payload as Record<string, unknown>
  if (obj.format !== 'worldweaver-bundle') throw new Error('不是 WorldWeaver 世界包')
  if (obj.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`世界包版本不受支持：${String(obj.schemaVersion)}（当前仅支持 ${SCHEMA_VERSION}）`)
  }
  const project = ProjectMetaSchema.safeParse(obj.project)
  const setting = WorldSettingSchema.safeParse(obj.setting)
  const state = WorldStateSchema.safeParse(obj.state)
  if (!project.success || !setting.success || !state.success) throw new Error('世界包字段校验失败')
  const id = project.data.id
  if (await worldExists(root, id)) throw new Error(`世界 ${id} 已存在，无法覆盖导入`)
  const parseAll = <T>(raw: unknown, label: string, schema: ZodType<T>): T[] => {
    if (!Array.isArray(raw)) throw new Error(`世界包 ${label} 必须是数组`)
    return raw.map((item, i) => {
      const r = schema.safeParse(item)
      if (!r.success) throw new Error(`世界包 ${label}[${i}] 校验失败`)
      return r.data
    })
  }
  const events = parseAll<WorldEvent>(obj.events, 'events', WorldEventSchema)
  const commands = parseAll<DivineCommand>(obj.commands, 'commands', DivineCommandSchema)
  const snapshots = parseAll<Snapshot>(obj.snapshots, 'snapshots', SnapshotSchema)
  const frontierSnap = snapshots.find((s) => s.year === project.data.frontier)
  if (!frontierSnap) {
    throw new Error(`世界包缺少前沿第 ${project.data.frontier} 年快照，无法导入`)
  }
  if (frontierSnap.stateHash !== hashState(state.data)) {
    throw new Error(`世界包前沿第 ${project.data.frontier} 年快照与当前状态哈希不一致，无法导入`)
  }
  const maxSequence = events.reduce((max, e) => Math.max(max, e.sequence), 0)
  if (frontierSnap.eventCursor > maxSequence) {
    throw new Error(`世界包前沿快照事件游标超出事件日志最大序号，无法导入`)
  }
  const p = paths(root, id)
  await ensureDir(p.snapshots)
  await writeJsonAtomic(p.setting, setting.data)
  await writeJsonAtomic(p.state, state.data)
  await writeJsonlAtomic(p.events, events)
  await writeJsonlAtomic(p.divine, commands)
  for (const s of snapshots) await writeJsonAtomic(join(p.snapshots, `${s.year}.json`), s)
  await writeJsonAtomic(p.project, project.data)
  return id
}

/** 工作空间锁记录：pid + 心跳 + 令牌（零兼容，缺少令牌视为崩溃残留）。 */
export interface WorkspaceLockRecord {
  pid: number
  token: string
  startedAt: number
  heartbeatAt: number
}

export const LOCK_HEARTBEAT_MS = 5_000
export const LOCK_STALE_MS = 20_000

export interface LockProbeOptions {
  /** 覆盖锁持有者活性判定，便于测试注入；默认为 OS 进程探测。 */
  isActiveHolder?: (record: WorkspaceLockRecord) => Promise<boolean>
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM 表示进程存在但当前用户无权发信号（如系统服务），继续交给进程身份校验
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/** Windows 上读取 PID 对应的进程名；tasklist 输出为本地代码页，进程名为 ASCII，按 latin1 解析即可。 */
async function windowsProcessName(pid: number): Promise<string | null> {
  try {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const { stdout } = await promisify(execFile)(
      'tasklist',
      ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 5_000, encoding: 'buffer', maxBuffer: 64 * 1024 }
    )
    const text = Buffer.isBuffer(stdout) ? stdout.toString('latin1') : String(stdout)
    return text.trim().match(/^"([^"]+)"/)?.[1]?.toLowerCase() ?? null
  } catch {
    return null
  }
}

/**
 * 判定锁记录是否由仍活跃的 WorldWeaver 实例持有。
 * 仅用 process.kill(pid, 0) 会在 PID 被系统复用后把残留锁误判为「另一实例占用」，
 * 导致打包后的应用永久无法启动；心跳超时 + 进程名校验可自动接管陈旧锁。
 */
export async function isWorkspaceLockHolderActive(record: WorkspaceLockRecord): Promise<boolean> {
  if (!Number.isInteger(record.pid) || record.pid <= 0 || !record.token || typeof record.heartbeatAt !== 'number') return false
  if (typeof record.heartbeatAt === 'number' && Date.now() - record.heartbeatAt > LOCK_STALE_MS) return false
  if (!pidAlive(record.pid)) return false
  if (process.platform === 'win32') {
    const name = await windowsProcessName(record.pid)
    // 无法探测进程名时保守认为活跃，避免误判并发写；能识别时只认本应用进程。
    if (name !== null && name !== 'worldweaver.exe' && name !== 'electron.exe') return false
  }
  return true
}

/** 工作空间内防止多实例并发写（单实例锁文件，崩溃残留或 PID 复用时自动接管）。 */
export async function acquireWorkspaceLock(
  root: string,
  pid: number,
  options: LockProbeOptions = {}
): Promise<{ release: () => Promise<void> }> {
  await ensureWorkspace(root)
  const lockFile = join(root, '.lock')
  let existing: WorkspaceLockRecord | undefined
  try {
    existing = await readJsonFile<WorkspaceLockRecord>(lockFile)
  } catch {
    // 损坏的锁文件按陈旧锁接管
    existing = undefined
  }
  const isActiveHolder = options.isActiveHolder ?? isWorkspaceLockHolderActive
  if (existing && existing.pid !== pid && await isActiveHolder(existing)) {
    throw new Error(`工作空间正被另一 WorldWeaver 实例（PID ${existing.pid}）占用，请先关闭它。`)
  }
  const token = randomUUID()
  const startedAt = Date.now() - Math.round(process.uptime() * 1000)
  const record: WorkspaceLockRecord = { pid, token, startedAt, heartbeatAt: Date.now() }
  await writeJsonAtomic(lockFile, record)
  // 写后回读确认令牌归属，防止两个实例同时判定无锁后互相覆盖。
  const current = await readJsonFile<WorkspaceLockRecord>(lockFile).catch(() => undefined)
  if (current?.token !== token) {
    throw new Error(`工作空间正被另一 WorldWeaver 实例（PID ${current?.pid ?? '未知'}）占用，请先关闭它。`)
  }
  let released = false
  const timer = setInterval(() => {
    if (released) return
    void readJsonFile<WorkspaceLockRecord>(lockFile)
      .then((cur) => {
        if (!released && cur?.token === token) {
          return writeJsonAtomic(lockFile, { ...cur, heartbeatAt: Date.now() })
        }
        return undefined
      })
      .catch(() => undefined)
  }, LOCK_HEARTBEAT_MS)
  timer.unref?.()
  return {
    release: async () => {
      released = true
      clearInterval(timer)
      const cur = await readJsonFile<WorkspaceLockRecord>(lockFile).catch(() => undefined)
      if (cur?.token === token) await deleteFile(lockFile)
    }
  }
}
