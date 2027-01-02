import { describe, it, expect } from 'vitest'
import {
  PROVIDER_CATALOG, PROVIDER_APIS, ProviderInputSchema, chatCompletionsUrl,
  isLoopbackEndpoint, modelListEndpointPlan, modelRef, normalizeBaseUrl,
  parseModelRef
} from '../../src/shared/provider'
import { parseDiscoveredModels } from '../../src/shared/model-discovery'

describe('多供应商共享契约：目录、端点归一与模型发现', () => {
  it('官方目录包含主流商业与本机供应商且端点合法', () => {
    expect(PROVIDER_CATALOG.length).toBeGreaterThanOrEqual(12)
    expect(PROVIDER_APIS).toContain('anthropic-messages')
    for (const entry of PROVIDER_CATALOG) {
      expect(new URL(entry.baseURL).protocol).toMatch(/^https?:$/)
      expect(entry.models.length).toBeGreaterThan(0)
    }
    expect(PROVIDER_CATALOG.find(p => p.id === 'ollama')?.keyOptional).toBe(true)
    expect(PROVIDER_CATALOG.find(p => p.id === 'anthropic')?.api).toBe('anthropic-messages')
  })

  it('端点归一剥离误贴的 wire 后缀，对话与模型清单 URL 不双拼', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions/')).toBe('https://api.deepseek.com/v1')
    expect(normalizeBaseUrl('https://api.anthropic.com/v1/messages', 'anthropic-messages')).toBe('https://api.anthropic.com/v1')
    expect(chatCompletionsUrl('https://api.deepseek.com/v1', 'openai-completions'))
      .toBe('https://api.deepseek.com/v1/chat/completions')
    expect(chatCompletionsUrl('https://api.deepseek.com/v1/chat/completions', 'openai-completions'))
      .toBe('https://api.deepseek.com/v1/chat/completions')
    expect(chatCompletionsUrl('https://api.anthropic.com/v1', 'anthropic-messages'))
      .toBe('https://api.anthropic.com/v1/messages')
    expect(chatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai', 'gemini-2.5-flash'))
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
    expect(modelListEndpointPlan('https://api.openai.com/v1/chat/completions', 'openai-completions').urls)
      .toEqual(['https://api.openai.com/v1/models'])
    expect(modelListEndpointPlan('https://api.anthropic.com/v1', 'anthropic-messages').urls)
      .toEqual(['https://api.anthropic.com/v1/models'])
    expect(modelListEndpointPlan('https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai'))
      .toEqual({ urls: ['https://generativelanguage.googleapis.com/v1beta/models'], listKey: 'models' })
  })

  it('模型发现归一兼容 OpenAI / Google / Ollama 形态并去重', () => {
    expect(parseDiscoveredModels({ data: [
      { id: 'm1', context_window: 128000, max_output_tokens: 4096 },
      { id: 'm1' },
      null
    ] })).toEqual([{ id: 'm1', name: 'm1', contextWindow: 128000, maxTokens: 4096 }])
    expect(parseDiscoveredModels({ models: [
      { name: 'models/gemini-2.5-flash', displayName: 'Gemini Flash', inputTokenLimit: 1_000_000 }
    ] }, 'models')).toEqual([{ id: 'gemini-2.5-flash', name: 'Gemini Flash', contextWindow: 1_000_000 }])
    expect(parseDiscoveredModels({ models: [{ name: 'qwen3:8b', size: 1 }] })).toEqual([{ id: 'qwen3:8b', name: 'qwen3:8b' }])
  })

  it('模型引用与表单校验边界清晰', () => {
    expect(parseModelRef('deepseek:deepseek-chat')).toEqual({ providerId: 'deepseek', modelId: 'deepseek-chat' })
    expect(parseModelRef('openrouter:openai/gpt-4o')).toEqual({ providerId: 'openrouter', modelId: 'openai/gpt-4o' })
    expect(parseModelRef('invalid')).toBeNull()
    expect(modelRef('p', 'm')).toBe('p:m')
    expect(isLoopbackEndpoint('http://127.0.0.1:3425/v1')).toBe(true)
    expect(isLoopbackEndpoint('https://api.deepseek.com/v1')).toBe(false)
    expect(() => ProviderInputSchema.parse({ id: 'bad id!', name: 'X', baseURL: 'not-a-url', models: [] })).toThrow()
    expect(ProviderInputSchema.parse({ id: 'my_gw', name: 'My GW', baseURL: 'http://127.0.0.1:8000/v1', models: [] }).api)
      .toBe('openai-completions')
  })
})
