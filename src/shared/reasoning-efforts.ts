// 思考档位词表与消毒（移植自 ink-mind / shared/reasoning-efforts.ts）。
// main 的供应商能力装配与 renderer 的档位选择器共用同一口径，禁止任一侧自写判定导致提示与实际注入参数漂移。
// 无 Electron / Node 依赖，可直接单测。

/** pi-ai 思考档位词汇（升序即档位强度序） */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const PI_AI_LEVEL_KEYS: ReadonlySet<string> = new Set<string>(THINKING_LEVELS)

export type ReasoningEffortsProblem = 'unknown-level' | 'missing-wire' | 'no-thinking-level'

/**
 * 档位声明校验：档位 id 限 pi-ai 七档；非 off 档必须填非空 wire，off 可留空表示不发送参数；
 * 至少一个非 off 档（官方桥明确拒绝「只有 off」的声明）。空表表示清除声明。
 */
export function validateReasoningEffortsDeclaration(
  value: Record<string, unknown>,
): { ok: true; table: Record<string, string | null> } | { ok: false; problem: ReasoningEffortsProblem; level?: string } {
  const table: Record<string, string | null> = {}
  let hasThinkingLevel = false
  for (const [level, wire] of Object.entries(value)) {
    if (!PI_AI_LEVEL_KEYS.has(level)) return { ok: false, problem: 'unknown-level', level }
    if (wire === null) {
      if (level === 'off') {
        table.off = null
        continue
      }
      return { ok: false, problem: 'missing-wire', level }
    }
    if (typeof wire !== 'string' || !wire.trim()) return { ok: false, problem: 'missing-wire', level }
    table[level] = wire.trim()
    if (level !== 'off') hasThinkingLevel = true
  }
  if (!hasThinkingLevel && Object.keys(table).length > 0) return { ok: false, problem: 'no-thinking-level' }
  return { ok: true, table }
}
