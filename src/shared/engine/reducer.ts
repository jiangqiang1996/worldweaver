// 确定性状态归约器：所有状态变更的唯一合法入口。
// 模型/神谕/规则引擎都只能产出 StateChange[]，由本模块校验并落到状态草稿上。
// 纯逻辑：不访问 fs / 网络 / 时钟；调用方负责传入（可结构化克隆的）纯数据状态。
import type { StateChange, WorldState } from '../schema'

export const STATE_COLLECTIONS = ['characters', 'factions', 'regions', 'powerSystems', 'items'] as const
export const STATE_ROOTS = [...STATE_COLLECTIONS, 'rules'] as const
export type StateRoot = (typeof STATE_ROOTS)[number]

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export interface RejectRecord {
  change: StateChange
  error: string
}

export interface ReduceResult {
  state: WorldState
  applied: StateChange[]
  rejected: RejectRecord[]
}

/** 深克隆状态（状态为纯 JSON 数据）。 */
export function cloneState(state: WorldState): WorldState {
  return structuredClone(state)
}

function isPlainContainer(node: unknown): node is Record<string, unknown> | unknown[] {
  return node !== null && typeof node === 'object'
}

interface PendingCreation {
  obj: Record<string, unknown>
  key: string
  value: Record<string, unknown>
}
interface NavOk {
  ok: true
  holder: unknown
  lastKey: string
  creations: PendingCreation[]
}
interface NavErr {
  ok: false
  error: string
  missingEntity?: boolean
}

/**
 * 沿路径导航到“最后一个键的持有者”，缺失的中间记录只规划不写入。
 * - 实体集合是数组，段为 id 时按 id 查找元素（找不到 => missingEntity 错误，不隐式创建）。
 * - 普通对象/记录缺失的中间键规划为 {}（用于 relations 等记录的深层赋值），
 *   仅当整条变更通过校验后才由调用方提交，避免被拒变更污染状态。
 */
function navigateForWrite(root: unknown, segs: string[]): NavOk | NavErr {
  if (!isPlainContainer(root)) return { ok: false, error: '状态根不是对象' }
  let node: unknown = root
  const creations: PendingCreation[] = []

  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]
    if (FORBIDDEN_KEYS.has(seg)) return { ok: false, error: `非法路径键: ${seg}` }

    if (Array.isArray(node)) {
      // 数组：数字下标或按实体 id 查找
      if (/^\d+$/.test(seg)) {
        const idx = Number(seg)
        if (node[idx] === undefined) return { ok: false, error: `数组下标不存在: ${seg}`, missingEntity: true }
        node = node[idx]
      } else {
        const found = node.find((el) => el && typeof el === 'object' && (el as { id?: string }).id === seg)
        if (!found) return { ok: false, error: `目标实体不存在: ${seg}`, missingEntity: true }
        node = found
      }
    } else if (node && typeof node === 'object') {
      const obj = node as Record<string, unknown>
      if (obj[seg] === undefined || obj[seg] === null) {
        const created: Record<string, unknown> = {}
        creations.push({ obj, key: seg, value: created })
        node = created
      } else {
        node = obj[seg]
      }
    } else {
      return { ok: false, error: `无法沿路径继续深入（${seg} 位于原始值上）` }
    }
  }

  return { ok: true, holder: node, lastKey: segs[segs.length - 1], creations }
}

function isEntityArray(holder: unknown): holder is Array<Record<string, unknown>> {
  return (
    Array.isArray(holder) &&
    holder.length > 0 &&
    holder.every((el) => el && typeof el === 'object' && 'id' in el)
  )
}

function findEntityIndex(arr: unknown[], key: string): number {
  if (/^\d+$/.test(key)) {
    const idx = Number(key)
    if (idx >= 0 && idx < arr.length) return idx
  }
  return arr.findIndex((el) => el && typeof el === 'object' && (el as { id?: string }).id === key)
}

/** 领域校验：境界上限等。神谕权威模式放行越级，但结构下限（非负有限数）始终强制。 */
function domainError(draft: WorldState, segs: string[], op: string, value: unknown, authoritative: boolean): string | null {
  if (
    segs[0] === 'characters' &&
    segs.length >= 4 &&
    segs[2] === 'abilities' &&
    segs[3] === 'realmIndex' &&
    (op === 'set' || op === 'inc')
  ) {
    const charId = segs[1]
    const ch = draft.characters.find((c) => c.id === charId)
    if (!ch) return `角色不存在: ${charId}`
    let next = typeof ch.abilities.realmIndex === 'number' ? ch.abilities.realmIndex : 0
    if (op === 'set') next = Number(value)
    else next += Number(value)
    if (!Number.isFinite(next)) return '境界值必须是数字'
    if (next < 0) return '境界不能低于最低重'
    if (authoritative) return null
    const psId = ch.abilities.powerSystemId
    const ps = draft.powerSystems.find((p) => p.id === psId)
    const maxRank = ps && ps.realms.length > 0 ? ps.realms.length - 1 : Number.MAX_SAFE_INTEGER
    if (next > maxRank) return `境界越界：${next} 超过体系上限 ${maxRank}`
  }
  return null
}

