// 每个角色的独立 DeepSeek Harness（dsh）Agent 装配注册表。
// 世界观核心原则：角色的任何行为都由 AI 控制，每个角色本质就是一个 dsh agent。
// - persona / 记忆 / 目标 / 关系 / 认知边界随上下文注入该角色自己的代理；
// - 按角色绑定模型（character:<id>）决定该代理使用的供应商与模型；
// - 代理只输出结构化行动/对白意图，所有世界状态变更仍由 shared 引擎校验结算。
import { z } from 'zod'
import { createDshClient, normalizeBaseUrl, type DshClient } from './dsh-harness'
import { createGateway, getAgentModelSettings, getGateway, type ModelGateway } from './model-gateway'
import type { ActorProposal, Character, WorldState } from '../../shared/schema'
import { ActorProposalSchema } from '../../shared/schema'
import {
  buildCharacterContext, buildDialogueContext, buildLiveContext,
  type CharacterAgentContext,
  type CharacterAgentPort,
  type CharacterSpeech,
  type DialogueTurnContext,
  type LiveCharacterDecisionContext,
  type LiveCharacterIntent
} from '../../shared/engine/character-agent'

export { buildCharacterContext, buildDialogueContext, buildLiveContext }

const LiveIntentSchema = z.object({
  kind: z.enum(['move', 'gather', 'cultivate', 'explore', 'rest']),
  label: z.string().trim().min(1).max(24),
  targetRegionId: z.string().optional(),
  targetCharacterId: z.string().optional()
})

const SpeechSchema = z.object({
  text: z.string().trim().min(1).max(160),
  affinityDelta: z.number().int().min(-5).max(5).optional(),
  continueConversation: z.boolean().optional()
})

function extractJsonObject(text: string): unknown {
  const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(cleaned.slice(start, end + 1)) } catch { return null }
}

function stripQuotes(text: string): string {
  return text.trim().replace(/^[「“"『]+/, '').replace(/[」”"』]+$/, '').trim()
}

type CachedAgent = {
  key: string
  owned: boolean
  modelId: string
  providerId: string
  temperature?: number
} & ({ dsh: DshClient; gateway?: never } | { dsh?: never; gateway: ModelGateway })

export interface CharacterAgentStats {
  calls: number
  tokens: number
}

/**
 * 角色 Agent 注册表：每个 characterId 对应一个独立的 dsh harness 代理实例，
 * 缓存其 provider/model 绑定并按角色身份串行化请求，避免同一角色并发产生相互矛盾的行为。
 */
export class CharacterAgentRegistry {
  private readonly agents = new Map<string, CachedAgent>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private stats: CharacterAgentStats = { calls: 0, tokens: 0 }

  /** 读取并清空自上次取走以来的调用统计。 */
  drainStats(): CharacterAgentStats {
    const out = this.stats
    this.stats = { calls: 0, tokens: 0 }
    return out
  }

  /** 绑定变更（用户在设置页给角色换模型）时重建该角色代理，释放旧 harness 上下文。 */
  async invalidate(characterId?: string): Promise<void> {
    const ids = characterId ? [characterId] : [...this.agents.keys()]
    for (const id of ids) {
      const entry = this.agents.get(id)
      if (!entry) continue
      await this.release(entry)
      this.agents.delete(id)
    }
  }

  private async release(entry: CachedAgent): Promise<void> {
    try { await entry.dsh?.dispose() } catch (err) {
      console.warn('[character-agent] 释放 dsh 角色代理失败:', err instanceof Error ? err.message : String(err))
    }
    if (entry.owned) {
      try { await entry.gateway?.dispose() } catch (err) {
        console.warn('[character-agent] 释放角色网关失败:', err instanceof Error ? err.message : String(err))
      }
    }
  }

