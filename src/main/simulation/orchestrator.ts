// 模拟编排器（主进程单写者）：年度事务、快进/暂停/单步/取消、神谕排队、回退重演、
// 预算熔断、崩溃恢复与进度推送。所有状态变更最终由 shared 引擎校验结算。
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readJsonFile } from '../storage/atomic'
import type { Character, DivineCommand, ProjectMeta, SimulationConfig, WorldEvent, WorldState } from '../../shared/schema'
import { ProjectMetaSchema, SnapshotSchema } from '../../shared/schema'
import { createProject, toProjectMeta } from '../../shared/engine/world'
import { simulateYear, type PendingDivine } from '../../shared/engine/simulate'
import { executeDivine } from '../../shared/engine/divine'
import { canRewind, budgetPause, truncateEventsToYear, truncateCommandsToYear, nextReroll, assertHistoryPreserved } from '../../shared/engine/timeline'
import { advanceLive, initLiveState, toLiveView, type DialogueContext, type LiveState, type LiveView } from '../../shared/engine/live'
import { deriveYearRng, Rng } from '../../shared/rng'
import { computeIdWatermark, createIdGenerator } from '../../shared/ids'
import { hashContent, hashState } from '../../shared/hash'
import { normalizeCharacters } from '../../shared/engine/normalize'
import { parseCharacterText } from '../../shared/engine/character-parse'
import {
  createWorld, loadWorld, listWorlds, commitYear, persistRewind, saveCommands,
  saveProjectMeta, deleteWorld, exportWorldBundle, importWorldBundle,
  acquireWorkspaceLock, readWorkspaceMeta,
  type WorldBundle, type WorldSummary, type WorkspaceMeta
} from '../storage/workspace'
import { getGateway, refreshGateway, createModelPort, parseCharacterWithModel, type ModelGateway } from '../agent/model-gateway'
import type { McpStatusPush } from '../mcp/settings'

export type PushEvent =
  | { type: 'mcp:status'; status: McpStatusPush }
  | { type: 'world:updated'; worldId: string; reason: string; message?: string }
  | {
      type: 'sim:progress'
      worldId: string
      currentYear: number
      targetYear: number
      runState: 'running' | 'paused' | 'idle'
      events: WorldEvent[]
      tokensUsed: number
      message?: string
    }
  | { type: 'sim:error'; worldId: string; message: string }
  | { type: 'live:frame'; worldId: string; frame: LiveView }

export interface RunStatus {
  runState: 'idle' | 'running' | 'paused'
  currentYear: number
  targetYear: number
  pendingDivine: number
  lastMessage?: string
}

interface ActiveRun {
  worldId: string
  runState: 'idle' | 'running' | 'paused'
  targetYear: number
  cancelRequested: boolean
  pauseRequested: boolean
  pendingDivine: PendingDivine[]
  pendingCommands: DivineCommand[]
  lastMessage?: string
}

interface LiveRuntime {
  worldId: string
  live: LiveState
  state: WorldState
  events: WorldEvent[] // 尚未落盘的实时/年度事件
  history: WorldEvent[] // 含历史的全量事件（供年度引擎构建因果链）
  commands: DivineCommand[]
  project: ProjectMeta
  rng: Rng
  timer: ReturnType<typeof setInterval> | null
  lastTickMs: number
  lastFlushMs: number
  lastFrameMs: number
  dirty: boolean
  dialogueTokens: number
  dialogueCalls: number
  busy: boolean
}

export interface CreateWorldInput {
  name: string
  setting: WorldBundle['setting']
  characters: Array<{ raw: string; character?: Record<string, unknown> }>
  config?: Partial<SimulationConfig>
  parseWithModel?: boolean
}

export interface ChronicleExportOptions {
  fromYear?: number
  toYear?: number
  onlyMajor?: boolean
  includeDivine?: boolean
}

export class SimulationOrchestrator {
  private readonly runs = new Map<string, ActiveRun>()
  private readonly lives = new Map<string, LiveRuntime>()
  private lockRelease: (() => Promise<void>) | null = null
  private readonly emit: (event: PushEvent) => void

  constructor(private readonly root: string, emit: (event: PushEvent) => void) {
    this.emit = emit
  }

  async init(): Promise<WorkspaceMeta> {
    this.lockRelease = (await acquireWorkspaceLock(this.root, process.pid)).release
    await refreshGateway()
    return readWorkspaceMeta(this.root)
  }

  async dispose(): Promise<void> {
    for (const run of this.runs.values()) run.cancelRequested = true
    for (const worldId of [...this.lives.keys()]) await this.stopLive(worldId)
    await this.lockRelease?.()
    this.lockRelease = null
  }

  private getRun(worldId: string, bundle?: WorldBundle, gateway?: ModelGateway): ActiveRun {
    let run = this.runs.get(worldId)
    if (!run) {
      const pending: DivineCommand[] = bundle ? bundle.commands.filter((c) => c.status === 'pending') : []
      run = {
        worldId,
        runState: 'idle',
        targetYear: bundle?.project.frontier ?? 0,
        cancelRequested: false,
        pauseRequested: false,
        pendingDivine: pending.map((c) => ({ commandId: c.id, rawText: c.rawText })),
        pendingCommands: pending
      }
      this.runs.set(worldId, run)
      void gateway
    }
    return run
  }

