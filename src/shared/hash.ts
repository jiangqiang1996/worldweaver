// 确定性哈希与规范化序列化（纯逻辑，不依赖 Node crypto / fs / 时钟）。
// 用于：状态哈希校验、种子派生、快照一致性。非加密用途，仅做一致性/损坏检测。

/** 递归排序对象键，保证相同内容得到相同字符串（数组顺序保留）。 */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep)
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) {
      const v = source[key]
      if (v === undefined) continue
      out[key] = sortDeep(v)
    }
    return out
  }
  return value
}

/** 稳定 JSON 序列化：对象键排序、剔除 undefined。 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortDeep(value))
}

/** cyrb53 字符串哈希，返回 16 进制串（纯 JS，可在 renderer / 测试 / main 同构运行）。 */
export function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0, ch: number; i < str.length; i++) {
    ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return combined.toString(16).padStart(13, '0')
}

/** 任意片段组合派生种子串。 */
export function hashSeed(...parts: Array<string | number>): string {
  return cyrb53(parts.map((p) => String(p)).join('|'), 0xa53c)
}

/** 计算世界状态的稳定哈希（快照校验 / 回退不变式）。 */
export function hashState(state: unknown): string {
  return cyrb53(stableStringify(state), 0x5eed)
}

/** 计算任意可序列化对象的内容哈希。 */
export function hashContent(value: unknown): string {
  return cyrb53(stableStringify(value), 0xc0ff)
}
