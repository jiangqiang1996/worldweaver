// 供应商高级表单、思考档位声明与模型发现元数据的确定性契约测试。
// 这些纯逻辑被设置页与模型发现链路直接消费，保证前后端解析口径一致。
import { describe, it, expect } from 'vitest'
import {
  parseAdvancedJson, parseJsonObjectInput, headerRowsFrom, headersFromRows,
  validateHeaderRows, overrideRowsFrom, overridesFromRows, validateOverrideRows,
  parseCapacityInput, isReasoningEffortsShape
} from '../../src/shared/provider-advanced'
import { THINKING_LEVELS, validateReasoningEffortsDeclaration } from '../../src/shared/reasoning-efforts'
import { temperatureRangeForApi } from '../../src/shared/model-temperature'
import { parseDiscoveredModels, normalizeDiscoveredModelEntry } from '../../src/shared/model-discovery'
import { modelListEndpointPlanV2 } from '../../src/shared/model-endpoint'

describe('供应商高级字段解析', () => {
  it('兼容配置 JSON 空串为空对象，数组/非法语法给出明确错误', () => {
    expect(parseAdvancedJson('')).toEqual({ ok: true, value: {} })
    expect(parseAdvancedJson('   ')).toEqual({ ok: true, value: {} })
    expect(parseAdvancedJson('{"thinkingFormat":"openai"}')).toEqual({ ok: true, value: { thinkingFormat: 'openai' } })
    expect(parseAdvancedJson('{bad')).toEqual({ ok: false, error: 'invalid-json' })
    expect(parseAdvancedJson('[1,2]')).toEqual({ ok: false, error: 'not-object' })
    expect(parseJsonObjectInput('null')).toEqual({ invalid: true })
    expect(parseJsonObjectInput('')).toEqual({ empty: true })
  })

  it('请求头行往返保留值并拒绝空键有值', () => {
    const rows = headerRowsFrom({ 'x-api-key': 'abc', 'anthropic-version': '2023-06-01', bad: 42 })
    expect(rows).toEqual([
      { key: 'x-api-key', value: 'abc' },
      { key: 'anthropic-version', value: '2023-06-01' }
    ])
    expect(headersFromRows(rows)).toEqual({ 'x-api-key': 'abc', 'anthropic-version': '2023-06-01' })
    expect(headersFromRows([{ key: '', value: '' }])).toBeUndefined()
    expect(validateHeaderRows(rows)).toBe('ok')
    expect(validateHeaderRows([{ key: '', value: 'v' }])).toBe('bad-shape')
  })

  it('容量覆盖行往返并校验正整数与模型 ID', () => {
    const rows = overrideRowsFrom({ 'gpt-4o': { contextWindow: 128000, maxTokens: 4096 }, broken: { contextWindow: 'bad' } })
    expect(rows).toEqual([
      { modelId: 'gpt-4o', contextWindow: '128000', maxTokens: '4096' },
      { modelId: 'broken', contextWindow: '', maxTokens: '' }
    ])
    expect(overridesFromRows(rows)).toEqual({ 'gpt-4o': { contextWindow: 128000, maxTokens: 4096 } })
    expect(overridesFromRows([])).toBeUndefined()
    expect(validateOverrideRows(rows)).toBe('ok')
    expect(validateOverrideRows([{ modelId: '', contextWindow: '128000', maxTokens: '' }])).toBe('bad-id')
    expect(validateOverrideRows([{ modelId: 'm', contextWindow: '0', maxTokens: '' }])).toBe('bad-number')
    expect(parseCapacityInput('')).toBeUndefined()
    expect(parseCapacityInput('8192')).toBe(8192)
    expect(Number.isNaN(parseCapacityInput('-1'))).toBe(true)
  })

  it('思考档位声明只接受词表内的档位且至少一个非 off 档', () => {
    expect(THINKING_LEVELS).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(validateReasoningEffortsDeclaration({ low: 'low', high: 'high', off: null }))
      .toEqual({ ok: true, table: { low: 'low', high: 'high', off: null } })
    expect(validateReasoningEffortsDeclaration({})).toEqual({ ok: true, table: {} })
    expect(validateReasoningEffortsDeclaration({ extreme: 'x' })).toEqual({ ok: false, problem: 'unknown-level', level: 'extreme' })
    expect(validateReasoningEffortsDeclaration({ high: null })).toEqual({ ok: false, problem: 'missing-wire', level: 'high' })
    expect(validateReasoningEffortsDeclaration({ off: null })).toEqual({ ok: false, problem: 'no-thinking-level' })
    expect(isReasoningEffortsShape({ low: 'low', high: 'high' })).toBe(true)
    expect(isReasoningEffortsShape({ off: null })).toBe(false)
    expect(isReasoningEffortsShape({ low: 1 })).toBe(false)
  })

  it('协议相关温度上限与设置页一致', () => {
    expect(temperatureRangeForApi('anthropic-messages')).toEqual({ min: 0, max: 1, step: 0.1 })
    expect(temperatureRangeForApi('openai-completions')).toEqual({ min: 0, max: 2, step: 0.1 })
    expect(temperatureRangeForApi()).toEqual({ min: 0, max: 2, step: 0.1 })
  })
})

describe('模型发现元数据与端点候选', () => {
  it('上游给出思考档位与容量时完整保留，不发明默认值', () => {
    const [model] = parseDiscoveredModels({
      data: [{
        id: 'reasoning-1',
        context_window: 200000,
        max_output_tokens: 16000,
        supported_reasoning_levels: ['low', 'high', 'unknown']
      }]
    })
    expect(model).toEqual({
      id: 'reasoning-1',
      name: 'reasoning-1',
      contextWindow: 200000,
      maxTokens: 16000,
      reasoningEfforts: { low: 'low', high: 'high' }
    })
    expect(normalizeDiscoveredModelEntry({ id: 'bare' }, 'data')).toEqual({ id: 'bare', name: 'bare' })
  })

  it('按线协议族生成去重模型清单候选并保留正确 listKey', () => {
    expect(modelListEndpointPlanV2('https://api.openai.com/v1/chat/completions', 'openai-completions'))
      .toEqual({ urls: ['https://api.openai.com/v1/models'], listKey: 'data' })
    expect(modelListEndpointPlanV2('https://api.anthropic.com/v1', 'anthropic-messages'))
      .toEqual({ urls: ['https://api.anthropic.com/v1/models'], listKey: 'data' })
    expect(modelListEndpointPlanV2('https://gateway.example/openai/v1', 'openai-completions'))
      .toEqual({ urls: ['https://gateway.example/openai/v1/models', 'https://gateway.example/v1/models'], listKey: 'data' })
    expect(modelListEndpointPlanV2('https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai'))
      .toEqual({ urls: ['https://generativelanguage.googleapis.com/v1beta/models'], listKey: 'models' })
  })
})
