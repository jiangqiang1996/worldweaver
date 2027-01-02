// 各线协议的温度取值域（Anthropic 扩展思考下拒收 >1 的温度）。
export const TEMPERATURE_RANGE = {
  min: 0,
  max: 2,
  step: 0.1,
  maxByApi: { 'anthropic-messages': 1 } as Record<string, number>
} as const

export function temperatureRangeForApi(api?: string): { min: number; max: number; step: number } {
  const range = TEMPERATURE_RANGE
  const apiMax = api === undefined ? undefined : range.maxByApi[api]
  return { min: range.min, max: apiMax ?? range.max, step: range.step }
}
