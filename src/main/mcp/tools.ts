// MCP 工具与资源注册表：唯一白名单，所有入参经 zod 校验后转发给主进程编排器。
// 保持与渲染层 IPC 完全同构：模型/外部 AI 不能绕过引擎直接改存档文件。
import { z } from 'zod'
import { WorldSettingSchema, SimulationConfigSchema } from '../../shared/schema'
import { defaultSetting } from '../../shared/engine/defaults'
import type { CreateWorldInput, ChronicleExportOptions } from '../simulation/orchestrator'
import type { WorldBundle } from '../storage/workspace'
import type { PublicModelSettings } from '../agent/model-gateway'

/** 主进程能力端口，由 IpcController 注入实现（测试中可用桩实现）。 */
export interface McpBackend {
  getWorkspaceInfo(): Promise<{ root: string }>
  getPublicModelSettings(): Promise<PublicModelSettings>
  saveModelSettings(payload: Record<string, unknown>): Promise<PublicModelSettings>
  testModel(): Promise<{ ok: boolean; message: string; models: string[] }>
  listWorlds(): Promise<unknown>
  loadWorld(worldId: string): Promise<WorldBundle>
  createWorld(input: CreateWorldInput): Promise<unknown>
  renameWorld(worldId: string, name: string): Promise<unknown>
  deleteWorld(worldId: string): Promise<unknown>
  advance(worldId: string, years: number): Promise<unknown>
  fastForward(worldId: string, targetYear: number): Promise<unknown>
  pause(worldId: string): boolean
  cancel(worldId: string): boolean
  rewind(worldId: string, targetYear: number, opts?: { rerollToFrontier?: boolean }): Promise<unknown>
  enqueueDivine(worldId: string, text: string): Promise<unknown>
  updateConfig(worldId: string, patch: Record<string, unknown>): Promise<unknown> | unknown
  getRunStatus(worldId: string): Promise<unknown> | unknown
  getSnapshot(worldId: string, year: number): Promise<unknown>
  exportChronicle(worldId: string, opts?: ChronicleExportOptions): Promise<string>
  generateChapter(worldId: string, opts: { fromYear: number; toYear: number; style?: string }): Promise<unknown>
  parseCharacterTexts(raws: string[]): Promise<unknown>
  exportWorld(worldId: string): Promise<unknown>
  importWorld(payload: unknown): Promise<unknown>
  startLive(worldId: string, speed?: number): Promise<unknown>
  pauseLive(worldId: string): Promise<unknown>
  setLiveSpeed(worldId: string, speed: number): Promise<unknown>
  getLiveView(worldId: string): Promise<unknown> | unknown
  stopLive(worldId: string): boolean
  getMcpStatus(): Record<string, unknown>
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
}

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: McpToolAnnotations
  execute: (args: Record<string, unknown>, backend: McpBackend) => Promise<unknown>
}

const worldId = z.string().min(1).describe('世界 ID（由 world_list / world_get 获取）')
const confirmTrue = z.literal(true).describe('必须显式传 true 以确认该破坏性操作')

function defineTool<S extends z.ZodTypeAny>(spec: {
  name: string
  description: string
  schema: S
  annotations?: McpToolAnnotations
  run: (input: z.infer<S>, backend: McpBackend) => Promise<unknown> | unknown
}): McpToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    annotations: spec.annotations,
    // io: 'input' 保证带默认值的字段不会被错误标成 required。
    inputSchema: z.toJSONSchema(spec.schema, { io: 'input' }) as Record<string, unknown>,
    execute: async (args, backend) => {
      const parsed = spec.schema.safeParse(args)
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
          .join('; ')
        throw new Error(`参数校验失败：${detail}`)
      }
      return spec.run(parsed.data as z.infer<S>, backend)
    }
  }
}

const ReadOnly: McpToolAnnotations = { readOnlyHint: true }
const Destructive: McpToolAnnotations = { destructiveHint: true }

const characterInput = z.union([
  z.string().min(1).describe('一段话角色定义（原文保留）'),
  z.object({
    raw: z.string().min(1),
    character: z.record(z.string(), z.unknown()).optional()
  })
])

