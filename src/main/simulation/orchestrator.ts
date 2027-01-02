// 模拟编排器（主进程单写者）：年度事务、快进/暂停/单步/取消、神谕排队、回退重演、
// 预算熔断、崩溃恢复与进度推送。所有状态变更最终由 shared 引擎校验结算。
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readJsonFile } from '../storage/atomic'
import type { Character, CharacterPatch, DivineAnalysis, DivineCommand, ProjectMeta, SimulationConfig, WorldEvent, WorldState } from '../../shared/schema'
import { CharacterPatchSchema, ProjectMetaSchema, SimulationConfigSchema, SnapshotSchema } from '../../shared/schema'
import { createProject } from '../../shared/engine/world'
import { simulateYear, type PendingDivine } from '../../shared/engine/simulate'
import { executeDivine } from '../../shared/engine/divine'
import { canRewind, budgetPause, truncateEventsToYear, truncateCommandsToYear, nextReroll, assertHistoryPreserved } from '../../shared/engine/timeline'
import { advanceLive, initLiveState, toLiveView, type LiveState, type LiveView } from '../../shared/engine/live'
import { deriveYearRng, Rng } from '../../shared/rng'
import { computeIdWatermark, createIdGenerator } from '../../shared/ids'
import { hashState } from '../../shared/hash'
import { normalizeCharacters } from '../../shared/engine/normalize'
import { parseCharacterText } from '../../shared/engine/character-parse'
import {
  createWorld, loadWorld, listWorlds, commitYear, persistRewind,
  saveProjectMeta, deleteWorld, exportWorldBundle, importWorldBundle,
  updateCharacter, acquireWorkspaceLock, readWorkspaceMeta,
  type WorldBundle, type WorldSummary, type WorkspaceMeta
} from '../storage/workspace'
import {
  getGateway, refreshGateway, createModelPort, parseCharacterWithModel, parseWorldDraftWithModel,
  type ModelGateway
} from '../agent/model-gateway'
import {
  CharacterAgentRegistry, buildCharacterContext, createCharacterAgentPort, decideAllCharacters
} from '../agent/character-agent'
import type { ModelPort } from '../../shared/engine/simulate'
import type { WorldDraft } from '../../shared/engine/world-parse'
import type { McpStatusPush } from '../mcp/settings'