/** 在草稿上应用单条变更（就地修改）。返回错误字符串或 null。 */
export function applyOne(draft: WorldState, change: StateChange, authoritative = false): string | null {
  const path = (change.path ?? '').trim()
  if (!path) return '空路径'
  if (!['set', 'add', 'remove', 'inc'].includes(change.op)) return `非法操作: ${change.op}`
  if (change.op === 'set' && change.value === undefined) return 'set 操作缺少 value'

  const segs = path.split('.').filter(Boolean)
  if (segs.some((s) => FORBIDDEN_KEYS.has(s))) return `非法路径（禁止原型键）: ${path}`

  const rootKey = segs[0]
  if (!(STATE_ROOTS as readonly string[]).includes(rootKey)) {
    return `未知状态根字段: ${rootKey}（合法：${STATE_ROOTS.join(', ')}）`
  }

  // rules 是 string[]，必须在此强制结构合法性，避免模型产出的非法对象污染存档导致后续读取失败
  if (rootKey === 'rules') {
    const v = change.value
    if (segs.length === 1) {
      if (change.op === 'set' && (!Array.isArray(v) || !v.every((x) => typeof x === 'string'))) {
        return 'rules 必须是字符串数组'
      }
      if (change.op === 'add' && typeof v !== 'string' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) {
        return 'rules 仅接受字符串或字符串数组'
      }
      if (change.op === 'inc') return 'rules 不支持 inc 操作'
    } else if ((change.op === 'set' || change.op === 'add') && typeof v !== 'string') {
      return 'rules 条目必须是字符串'
    }
  }

  const nav = navigateForWrite(draft, segs)
  if (!nav.ok) return nav.error
  const { holder, lastKey, creations } = nav
  if (!isPlainContainer(holder)) return '路径持有者不是对象/数组'

  // 领域校验（变更前）
  const dErr = domainError(draft, segs, change.op, change.value, authoritative)
  if (dErr) return dErr

  const commitCreations = () => {
    for (const c of creations) c.obj[c.key] = c.value
  }
  const h = holder as Record<string, unknown>

  // 情况 1：holder 是实体集合数组，lastKey 是某个元素 id/下标 —— 针对整个元素 remove/replace
  if (Array.isArray(holder) && (isEntityArray(holder) || /^\d+$/.test(lastKey))) {
    const idx = findEntityIndex(holder, lastKey)
    if (idx < 0) return `数组中未找到元素: ${lastKey}`
    if (change.op === 'remove') {
      commitCreations()
      holder.splice(idx, 1)
      return null
    }
    if (change.op === 'set') {
      if (change.value === undefined) return 'set 操作缺少 value'
      commitCreations()
      holder[idx] = change.value
      return null
    }
    return `操作 ${change.op} 不能作用于集合元素 id 路径（${path}）`
  }

  const target = h[lastKey]

  switch (change.op) {
    case 'set': {
      if (change.value === undefined) return 'set 操作缺少 value'
      commitCreations()
      h[lastKey] = change.value
      return null
    }
    case 'inc': {
      const delta = Number(change.value)
      if (!Number.isFinite(delta)) return 'inc 的 value 必须是数字'
      const cur = typeof target === 'number' ? target : target === undefined ? 0 : Number(target)
      if (!Number.isFinite(cur)) return `无法对非数字执行 inc: ${path}`
      commitCreations()
      h[lastKey] = cur + delta
      return null
    }
    case 'add': {
      if (Array.isArray(target)) {
        const arr = target as unknown[]
        const v = change.value
        commitCreations()
        if (v && typeof v === 'object' && 'id' in (v as Record<string, unknown>)) {
          const id = (v as { id: string }).id
          const idx = arr.findIndex((el) => el && typeof el === 'object' && (el as { id?: string }).id === id)
          if (idx >= 0) arr[idx] = v // 同 id 实体 => 更新
          else arr.push(v)
        } else if (!arr.includes(v)) {
          arr.push(v)
        }
        return null
      }
      if (target === undefined) {
        commitCreations()
        // 字段尚不存在：初始化为数组（add 语义）
        h[lastKey] = Array.isArray(change.value) ? change.value : [change.value]
        return null
      }
      return `add 目标不是数组: ${path}`
    }
    case 'remove': {
      if (target === undefined) return null // 幂等：已不存在，不创建中间对象
      commitCreations()
      if (Array.isArray(target)) {
        const v = change.value
        h[lastKey] = target.filter((el) => {
          if (el === v) return false
          if (v !== undefined && el && typeof el === 'object' && (el as { id?: string }).id === v) return false
          return true
        })
        return null
      }
      // 删除记录键 / 对象字段 / 原始值字段
      delete h[lastKey]
      return null
    }
    default:
      return `未支持的操作: ${change.op}`
  }
}

/**
 * 批量归约：克隆输入状态，按顺序应用变更。
 * 非权威模式下非法变更被跳过并记录到 rejected，绝不写入半成品之外的状态；
 * 权威模式（神谕）下结构非法仍会拒绝（FR-6.8），领域上限类约束放行。
 */
export function reduceChanges(
  state: WorldState,
  changes: StateChange[],
  opts: { authoritative?: boolean } = {}
): ReduceResult {
  const draft = cloneState(state)
  const applied: StateChange[] = []
  const rejected: RejectRecord[] = []
  const authoritative = opts.authoritative ?? false

  for (const change of changes) {
    const err = applyOne(draft, change, authoritative)
    if (err) {
      rejected.push({ change, error: err })
    } else {
      applied.push(change)
    }
  }
  return { state: draft, applied, rejected }
}

/** 便捷：构造一条 set 变更。 */
export const setChange = (path: string, value: unknown, reason?: string): StateChange => ({
  path,
  op: 'set',
  value,
  reason
})
/** 便捷：构造一条 add（数组/集合追加）变更。 */
export const addChange = (path: string, value: unknown, reason?: string): StateChange => ({
  path,
  op: 'add',
  value,
  reason
})
/** 便捷：构造一条 remove 变更。 */
export const removeChange = (path: string, value?: unknown, reason?: string): StateChange => ({
  path,
  op: 'remove',
  value,
  reason
})
/** 便捷：构造一条 inc 变更。 */
export const incChange = (path: string, delta: number, reason?: string): StateChange => ({
  path,
  op: 'inc',
  value: delta,
  reason
})
