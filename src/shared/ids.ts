// 确定性 ID 生成：纯逻辑、单调计数器，不使用时钟/随机，保证回放与测试可复现。
// 新实体 ID 在年度事务内由计数器统一分配，避免 LLM/模型直接决定主键。

export interface IdHolder {
  id: string
}

const SUFFIX_RE = /^[a-zA-Z]+_(\d+)$/

/** 扫描一批带 id 的对象，返回其数字后缀最大值（无则 0）。 */
export function maxNumericSuffix(items: Iterable<IdHolder>): number {
  let max = 0
  for (const item of items) {
    const m = SUFFIX_RE.exec(item.id)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return max
}

/**
 * 计算当前世界状态 + 历史事件已使用的 ID 高水位。
 * 回退截断未来后，高水位随保留的状态/事件回退；被丢弃未来的新 ID 不再被任何
 * 保留事件引用，重新模拟时可安全复用，不会产生悬空引用。
 */
export function computeIdWatermark(
  collections: Array<Iterable<IdHolder>>,
  events: Iterable<{ id?: string; sequence?: number }> = []
): number {
  let max = 0
  for (const col of collections) max = Math.max(max, maxNumericSuffix(col))
  for (const ev of events) {
    // 事件 ID 与 sequence 可能不同步（旧事件被截断、神谕单独落盘等），
    // 必须同时扫描已有 id 后缀，否则新事件会与已存在的 evt_N 撞号。
    if (typeof ev.id === 'string') {
      const m = SUFFIX_RE.exec(ev.id)
      if (m) max = Math.max(max, parseInt(m[1], 10))
    }
    if (typeof ev.sequence === 'number') max = Math.max(max, ev.sequence)
  }
  return max
}

export type IdGenerator = (prefix: string) => string

/** 创建单调 ID 生成器；initial 为起始高水位，首次 nextId 返回 initial+1。 */
export function createIdGenerator(initial: number): IdGenerator {
  let counter = initial
  return (prefix: string) => {
    counter += 1
    return `${prefix}_${counter}`
  }
}