export const MCP_TOOLS: McpToolDefinition[] = [
  defineTool({
    name: 'world_list',
    description: '列出本地工作空间中的所有世界及概览（名称、前沿年份、角色/事件数、最近编辑时间）。',
    schema: z.object({}),
    annotations: ReadOnly,
    run: (_args, b) => b.listWorlds()
  }),
  defineTool({
    name: 'world_get',
    description: '读取完整世界详情：项目元数据、当前世界状态、初始设定、神谕记录与事件（默认返回最近 200 条，可用 eventLimit 调整）。',
    schema: z.object({
      worldId,
      eventLimit: z.number().int().min(0).max(5000).default(200).describe('返回事件条数，0 表示不返回事件'),
      offset: z.number().int().min(0).default(0).describe('事件偏移（从最新事件尾部倒数）')
    }),
    annotations: ReadOnly,
    run: async ({ worldId: id, eventLimit, offset }, b) => {
      const bundle = await b.loadWorld(id)
      const total = bundle.events.length
      const start = eventLimit === 0 ? total : Math.max(0, total - offset - eventLimit)
      const end = eventLimit === 0 ? total : Math.max(start, total - offset)
      return {
        ...bundle,
        totalEvents: total,
        events: bundle.events.slice(start, end)
      }
    }
  }),
  defineTool({
    name: 'world_events',
    description: '按年份区间、重要度、类型、来源筛选世界事件，适合分页阅读编年史与因果链。',
    schema: z.object({
      worldId,
      fromYear: z.number().int().optional(),
      toYear: z.number().int().optional(),
      importance: z.number().int().min(1).max(5).optional(),
      type: z.string().optional(),
      source: z.enum(['simulation', 'divine']).optional(),
      limit: z.number().int().min(1).max(500).default(50),
      offset: z.number().int().min(0).default(0)
    }),
    annotations: ReadOnly,
    run: async (args, b) => {
      const bundle = await b.loadWorld(args.worldId)
      const filtered = bundle.events
        .filter((e) => args.fromYear === undefined || e.year >= args.fromYear)
        .filter((e) => args.toYear === undefined || e.year <= args.toYear)
        .filter((e) => args.importance === undefined || e.importance >= args.importance)
        .filter((e) => args.type === undefined || e.type === args.type)
        .filter((e) => args.source === undefined || e.source === args.source)
        .sort((a, c) => a.year - c.year || a.sequence - c.sequence)
      return {
        frontier: bundle.project.frontier,
        total: filtered.length,
        offset: args.offset,
        limit: args.limit,
        events: filtered.slice(args.offset, args.offset + args.limit)
      }
    }
  }),
  defineTool({
    name: 'world_characters',
    description: '列出或筛选世界中的角色档案与当前状态（生死、位置、所属势力、境界、目标、记忆摘要）。',
    schema: z.object({
      worldId,
      name: z.string().optional().describe('按角色名模糊匹配'),
      alive: z.boolean().optional(),
      importance: z.enum(['major', 'normal', 'minor']).optional(),
      limit: z.number().int().min(1).max(300).default(100)
    }),
    annotations: ReadOnly,
    run: async (args, b) => {
      const bundle = await b.loadWorld(args.worldId)
      const characters = bundle.state.characters
        .filter((c) => !args.name || c.name.includes(args.name))
        .filter((c) => args.alive === undefined || c.state.alive === args.alive)
        .filter((c) => !args.importance || c.agent.importance === args.importance)
        .slice(0, args.limit)
      return { frontier: bundle.project.frontier, total: characters.length, characters }
    }
  }),
  defineTool({
    name: 'world_status',
    description: '查询模拟运行状态（空闲/运行中/暂停、当前前沿年份、待生效神谕数）。',
    schema: z.object({ worldId }),
    annotations: ReadOnly,
    run: ({ worldId: id }, b) => b.getRunStatus(id)
  }),
  defineTool({
    name: 'world_snapshot',
    description: '只读回看某一年末的完整世界状态快照（不截断未来历史）。',
    schema: z.object({ worldId, year: z.number().int() }),
    annotations: ReadOnly,
    run: ({ worldId: id, year }, b) => b.getSnapshot(id, year)
  }),
  defineTool({
    name: 'world_chronicle',
    description: '导出指定范围的世界编年史 Markdown（可按年份、重要度、是否含神谕过滤）。',
    schema: z.object({
      worldId,
      fromYear: z.number().int().optional(),
      toYear: z.number().int().optional(),
      onlyMajor: z.boolean().optional(),
      includeDivine: z.boolean().optional()
    }),
    annotations: ReadOnly,
    run: ({ worldId: id, ...opts }, b) => b.exportChronicle(id, opts)
  }),
  defineTool({
    name: 'world_chapter',
    description: '基于已发生事件生成中文小说章节初稿（只读，不改变模拟状态；模型不可用时回退为事件摘要）。',
    schema: z.object({
      worldId,
      fromYear: z.number().int(),
      toYear: z.number().int(),
      style: z.string().optional()
    }),
    annotations: ReadOnly,
    run: ({ worldId: id, fromYear, toYear, style }, b) => b.generateChapter(id, { fromYear, toYear, style })
  }),
  defineTool({
    name: 'world_export',
    description: '导出世界包 JSON（设定、角色、事件、神谕与快照），不弹系统保存对话框。',
    schema: z.object({ worldId }),
    annotations: ReadOnly,
    run: ({ worldId: id }, b) => b.exportWorld(id)
  }),
  defineTool({
    name: 'workspace_info',
    description: '获取本地工作空间根目录与元数据。',
    schema: z.object({}),
    annotations: ReadOnly,
    run: (_args, b) => b.getWorkspaceInfo()
  }),
  defineTool({
    name: 'settings_get',
    description: '获取当前模型接入配置（不含 API Key 明文）。',
    schema: z.object({}),
    annotations: ReadOnly,
    run: (_args, b) => b.getPublicModelSettings()
  }),
  defineTool({
    name: 'model_test',
    description: '测试当前模型端点连通性并列出可用模型。',
    schema: z.object({}),
    annotations: ReadOnly,
    run: (_args, b) => b.testModel()
  }),
  defineTool({
    name: 'parse_characters',
    description: '把一段或多段自然语言角色描述解析为结构化角色档案草稿（不创建世界）。',
    schema: z.object({ texts: z.array(z.string().min(1)).min(1).max(30) }),
    annotations: ReadOnly,
    run: ({ texts }, b) => b.parseCharacterTexts(texts)
  }),
  defineTool({
    name: 'mcp_status',
    description: '获取 MCP HTTP 服务运行状态、监听地址与工具数。',
    schema: z.object({}),
    annotations: ReadOnly,
    run: (_args, b) => b.getMcpStatus()
  }),
  defineTool({
    name: 'live_view',
    description: '获取上帝视角实时模拟的当前帧（角色连续位置、活动、对白与世界分钟）。',
    schema: z.object({ worldId }),
    annotations: ReadOnly,
    run: ({ worldId: id }, b) => b.getLiveView(id)
  }),

  // ==================== 写入类工具 ====================
  defineTool({
    name: 'world_create',
    description: '创建并持久化一个新世界。setting 省略时可用 useDefaultSetting=true 载入内置仙侠示例设定；characters 支持一段话文本或结构化草稿。',
    schema: z.object({
      name: z.string().min(1),
      setting: WorldSettingSchema.optional(),
      useDefaultSetting: z.boolean().optional().describe('为 true 时使用内置示例世界观（便于快速开演）'),
      characters: z.array(characterInput).default([]),
      config: SimulationConfigSchema.partial().optional()
    }),
    run: ({ name, setting, useDefaultSetting, characters, config }, b) => {
      const resolved = setting ?? (useDefaultSetting ? defaultSetting() : undefined)
      if (!resolved) throw new Error('请提供 setting，或设置 useDefaultSetting=true 使用内置示例世界观。')
      const normalized = characters.map((c) => typeof c === 'string' ? { raw: c } : c)
      return b.createWorld({ name, setting: resolved, characters: normalized, ...(config ? { config } : {}) })
    }
  }),
  defineTool({
    name: 'world_rename',
    description: '重命名世界。',
    schema: z.object({ worldId, name: z.string().min(1) }),
    run: ({ worldId: id, name }, b) => b.renameWorld(id, name)
  }),
  defineTool({
    name: 'world_delete',
    description: '删除世界及其全部历史与快照（不可恢复，必须 confirm=true）。',
    schema: z.object({ worldId, confirm: confirmTrue }),
    annotations: Destructive,
    run: ({ worldId: id }, b) => b.deleteWorld(id)
  }),
  defineTool({
    name: 'world_import',
    description: '从世界包 JSON 导入新世界（接受 world_export 的输出）。',
    schema: z.object({ bundle: z.record(z.string(), z.unknown()) }),
    run: ({ bundle }, b) => b.importWorld(bundle)
  }),
  defineTool({
    name: 'world_config_update',
    description: '更新世界模拟配置（起始年、种子、预算、自动暂停、演化强度、实时速度等）。',
    schema: z.object({ worldId, config: SimulationConfigSchema.partial() }),
    run: ({ worldId: id, config }, b) => b.updateConfig(id, config as Record<string, unknown>)
  }),
  defineTool({
    name: 'world_step',
    description: '单步推进世界模拟一年。',
    schema: z.object({ worldId }),
    run: ({ worldId: id }, b) => b.advance(id, 1)
  }),
  defineTool({
    name: 'world_advance',
    description: '连续推进世界模拟指定年数（1–500），返回实际推进到的前沿年份。',
    schema: z.object({ worldId, years: z.number().int().min(1).max(500).default(1) }),
    run: ({ worldId: id, years }, b) => b.advance(id, years)
  }),
  defineTool({
    name: 'world_fast_forward',
    description: '快进到指定目标年份（仅支持向前；回退请用 world_rewind）。',
    schema: z.object({ worldId, targetYear: z.number().int() }),
    run: ({ worldId: id, targetYear }, b) => b.fastForward(id, targetYear)
  }),
  defineTool({
    name: 'world_pause',
    description: '请求暂停当前正在进行的年度模拟（在当年事务完成后生效）。',
    schema: z.object({ worldId }),
    run: ({ worldId: id }, b) => b.pause(id)
  }),
  defineTool({
    name: 'world_cancel',
    description: '请求取消当前快进任务，保留已完整提交的年份。',
    schema: z.object({ worldId }),
    run: ({ worldId: id }, b) => b.cancel(id)
  }),
  defineTool({
    name: 'world_rewind',
    description: '回退世界到指定年份，丢弃之后的事件/神谕/快照并重新派生随机种子（不可恢复，必须 confirm=true）。',
    schema: z.object({
      worldId,
      targetYear: z.number().int(),
      confirm: confirmTrue,
      rerollToFrontier: z.boolean().optional().describe('为 true 时回退后立即重新推演到原前沿')
    }),
    annotations: Destructive,
    run: ({ worldId: id, targetYear, rerollToFrontier }, b) => b.rewind(id, targetYear, { rerollToFrontier })
  }),
  defineTool({
    name: 'world_divine',
    description: '以「上帝视角」下达自然语言神谕，权威生效并生成 source=divine 事件；运行中排队到下一个年份边界。',
    schema: z.object({ worldId, text: z.string().min(1).max(4000) }),
    run: ({ worldId: id, text }, b) => b.enqueueDivine(id, text)
  }),
  defineTool({
    name: 'settings_save',
    description: '更新模型接入设置（API Key 经系统加密存储；留空 apiKey 表示保持不变）。',
    schema: z.object({
      provider: z.string().optional(),
      baseURL: z.string().optional(),
      model: z.string().optional(),
      apiKey: z.string().optional(),
      temperature: z.number().optional(),
      maxTokens: z.number().int().optional()
    }),
    run: (patch, b) => b.saveModelSettings(patch as Record<string, unknown>)
  }),
  defineTool({
    name: 'live_start',
    description: '开启或继续上帝视角实时模拟（连续时间、移动与对白）。',
    schema: z.object({ worldId, speed: z.number().positive().optional() }),
    run: ({ worldId: id, speed }, b) => b.startLive(id, speed)
  }),
  defineTool({
    name: 'live_pause',
    description: '暂停实时模拟并把未落盘活动写入当前前沿。',
    schema: z.object({ worldId }),
    run: ({ worldId: id }, b) => b.pauseLive(id)
  }),
  defineTool({
    name: 'live_speed',
    description: '调整实时模拟速度（每真实秒推进的世界分钟数）。',
    schema: z.object({ worldId, speed: z.number().positive() }),
    run: ({ worldId: id, speed }, b) => b.setLiveSpeed(id, speed)
  }),
  defineTool({
    name: 'live_stop',
    description: '停止实时模拟并落盘当前状态。',
    schema: z.object({ worldId }),
    run: ({ worldId: id }, b) => b.stopLive(id)
  })
]