  getRunStatus(worldId: string): RunStatus {
    const run = this.runs.get(worldId)
    return {
      runState: run?.runState ?? 'idle',
      currentYear: run?.targetYear ?? 0,
      targetYear: run?.targetYear ?? 0,
      pendingDivine: run?.pendingDivine.length ?? 0,
      lastMessage: run?.lastMessage
    }
  }

  async getWorkspaceInfo(): Promise<{ root: string; meta: WorkspaceMeta }> {
    return { root: this.root, meta: await readWorkspaceMeta(this.root) }
  }

  async listWorlds(): Promise<WorldSummary[]> {
    return listWorlds(this.root)
  }

  async loadWorld(worldId: string): Promise<WorldBundle> {
    const bundle = await loadWorld(this.root, worldId)
    if (bundle.recoveryNote) {
      this.emit({ type: 'world:updated', worldId, reason: 'recovery', message: bundle.recoveryNote })
    }
    this.getRun(worldId, bundle)
    return bundle
  }

  async createWorld(input: CreateWorldInput): Promise<WorldBundle> {
    const id = `w_${randomBytes(6).toString('hex')}`
    const now = new Date().toISOString()
    const startYear = input.config?.startYear ?? input.setting.calendar?.startYear ?? 1
    const gw = getGateway()
    const parsed: Array<Record<string, unknown>> = []
    for (const item of input.characters) {
      if (item.character) {
        parsed.push({ ...item.character, definitionRaw: item.raw })
      } else {
        const { fields } = await parseCharacterWithModel(item.raw, gw)
        const draft = parseCharacterText(item.raw)
        draft.name = fields.name || draft.name
        draft.profile = {
          ...draft.profile,
          gender: fields.gender ?? draft.profile.gender,
          age: fields.age ?? draft.profile.age,
          appearance: fields.appearance ?? draft.profile.appearance,
          identity: fields.identity ?? draft.profile.identity
        }
        if (fields.personality.length) draft.personality = fields.personality
        if (fields.goals.length) draft.goals = fields.goals.map(text => ({ text, priority: 1 }))
        draft.definitionRaw = item.raw
        parsed.push(draft)
      }
    }
    const characters = normalizeCharacters(
      parsed as Parameters<typeof normalizeCharacters>[0],
      input.setting,
      startYear
    )
    const project = createProject({
      id,
      name: input.name.trim() || '未命名世界',
      setting: input.setting,
      characters,
      config: input.config,
      startYear,
      nowIso: now
    })
    await createWorld(this.root, project)
    this.emit({ type: 'world:updated', worldId: id, reason: 'created' })
    return this.loadWorld(id)
  }

  async deleteWorld(worldId: string): Promise<void> {
    const run = this.runs.get(worldId)
    if (run?.runState === 'running') throw new Error('请先暂停或取消模拟后再删除世界。')
    await this.stopLive(worldId)
    await deleteWorld(this.root, worldId)
    this.runs.delete(worldId)
    this.emit({ type: 'world:updated', worldId, reason: 'deleted' })
  }

  async renameWorld(worldId: string, name: string): Promise<void> {
    const bundle = await loadWorld(this.root, worldId)
    const meta = ProjectMetaSchema.parse({ ...bundle.project, name: name.trim() || bundle.project.name })
    await saveProjectMeta(this.root, worldId, meta)
    this.emit({ type: 'world:updated', worldId, reason: 'renamed' })
  }

  async updateConfig(worldId: string, patch: Partial<SimulationConfig>): Promise<SimulationConfig> {
    const bundle = await loadWorld(this.root, worldId)
    const config = { ...bundle.project.config, ...patch }
    await saveProjectMeta(this.root, worldId, { ...bundle.project, config })
    this.emit({ type: 'world:updated', worldId, reason: 'config' })
    return config
  }

  // ==================== 上帝视角实时模拟（连续时间 + 移动 + 对话） ====================

  private liveFrame(rt: LiveRuntime): LiveView {
    return toLiveView({ live: rt.live, state: rt.state, worldId: rt.worldId, running: rt.live.running })
  }

  private emitLiveFrame(rt: LiveRuntime): void {
    rt.lastFrameMs = Date.now()
    this.emit({ type: 'live:frame', worldId: rt.worldId, frame: this.liveFrame(rt) })
  }

