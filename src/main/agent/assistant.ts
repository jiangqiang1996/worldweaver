// 全局助手与项目级助手（神谕）统一服务：
// - global 作用域：自然语言创建世界/故事、迭代草案、联网搜索、通用问答；
// - project 作用域：即「神谕」——逐角色影响分析与认知边界的权威指令，兼支持问答与联网检索。
// 所有联网能力共用零凭据 web-search，所有结构化变更一律经 SimulationOrchestrator 权威落盘。
import { randomBytes } from 'node:crypto'
import type { WorldDraft } from '../../shared/engine/world-parse'
import { formatSearchContext, webFetch, webSearch, type WebSearchResult, type WebSearchSource } from './web-search'
import { getGatewayForAgent, type ModelGateway } from './model-gateway'
import type { PushEvent } from '../simulation/orchestrator'
import type { SimulationOrchestrator } from '../simulation/orchestrator'

export type AssistantScope = 'global' | 'project'

export interface AssistantAction {
  kind: 'world_created' | 'draft_ready' | 'divine_applied' | 'web_search'
  label: string
  worldId?: string
}

export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: string
  sources?: WebSearchSource[]
  action?: AssistantAction
  /** 待确认/可继续修改的世界草案（仅全局助手） */
  pendingDraft?: WorldDraft
  /** 本条助手消息消耗的 token（诊断与上下文用量） */
  tokens?: number
}

export interface AssistantSendOptions {
  scope: AssistantScope
  worldId?: string
  sessionId?: string
  text: string
  webSearch?: boolean
  /** 会话级临时模型覆盖（'providerId:modelId'），不影响磁盘默认模型 */
  modelId?: string | null
  /** 本轮思考档位（会话临时偏好） */
  thinkingLevel?: string | null
}

export interface AssistantSendResult {
  sessionId: string
  userMessage: AssistantMessage
  assistantMessage: AssistantMessage
  aborted?: boolean
  tokens?: number
  modelId?: string
}

export interface AssistantSessionSummary {
  id: string
  scope: AssistantScope
  worldId?: string
  title: string
  updatedAt: string
  messageCount: number
  modelId: string | null
  thinkingLevel: string | null
}

export interface AssistantContextUsage {
  sessionId: string
  totalTokens: number
  lastTokens: number
  messageCount: number
  modelId: string | null
  compressible: boolean
}

interface AssistantSession {
  id: string
  scope: AssistantScope
  worldId?: string
  messages: AssistantMessage[]
  pendingDraft?: WorldDraft
  abortRequested: boolean
  modelId: string | null
  thinkingLevel: string | null
  totalTokens: number
  lastTokens: number
  updatedAt: string
}

export interface AssistantDeps {
  orchestra: SimulationOrchestrator
  gateway: () => ModelGateway | null
  emit?: (event: PushEvent) => void
  search?: typeof webSearch
}

export interface AssistantAbortInput {
  scope: AssistantScope
  worldId?: string
  sessionId?: string
}

const MAX_HISTORY = 80

const CREATE_DIRECT_RE = /(?:直接|立即|马上|不用确认|帮我建好|创建并进入|一步到位)/
const CREATE_INTENT_RE = /(?:创建|新建|建立|构建|造一个|建一个|来一个|生成|帮我写.*(?:世界|故事|设定)|设定一个|想要一个.*(?:世界|故事))/
const CONFIRM_RE = /^(?:\/create|确认|创建|创建世界|保存|就这么定|就这么建|开始|立即创建|直接创建|确定)[!！。\s]*$/
const SEARCH_RE = /(?:联网|搜索|查一下|查询|检索|查查|资料|出处|真实|历史上|现实中|维基|百科|最新)/
const QUESTION_RE = /(?:[？?]$|^(?:问|请问|介绍|介绍一下|说说|讲讲|有哪些|谁是|怎么|为什么|什么是|能不能告诉我|帮我查))/
const DIVINE_RE = /(?:从此|此后|禁止|不得|降下|神谕|命令|让|使|毁灭|摧毁|陨落|死|离世|突破|内心|心性|变坏|变好|知晓|仅|只有|出现|诞生|赐下|立为|封为)/