  private async ensure(characterId: string): Promise<CachedAgent> {
    const resolved = await getAgentModelSettings(`character:${characterId}`)
    const settings = resolved.settings
    // 仅内存态指纹，用于检测按角色绑定变更；明文密钥永不落盘、不对外暴露
    const key = JSON.stringify([
      resolved.providerId, resolved.modelId, settings.model, settings.baseURL, settings.api ?? 'openai-completions',
      settings.apiKey, settings.headers ?? null, resolved.temperature ?? null
    ])
    const existing = this.agents.get(characterId)
    if (existing && existing.key === key) return existing
    if (existing) {
      await this.release(existing)
      this.agents.delete(characterId)
    }
    // 有凭据且走 OpenAI 线协议时，为该角色单独装配 cordis + dsh-llm + dsh-llm-pi-ai 上下文；
    // 免密本机端点 / 其他线协议走独立网关传输，角色代理的 persona 与输出契约完全一致。
    const useDsh = !!settings.apiKey && settings.model && (settings.api ?? 'openai-completions') === 'openai-completions'
    const entry: CachedAgent = useDsh
      ? {
          key,
          dsh: await createDshClient({
            apiKey: settings.apiKey,
            baseURL: normalizeBaseUrl(settings.baseURL),
            model: settings.model
          }),
          owned: true,
          modelId: resolved.modelId,
          providerId: resolved.providerId,
          temperature: resolved.temperature
        }
      : {
          key,
          gateway: resolved.owned ? createGateway(settings) : getGateway(),
          owned: resolved.owned,
          modelId: resolved.modelId,
          providerId: resolved.providerId,
          temperature: resolved.temperature
        }
    this.agents.set(characterId, entry)
    return entry
  }

  /** 同一角色串行执行，保证记忆/对白上下文不交叉。 */
  private serialize<T>(characterId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(characterId) ?? Promise.resolve()
    const next = prev.then(task, task)
    this.queues.set(characterId, next.catch(() => undefined))
    return next
  }

  private async complete(entry: CachedAgent, system: string, prompt: string, opts: {
    temperature?: number
    maxTokens?: number
    timeoutMs?: number
  }): Promise<{ text: string; tokens: number } | null> {
    const temperature = opts.temperature ?? entry.temperature ?? 0.8
    const maxTokens = opts.maxTokens ?? 600
    if (entry.dsh) {
      try {
        const out = await entry.dsh.complete(prompt, {
          system,
          temperature,
          maxTokens,
          signal: AbortSignal.timeout(opts.timeoutMs ?? 45_000)
        })
        if (out.text) return { text: out.text, tokens: out.tokens }
      } catch (err) {
        console.warn(`[character-agent] dsh 角色代理调用失败:`, err instanceof Error ? err.message : String(err))
        return null
      }
      return null
    }
    try {
      return await entry.gateway.complete(prompt, {
        system,
        temperature,
        maxTokens,
        timeoutMs: opts.timeoutMs ?? 45_000
      })
    } catch (err) {
      console.warn(`[character-agent] 角色代理调用失败:`, err instanceof Error ? err.message : String(err))
      return null
    }
  }

  private note(tokens: number): void {
    this.stats.calls += 1
    this.stats.tokens += tokens || 0
  }

  async decideAnnual(ctx: CharacterAgentContext): Promise<{ proposal: ActorProposal; tokens?: number } | null> {
    const entry = await this.ensure(ctx.self.characterId)
    return this.serialize(ctx.self.characterId, async () => {
      const system = personaSystem(ctx, entry.modelId)
      const prompt = [
        `现在是第 ${ctx.year} 年。请以「${ctx.self.name}」的身份，独立决定这一年要采取的一项行动。`,
        '铁律：你只能决定自己的行动意图，不能改写生死、境界、物品归属或他人行为；不得使用你记忆之外的信息。',
        '只输出 JSON：{"action":"move|cultivate|social|explore|rest|attack|forge|trade|faction|idle","targetRegionId":"可选，须与当前所在地相邻","targetCharacterId":"可选，须为在世角色","text":"不超过30字的行动描述"}',
        `角色自身：${JSON.stringify(ctx.self)}`,
        `你所知的其他角色：${JSON.stringify(ctx.others)}`,
        `区域邻接：${JSON.stringify(ctx.regions.filter(r => r.id === ctx.self.locationRegionId || ctx.regions.find(x => x.id === ctx.self.locationRegionId)?.adjacency.includes(r.id)))}`,
        `近期记忆：${ctx.recentEvents.join('；') || '（无）'}`
      ].join('\n')
      const out = await this.complete(entry, system, prompt, { maxTokens: 900, timeoutMs: 90_000 })
      if (!out) { this.note(0); return null }
      const raw = extractJsonObject(out.text)
      const parsed = ActorProposalSchema.safeParse(raw && typeof raw === 'object' ? { ...raw, characterId: ctx.self.characterId } : null)
      if (!parsed.success) { this.note(out.tokens); return null }
      const proposal = parsed.data
      if (proposal.action === 'move') {
        const adj = ctx.regions.find(r => r.id === ctx.self.locationRegionId)?.adjacency ?? []
        if (!proposal.targetRegionId || !adj.includes(proposal.targetRegionId)) { this.note(out.tokens); return null }
        const dest = ctx.regions.find(r => r.id === proposal.targetRegionId)
        if (!dest || dest.status === 'ruined') { this.note(out.tokens); return null }
      }
      if ((proposal.action === 'social' || proposal.action === 'attack') && proposal.targetCharacterId) {
        if (!ctx.others.some(o => o.id === proposal.targetCharacterId && o.alive)) { this.note(out.tokens); return null }
      }
      if (proposal.text.length > 40) proposal.text = proposal.text.slice(0, 40)
      this.note(out.tokens)
      return { proposal, tokens: out.tokens }
    })
  }