export type PushEvent =
  | { type: 'mcp:status'; status: McpStatusPush }
  | { type: 'world:updated'; worldId: string; reason: string; message?: string }
  | { type: 'assistant:chunk'; scope: 'global' | 'project'; worldId?: string; sessionId: string; messageId: string; text: string }
  | { type: 'assistant:done'; scope: 'global' | 'project'; worldId?: string; sessionId: string; messageId: string }
  | { type: 'assistant:status'; scope: 'global' | 'project'; worldId?: string; sessionId: string; state: 'idle' | 'sending' | 'streaming' | 'aborted' | 'error'; messageId?: string }
  | { type: 'assistant:usage'; scope: 'global' | 'project'; worldId?: string; sessionId: string; tokens: number; totalTokens: number; modelId?: string }
  | { type: 'assistant:sessions'; scope: 'global' | 'project'; worldId?: string; sessionId: string }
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
  /** 正在执行的 tick；停止实时模拟时须等待其完成，避免最后一个 tick 的事件丢失。 */
  ticking?: Promise<void>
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
  private readonly characterAgents = new CharacterAgentRegistry()
  private lockRelease: (() => Promise<void>) | null = null
  private readonly emit: (event: PushEvent) => void

  /** AI-only 门禁：生产运行与真实模型验收车道强制每个角色行为来自其独立 Agent；
   *  离线确定性测试车道（NODE_ENV=test 且未显式开启）保留规则基线以验算业务不变式。 */
  private get requireAgents(): boolean {
    return process.env.WORLDWEAVER_REQUIRE_CHARACTER_AGENTS === '1' || process.env.NODE_ENV !== 'test'
  }

  /** 年度模拟模型端口：角色行动逐角色调用其独立 dsh agent，叙事/神谕分析仍走全局网关。 */
  private agentModelPort(gw: ModelGateway): ModelPort {
    const base = createModelPort(gw)
    return {
      ...base,
      decideActions: async (ctx) => {
        if (!ctx.characterContexts?.length) return base.decideActions?.(ctx) ?? null
        const out = await decideAllCharacters(this.characterAgents, ctx.characterContexts)
        return { proposals: out.proposals, tokens: out.tokens }
      }
    }
  }

  private characterContextBuilder(narrativeStyle: string) {
    return (state: Parameters<typeof buildCharacterContext>[0], history: Parameters<typeof buildCharacterContext>[1], ids: string[], year: number) =>
      ids.map(id => buildCharacterContext(state, history, id, year, narrativeStyle))
  }

  /** 按角色模型绑定变更时释放并重建对应 Agent 实例。 */
  async invalidateCharacterAgents(characterId?: string): Promise<void> {
    await this.characterAgents.invalidate(characterId)
  }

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
    await this.characterAgents.dispose()
    await this.lockRelease?.()
    this.lockRelease = null
  }

  private getRun(worldId: string, bundle?: WorldBundle): ActiveRun {
    let run = this.runs.get(worldId)
    if (!run) {
      run = {
        worldId,
        runState: 'idle',
        targetYear: bundle?.project.frontier ?? 0,
        cancelRequested: false,
        pauseRequested: false,
        pendingDivine: []
      }
      this.runs.set(worldId, run)
    }
    return run
  }

  getRunStatus(worldId: string, bundle?: WorldBundle): RunStatus {
    const run = this.runs.get(worldId) ?? (bundle ? this.getRun(worldId, bundle) : undefined)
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
        parsed.push(mergeCharacterFields(item.raw, fields))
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

  /** 自然语言 -> 结构化世界草案（模型优先，离线规则兜底）。 */
  async parseWorldDraft(text: string, currentDraft?: WorldDraft): Promise<{ draft: WorldDraft; usedModel: boolean }> {
    return parseWorldDraftWithModel(text, getGateway() ?? undefined, currentDraft)
  }

  /** 由自然语言（或已确认草案）直接创建新故事 / 新世界。 */
  async createWorldFromText(text: string, draft?: WorldDraft): Promise<WorldBundle> {
    const resolved = draft ?? (await this.parseWorldDraft(text)).draft
    return this.createWorld({
      name: resolved.name,
      setting: resolved.setting,
      characters: resolved.characters.map((item) => ({ raw: item.raw, character: item.character as Record<string, unknown> })),
      config: { startYear: resolved.startYear, narrativeStyle: resolved.narrativeStyle }
    })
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
    if (patch.startYear !== undefined && patch.startYear !== bundle.project.startYear) {
      throw new Error('起始年份决定时间轴基线，禁止在运行中修改。')
    }
    if (patch.rerollCount !== undefined && patch.rerollCount !== bundle.project.config.rerollCount) {
      throw new Error('重演计数只能由回退操作递增，禁止直接修改。')
    }
    // 嵌套对象按字段浅合并，避免局部预算/自动暂停补丁抹掉其余开关
    const merged = {
      ...bundle.project.config,
      ...patch,
      ...(patch.budgets ? { budgets: { ...bundle.project.config.budgets, ...patch.budgets } } : {}),
      ...(patch.autoPause ? { autoPause: { ...bundle.project.config.autoPause, ...patch.autoPause } } : {})
    }
    const config = SimulationConfigSchema.parse(merged)
    await saveProjectMeta(this.root, worldId, { ...bundle.project, config })
    // 实时运行时的 project 缓存参与后续 commitYear，必须同步最新配置，否则会覆盖运行中的配置变更
    const rt = this.lives.get(worldId)
    if (rt) {
      rt.project = { ...rt.project, config }
      if (patch.liveSpeed !== undefined) {
        rt.live.speed = config.liveSpeed
        rt.lastTickMs = Date.now()
      }
    }
    this.emit({ type: 'world:updated', worldId, reason: 'config' })
    return config
  }

  /** 编辑在世角色档案（含 Agent 温度）；已故角色与运行中的世界拒绝编辑。 */
  async updateCharacter(worldId: string, characterId: string, patch: CharacterPatch): Promise<Character> {
    const parsed = CharacterPatchSchema.parse(patch)
    const run = this.runs.get(worldId)
    if (run?.runState === 'running') throw new Error('模拟运行中，请先暂停后再编辑角色。')
    const next = await updateCharacter(this.root, worldId, characterId, parsed)
    const updated = next.characters.find((c) => c.id === characterId)
    if (!updated) throw new Error(`角色 ${characterId} 不存在。`)
    const rt = this.lives.get(worldId)
    if (rt) {
      rt.state = { ...rt.state, characters: rt.state.characters.map((c) => c.id === characterId ? updated : c) }
    }
    this.emit({ type: 'world:updated', worldId, reason: 'character' })
    return updated
  }

  // ==================== 上帝视角实时模拟（连续时间 + 移动 + 对话） ====================

  private liveFrame(rt: LiveRuntime): LiveView {
    return toLiveView({ live: rt.live, state: rt.state, worldId: rt.worldId, running: rt.live.running })
  }

  private emitLiveFrame(rt: LiveRuntime): void {
    rt.lastFrameMs = Date.now()
    this.emit({ type: 'live:frame', worldId: rt.worldId, frame: this.liveFrame(rt) })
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
    const annualRng = deriveYearRng(cfg.seed, firstYear, cfg.rerollCount, cfg.rerollSalt)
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
      eventCursor: eventCursorOf(firstEvents),
      tokensUsed: firstResult.tokensUsed,
      calls: firstResult.calls
    })
    const rng = deriveYearRng(
      cfg.seed, firstYear, cfg.rerollCount, `${cfg.rerollSalt}:live`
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
    // 坐标与初始位置作为当前前沿的检查点落盘（不改变前沿、历史与统计）
    const checkpoint = await commitYear(this.root, worldId, {
      project: firstProject,
      state,
      events: [],
      commands: [],
      rngState: String(rng.getState()),
      eventCursor: eventCursorOf(firstEvents),
      tokensUsed: 0,
      calls: 0
    })
    const runtime: LiveRuntime = {
      worldId, live, state, events: [], history: firstEvents, commands: [],
      project: checkpoint,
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
    // 等待在途 tick（可能正在等待真实模型返回）结算完毕，再落盘并移除运行时
    if (rt.ticking) await rt.ticking.catch(() => undefined)
    this.lives.delete(worldId)
    await this.flushLive(rt)
    this.emitLiveFrame(rt)
  }

  private async flushLive(rt: LiveRuntime): Promise<void> {
    if (!rt.dirty && rt.events.length === 0 && rt.commands.length === 0) return
    const events = rt.events.splice(0)
    const commands = rt.commands.splice(0)
    const tokensUsed = rt.dialogueTokens
    const calls = rt.dialogueCalls
    rt.dialogueTokens = 0
    rt.dialogueCalls = 0
    rt.project = await commitYear(this.root, rt.worldId, {
      project: rt.project,
      state: rt.state,
      events,
      commands,
      rngState: String(rt.rng.getState()),
      eventCursor: eventCursorOf(rt.history),
      tokensUsed,
      calls
    })
    rt.lastFlushMs = Date.now()
    rt.dirty = false
  }

  private tickLive(rt: LiveRuntime): void {
    if (rt.ticking) return
    const task = this.runTickLive(rt)
    rt.ticking = task
    void task.finally(() => { if (rt.ticking === task) rt.ticking = undefined })
  }

  private async runTickLive(rt: LiveRuntime): Promise<void> {
    if (!rt.live.running || rt.busy) return
    const now = Date.now()
    // 允许累积至多 1 秒，避免高倍速下因单帧耗时而丢失世界时间
    const deltaMs = Math.min(1000, Math.max(0, now - rt.lastTickMs))
    rt.lastTickMs = now
    if (deltaMs <= 0) return
    rt.busy = true
    const strict = this.requireAgents
    try {
      const result = await advanceLive({
        live: rt.live,
        state: rt.state,
        worldId: rt.worldId,
        deltaMinutes: (deltaMs / 1000) * rt.live.speed,
        rng: rt.rng,
        characterAgent: strict ? createCharacterAgentPort(this.characterAgents) : undefined,
        requireAgents: strict,
        history: rt.history,
        narrativeStyle: rt.project.config.narrativeStyle
      })
      rt.dialogueTokens += result.tokensUsed
      rt.dialogueCalls += result.calls
      rt.state = result.state
      rt.events.push(...result.events)
      rt.history.push(...result.events)
      rt.dirty = rt.dirty || result.events.length > 0 || result.activities.length > 0

      if (result.completedYears.length) {
        for (const completed of result.completedYears) {
          const year = completed + 1
          const cfg = rt.project.config
          const yearRng = deriveYearRng(cfg.seed, year, cfg.rerollCount, cfg.rerollSalt)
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
          rt.project = await commitYear(this.root, rt.worldId, {
            project: nextProject,
            state: rt.state,
            events: deltaEvents,
            commands: [],
            rngState: yearResult.rngState,
            eventCursor: eventCursorOf(rt.history),
            tokensUsed,
            calls
          })
          rt.dirty = false
          rt.lastFlushMs = Date.now()
          this.emit({
            type: 'sim:progress', worldId: rt.worldId, currentYear: year, targetYear: year,
            runState: 'running', events: deltaEvents, tokensUsed
          })
          this.emit({ type: 'world:updated', worldId: rt.worldId, reason: 'live:year', message: `实时世界已跨入第 ${year} 年` })

          // 自动暂停 / 预算熔断（统计账本已累计本年全部对白与结算 token）
          const budget = budgetPause({
            tokensThisYear: rt.project.stats.tokensByYear[String(year)] ?? 0,
            totalTokens: rt.project.stats.totalTokens,
            perYearLimit: cfg.budgets.perYearTokens,
            totalLimit: cfg.budgets.totalTokens,
            hardStop: cfg.budgets.hardStop
          })
          const reasons = yearResult.autoPauseReasons.filter((r) => cfg.autoPause[r as keyof typeof cfg.autoPause])
          if ((budget.pause && cfg.autoPause.budget) || reasons.length > 0) {
            rt.live.running = false
            const msg = budget.pause && cfg.autoPause.budget
              ? budget.reason
              : reasons.includes('characterDeath')
                ? '有角色陨落，实时模拟已自动暂停。'
                : reasons.includes('modelFailure')
                  ? '模型连续失败，实时模拟已自动暂停。'
                  : '检测到重大事件，实时模拟已自动暂停。'
            this.emit({ type: 'sim:progress', worldId: rt.worldId, currentYear: year, targetYear: year, runState: 'paused', events: [], tokensUsed: 0, message: msg })
            break
          }
        }
      } else if (rt.dirty && now - rt.lastFlushMs >= 1000) {
        await this.flushLive(rt)
        const liveBudget = budgetPause({
          tokensThisYear: rt.project.stats.tokensByYear[String(rt.project.frontier)] ?? 0,
          totalTokens: rt.project.stats.totalTokens,
          perYearLimit: rt.project.config.budgets.perYearTokens,
          totalLimit: rt.project.config.budgets.totalTokens,
          hardStop: rt.project.config.budgets.hardStop
        })
        if (liveBudget.pause && rt.project.config.autoPause.budget) {
          rt.live.running = false
          this.emit({ type: 'sim:progress', worldId: rt.worldId, currentYear: rt.project.frontier, targetYear: rt.project.frontier, runState: 'paused', events: [], tokensUsed: 0, message: liveBudget.reason })
        }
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
  async enqueueDivine(worldId: string, text: string, extraContext?: string): Promise<{ applied: boolean; queued: boolean; message: string }> {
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
      run.pendingDivine.push({ commandId: cmd.id, rawText: trimmed, createdAt: cmd.createdAt })
      run.pauseRequested = true
      this.emit({ type: 'world:updated', worldId, reason: 'divine:queued', message: '神谕已入队，将在当前年份结算边界生效并自动暂停。' })
      return { applied: false, queued: true, message: '神谕已入队，将在当前年份结算后生效。' }
    }
    const result = await this.applyDivineNow(bundle, cmd, extraContext)
    if (result.ok) {
      this.emit({ type: 'world:updated', worldId, reason: 'divine:applied', message: result.command.intent?.interpretation })
      return { applied: true, queued: false, message: result.command.intent?.interpretation ?? '神谕已生效。' }
    }
    this.emit({ type: 'sim:error', worldId, message: result.command.error ?? '神谕生效失败' })
    return { applied: false, queued: false, message: result.command.error ?? '神谕生效失败' }
  }

  /** 空闲年份立即执行神谕并更新当年快照（不推进前沿）。 */
  private async applyDivineNow(bundle: WorldBundle, cmd: DivineCommand, extraContext?: string): Promise<{ ok: boolean; command: DivineCommand }> {
    const { project, state } = bundle
    const year = project.frontier
    if (year < project.startYear) {
      // 尚未开始模拟（frontier = startYear-1），神谕作用于起始年前的状态；
      // 以起始年作为生效年份，同时推进前沿到起始年，确保事件与快照一致。
      return this.applyDivineAsYear(bundle, cmd, project.startYear, extraContext)
    }
    return this.applyDivineAsYear(bundle, cmd, year, extraContext)
  }

  private async applyDivineAsYear(bundle: WorldBundle, cmd: DivineCommand, year: number, extraContext?: string): Promise<{ ok: boolean; command: DivineCommand }> {
    const { project } = bundle
    const state: WorldState = structuredClone(bundle.state)
    const watermark = computeIdWatermark(
      [state.characters, state.factions, state.regions, state.powerSystems, state.items],
      bundle.events
    )
    const idGen = createIdGenerator(watermark)
    const sequence = bundle.events.reduce((m, e) => Math.max(m, e.sequence), 0) + 1
    // 事件 ID 与 sequence 一一对应（同 simulateYear），避免与既有事件重号导致记忆串扰
    const eventId = `evt_${sequence}`
    let divineTokens = 0
    let divineCalls = 0
    let analysis: DivineAnalysis | undefined
    const gw = getGateway()
    const port = gw ? createModelPort(gw) : undefined
    if (port?.divineAnalyze) {
      try {
        const analyzed = await port.divineAnalyze({ year, rawText: cmd.rawText, state, eventId, extraContext })
        divineCalls = 1
        divineTokens = analyzed?.tokens ?? 0
        if (analyzed?.analysis) analysis = analyzed.analysis
      } catch (err) {
        console.warn('[WorldWeaver] 独立神谕代理不可用，离线规则分析器兜底:', err instanceof Error ? err.message : String(err))
      }
    }
    const exec = executeDivine(state, cmd.rawText, cmd.id, {
      worldId: project.id,
      year,
      sequence,
      eventId,
      idGen,
      analysis
    })
    const frontierSnap = SnapshotSchema.safeParse(
      await readJsonFile<unknown>(join(this.root, 'worlds', project.id, 'snapshots', `${project.frontier}.json`))
    )
    const fallbackRng = deriveYearRng(
      project.config.seed, year, project.config.rerollCount, project.config.rerollSalt
    )
    const rngState = frontierSnap.success ? frontierSnap.data.rngState : String(fallbackRng.getState())

    if (!exec.ok || !exec.event) {
      // 仅空内容或引擎级异常才失败；原文同样留痕，不改动世界状态、事件与前沿年份。
      const failed: DivineCommand = { ...cmd, status: 'failed', year: project.frontier, error: exec.error }
      await commitYear(this.root, project.id, {
        project,
        state: bundle.state,
        events: [],
        commands: [failed],
        rngState,
        eventCursor: eventCursorOf(bundle.events),
        tokensUsed: divineTokens,
        calls: divineCalls
      })
      return { ok: false, command: failed }
    }
    await commitYear(this.root, project.id, {
      project: { ...project, frontier: year },
      state: exec.state,
      events: [exec.event],
      commands: [{ ...cmd, status: 'applied', year, intent: exec.intent, eventIds: exec.eventIds }],
      rngState,
      eventCursor: eventCursorOf([...bundle.events, exec.event]),
      tokensUsed: divineTokens,
      calls: divineCalls
    })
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
    const delta = Number.isFinite(years) ? Math.floor(years) : 1
    const targetYear = bundle.project.frontier + Math.max(1, delta)
    run.runState = 'running'
    run.cancelRequested = false
    run.pauseRequested = false
    run.targetYear = targetYear
    run.lastMessage = undefined
    const gw = getGateway()
    const port = gw ? this.agentModelPort(gw) : undefined
    const strict = this.requireAgents
    let current = bundle
    let completed = current.project.frontier

    try {
      while (completed < targetYear) {
        if (run.cancelRequested) { run.lastMessage = '已取消快进'; break }
        // 队列中的神谕在年度事务开头生效，最多每年消化一条，保证年份边界语义；
        // 即使入队同时设置了 pauseRequested，也要先让已入队神谕在当前年份边界结算。
        const divine: PendingDivine[] = run.pendingDivine.length ? [run.pendingDivine.shift()!] : []
        if (run.pauseRequested && divine.length === 0) { run.lastMessage = '已暂停'; break }
        const year = completed + 1
        const rng = deriveYearRng(
          current.project.config.seed,
          year,
          current.project.config.rerollCount,
          current.project.config.rerollSalt
        )
        const result = await simulateYear({
          worldId,
          year,
          state: current.state,
          events: current.events,
          config: current.project.config,
          rng,
          divine,
          model: port,
          requireCharacterAgents: strict,
          buildCharacterContexts: strict ? this.characterContextBuilder(current.project.config.narrativeStyle) : undefined
        })

        if (strict && result.modelFailures > 0) {
          this.emit({
            type: 'sim:error', worldId,
            message: `第 ${year} 年有 ${result.modelFailures} 个角色 Agent 未能输出合法行为，角色行为未降级为规则。`
          })
        }

        const pending = divine[0]
        const applied = pending ? result.appliedCommandIds.includes(pending.commandId) : false
        const execution = pending ? result.divineResults.find((d) => d.commandId === pending.commandId) : undefined
        const divineRecord: DivineCommand[] = pending ? [{
          id: pending.commandId,
          rawText: pending.rawText,
          createdAt: pending.createdAt,
          year,
          status: applied ? 'applied' : 'failed',
          intent: execution?.intent,
          eventIds: execution?.eventIds ?? [],
          error: applied ? undefined : (result.failedDivine.find((f) => f.commandId === pending.commandId)?.error ?? '神谕生效失败')
        }] : []

        const nextEvents = [...current.events, ...result.events]
        const nextCommands = [...current.commands, ...divineRecord]
        const committed = await commitYear(this.root, worldId, {
          project: { ...current.project, frontier: year },
          state: result.state,
          events: result.events,
          commands: divineRecord,
          rngState: result.rngState,
          eventCursor: eventCursorOf(nextEvents),
          tokensUsed: result.tokensUsed,
          calls: result.calls
        })
        completed = year
        current = {
          ...current,
          project: committed,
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
          tokensThisYear: committed.stats.tokensByYear[String(year)] ?? 0,
          totalTokens: committed.stats.totalTokens,
          perYearLimit: current.project.config.budgets.perYearTokens,
          totalLimit: current.project.config.budgets.totalTokens,
          hardStop: current.project.config.budgets.hardStop
        })
        const pauseReasons = result.autoPauseReasons.filter((r) => current.project.config.autoPause[r as keyof SimulationConfig['autoPause']])
        if (budget.pause && current.project.config.autoPause.budget) {
          run.pauseRequested = true
          run.lastMessage = budget.reason
          this.emit({ type: 'sim:progress', worldId, currentYear: year, targetYear, runState: 'paused', events: [], tokensUsed: 0, message: budget.reason })
          break
        }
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

    // 运行态在 rewind 前已停止；被丢弃未来的神谕随 divine.jsonl 截断一并作废
    run.pendingDivine = []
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
    // 控制提示词规模：推理型真实模型在超长事件摘要上容易超时，按重要度取前 40 条并截断摘要，仍按时间顺序交付
    const selected = [...events]
      .sort((a, b) => b.importance - a.importance || a.year - b.year || a.sequence - b.sequence)
      .slice(0, 40)
      .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
    const summary = selected.map((e) => `第${e.year}年：${e.title}——${e.summary.slice(0, 160)}`).join('\n').slice(0, 6000)
    const gw = getGateway()
    if (!gw) return { text: summary, usedModel: false }
    const out = await gw.complete(
      `根据以下已发生事件，改写成一段连贯的中文小说章节初稿，不改变任何事实与因果，文风：${opts.style ?? bundle.project.config.narrativeStyle}。\n\n${summary}`,
      { maxTokens: 5000, temperature: gw.defaultTemperature, timeoutMs: 180_000, retryOnTimeout: true }
    )
    if (!out) return { text: summary, usedModel: false }
    return { text: out.text, usedModel: true }
  }

  async parseCharacterTexts(raws: string[]): Promise<Array<{ fields: Character; usedModel: boolean }>> {
    const gw = getGateway()
    const out: Array<{ fields: Character; usedModel: boolean }> = []
    // 串行解析：本机模型网关对并发请求容易限流，逐个解析既稳定又保持输入顺序
    for (const raw of raws) {
      const { fields, usedModel } = await parseCharacterWithModel(raw, gw)
      out.push({ fields: mergeCharacterFields(raw, fields), usedModel })
    }
    return out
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

/** 将模型解析出的角色字段与离线规则解析结果合并，保留原文与确定性默认值。 */
function mergeCharacterFields(raw: string, fields: Awaited<ReturnType<typeof parseCharacterWithModel>>['fields']): Character {
  const draft = parseCharacterText(raw)
  draft.name = fields.name || draft.name
  draft.profile = {
    ...draft.profile,
    gender: fields.gender ?? draft.profile.gender,
    age: fields.age ?? draft.profile.age,
    appearance: fields.appearance ?? draft.profile.appearance,
    identity: fields.identity ?? draft.profile.identity
  }
  if (fields.lifespanYears) draft.state = { ...draft.state, lifespanYears: fields.lifespanYears }
  if (fields.personality.length) draft.personality = fields.personality
  if (fields.mindset) draft.mindset = fields.mindset
  if (fields.moral) draft.moral = fields.moral
  if (fields.goals.length) draft.goals = fields.goals.map((text) => ({ text, priority: 1 }))
  draft.definitionRaw = raw.trim()
  return draft
}

function clampLiveSpeed(speed: number): number {
  return Number.isFinite(speed) && speed > 0 ? Math.min(speed, 525_600_000) : 60
}

function eventCursorOf(events: readonly WorldEvent[]): number {
  return events.reduce((max, e) => Math.max(max, e.sequence), 0)
}
