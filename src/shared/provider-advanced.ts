// 供应商高级字段的结构化表单支撑纯逻辑（逐行移植自 ink-mind / shared/provider-advanced.ts）。
// ProviderFormDialog 请求头/容量覆盖行编辑与 ProviderCard 模型高级字段共用同一口径。
import { validateReasoningEffortsDeclaration } from './reasoning-efforts'

export interface HeaderRow { key: string; value: string }
type KeyValueRow = HeaderRow

export interface OverrideRow {
  modelId: string
  contextWindow: string
  maxTokens: string
}

export function isAdvancedObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonObjectText(text: string): 'empty' | 'invalid-json' | 'not-object' | { value: Record<string, unknown> } {
  if (!text.trim()) return 'empty'
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return 'invalid-json' }
  if (!isAdvancedObject(parsed)) return 'not-object'
  return { value: parsed }
}

export function parseAdvancedJson(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: 'invalid-json' | 'not-object' } {
  const parsed = parseJsonObjectText(text)
  if (parsed === 'empty') return { ok: true, value: {} }
  if (parsed === 'invalid-json' || parsed === 'not-object') return { ok: false, error: parsed }
  return { ok: true, value: parsed.value }
}

export function keyValueRowsFrom(value: unknown): KeyValueRow[] {
  if (!isAdvancedObject(value)) return []
  return Object.entries(value)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([key, val]) => ({ key, value: val }))
}

export function validateKeyValueRows(rows: KeyValueRow[]): 'ok' | 'bad-shape' {
  for (const row of rows) {
    if (!row.key.trim() && !row.value) continue
    if (!row.key.trim()) return 'bad-shape'
  }
  return 'ok'
}

export function keyValueFromRows(rows: KeyValueRow[]): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) continue
    result[key] = row.value
  }
  return Object.keys(result).length > 0 ? result : undefined
}

export function headerRowsFrom(value: unknown): HeaderRow[] { return keyValueRowsFrom(value) }

export function overrideRowsFrom(value: unknown): OverrideRow[] {
  if (!isAdvancedObject(value)) return []
  const rows: OverrideRow[] = []
  for (const [modelId, override] of Object.entries(value)) {
    if (!isAdvancedObject(override)) continue
    const { contextWindow, maxTokens } = override
    rows.push({
      modelId,
      contextWindow: typeof contextWindow === 'number' ? String(contextWindow) : '',
      maxTokens: typeof maxTokens === 'number' ? String(maxTokens) : '',
    })
  }
  return rows
}

export function validateHeaderRows(rows: HeaderRow[]): 'ok' | 'bad-shape' { return validateKeyValueRows(rows) }
export function headersFromRows(rows: HeaderRow[]): Record<string, string> | undefined { return keyValueFromRows(rows) }

export function validateOverrideRows(rows: OverrideRow[]): 'ok' | 'bad-id' | 'bad-number' {
  for (const row of rows) {
    const hasId = Boolean(row.modelId.trim())
    const hasNumbers = row.contextWindow.trim() !== '' || row.maxTokens.trim() !== ''
    if (!hasId && !hasNumbers) continue
    if (!hasId) return 'bad-id'
    for (const text of [row.contextWindow, row.maxTokens]) {
      if (text.trim() === '') continue
      const num = Number(text)
      if (!Number.isInteger(num) || num <= 0) return 'bad-number'
    }
  }
  return 'ok'
}

export function overridesFromRows(rows: OverrideRow[]): Record<string, { contextWindow?: number; maxTokens?: number }> | undefined {
  const overrides: Record<string, { contextWindow?: number; maxTokens?: number }> = {}
  for (const row of rows) {
    const modelId = row.modelId.trim()
    if (!modelId) continue
    const hasContextWindow = row.contextWindow.trim() !== ''
    const hasMaxTokens = row.maxTokens.trim() !== ''
    if (!hasContextWindow && !hasMaxTokens) continue
    const entry: { contextWindow?: number; maxTokens?: number } = {}
    if (hasContextWindow) entry.contextWindow = Number(row.contextWindow)
    if (hasMaxTokens) entry.maxTokens = Number(row.maxTokens)
    overrides[modelId] = entry
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined
}

export function parseCapacityInput(text: string): number | undefined {
  if (text.trim() === '') return undefined
  const num = Number(text)
  if (!Number.isInteger(num) || num <= 0) return NaN
  return num
}

export function parseJsonObjectInput(text: string): { empty: true } | { value: Record<string, unknown> } | { invalid: true } {
  const parsed = parseJsonObjectText(text)
  if (parsed === 'empty') return { empty: true }
  if (parsed === 'invalid-json' || parsed === 'not-object') return { invalid: true }
  return { value: parsed.value }
}

export function isReasoningEffortsShape(value: unknown): boolean {
  if (!isAdvancedObject(value)) return false
  if (!Object.values(value).every(v => typeof v === 'string' || v === null)) return false
  return validateReasoningEffortsDeclaration(value).ok
}