  private dialogueProvider(rt: LiveRuntime): (ctx: DialogueContext) => Promise<string[] | null> {
    const gw = getGateway()
    if (!gw) return async () => null
    return async (ctx) => {
      const prompt = [
        '你是世界模拟器中的对白生成器。为即将相遇的两位角色各写 1 句符合其性格、身份与当前关系的中文对白，可补 1 句简短旁白。',
        '只输出 JSON 字符串数组，例如 ["「……」","「……」"]，不要任何解释。',
        `世界基调：${rt.project.config.narrativeStyle}｜地点：${ctx.regionName}｜时间：${ctx.dateLabel}`,
        `话题：${ctx.topic}｜好感度：${ctx.affinity}${ctx.sameFaction ? '｜同门' : ''}`,
        `角色甲：${ctx.a.name}｜${ctx.a.definitionRaw || ctx.a.profile.identity || ''}｜性格：${ctx.a.personality.join('、') || '未定'}`,
        `角色乙：${ctx.b.name}｜${ctx.b.definitionRaw || ctx.b.profile.identity || ''}｜性格：${ctx.b.personality.join('、') || '未定'}`
      ].join('\n')
      const out = await gw.complete(prompt, { maxTokens: 700, temperature: 0.85 })
      if (!out) return null
      rt.dialogueTokens += out.tokens ?? 0
      rt.dialogueCalls += 1
      try {
        const match = /\[[\s\S]*\]/.exec(out.text)
        if (!match) return null
        const arr: unknown = JSON.parse(match[0])
        if (!Array.isArray(arr)) return null
        const lines = arr.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 4)
        return lines.length ? lines : null
      } catch {
        return null
      }
    }
  }

  /** 开启/继续上帝视角实时模拟；区域坐标与角色位置会持久化，回退时随快照恢复。 */
  async startLive(worldId: string, speed?: number): Promise<LiveView> {
    const existing = this.lives.get(worldId)
    if (existing) {
      existing.live.running = true
      existing.lastTickMs = Date.now()
      this.emitLiveFrame(existing)
      return this.liveFrame(existing)
    }
    const bundle = await loadWorld(this.root, worldId)
    const run = this.getRun(worldId, bundle)
    if (run.runState === 'running') {
      throw new Error('年度快进进行中，请先暂停后再开启实时模拟。')
    }
    const cfg = bundle.project.config
    const liveSpeed = clampLiveSpeed(speed ?? cfg.liveSpeed)
    // 实时层的不变式：世界时钟年份 === project.frontier。
    // 启动时先结算起始年（年龄/寿元/神谕等），使该年内的实时事件处于已提交前沿内。
    const firstYear = bundle.project.frontier + 1
    const annualRng = deriveYearRng(cfg.seed, worldId, firstYear, cfg.rerollCount, cfg.rerollSalt)
    const gw = getGateway()
    const firstResult = await simulateYear({
      worldId,
      year: firstYear,
      state: bundle.state,
      events: bundle.events,
      config: cfg,
      rng: annualRng,
      model: gw ? createModelPort(gw) : undefined,
      skipActionAndCollision: true
    })
    const firstProject: ProjectMeta = { ...bundle.project, frontier: firstYear }
    const firstEvents = [...bundle.events, ...firstResult.events]
    await commitYear(this.root, worldId, {
      project: firstProject,
      state: firstResult.state,
      events: firstResult.events,
      commands: [],
      rngState: firstResult.rngState,
      tokensUsed: firstResult.tokensUsed,
      calls: firstResult.calls
    })
    const firstMeta = applyCommitStats(firstProject, firstResult.tokensUsed, firstResult.calls, firstResult.events.length, firstYear)

    const rng = deriveYearRng(
      cfg.seed, worldId, firstYear, cfg.rerollCount, `${cfg.rerollSalt}:live`
    )
    const eventSequence = firstEvents.reduce((m, e) => Math.max(m, e.sequence), 0)
    const { state, live } = initLiveState({
      worldId,
      state: structuredClone(firstResult.state),
      startYear: firstYear,
      speed: liveSpeed,
      eventSequence,
      rng
    })
    live.running = true
    // 坐标与初始位置作为当前前沿的检查点落盘（不改变前沿与历史）
    await commitYear(this.root, worldId, {
      project: firstMeta,
      state,
      events: [],
      commands: [],
      rngState: String(rng.getState()),
      tokensUsed: 0,
      calls: 0
    })
    const runtime: LiveRuntime = {
      worldId, live, state, events: [], history: firstEvents, commands: [],
      project: firstMeta,
      rng, timer: null, lastTickMs: Date.now(), lastFlushMs: Date.now(), lastFrameMs: 0,
      dirty: false, dialogueTokens: 0, dialogueCalls: 0, busy: false
    }
    this.lives.set(worldId, runtime)
    runtime.timer = setInterval(() => { void this.tickLive(runtime) }, 100)
    this.emitLiveFrame(runtime)
    return this.liveFrame(runtime)
  }

  async pauseLive(worldId: string): Promise<LiveView | null> {
    const rt = this.lives.get(worldId)
    if (!rt) return null
    rt.live.running = false
    await this.flushLive(rt)
    this.emitLiveFrame(rt)
    return this.liveFrame(rt)
  }

  async setLiveSpeed(worldId: string, speed: number): Promise<LiveView | null> {
    const s = clampLiveSpeed(speed)
    const rt = this.lives.get(worldId)
    if (rt) {
      rt.live.speed = s
      rt.lastTickMs = Date.now()
      this.emitLiveFrame(rt)
    }
    await this.updateConfig(worldId, { liveSpeed: s })
    return rt ? this.liveFrame(rt) : null
  }

  getLiveView(worldId: string): LiveView | null {
    const rt = this.lives.get(worldId)
    return rt ? this.liveFrame(rt) : null
  }

  async stopLive(worldId: string): Promise<void> {
    const rt = this.lives.get(worldId)
    if (!rt) return
    rt.live.running = false
    if (rt.timer) clearInterval(rt.timer)
    rt.timer = null
    this.lives.delete(worldId)
    await this.flushLive(rt)
    this.emitLiveFrame(rt)
  }

  private async flushLive(rt: LiveRuntime): Promise<void> {
    if (!rt.dirty) return
    const events = rt.events.splice(0)
    const commands = rt.commands.splice(0)
    const tokensUsed = rt.dialogueTokens
    const calls = rt.dialogueCalls
    rt.dialogueTokens = 0
    rt.dialogueCalls = 0
    const year = rt.project.frontier
    await commitYear(this.root, rt.worldId, {
      project: rt.project,
      state: rt.state,
      events,
      commands,
      rngState: String(rt.rng.getState()),
      tokensUsed,
      calls
    })
    rt.project = applyCommitStats(rt.project, tokensUsed, calls, events.length, year)
    rt.lastFlushMs = Date.now()
    rt.dirty = false
  }

  private async tickLive(rt: LiveRuntime): Promise<void> {
    if (!rt.live.running || rt.busy) return
    const now = Date.now()
    // 允许累积至多 1 秒，避免高倍速下因单帧耗时而丢失世界时间
    const deltaMs = Math.min(1000, Math.max(0, now - rt.lastTickMs))
    rt.lastTickMs = now
    if (deltaMs <= 0) return
    rt.busy = true
    try {
      const result = await advanceLive({
        live: rt.live,
        state: rt.state,
        worldId: rt.worldId,
        deltaMinutes: (deltaMs / 1000) * rt.live.speed,
        rng: rt.rng,
        dialogue: this.dialogueProvider(rt)
      })
      rt.state = result.state
      rt.events.push(...result.events)
      rt.history.push(...result.events)
      rt.dirty = rt.dirty || result.events.length > 0 || result.activities.length > 0

      if (result.completedYears.length) {
        for (const completed of result.completedYears) {
          const year = completed + 1
          const cfg = rt.project.config
          const yearRng = deriveYearRng(cfg.seed, rt.worldId, year, cfg.rerollCount, cfg.rerollSalt)
          const gw = getGateway()
          const yearResult = await simulateYear({
            worldId: rt.worldId,
            year,
            state: rt.state,
            events: rt.history,
            config: cfg,
            rng: yearRng,
            divine: [],
            model: gw ? createModelPort(gw) : undefined,
            skipActionAndCollision: true
          })
          rt.state = yearResult.state
          const deltaEvents = [...rt.events, ...yearResult.events]
          rt.events = []
          rt.history.push(...yearResult.events)
          const tokensUsed = rt.dialogueTokens + yearResult.tokensUsed
          const calls = rt.dialogueCalls + yearResult.calls
          rt.dialogueTokens = 0
          rt.dialogueCalls = 0
          const nextProject: ProjectMeta = { ...rt.project, frontier: year }
          await commitYear(this.root, rt.worldId, {
            project: nextProject,
            state: rt.state,
            events: deltaEvents,
            commands: [],
            rngState: yearResult.rngState,
            tokensUsed,
            calls
          })
          rt.project = applyCommitStats(nextProject, tokensUsed, calls, deltaEvents.length, year)
          rt.dirty = false
          rt.lastFlushMs = Date.now()
          this.emit({
            type: 'sim:progress', worldId: rt.worldId, currentYear: year, targetYear: year,
            runState: 'running', events: deltaEvents, tokensUsed
          })
          this.emit({ type: 'world:updated', worldId: rt.worldId, reason: 'live:year', message: `实时世界已跨入第 ${year + 1} 年` })

          // 自动暂停 / 预算熔断
          const budget = budgetPause({
            tokensThisYear: tokensUsed,
            totalTokens: rt.project.stats.totalTokens,
            perYearLimit: cfg.budgets.perYearTokens,
            totalLimit: cfg.budgets.totalTokens,
            hardStop: cfg.budgets.hardStop
          })
          const reasons = yearResult.autoPauseReasons.filter((r) => cfg.autoPause[r as keyof typeof cfg.autoPause])
          if ((budget.pause && cfg.autoPause.budget) || reasons.includes('characterDeath') || reasons.includes('majorEvent')) {
            rt.live.running = false
            const msg = budget.pause ? budget.reason : reasons.includes('characterDeath') ? '有角色陨落，实时模拟已自动暂停。' : '检测到重大事件，实时模拟已自动暂停。'
            this.emit({ type: 'sim:progress', worldId: rt.worldId, currentYear: year, targetYear: year, runState: 'paused', events: [], tokensUsed: 0, message: msg })
            break
          }
        }
      } else if (rt.dirty && now - rt.lastFlushMs >= 1000) {
        await this.flushLive(rt)
      }

      if (now - rt.lastFrameMs >= 90) this.emitLiveFrame(rt)
    } catch (err) {
      rt.live.running = false
      const msg = err instanceof Error ? err.message : String(err)
      this.emit({ type: 'sim:error', worldId: rt.worldId, message: `实时模拟异常：${msg}` })
      await this.flushLive(rt)
      this.emitLiveFrame(rt)
    } finally {
      rt.busy = false
    }
  }

  /** god input：空闲时在当前年份立即权威生效；运行中排队到最早年份边界并暂停。 */
  async enqueueDivine(worldId: string, text: string): Promise<{ applied: boolean; queued: boolean; message: string }> {
    const trimmed = text.trim()
    if (!trimmed) return { applied: false, queued: false, message: '神谕内容不能为空' }
    if (this.lives.get(worldId)?.live.running) {
      await this.stopLive(worldId)
      this.emit({ type: 'world:updated', worldId, reason: 'live:paused', message: '神谕已暂停实时模拟，将在当前时刻权威生效。' })
    }
    const bundle = await loadWorld(this.root, worldId)
    const run = this.getRun(worldId, bundle)
    const cmd: DivineCommand = {
      id: `cmd_${randomBytes(5).toString('hex')}`,
      rawText: trimmed,
      year: bundle.project.frontier + (run.runState === 'running' ? 1 : 0),
      createdAt: new Date().toISOString(),
      status: 'pending',
      eventIds: []
    }
    if (run.runState === 'running') {
      run.pendingDivine.push({ commandId: cmd.id, rawText: trimmed })
      run.pendingCommands.push(cmd)
      run.pauseRequested = true
      await saveCommands(this.root, worldId, [...bundle.commands, cmd])
      this.emit({ type: 'world:updated', worldId, reason: 'divine:queued', message: '神谕已入队，将在当前年份结算边界生效并自动暂停。' })
      return { applied: false, queued: true, message: '神谕已入队，将在当前年份结算后生效。' }
    }
    const result = await this.applyDivineNow(bundle, cmd)
    await saveCommands(this.root, worldId, bundle.commands.some((c) => c.id === cmd.id)
      ? bundle.commands.map((c) => c.id === cmd.id ? result.command : c)
      : [...bundle.commands, result.command])
    if (result.ok) {
      this.emit({ type: 'world:updated', worldId, reason: 'divine:applied', message: result.command.intent?.interpretation })
      return { applied: true, queued: false, message: result.command.intent?.interpretation ?? '神谕已生效。' }
    }
    this.emit({ type: 'sim:error', worldId, message: result.command.error ?? '神谕生效失败' })
    return { applied: false, queued: false, message: result.command.error ?? '神谕生效失败' }
  }

  /** 空闲年份立即执行神谕并更新当年快照（不推进前沿）。 */
  private async applyDivineNow(bundle: WorldBundle, cmd: DivineCommand): Promise<{ ok: boolean; command: DivineCommand }> {
    const { project, state } = bundle
    const year = project.frontier
    if (year < project.startYear) {
      // 尚未开始模拟（frontier = startYear-1），神谕作用于起始年前的状态；
      // 以起始年作为生效年份，同时推进前沿到起始年，确保事件与快照一致。
      return this.applyDivineAsYear(bundle, cmd, project.startYear)
    }
    return this.applyDivineAsYear(bundle, cmd, year)
  }

  private async applyDivineAsYear(bundle: WorldBundle, cmd: DivineCommand, year: number): Promise<{ ok: boolean; command: DivineCommand }> {
    const { project } = bundle
    const state: WorldState = structuredClone(bundle.state)
    const watermark = computeIdWatermark(
      [state.characters, state.factions, state.regions, state.powerSystems, state.items],
      bundle.events
    )
    const idGen = createIdGenerator(watermark)
    const eventId = idGen('evt')
    const sequence = bundle.events.reduce((m, e) => Math.max(m, e.sequence), 0) + 1
    let exec = executeDivine(state, cmd.rawText, cmd.id, {
      worldId: project.id,
      year,
      sequence,
      eventId,
      idGen
    })
    let divineTokens = 0
    let divineCalls = 0
    const gw = getGateway()
    const port = gw ? createModelPort(gw) : undefined
    if (!exec.ok && port?.divineText) {
      try {
        const mapped = await port.divineText({ year, rawText: cmd.rawText, state })
        divineCalls = 1
        divineTokens = mapped?.tokens ?? 0
        if (mapped?.text) {
          const retry = executeDivine(state, mapped.text, cmd.id, {
            worldId: project.id,
            year,
            sequence,
            eventId,
            idGen
          })
          if (retry.ok) {
            if (retry.intent) {
              retry.intent.interpretation = `${mapped.interpretation || '模型解析'}（原文：${cmd.rawText}）`
            }
            if (retry.event) {
              retry.event.summary = retry.intent?.interpretation ?? retry.event.summary
              retry.event.narrative = `${cmd.rawText}\n\n${retry.event.narrative || mapped.interpretation}`
            }
            exec = retry
          }
        }
      } catch {
        // 模型不可用：保留规则解析失败原因，原文不丢
      }
    }
    if (!exec.ok || !exec.event) {
      return { ok: false, command: { ...cmd, status: 'failed', year, error: exec.error } }
    }

    const nextState = exec.state
    const nextProject: ProjectMeta = {
      ...project,
      frontier: year,
      stats: {
        ...project.stats,
        eventsByYear: {
          ...project.stats.eventsByYear,
          [String(year)]: (project.stats.eventsByYear[String(year)] ?? 0) + 1
        }
      }
    }
    await commitYear(this.root, project.id, {
      project: nextProject,
      state: nextState,
      events: [exec.event],
      commands: [{ ...cmd, status: 'applied', year, intent: exec.intent, eventIds: exec.eventIds }],
      rngState: '',
      tokensUsed: divineTokens,
      calls: divineCalls
    })
    if (divineTokens || divineCalls) {
      await saveProjectMeta(this.root, project.id, applyCommitStats(nextProject, divineTokens, divineCalls, 0, year))
    }
    return {
      ok: true,
      command: { ...cmd, status: 'applied', year, intent: exec.intent, eventIds: exec.eventIds }
    }
  }

  /** 推进指定年数；返回实际推进到的年份。 */
  async advance(worldId: string, years: number): Promise<number> {
    await this.stopLive(worldId)
    const bundle = await loadWorld(this.root, worldId)
    const run = this.getRun(worldId, bundle)
    if (run.runState === 'running') throw new Error('该世界正在模拟中，请先等待或暂停。')
    const targetYear = Math.min(bundle.project.frontier + Math.max(1, years), bundle.project.frontier + 500)
    run.runState = 'running'
    run.cancelRequested = false
    run.pauseRequested = false
    run.targetYear = targetYear
    run.lastMessage = undefined
    const gw = getGateway()
    const port = gw ? createModelPort(gw) : undefined
    let current = bundle
    let completed = current.project.frontier

    try {
      while (completed < targetYear) {
        if (run.cancelRequested) { run.lastMessage = '已取消快进'; break }
        if (run.pauseRequested) { run.lastMessage = '已暂停'; break }
        const year = completed + 1
        const rng = deriveYearRng(
          current.project.config.seed,
          worldId,
          year,
          current.project.config.rerollCount,
          current.project.config.rerollSalt
        )
        // 队列中的神谕在年度事务开头生效，最多每年消化一条，保证年份边界语义
        const divine: PendingDivine[] = run.pendingDivine.length ? [run.pendingDivine.shift()!] : []
        const divineCmd: DivineCommand | undefined = run.pendingCommands.shift()
        const result = await simulateYear({
          worldId,
          year,
          state: current.state,
          events: current.events,
          config: current.project.config,
          rng,
          divine,
          model: port
        })

        const applied = result.appliedCommandIds.includes(divine[0]?.commandId)
        const divineRecord: DivineCommand[] = divineCmd ? [{
          ...divineCmd,
          year,
          status: applied ? 'applied' : 'failed',
          intent: result.divineResults.find((d) => d.commandId === divineCmd.id)?.intent,
          eventIds: result.divineResults.find((d) => d.commandId === divineCmd.id)?.eventIds ?? [],
          error: applied ? undefined : (result.failedDivine.find((f) => f.commandId === divineCmd.id)?.error ?? '神谕生效失败')
        }] : []

        const nextEvents = [...current.events, ...result.events]
        const nextCommands = [...current.commands, ...divineRecord]
        const nextProject: ProjectMeta = {
          ...current.project,
          frontier: year,
          stats: { ...current.project.stats }
        }
        await commitYear(this.root, worldId, {
          project: nextProject,
          state: result.state,
          events: result.events,
          commands: divineRecord,
          rngState: result.rngState,
          tokensUsed: result.tokensUsed,
          calls: result.calls
        })
        completed = year
        current = {
          ...current,
          project: nextProject,
          state: result.state,
          events: nextEvents,
          commands: nextCommands,
          snapshotYears: [...current.snapshotYears, year]
        }

        this.emit({
          type: 'sim:progress',
          worldId,
          currentYear: year,
          targetYear,
          runState: 'running',
          events: result.events,
          tokensUsed: result.tokensUsed
        })

        // 自动暂停与预算熔断判定
        const budget = budgetPause({
          tokensThisYear: result.tokensUsed,
          totalTokens: nextProject.stats.totalTokens,
          perYearLimit: current.project.config.budgets.perYearTokens,
          totalLimit: current.project.config.budgets.totalTokens,
          hardStop: current.project.config.budgets.hardStop
        })
        if (budget.pause && current.project.config.autoPause.budget) {
          run.pauseRequested = true
          run.lastMessage = budget.reason
          this.emit({ type: 'sim:progress', worldId, currentYear: year, targetYear, runState: 'paused', events: [], tokensUsed: 0, message: budget.reason })
          break
        }
        const pauseReasons = result.autoPauseReasons.filter((r) => current.project.config.autoPause[r as keyof SimulationConfig['autoPause']])
        if (pauseReasons.length > 0 || divine.length > 0) {
          run.pauseRequested = true
          const reasonMap: Record<string, string> = {
            majorEvent: '检测到重大事件，已自动暂停。',
            characterDeath: '有角色陨落，已自动暂停。',
            divine: '神谕已生效，已自动暂停。',
            budget: budget.reason ?? '预算触顶，已自动暂停。',
            modelFailure: '模型连续失败，已自动暂停。'
          }
          run.lastMessage = divine.length > 0 ? reasonMap.divine : pauseReasons.map((r) => reasonMap[r] ?? r).join(' ')
          this.emit({ type: 'sim:progress', worldId, currentYear: year, targetYear, runState: 'paused', events: [], tokensUsed: 0, message: run.lastMessage })
          break
        }
      }
    } catch (err) {
      run.lastMessage = err instanceof Error ? err.message : String(err)
      this.emit({ type: 'sim:error', worldId, message: run.lastMessage })
      throw err
    } finally {
      run.runState = run.pauseRequested && completed < targetYear ? 'paused' : 'idle'
      run.pauseRequested = false
      run.cancelRequested = false
      this.emit({
        type: 'sim:progress',
        worldId,
        currentYear: completed,
        targetYear,
        runState: run.runState,
        events: [],
        tokensUsed: 0,
        message: run.lastMessage
      })
      this.emit({ type: 'world:updated', worldId, reason: 'advance', message: `已推进至第 ${completed} 年` })
    }
    return completed
  }

  pause(worldId: string): void {
    const run = this.runs.get(worldId)
    if (run?.runState === 'running') run.pauseRequested = true
  }

  cancel(worldId: string): void {
    const run = this.runs.get(worldId)
    if (run?.runState === 'running') run.cancelRequested = true
  }

  /** 快进到指定年份（仅支持向前；回退请调用 rewind）。 */
  async fastForward(worldId: string, targetYear: number): Promise<number> {
    const bundle = await loadWorld(this.root, worldId)
    if (targetYear === bundle.project.frontier) return targetYear
    if (targetYear < bundle.project.frontier) throw new Error('目标年份早于当前前沿，请使用回退操作。')
    return this.advance(worldId, targetYear - bundle.project.frontier)
  }

  /** 回退并重采样（FR-5.3 / 5.4 / 10.2）。 */
  async rewind(worldId: string, targetYear: number, opts?: { rerollToFrontier?: boolean }): Promise<{
    frontier: number
    oldFrontier: number
    rerollCount: number
    snapshotHash: string
    rerolledTo?: number
  }> {
    await this.stopLive(worldId)
    const run = this.getRun(worldId)
    const bundle = await loadWorld(this.root, worldId)
    const check = canRewind({
      startYear: bundle.project.startYear,
      frontier: bundle.project.frontier,
      targetYear,
      running: run.runState === 'running'
    })
    if (!check.ok) throw new Error(check.reason)
    // 精确读取目标年快照（loadWorld 已校验提交点一致性）
    const snapRaw = await readJsonFile<unknown>(join(this.root, 'worlds', worldId, 'snapshots', `${targetYear}.json`))
    const snapshot = SnapshotSchema.safeParse(snapRaw)
    if (!snapshot.success) throw new Error(`缺少第 ${targetYear} 年末快照，无法回退。`)

    const beforeEvents = bundle.events
    const beforeHash = snapshot.data.stateHash
    const events = truncateEventsToYear(beforeEvents, targetYear)
    const commands = truncateCommandsToYear(bundle.commands, targetYear)
    const historyCheck = assertHistoryPreserved({
      beforeEvents,
      afterEvents: events,
      beforeStateHash: beforeHash,
      afterStateHash: hashState(snapshot.data.state),
      targetYear
    })
    if (!historyCheck.ok) throw new Error(`回退一致性校验失败：${historyCheck.errors.join('；')}`)

    const oldFrontier = bundle.project.frontier
    const newSalt = randomBytes(8).toString('hex')
    const reroll = nextReroll(bundle.project.config, newSalt)
    const nextProject: ProjectMeta = {
      ...bundle.project,
      frontier: targetYear,
      config: { ...bundle.project.config, ...reroll }
    }
    await persistRewind(this.root, worldId, {
      project: nextProject,
      state: snapshot.data.state,
      events,
      commands
    })

    // 清空队列：被丢弃未来的神谕不得残留
    run.pendingDivine = commands.filter((c) => c.status === 'pending').map((c) => ({ commandId: c.id, rawText: c.rawText }))
    run.pendingCommands = commands.filter((c) => c.status === 'pending')
    run.runState = 'idle'
    run.targetYear = targetYear
    run.lastMessage = `已回退至第 ${targetYear} 年，随机源已重新采样（第 ${reroll.rerollCount} 次重演）。`

    this.emit({ type: 'world:updated', worldId, reason: 'rewind', message: run.lastMessage })

    const shouldReroll = opts?.rerollToFrontier ?? nextProject.config.rerollBehavior === 'rerollToFrontier'
    if (shouldReroll && oldFrontier > targetYear) {
      await this.fastForward(worldId, oldFrontier)
      return { frontier: oldFrontier, oldFrontier, rerollCount: reroll.rerollCount, snapshotHash: beforeHash, rerolledTo: oldFrontier }
    }
    return { frontier: targetYear, oldFrontier, rerollCount: reroll.rerollCount, snapshotHash: beforeHash }
  }

  /** 历史只读回看：返回指定年份末的状态快照（不截断未来）。 */
  async getSnapshot(worldId: string, year: number): Promise<{ year: number; state: WorldState; stateHash: string; eventCursor: number }> {
    const raw = await readJsonFile<unknown>(join(this.root, 'worlds', worldId, 'snapshots', `${year}.json`))
    const snap = SnapshotSchema.safeParse(raw)
    if (!snap.success) throw new Error(`第 ${year} 年快照不存在或已损坏。`)
    return { year: snap.data.year, state: snap.data.state, stateHash: snap.data.stateHash, eventCursor: snap.data.eventCursor }
  }

  async exportChronicle(worldId: string, opts: ChronicleExportOptions = {}): Promise<string> {
    const bundle = await loadWorld(this.root, worldId)
    const events = bundle.events
      .filter((e) => (opts.fromYear === undefined || e.year >= opts.fromYear) && (opts.toYear === undefined || e.year <= opts.toYear))
      .filter((e) => (!opts.onlyMajor || e.importance >= 4))
      .filter((e) => (opts.includeDivine !== false || e.source !== 'divine'))
      .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
    const lines: string[] = [`# ${bundle.project.name} · 编年史`, '']
    let year = -Infinity
    for (const e of events) {
      if (e.year !== year) { year = e.year; lines.push(`## 第 ${year} 年`, '') }
      lines.push(`### ${e.title}  〔${e.type} / 重要度 ${e.importance}${e.source === 'divine' ? ' / 神谕' : ''}〕`, '')
      lines.push(e.narrative || e.summary, '')
      if (e.causeEventIds.length) lines.push(`> 前因：${e.causeEventIds.join('、')}`, '')
    }
    return lines.join('\n')
  }

  async generateChapter(worldId: string, opts: { fromYear: number; toYear: number; style?: string }): Promise<{ text: string; usedModel: boolean }> {
    const bundle = await loadWorld(this.root, worldId)
    const events = bundle.events.filter((e) => e.year >= opts.fromYear && e.year <= opts.toYear)
      .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
    if (events.length === 0) return { text: '所选年份区间尚无事件。', usedModel: false }
    const summary = events.map((e) => `第${e.year}年：${e.title}——${e.summary}`).join('\n')
    const gw = getGateway()
    if (!gw) return { text: summary, usedModel: false }
    const out = await gw.complete(
      `根据以下已发生事件，改写成一段连贯的中文小说章节初稿，不改变任何事实与因果，文风：${opts.style ?? bundle.project.config.narrativeStyle}。\n\n${summary}`,
      { maxTokens: 1600, temperature: 0.85 }
    )
    if (!out) return { text: summary, usedModel: false }
    return { text: out.text, usedModel: true }
  }

  async parseCharacterTexts(raws: string[]): Promise<Array<{ fields: Character; usedModel: boolean }>> {
    const gw = getGateway()
    return Promise.all(raws.map(async (raw) => {
      const { fields, usedModel } = await parseCharacterWithModel(raw, gw)
      const draft = parseCharacterText(raw)
      draft.name = fields.name || draft.name
      draft.profile = {
        ...draft.profile,
        gender: fields.gender ?? draft.profile.gender,
        age: fields.age ?? draft.profile.age,
        appearance: fields.appearance ?? draft.profile.appearance,
        identity: fields.identity ?? draft.profile.identity
      }
      if (fields.personality.length) draft.personality = fields.personality
      if (fields.goals.length) draft.goals = fields.goals.map((text) => ({ text, priority: 1 }))
      draft.definitionRaw = raw.trim()
      return { fields: draft, usedModel }
    }))
  }

  async exportWorld(worldId: string): Promise<Record<string, unknown>> {
    return exportWorldBundle(this.root, worldId)
  }

  async importWorld(payload: unknown): Promise<string> {
    const id = await importWorldBundle(this.root, payload)
    this.emit({ type: 'world:updated', worldId: id, reason: 'imported' })
    return id
  }
}

function clampLiveSpeed(speed: number): number {
  return Number.isFinite(speed) && speed > 0 ? Math.min(speed, 525_600_000) : 60
}

/** 与 commitYear 内统计口径保持一致的元数据累加。 */
function applyCommitStats(project: ProjectMeta, tokensUsed: number, calls: number, eventCount: number, year: number): ProjectMeta {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    stats: {
      ...project.stats,
      totalTokens: project.stats.totalTokens + tokensUsed,
      totalCalls: project.stats.totalCalls + calls,
      tokensByYear: {
        ...project.stats.tokensByYear,
        [String(year)]: (project.stats.tokensByYear[String(year)] ?? 0) + tokensUsed
      },
      eventsByYear: {
        ...project.stats.eventsByYear,
        [String(year)]: (project.stats.eventsByYear[String(year)] ?? 0) + eventCount
      }
    }
  }
}