  async decideLive(ctx: LiveCharacterDecisionContext): Promise<{ intent: LiveCharacterIntent; tokens?: number } | null> {
    const entry = await this.ensure(ctx.self.characterId)
    return this.serialize(ctx.self.characterId, async () => {
      const system = personaSystem(ctx, entry.modelId)
      const prompt = [
        `世界时刻：${ctx.dateLabel}（第 ${ctx.year} 年，累计 ${ctx.worldMinute} 分钟）。`,
        `你当前位于「${ctx.currentRegionName}」，坐标为 (${ctx.position.x}, ${ctx.position.y})。`,
        '请以角色自身性格与当下处境，决定此刻的一项行动；不要替其他角色决定，只输出 JSON。',
        '只输出 JSON：{"kind":"move|gather|cultivate|explore|rest","label":"不超过20字的行动描述","targetRegionId":"仅 move 时必填且须为邻接区域","targetCharacterId":"仅 gather 时必填且须为附近在世角色"}',
        `可选行动：${ctx.allowedKinds.join('|')}`,
        `所在区域与邻接：${JSON.stringify(ctx.regions.filter(r => r.id === ctx.self.locationRegionId || ctx.regions.find(x => x.id === ctx.self.locationRegionId)?.adjacency.includes(r.id)))}`,
        `附近角色：${JSON.stringify(ctx.nearby)}`,
        `角色自身：${JSON.stringify(ctx.self)}`,
        `近期记忆：${ctx.recentEvents.join('；') || '（无）'}`
      ].join('\n')
      const out = await this.complete(entry, system, prompt, { maxTokens: 700, timeoutMs: 90_000 })
      if (!out) { this.note(0); return null }
      const parsed = LiveIntentSchema.safeParse(extractJsonObject(out.text))
      if (!parsed.success) { this.note(out.tokens); return null }
      const intent = parsed.data
      if (!ctx.allowedKinds.includes(intent.kind)) { this.note(out.tokens); return null }
      if (intent.kind === 'move') {
        const adj = ctx.regions.find(r => r.id === ctx.self.locationRegionId)?.adjacency ?? []
        if (!intent.targetRegionId || !adj.includes(intent.targetRegionId)) { this.note(out.tokens); return null }
      }
      if (intent.kind === 'gather') {
        if (!intent.targetCharacterId || !ctx.nearby.some(n => n.id === intent.targetCharacterId)) { this.note(out.tokens); return null }
      }
      this.note(out.tokens)
      return { intent, tokens: out.tokens }
    })
  }

