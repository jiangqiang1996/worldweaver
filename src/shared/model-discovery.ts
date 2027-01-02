// 模型发现结果的元数据归一（移植自 ink-mind / shared/model-discovery.ts）。
// 上游清单形态不统一（OpenAI / Anthropic / Google / vLLM / OpenRouter / 本地网关等），
// 只认明确的数值/数组形状，绝不猜测思考档位或输出上限。
import { THINKING_LEVELS } from './reasoning-efforts'

export interface DiscoveredModelEntry {
  id: string
  name: string
  contextWindow?: number
  maxTokens?: number
  reasoningEfforts?: Record<string, string | null>
}

type UnknownRecord = Record<string, unknown>

const CONTEXT_PATHS: ReadonlyArray<readonly string[]> = [
  ['context_window'],
  ['context_length'],
  ['max_input_tokens'],
  ['max_context_length'],
  ['max_model_len'],
  ['n_ctx'],
  ['context_size'],
  ['inputTokenLimit'],
  ['top_provider', 'context_length'],
  ['top_provider', 'context_window'],
  ['limits', 'context_window'],
  ['limits', 'context_length'],
  ['architecture', 'context_length'],
]

const MAX_TOKENS_PATHS: ReadonlyArray<readonly string[]> = [
  ['max_output_tokens'],
  ['max_completion_tokens'],
  ['max_tokens'],
  ['outputTokenLimit'],
  ['top_provider', 'max_completion_tokens'],
  ['top_provider', 'max_output_tokens'],
  ['limits', 'max_output_tokens'],
]

const THINKING_LEVEL_KEYS = ['supported_reasoning_levels', 'reasoning_levels', 'thinking_levels', 'reasoning_efforts'] as const

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : null
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function readPath(record: UnknownRecord, path: readonly string[]): unknown {
  let current: unknown = record
  for (const key of path) {
    const step = asRecord(current)
    if (!step) return undefined
    current = step[key]
  }
  return current
}

function firstPositiveInt(record: UnknownRecord, paths: ReadonlyArray<readonly string[]>): number | undefined {
  for (const path of paths) {
    const value = positiveInt(readPath(record, path))
    if (value !== undefined) return value
  }
  return undefined
}

function reasoningLevelsFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const levels: string[] = []
  for (const item of value) {
    if (typeof item === 'string') { levels.push(item); continue }
    const record = asRecord(item)
    if (!record) continue
    const level = nonEmptyString(record.effort) ?? nonEmptyString(record.id) ?? nonEmptyString(record.level)
    if (level) levels.push(level)
  }
  return levels
}

function collectReasoningLevels(record: UnknownRecord): string[] {
  const levels: string[] = []
  for (const key of THINKING_LEVEL_KEYS) levels.push(...reasoningLevelsFrom(record[key]))
  const capabilities = asRecord(record.capabilities)
  if (capabilities) {
    for (const key of THINKING_LEVEL_KEYS) levels.push(...reasoningLevelsFrom(capabilities[key]))
    levels.push(...reasoningLevelsFrom(capabilities.reasoning))
  }
  return levels
}

function reasoningEffortsFrom(record: UnknownRecord): Record<string, string | null> | undefined {
  const raw = new Set(collectReasoningLevels(record).map(level => level.trim().toLowerCase()))
  const table: Record<string, string | null> = {}
  for (const level of THINKING_LEVELS) {
    if (level === 'off') continue
    if (raw.has(level)) table[level] = level
  }
  return Object.keys(table).length > 0 ? table : undefined
}

export function normalizeDiscoveredModelEntry(
  entry: unknown,
  listKey: 'data' | 'models',
  fallbackContextWindow?: number,
): DiscoveredModelEntry | null {
  const record = asRecord(entry)
  if (!record) return null
  const rawName = typeof record.name === 'string' ? record.name : ''
  const googleId = listKey === 'models' && rawName.startsWith('models/') ? rawName.slice('models/'.length) : ''
  const ollamaId = listKey === 'models' && !googleId ? nonEmptyString(record.name) : undefined
  const id = (googleId || nonEmptyString(record.id) || ollamaId || '').trim()
  if (!id) return null
  const name = nonEmptyString(record.display_name)
    ?? nonEmptyString(record.displayName)
    ?? (googleId || ollamaId ? undefined : nonEmptyString(record.name))
    ?? nonEmptyString(record.label)
    ?? id
  const contextWindow = firstPositiveInt(record, CONTEXT_PATHS)
    ?? (fallbackContextWindow !== undefined && Number.isInteger(fallbackContextWindow) && fallbackContextWindow > 0
      ? fallbackContextWindow
      : undefined)
  const maxTokens = firstPositiveInt(record, MAX_TOKENS_PATHS)
  const reasoningEfforts = reasoningEffortsFrom(record)
  return {
    id,
    name,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
  }
}

/** 解析 /models 响应体（顶层数组、data、models 或 Ollama 的 { models }）为去重后的模型清单。 */
export function parseDiscoveredModels(body: unknown, listKey: 'data' | 'models' = 'data'): DiscoveredModelEntry[] {
  const root = asRecord(body)
  const key = root && !Array.isArray(root[listKey]) && Array.isArray(root.models) ? 'models' : listKey
  const rawItems = Array.isArray(body) ? body : root?.[key]
  const items: unknown[] = Array.isArray(rawItems) ? rawItems : []
  const seen = new Set<string>()
  const out: DiscoveredModelEntry[] = []
  for (const item of items) {
    const model = normalizeDiscoveredModelEntry(item, key)
    if (!model || seen.has(model.id)) continue
    seen.add(model.id)
    out.push(model)
  }
  return out
}
