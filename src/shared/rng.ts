// 可注入、可序列化、可派生的确定性随机源。
// 纯逻辑：不调用 Math.random / Date.now，所有随机性都来自种子；回退重演通过
// (masterSeed, worldId, year, rerollCount, salt) 派生新流，历史年份不重新派生。

import { cyrb53, hashSeed } from './hash'

/** mulberry32 单状态 PRNG；state 为单个 uint32，可序列化进快照 rngState。 */
export class Rng {
  private state: number

  constructor(seed: string | number) {
    if (typeof seed === 'number') {
      this.state = seed >>> 0
    } else {
      // 取哈希前 8 个 hex 作为 32 位整数种子
      this.state = parseInt(cyrb53(String(seed), 0x1234).slice(0, 8), 16) >>> 0
    }
    if (this.state === 0) this.state = 0x9e3779b9
  }

  /** [0,1) 浮点 */
  next(): number {
    let a = (this.state + 0x6d2b79f5) | 0
    this.state = a
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** 整数 [min,max] 闭区间 */
  int(min: number, max: number): number {
    if (max < min) [min, max] = [max, min]
    return min + Math.floor(this.next() * (max - min + 1))
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick: 空数组')
    return items[this.int(0, items.length - 1)]
  }

  chance(probability: number): boolean {
    return this.next() < probability
  }

  /** 按权重抽取；weights 与 values 等长，权重需 >=0。 */
  weighted<T>(values: readonly T[], weights: readonly number[]): T {
    if (values.length === 0) throw new Error('Rng.weighted: 空数组')
    const total = weights.reduce((s, w) => s + Math.max(0, w), 0)
    if (total <= 0) return this.pick(values)
    let roll = this.next() * total
    for (let i = 0; i < values.length; i++) {
      roll -= Math.max(0, weights[i] ?? 0)
      if (roll <= 0) return values[i]
    }
    return values[values.length - 1]
  }

  getState(): number {
    return this.state >>> 0
  }

  setState(state: number): void {
    this.state = state >>> 0
  }
}

/**
 * 派生某一年度的随机种子。
 * - 首次模拟：rerollCount=0, salt=''。
 * - 回退重演：rerollCount+1 且主进程注入新 salt，Y 之后年份得到全新随机流。
 * - 历史年份 [S,Y] 从快照/事件恢复，不会用新 rc 重新派生，从而保证历史哈希不变。
 */
export function deriveYearSeed(
  masterSeed: string,
  worldId: string,
  year: number,
  rerollCount: number,
  salt = ''
): string {
  return hashSeed(masterSeed, 'worldweaver', worldId, `y:${year}`, `rc:${rerollCount}`, `salt:${salt}`)
}

export function deriveYearRng(
  masterSeed: string,
  worldId: string,
  year: number,
  rerollCount: number,
  salt = ''
): Rng {
  return new Rng(deriveYearSeed(masterSeed, worldId, year, rerollCount, salt))
}

/** 从一个 rngState 字符串恢复 Rng（快照回放）。 */
export function rngFromState(rngState: string): Rng {
  const n = Number(rngState)
  return new Rng(Number.isFinite(n) ? n : rngState)
}