  async speak(ctx: DialogueTurnContext): Promise<{ speech: CharacterSpeech; tokens?: number } | null> {
    const entry = await this.ensure(ctx.self.characterId)
    return this.serialize(ctx.self.characterId, async () => {
      const system = personaSystem(ctx, entry.modelId)
      const prompt = [
        `第 ${ctx.year} 年，地点「${ctx.regionName}」，你与「${ctx.partner.name}」正在交谈（第 ${ctx.turnIndex + 1} 句）。`,
        `关系：${ctx.acquainted ? '旧识' : '素昧平生'}｜好感 ${ctx.affinity}${ctx.sameFaction ? '｜同门' : ''}｜话题：${ctx.topic}`,
        '请完全以「' + ctx.self.name + '」的第一人称说出一句符合身份、性格、内心与当前关系的中文对白。',
        '不得替对方发言，不得写旁白或动作描写，不得泄露你记忆外的事实。',
        '只输出 JSON：{"text":"一句对白（不含引号）","affinityDelta":-5到5的整数（本句体现的态度变化，可省略）,"continueConversation":true/false（是否还想继续说，可省略）}',
        `角色自身：${JSON.stringify(ctx.self)}`,
        `对方公开档案：${JSON.stringify({ name: ctx.partner.name, identity: ctx.partner.identity, personality: ctx.partner.personality, mindset: ctx.partner.mindset, moral: ctx.partner.moral })}`,
        `已发生对话：${ctx.history.length ? ctx.history.join('\n') : '（尚未开口，由你先说）'}`
      ].join('\n')
      const out = await this.complete(entry, system, prompt, { maxTokens: 600, timeoutMs: 90_000 })
      if (!out) { this.note(0); return null }
      const parsed = SpeechSchema.safeParse(extractJsonObject(out.text))
      if (!parsed.success) { this.note(out.tokens); return null }
      const text = stripQuotes(parsed.data.text)
      if (!text) { this.note(out.tokens); return null }
      this.note(out.tokens)
      return {
        speech: {
          text,
          ...(parsed.data.affinityDelta !== undefined ? { affinityDelta: parsed.data.affinityDelta } : {}),
          ...(parsed.data.continueConversation !== undefined ? { continueConversation: parsed.data.continueConversation } : {})
        },
        tokens: out.tokens
      }
    })
  }

  async dispose(): Promise<void> {
    for (const entry of this.agents.values()) await this.release(entry)
    this.agents.clear()
    this.queues.clear()
  }
}

function personaSystem(ctx: CharacterAgentContext, modelId: string): string {
  const s = ctx.self
  return [
    `你是世界观模拟器中「${s.name}」的独立 AI Agent（dsh harness agent），绑定模型 ${modelId}。`,
    `档案：${s.definitionRaw || s.identity || '无原始设定'}`,
    `身份：${s.identity || '未定'}｜性格：${s.personality.join('、') || '未定'}｜内心：${s.mindset || '未定'}｜善恶倾向：${s.moral ?? '中立'}`,
    `目标：${s.goals.join('；') || '未定'}｜当前境界：${s.realm}｜所在：${s.locationRegionId ?? '未定'}｜所属：${s.affiliationId ?? '无'}`,
    `伤势：${s.injury || '无'}｜随身：${s.inventory.join('、') || '无'}`,
    `世界叙事基调：${ctx.narrativeStyle}｜公理：${ctx.rules.join('；') || '无'}`,
    '认知边界：你只知道自身记忆与当前上下文给出的信息，不得开天眼，不得违背性格与内心。',
    '行动边界：你只输出自己的意图或对白，不能直接修改世界状态；所有状态由引擎校验结算。'
  ].join('\n')
}

/** 供实时层使用的角色 Agent 端口（上下文由 live.ts 构造）。 */
export function createCharacterAgentPort(registry: CharacterAgentRegistry): CharacterAgentPort {
  return {
    decideAnnual: ctx => registry.decideAnnual(ctx),
    decideLive: ctx => registry.decideLive(ctx),
    speak: ctx => registry.speak(ctx)
  }
}

/** 供年度模拟使用的按角色 Agent 决策集合：并发受控，每个在世角色都由自己的 Agent 决定行动。 */
export async function decideAllCharacters(
  registry: CharacterAgentRegistry,
  contexts: CharacterAgentContext[],
  concurrency = 3
): Promise<{ proposals: ActorProposal[]; tokens: number; failedCharacterIds: string[] }> {
  const proposals: ActorProposal[] = []
  const failedCharacterIds: string[] = []
  let tokens = 0
  let cursor = 0
  const worker = async () => {
    while (cursor < contexts.length) {
      const ctx = contexts[cursor++]
      try {
        const out = await registry.decideAnnual(ctx)
        if (out) {
          proposals.push(out.proposal)
          tokens += out.tokens ?? 0
        } else {
          failedCharacterIds.push(ctx.self.characterId)
        }
      } catch (err) {
        console.warn(`[character-agent] 角色「${ctx.self.name}」年度决策异常:`, err instanceof Error ? err.message : String(err))
        failedCharacterIds.push(ctx.self.characterId)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, contexts.length) }, () => worker()))
  return { proposals, tokens, failedCharacterIds }
}