export function getMcpToolDefinitions(): Array<Record<string, unknown>> {
  return MCP_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {})
  }))
}

export async function callMcpTool(name: string, args: Record<string, unknown>, backend: McpBackend): Promise<{
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}> {
  const tool = MCP_TOOLS.find((t) => t.name === name)
  if (!tool) throw new Error(`未知工具：${name}`)
  try {
    const data = await tool.execute(args, backend)
    const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
    return {
      content: [{ type: 'text', text }],
      ...(data && typeof data === 'object' && !Array.isArray(data)
        ? { structuredContent: { result: data } }
        : {})
    }
  } catch (err) {
    return {
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      isError: true
    }
  }
}

// ==================== 资源（只读） ====================

export interface McpResourceDescriptor {
  uri: string
  name: string
  description: string
  mimeType: string
  ttlMs: number
  cacheScope: 'private'
}

export async function listMcpResources(backend: McpBackend): Promise<McpResourceDescriptor[]> {
  const base: McpResourceDescriptor[] = [
    {
      uri: 'worldweaver://worlds',
      name: '世界列表',
      description: '本地工作空间的世界清单',
      mimeType: 'application/json',
      ttlMs: 0,
      cacheScope: 'private'
    },
    {
      uri: 'worldweaver://settings',
      name: '模型设置',
      description: '当前模型接入设置（不含密钥明文）',
      mimeType: 'application/json',
      ttlMs: 0,
      cacheScope: 'private'
    }
  ]
  const worlds = await backend.listWorlds() as Array<{ id?: string; name?: string }>
  for (const w of worlds) {
    if (!w?.id) continue
    base.push(
      { uri: `worldweaver://worlds/${w.id}/overview`, name: `${w.name ?? w.id} · 概览`, description: '项目元数据、当前状态与最近事件', mimeType: 'application/json', ttlMs: 0, cacheScope: 'private' },
      { uri: `worldweaver://worlds/${w.id}/state`, name: `${w.name ?? w.id} · 世界状态`, description: '角色、势力、区域、体系与宝物当前状态', mimeType: 'application/json', ttlMs: 0, cacheScope: 'private' },
      { uri: `worldweaver://worlds/${w.id}/chronicle`, name: `${w.name ?? w.id} · 编年史`, description: '完整编年史 Markdown', mimeType: 'text/markdown', ttlMs: 0, cacheScope: 'private' }
    )
  }
  return base
}

