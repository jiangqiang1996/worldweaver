// 时间轴不变式与回退/重演纯逻辑（FR-5 / 10.2）。
// 历史不可变、未来彻底截断、重新采样、边界保护、快照选择与哈希校验。
import type { DivineCommand, SimulationConfig, Snapshot, WorldEvent } from '../schema'
import { hashContent } from '../hash'

export interface RewindCheck {
  ok: boolean
  reason?: string
}

/** 回退前置校验：运行中禁止、不得早于起始年、必须是过去年份、需要该年快照。 */
export function canRewind(opts: {
  startYear: number
  frontier: number
  targetYear: number
  running?: boolean
  hasSnapshot?: boolean
}): RewindCheck {
  if (opts.running) return { ok: false, reason: '模拟正在运行，请先暂停或取消当前快进后再回退。' }
  if (opts.targetYear < opts.startYear) {
    return { ok: false, reason: `不可回退到起始年（${opts.startYear}）之前。` }
  }
  if (opts.targetYear >= opts.frontier) {
    return { ok: false, reason: '目标年份不早于当前模拟前沿，无需回退。' }
  }
  if (opts.hasSnapshot === false) {
    return { ok: false, reason: `缺少第 ${opts.targetYear} 年末快照，无法回退到该年。` }
  }
  return { ok: true }
}

/** 截断事件：保留 year <= targetYear（targetYear 为已完成年份，其事件全部保留）。 */
export function truncateEventsToYear(events: WorldEvent[], targetYear: number): WorldEvent[] {
  return events.filter((e) => e.year <= targetYear)
}

/** 截断神谕：回退点之后生效的神谕一并作废。 */
export function truncateCommandsToYear(commands: DivineCommand[], targetYear: number): DivineCommand[] {
  return commands.filter((c) => c.year <= targetYear)
}

/** 需要删除的快照年份（严格晚于目标年）。 */
export function snapshotsToDelete(snapshotYears: number[], targetYear: number): number[] {
  return snapshotYears.filter((y) => y > targetYear)
}

/** 选择目标年快照：精确匹配优先，否则取最近的不晚于目标年的快照（配合事件重放，P0 年度快照通常精确）。 */
export function selectSnapshot(snapshots: Snapshot[], targetYear: number): Snapshot | undefined {
  const exact = snapshots.find((s) => s.year === targetYear)
  if (exact) return exact
  const candidates = snapshots
    .filter((s) => s.year <= targetYear)
    .sort((a, b) => b.year - a.year)
  return candidates[0]
}

/** 回退后重新采样：rerollCount+1 并注入新盐值；主种子不变，未来年份派生新随机流。 */
export function nextReroll(
  config: SimulationConfig,
  newSalt: string
): { rerollCount: number; rerollSalt: string } {
  return { rerollCount: config.rerollCount + 1, rerollSalt: newSalt }
}

export interface HistoryInvariantResult {
  ok: boolean
  errors: string[]
}

/**
 * 回退不变式校验（AC-3）：回退后 [起始, Y] 的事件 ID/序号/年份集合与状态哈希
 * 必须与回退前完全一致；任何未来信息残留或历史漂移都视为失败。
 */
export function assertHistoryPreserved(opts: {
  beforeEvents: WorldEvent[]
  afterEvents: WorldEvent[]
  beforeStateHash: string
  afterStateHash: string
  targetYear: number
}): HistoryInvariantResult {
  const errors: string[] = []
  const beforeKept = opts.beforeEvents.filter((e) => e.year <= opts.targetYear)
  const afterKept = opts.afterEvents.filter((e) => e.year <= opts.targetYear)

  if (beforeKept.length !== afterKept.length) {
    errors.push(`历史事件数量变化: ${beforeKept.length} -> ${afterKept.length}`)
  }
  const fingerprint = (evs: WorldEvent[]) =>
    hashContent(
      evs
        .slice()
        .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
        .map((e) => `${e.id}:${e.year}:${e.sequence}:${e.type}`)
    )
  if (fingerprint(beforeKept) !== fingerprint(afterKept)) {
    errors.push('回退前后历史事件指纹不一致（ID/年份/序号/类型发生变化）')
  }
  if (opts.beforeStateHash !== opts.afterStateHash) {
    errors.push(`状态哈希不一致: ${opts.beforeStateHash} vs ${opts.afterStateHash}`)
  }
  return { ok: errors.length === 0, errors }
}

/** 预算熔断纯判定（FR-10.4 / AC-7）。 */
export function budgetPause(opts: {
  tokensThisYear: number
  totalTokens: number
  perYearLimit: number
  totalLimit: number
  hardStop: boolean
}): { pause: boolean; reason?: string } {
  if (!opts.hardStop) return { pause: false }
  if (opts.tokensThisYear >= opts.perYearLimit) {
    return { pause: true, reason: `年度 token 预算触顶（${opts.tokensThisYear}/${opts.perYearLimit}），已自动暂停。` }
  }
  if (opts.totalTokens >= opts.totalLimit) {
    return { pause: true, reason: `总 token 预算触顶（${opts.totalTokens}/${opts.totalLimit}），已自动暂停。` }
  }
  return { pause: false }
}