function makeId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`
}

function message(role: AssistantMessage['role'], text: string, extra: Partial<AssistantMessage> = {}): AssistantMessage {
  return { id: makeId(role === 'user' ? 'usr' : 'ast'), role, text, createdAt: new Date().toISOString(), ...extra }
}

function sessionKey(scope: AssistantScope, worldId?: string): string {
  return `${scope}:${worldId ?? ''}`
}

/** 判断项目级消息是「问答」还是「神谕指令」；默认任意自然语言均作为神谕权威生效。 */
export function isProjectQuestion(text: string): boolean {
  const trimmed = text.trim()
  return QUESTION_RE.test(trimmed) && !DIVINE_RE.test(trimmed) && !/^(?:搜索|联网)/.test(trimmed)
}

/** 主进程助手服务：对话会话、工具调用、流式推送与中止。 */
export class AssistantService {
  /** 按作用域键索引会话集合；每个作用域仅一个活跃会话，避免无限增长与跨世界串扰。 */
  private sessions = new Map<string, Map<string, AssistantSession>>()
  private active = new Map<string, string>()
  private inFlight = new Set<string>()

  constructor(private readonly deps: AssistantDeps) {}

  private bucket(key: string): Map<string, AssistantSession> {
    let map = this.sessions.get(key)
    if (!map) { map = new Map(); this.sessions.set(key, map) }
    return map
  }

  private getActive(key: string): AssistantSession | undefined {
    const id = this.active.get(key)
    const map = this.sessions.get(key)
    return id ? map?.get(id) : undefined
  }

  private setActive(session: AssistantSession): void {
    this.bucket(sessionKey(session.scope, session.worldId)).set(session.id, session)
    this.active.set(sessionKey(session.scope, session.worldId), session.id)
    this.deps.emit?.({
      type: 'assistant:sessions', scope: session.scope,
      ...(session.worldId ? { worldId: session.worldId } : {}),
      sessionId: session.id
    })
  }

  private createSession(scope: AssistantScope, worldId?: string): AssistantSession {
    return {
      id: makeId('ses'), scope, worldId, messages: [], abortRequested: false,
      modelId: null, thinkingLevel: null, totalTokens: 0, lastTokens: 0, updatedAt: new Date().toISOString()
    }
  }

  private getOrCreateSession(scope: AssistantScope, worldId: string | undefined, sessionId?: string): AssistantSession {
    const key = sessionKey(scope, worldId)
    const map = this.bucket(key)
    if (sessionId) {
      const target = map.get(sessionId)
      if (target) { this.active.set(key, target.id); return target }
    }
    const existing = this.getActive(key)
    if (existing && !sessionId) return existing
    const created = this.createSession(scope, worldId)
    this.setActive(created)
    return created
  }

  private summary(s: AssistantSession): AssistantSessionSummary {
    const first = s.messages.find(m => m.role === 'user')?.text ?? ''
    return {
      id: s.id, scope: s.scope, ...(s.worldId ? { worldId: s.worldId } : {}),
      title: first.replace(/\s+/g, ' ').slice(0, 48) || '新会话',
      updatedAt: s.updatedAt, messageCount: s.messages.length,
      modelId: s.modelId, thinkingLevel: s.thinkingLevel
    }
  }

  listSessions(scope: AssistantScope, worldId?: string): AssistantSessionSummary[] {
    const key = sessionKey(scope, worldId)
    return [...(this.sessions.get(key)?.values() ?? [])]
      .map(s => this.summary(s))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  switchSession(scope: AssistantScope, worldId: string | undefined, sessionId: string): { sessionId: string; messages: AssistantMessage[] } {
    const target = this.bucket(sessionKey(scope, worldId)).get(sessionId)
    if (!target) throw new Error('会话不存在或已删除')
    this.active.set(sessionKey(scope, worldId), target.id)
    this.deps.emit?.({
      type: 'assistant:sessions', scope, ...(worldId ? { worldId } : {}), sessionId: target.id
    })
    return { sessionId: target.id, messages: target.messages.map(m => ({ ...m })) }
  }

  deleteSession(scope: AssistantScope, worldId: string | undefined, sessionId: string): boolean {
    const key = sessionKey(scope, worldId)
    const map = this.bucket(key)
    if (!map.delete(sessionId)) return false
    if (this.active.get(key) === sessionId) {
      const next = [...map.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      if (next) this.active.set(key, next.id)
      else {
        this.active.delete(key)
        const fresh = this.createSession(scope, worldId)
        this.setActive(fresh)
      }
    }
    this.deps.emit?.({
      type: 'assistant:sessions', scope, ...(worldId ? { worldId } : {}), sessionId: this.active.get(key) ?? ''
    })
    return true
  }

  setSessionModel(scope: AssistantScope, worldId: string | undefined, sessionId: string | undefined, modelId: string | null): AssistantSessionSummary {
    const s = this.getOrCreateSession(scope, worldId, sessionId)
    s.modelId = modelId
    this.deps.emit?.({
      type: 'assistant:usage', scope, ...(worldId ? { worldId } : {}), sessionId: s.id,
      tokens: s.lastTokens, totalTokens: s.totalTokens, ...(modelId ? { modelId } : {})
    })
    return this.summary(s)
  }

  setSessionThinking(scope: AssistantScope, worldId: string | undefined, sessionId: string | undefined, thinkingLevel: string | null): AssistantSessionSummary {
    const s = this.getOrCreateSession(scope, worldId, sessionId)
    s.thinkingLevel = thinkingLevel
    return this.summary(s)
  }

  getContextUsage(scope: AssistantScope, worldId?: string, sessionId?: string): AssistantContextUsage {
    const s = (sessionId ? this.bucket(sessionKey(scope, worldId)).get(sessionId) : this.getActive(sessionKey(scope, worldId)))
      ?? this.createSession(scope, worldId)
    return {
      sessionId: s.id, totalTokens: s.totalTokens, lastTokens: s.lastTokens,
      messageCount: s.messages.length, modelId: s.modelId,
      compressible: s.messages.length > 4
    }
  }

  /** 删除某条消息（含其后助手回复）；用于消息菜单「删除」 */
  deleteMessage(scope: AssistantScope, worldId: string | undefined, sessionId: string | undefined, messageId: string): AssistantMessage[] {
    const s = this.getOrCreateSession(scope, worldId, sessionId)
    const idx = s.messages.findIndex(m => m.id === messageId)
    if (idx < 0) return s.messages.map(m => ({ ...m }))
    s.messages.splice(idx, 1)
    if (s.messages[idx]?.role === 'assistant') s.messages.splice(idx, 1)
    s.updatedAt = new Date().toISOString()
    return s.messages.map(m => ({ ...m }))
  }

  /** 从指定用户消息处截断会话（重生成 / 分叉基础） */
  truncateFrom(scope: AssistantScope, worldId: string | undefined, sessionId: string | undefined, messageId: string): AssistantMessage[] {
    const s = this.getOrCreateSession(scope, worldId, sessionId)
    const idx = s.messages.findIndex(m => m.id === messageId)
    if (idx < 0) return s.messages.map(m => ({ ...m }))
    s.messages = s.messages.slice(0, idx)
    s.updatedAt = new Date().toISOString()
    return s.messages.map(m => ({ ...m }))
  }

  getHistory(scope: AssistantScope, worldId?: string, sessionId?: string): AssistantMessage[] {
    const s = sessionId
      ? this.bucket(sessionKey(scope, worldId)).get(sessionId)
      : this.getActive(sessionKey(scope, worldId))
    return s ? s.messages.map(m => ({ ...m })) : []
  }

  newSession(scope: AssistantScope, worldId?: string): { sessionId: string; messages: AssistantMessage[] } {
    const session = this.createSession(scope, worldId)
    this.setActive(session)
    return { sessionId: session.id, messages: [] }
  }

  /** 仅中止指定作用域的活跃会话，绝不波及其它世界或全局助手。 */
  abort(input: AssistantAbortInput): boolean {
    const key = sessionKey(input.scope, input.worldId)
    const map = this.sessions.get(key)
    const s = input.sessionId ? map?.get(input.sessionId) : this.getActive(key)
    if (!s || (input.sessionId && s.id !== input.sessionId)) return false
    s.abortRequested = true
    return true
  }

  /** 是否有在途轮次（用于插话/排队判据） */
  isBusy(scope: AssistantScope, worldId?: string, sessionId?: string): boolean {
    const key = sessionKey(scope, worldId)
    const id = sessionId ?? this.active.get(key)
    return !!id && this.inFlight.has(id)
  }

  private async stream(text: string, session: AssistantSession, messageId: string): Promise<boolean> {
    const step = 24
    this.deps.emit?.({
      type: 'assistant:status', scope: session.scope,
      ...(session.worldId ? { worldId: session.worldId } : {}),
      sessionId: session.id, state: 'streaming', messageId
    })
    for (let i = 0; i < text.length; i += step) {
      if (session.abortRequested) return false
      this.deps.emit?.({
        type: 'assistant:chunk', scope: session.scope,
        ...(session.worldId ? { worldId: session.worldId } : {}),
        sessionId: session.id, messageId, text: text.slice(i, i + step)
      })
      // 让渲染层有机会呈现逐字效果与响应中止键
      await new Promise((r) => setTimeout(r, 12))
    }
    if (session.abortRequested) return false
    this.deps.emit?.({
      type: 'assistant:done', scope: session.scope,
      ...(session.worldId ? { worldId: session.worldId } : {}),
      sessionId: session.id, messageId
    })
    return true
  }

  private async runSearch(query: string): Promise<{ result: WebSearchResult; context: string }> {
    const result = await (this.deps.search ?? webSearch)(query)
    return { result, context: formatSearchContext(result) }
  }

  /** 单次对话轮：记录用户消息 -> 按作用域执行工具/模型 -> 流式回传助手消息。 */
  async send(input: AssistantSendOptions): Promise<AssistantSendResult> {
    const session = this.getOrCreateSession(input.scope, input.worldId, input.sessionId)
    if (this.inFlight.has(session.id)) throw new Error('当前会话已有生成中的轮次，请选择插话或排队发送')
    this.inFlight.add(session.id)
    session.abortRequested = false
    if (input.modelId !== undefined) session.modelId = input.modelId
    if (input.thinkingLevel !== undefined) session.thinkingLevel = input.thinkingLevel
    const agentId = input.scope === 'project' ? 'oracle' : 'assistant'
    let ctx: Awaited<ReturnType<typeof getGatewayForAgent>> | undefined
    this.deps.emit?.({
      type: 'assistant:status', scope: session.scope,
      ...(session.worldId ? { worldId: session.worldId } : {}),
      sessionId: session.id, state: 'sending'
    })
    try {
      ctx = await getGatewayForAgent(agentId, session.modelId)
      const extra = {
        temperature: ctx.temperature,
        ...(ctx.thinkingLevel ? { thinkingLevel: ctx.thinkingLevel } : {})
      }
      const raw = input.text.trim()
      if (!raw) throw new Error('对话内容不能为空')
      const userMsg = message('user', raw)
      session.messages.push(userMsg)

      let reply: AssistantMessage
      if (input.scope === 'project') {
        reply = await this.handleProject(session, raw, input.webSearch === true, ctx.gateway, extra)
      } else {
        reply = await this.handleGlobal(session, raw, input.webSearch === true, ctx.gateway, extra)
      }
      // 世界创建完成后清理待确认草案，避免与新世界状态混淆
      if (reply.action?.kind === 'world_created') session.pendingDraft = undefined
      session.messages.push(reply)
      if (session.messages.length > MAX_HISTORY) {
        session.messages.splice(0, session.messages.length - MAX_HISTORY)
      }
      session.updatedAt = new Date().toISOString()
      const completed = await this.stream(reply.text, session, reply.id)
      session.lastTokens = reply.tokens ?? 0
      session.totalTokens += session.lastTokens
      this.deps.emit?.({
        type: 'assistant:usage', scope: session.scope,
        ...(session.worldId ? { worldId: session.worldId } : {}),
        sessionId: session.id, tokens: session.lastTokens, totalTokens: session.totalTokens,
        modelId: ctx.modelId || undefined
      })
      if (!completed) {
        this.deps.emit?.({
          type: 'assistant:status', scope: session.scope,
          ...(session.worldId ? { worldId: session.worldId } : {}),
          sessionId: session.id, state: 'aborted', messageId: reply.id
        })
      }
      return {
        sessionId: session.id, userMessage: userMsg, assistantMessage: reply,
        aborted: completed ? undefined : true,
        tokens: session.lastTokens, modelId: ctx.modelId || undefined
      }
    } catch (err) {
      this.deps.emit?.({
        type: 'assistant:status', scope: session.scope,
        ...(session.worldId ? { worldId: session.worldId } : {}),
        sessionId: session.id, state: 'error'
      })
      throw err
    } finally {
      this.inFlight.delete(session.id)
      if (ctx?.owned) {
        try { await ctx.gateway.dispose() } catch (err) {
          console.warn('[assistant] 释放会话专属网关失败:', err instanceof Error ? err.message : String(err))
        }
      }
    }
  }

  // ==================== 全局助手：对话创建项目 / 联网 / 问答 ====================

  private async handleGlobal(
    session: AssistantSession, raw: string, forceSearch: boolean,
    overrideGateway?: ModelGateway | null, extra: { temperature?: number; thinkingLevel?: string } = {}
  ): Promise<AssistantMessage> {
    const slashSearch = /^\/search\s+(.+)$/i.exec(raw)
    const query = slashSearch?.[1]?.trim() ?? raw
    const wantSearch = forceSearch || !!slashSearch || SEARCH_RE.test(raw)
    let searchResult: WebSearchResult | undefined
    let searchContext = ''
    if (wantSearch) {
      const run = await this.runSearch(query)
      searchResult = run.result
      searchContext = run.context
    }

    // 确认创建已解析的草案
    if (session.pendingDraft && CONFIRM_RE.test(raw)) {
      const draft = session.pendingDraft
      const bundle = await this.deps.orchestra.createWorldFromText('', draft)
      return message('assistant',
        `世界「${bundle.project.name}」已创建（起始第 ${bundle.project.startYear} 年，${bundle.state.characters.length} 位角色）。已为你准备好工作台，可逐年开始推演或降下神谕。`,
        { action: { kind: 'world_created', worldId: bundle.project.id, label: `创建世界：${bundle.project.name}` } }
      )
    }

    const hasCreateVerb = CREATE_INTENT_RE.test(raw) || !!session.pendingDraft
    const createDirect = hasCreateVerb && (CREATE_DIRECT_RE.test(raw) || /(?:直接|立即|马上)(?:创建|建好|生成)/.test(raw))
    const createIntent = hasCreateVerb
    if (createIntent) {
      const parsed = await this.deps.orchestra.parseWorldDraft(raw, session.pendingDraft)
      const draft = parsed.draft
      if (createDirect) {
        const bundle = await this.deps.orchestra.createWorldFromText('', draft)
        return message('assistant',
          `${parsed.usedModel ? '已由 AI 解析' : '已解析'}并创建世界「${bundle.project.name}」：${draft.setting.regions.length} 区域、${draft.setting.factions.length} 势力、${bundle.state.characters.length} 位角色，起始第 ${bundle.project.startYear} 年。可直接进入工作台开始推演。`,
          {
            action: { kind: 'world_created', worldId: bundle.project.id, label: `创建世界：${bundle.project.name}` },
            ...(searchResult ? { sources: searchResult.sources } : {})
          }
        )
      }
      session.pendingDraft = draft
      const preview = [
        `已${parsed.usedModel ? '由 AI ' : ''}把你的描述解析为世界草案「${draft.name}」：`,
        `· 起始第 ${draft.startYear} 年${draft.eraName ? `（${draft.eraName}）` : ''}｜基调：${draft.tone}`,
        `· 区域：${draft.setting.regions.map((r) => r.name).join('、') || '（待补）'}`,
        `· 势力：${draft.setting.factions.map((f) => f.name).join('、') || '（待补）'}`,
        `· 角色：${draft.characters.map((c) => c.character.name).join('、') || '（待补）'}`,
        '',
        '可继续用自然语言修改（如「把青云宗改名为天剑宗，再加一位反派」），回复「创建世界」即可落盘。'
      ]
      if (searchContext) preview.push('', '联网参考资料：', searchContext)
      return message('assistant', preview.join('\n'), {
        action: { kind: 'draft_ready', label: `解析草案：${draft.name}` },
        pendingDraft: draft,
        ...(searchResult ? { sources: searchResult.sources } : {})
      })
    }

    // 通用问答 / 联网检索答复
    const gw = overrideGateway ?? this.deps.gateway()
    if (gw) {
      const prompt = [
        '你是「世界织者 WorldWeaver」的全局助手，帮助用户构思世界观、角色与故事，也能联网检索资料。',
        '回答简洁、克制、具体；若引用联网资料须标明来源链接，不得编造不存在的来源。',
        ...(searchContext ? [`联网检索结果：\n${searchContext}`] : []),
        `用户：${raw}`
      ].join('\n')
      const out = await gw.complete(prompt, {
        system: '你是严谨、克制的创作助手。', maxTokens: 700,
        temperature: extra.temperature ?? 0.6, timeoutMs: 35_000
      })
      if (out?.text?.trim()) {
        return message('assistant', out.text.trim(), {
          ...(searchResult ? { sources: searchResult.sources } : {}),
          ...(out.tokens ? { tokens: out.tokens } : {})
        })
      }
    }
    const offline = searchResult
      ? [
          searchResult.sources.length
            ? `联网找到 ${searchResult.sources.length} 条与「${searchResult.query}」相关的资料：`
            : (searchResult.error ?? '未检索到结果'),
          ...searchResult.sources.map((s, i) => `${i + 1}. ${s.title}${s.snippet ? ` — ${s.snippet}` : ''}\n   ${s.url}`),
          '',
          '你可以说「参考这些资料创建世界…」，我会把设定解析成结构化世界草案。'
        ].join('\n')
      : '我可以帮你用一段自然语言创建世界观与角色（如「创建一个仙侠世界，青云宗与血刀门争灵脉，张三……」），也支持开启联网搜索查资料。当前未连接模型，创建与神谕仍由离线规则引擎完成。'
    return message('assistant', offline, searchResult ? {
      sources: searchResult.sources,
      action: { kind: 'web_search', label: `联网检索：${searchResult.query}` }
    } : {})
  }

  // ==================== 项目级助手（神谕）：权威指令 + 问答 + 联网 ====================

  private async handleProject(
    session: AssistantSession, raw: string, forceSearch: boolean,
    overrideGateway?: ModelGateway | null, extra: { temperature?: number; thinkingLevel?: string } = {}
  ): Promise<AssistantMessage> {
    const worldId = session.worldId
    if (!worldId) throw new Error('项目级助手需要绑定世界 ID')
    const slashSearch = /^\/search\s+(.+)$/i.exec(raw)
    const query = slashSearch?.[1]?.trim() ?? raw
    const wantSearch = forceSearch || !!slashSearch || SEARCH_RE.test(raw)
    let searchResult: WebSearchResult | undefined
    let searchContext = ''
    if (wantSearch) {
      const run = await this.runSearch(query)
      searchResult = run.result
      searchContext = run.context
    }

    const isQuestion = !!slashSearch || isProjectQuestion(raw)
    if (isQuestion) {
      const bundle = await this.deps.orchestra.loadWorld(worldId)
      const gw = overrideGateway ?? this.deps.gateway()
      if (gw) {
        const prompt = [
          `你是世界「${bundle.project.name}」（第 ${bundle.project.frontier} 年）的项目级助手兼神谕代理。`,
          `世界公理：${bundle.state.rules.join('；') || '（无）'}`,
          `在世角色：${bundle.state.characters.filter((c) => c.state.alive).map((c) => `${c.name}(${c.profile.identity ?? '角色'})`).join('、')}`,
          `近期事件：${bundle.events.slice(-6).map((e) => `第${e.year}年 ${e.title}`).join('；') || '（无）'}`,
          ...(searchContext ? [`联网资料：\n${searchContext}`] : []),
          `请简洁回答，不得编造世界中不存在的事实或来源。用户：${raw}`
        ].join('\n')
        const out = await gw.complete(prompt, {
          maxTokens: 600, temperature: extra.temperature ?? 0.5, timeoutMs: 30_000
        })
        if (out?.text?.trim()) return message('assistant', out.text.trim(), {
          ...(searchResult ? { sources: searchResult.sources } : {}),
          ...(out.tokens ? { tokens: out.tokens } : {})
        })
      }
      const fallback = searchResult
        ? (searchResult.sources.length
            ? `联网资料：\n${searchResult.sources.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`).join('\n')}`
            : (searchResult.error ?? '未检索到结果'))
        : `当前世界「${bundle.project.name}」处于第 ${bundle.project.frontier} 年，共 ${bundle.state.characters.length} 位角色、${bundle.events.length} 条记事。你可以直接下达任意神谕（如「让张三内心变坏，仅李四知晓」），我将逐角色结算影响与认知边界。`
      return message('assistant', fallback, searchResult ? { sources: searchResult.sources, action: { kind: 'web_search', label: `联网检索：${query}` } } : {})
    }

    // 神谕：经编排器执行独立代理 + 权威状态归约 + 认知边界分配
    const result = await this.deps.orchestra.enqueueDivine(worldId, raw, searchContext || undefined)
    const bundle = await this.deps.orchestra.loadWorld(worldId)
    const latest = [...bundle.commands].reverse().find((c) => c.rawText === raw.trim())
    const interpretation = result.message || latest?.intent?.interpretation || '神谕已记录并生效。'
    const lines = [
      result.queued ? '神谕已入队，将在当前年份结算边界生效：' : '神谕已权威生效：',
      interpretation
    ]
    if (latest?.intent?.changes?.length) {
      lines.push(`状态变更 ${latest.intent.changes.length} 项，知情范围：${latest.intent.scope || '按角色认知边界分配'}。`)
    }
    if (searchResult?.sources.length) {
      lines.push('', '参考联网资料：', ...searchResult.sources.slice(0, 5).map((s, i) => `${i + 1}. ${s.title} — ${s.url}`))
    }
    return message('assistant', lines.join('\n'), {
      sources: searchResult?.sources,
      action: { kind: 'divine_applied', label: '神谕已生效' }
    })
  }
}