export async function readMcpResource(uri: string, backend: McpBackend): Promise<{
  contents: Array<{ uri: string; mimeType: string; text: string }>
}> {
  const make = (text: string, mimeType = 'application/json') => ({ contents: [{ uri, mimeType, text }] })
  if (uri === 'worldweaver://worlds') return make(JSON.stringify(await backend.listWorlds(), null, 2))
  if (uri === 'worldweaver://settings') return make(JSON.stringify(await backend.getPublicModelSettings(), null, 2))
  const match = /^worldweaver:\/\/worlds\/([^/]+)\/(overview|state|chronicle)$/.exec(uri)
  if (!match) throw new Error(`未知资源 URI：${uri}`)
  const [, worldId, kind] = match
  const bundle = await backend.loadWorld(worldId)
  if (kind === 'state') return make(JSON.stringify(bundle.state, null, 2))
  if (kind === 'chronicle') return make(await backend.exportChronicle(worldId), 'text/markdown')
  return make(JSON.stringify({
    project: bundle.project,
    counts: {
      characters: bundle.state.characters.length,
      regions: bundle.state.regions.length,
      factions: bundle.state.factions.length,
      powerSystems: bundle.state.powerSystems.length,
      items: bundle.state.items.length,
      events: bundle.events.length
    },
    recentEvents: bundle.events.slice(-30)
  }, null, 2))
}
