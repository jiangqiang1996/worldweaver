import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const electronState = vi.hoisted(() => ({
  root: '',
  encryptionAvailable: true
}))
vi.mock('electron', () => ({
  app: { getPath: () => electronState.root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => electronState.encryptionAvailable,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => {
      const text = b.toString('utf8')
      if (!text.startsWith('cipher:')) throw new Error('bad cipher')
      return text.replace(/^cipher:/, '')
    }
  }
}))

const {
  loadMcpSettings, saveMcpSettings, toMcpUiSettings, safeEqualToken,
  isLoopbackHost, isAllowedBindHost, DEFAULT_MCP_PORT
} = await import('../../src/main/mcp/settings')
const {
  getModelSettings, getPublicModelSettings, refreshGateway
} = await import('../../src/main/agent/model-gateway')
const {
  normalizeStoredSettings, applyProviderUpsert, applyGenerationDefaults,
  writeStoredSettings, readStoredSettings, toPublicProvider, toProviderState
} = await import('../../src/main/agent/provider-store')

const ENV_KEYS = [
  'WORLDWEAVER_TEST_LLM_BASE_URL', 'WORLDWEAVER_TEST_LLM_MODEL_ID', 'WORLDWEAVER_TEST_LLM_API_KEY'
] as const

let root: string
let mcpFile: string
let savedEnv: Record<string, string | undefined> = {}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-settings-'))
  electronState.root = root
  electronState.encryptionAvailable = true
  mcpFile = join(root, 'mcp-settings.json')
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  await rm(root, { recursive: true, force: true })
})

describe('MCP 设置项交叉约束：host × requireAuth × token × port', () => {
  it('非回环监听与关闭鉴权互斥，且被拒绝时磁盘与现有令牌完全不变', async () => {
    const first = await saveMcpSettings({
      enabled: true, host: '127.0.0.1', port: 4001, requireAuth: false
    }, mcpFile)
    expect(first.token).toBe('')
    expect(JSON.parse(await readFile(mcpFile, 'utf8')).tokenCipher).toBeUndefined()

    // 先设局域网地址但沿用 requireAuth=false：必须整单拒绝，不能先写 host 再报错
    await expect(saveMcpSettings({ host: '0.0.0.0' }, mcpFile))
      .rejects.toThrow('允许局域网访问时必须启用 Bearer 令牌鉴权')
    expect((await loadMcpSettings(mcpFile)).settings).toEqual(first)

    await expect(saveMcpSettings({ host: '0.0.0.0', requireAuth: false }, mcpFile))
      .rejects.toThrow('允许局域网访问时必须启用 Bearer 令牌鉴权')
    expect((await loadMcpSettings(mcpFile)).settings).toEqual(first)

    // 同一事务内同时切换 host 与 requireAuth：自动生成加密令牌并保留其它字段
    const second = await saveMcpSettings({ host: '0.0.0.0', requireAuth: true }, mcpFile)
    expect(second.enabled).toBe(true)
    expect(second.port).toBe(4001)
    expect(second.token.length).toBeGreaterThan(16)
    const raw = await readFile(mcpFile, 'utf8')
    expect(raw).not.toContain(second.token)
    expect(Buffer.from(JSON.parse(raw).tokenCipher, 'base64').toString('utf8')).toBe(`cipher:${second.token}`)
    expect((await loadMcpSettings(mcpFile)).settings).toEqual(second)
  })

  it('令牌重签与自定义令牌、关闭鉴权后重新开启的令牌延续关系', async () => {
    const a = await saveMcpSettings({ requireAuth: true }, mcpFile)
    expect(a.token).toBeTruthy()
    const b = await saveMcpSettings({ token: '  custom-token-123  ' }, mcpFile)
    expect(b.token).toBe('custom-token-123')
    expect((await loadMcpSettings(mcpFile)).settings.token).toBe('custom-token-123')

    // regenerateToken 优先于显式 token（避免界面旧值覆盖新签令牌）
    const c = await saveMcpSettings({ token: 'stale', regenerateToken: true }, mcpFile)
    expect(c.token).not.toBe('stale')
    expect(c.token).not.toBe(a.token)

    // 关闭鉴权后令牌仍加密保留，重新打开鉴权时沿用原令牌而非静默更换
    const d = await saveMcpSettings({ requireAuth: false }, mcpFile)
    expect(d.token).toBe(c.token)
    expect((await loadMcpSettings(mcpFile)).settings.token).toBe(c.token)
    const e = await saveMcpSettings({ requireAuth: true }, mcpFile)
    expect(e.token).toBe(c.token)
  })

  it('非法端口与非法监听地址在写入前拦截，磁盘损坏字段回退到安全默认值', async () => {
    await saveMcpSettings({ enabled: true, host: 'localhost', port: 4321, requireAuth: true }, mcpFile)
    for (const bad of [{ port: 0 }, { port: 65536 }, { port: 3939.5 }, { host: '192.168.1.5' }]) {
      await expect(saveMcpSettings(bad, mcpFile)).rejects.toThrow()
    }
    expect((await loadMcpSettings(mcpFile)).settings.port).toBe(4321)

    await writeFile(mcpFile, JSON.stringify({
      enabled: true, host: '0.0.0.0', port: '3939', requireAuth: false, tokenCipher: 'sk-plaintext'
    }), 'utf8')
    const loaded = await loadMcpSettings(mcpFile)
    expect(loaded.warning).toContain('MCP 令牌读取失败')
    expect(loaded.settings).toEqual({
      enabled: true, host: '0.0.0.0', port: DEFAULT_MCP_PORT, requireAuth: false, token: ''
    })
  })

  it('safeStorage 不可用时 fail-closed 拒绝保存令牌', async () => {
    electronState.encryptionAvailable = false
    await expect(saveMcpSettings({ requireAuth: true }, mcpFile))
      .rejects.toThrow('系统加密存储不可用')
    expect(await loadMcpSettings(mcpFile)).toEqual({ settings: expect.objectContaining({ enabled: false, token: '' }) })
  })

  it('UI 状态将监听地址归一化并只在显式返回时携带令牌，推送 DTO 不含令牌', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('0.0.0.0')).toBe(false)
    expect(isAllowedBindHost('::')).toBe(true)
    expect(isAllowedBindHost('example.com')).toBe(false)

    const base = { enabled: true, port: 3939, requireAuth: true, token: 'secret-token' }
    expect(toMcpUiSettings({ ...base, host: 'localhost' }, { running: true, port: 4123 }).endpoint)
      .toBe('http://127.0.0.1:4123/mcp')
    expect(toMcpUiSettings({ ...base, host: '0.0.0.0' }, { running: false }).endpoint)
      .toBe('http://127.0.0.1:3939/mcp')
    expect(toMcpUiSettings({ ...base, host: '::' }, { running: true }).endpoint)
      .toBe('http://[::1]:3939/mcp')
    expect(toMcpUiSettings({ ...base, host: '::1' }, { running: true }).endpoint)
      .toBe('http://[::1]:3939/mcp')
    const ui = toMcpUiSettings({ ...base, host: '0.0.0.0' }, { running: true, error: 'EADDRINUSE' })
    expect(ui.remoteAccess).toBe(true)
    expect(ui.error).toBe('EADDRINUSE')
    expect(ui.token).toBe('secret-token')
    const { token: _t, ...push } = ui
    expect('token' in push).toBe(false)

    expect(safeEqualToken('abc', 'abc')).toBe(true)
    expect(safeEqualToken('abc', 'abcd')).toBe(false)
    expect(safeEqualToken('', '')).toBe(false)
    expect(safeEqualToken('令牌', '令牌')).toBe(true)
  })
})

describe('多供应商设置数据流：加密保存、空值语义、环境变量覆盖与零兼容', () => {
  const providerInput = (apiKey?: string) => ({
    id: 'deepseek', name: 'DeepSeek', api: 'openai-completions' as const,
    baseURL: 'https://api.deepseek.com/v1', enabled: true,
    models: [{ id: 'deepseek-chat' }], ...(apiKey !== undefined ? { apiKey } : {})
  })

  it('apiKey 的 undefined 保留、空串清除、trim 与温度/最大 Token 联动', async () => {
    const first = await writeStoredSettings(applyGenerationDefaults(
      applyProviderUpsert(normalizeStoredSettings(undefined), providerInput('  sk-first  ')),
      { temperature: 0.2, maxTokens: 1200 }
    ))
    expect(toPublicProvider(first.providers[0]).hasApiKey).toBe(true)
    expect(first.temperature).toBe(0.2)
    expect(first.maxTokens).toBe(1200)
    const raw1 = await readFile(join(root, 'model-settings.json'), 'utf8')
    expect(raw1).not.toContain('sk-first')
    expect(Buffer.from(JSON.parse(raw1).providers[0].apiKeyCipher, 'base64').toString('utf8')).toBe('cipher:sk-first')

    // 不传 apiKey 时保留原密钥；生成参数独立更新
    const second = await writeStoredSettings(applyGenerationDefaults(
      applyProviderUpsert(first, providerInput()), { temperature: 0.6 }
    ))
    expect(toPublicProvider(second.providers[0]).hasApiKey).toBe(true)
    expect((await getModelSettings()).apiKey).toBe('sk-first')
    expect((await getPublicModelSettings()).temperature).toBe(0.6)
    expect((await getPublicModelSettings()).hasApiKey).toBe(true)

    const third = await writeStoredSettings(applyProviderUpsert(second, providerInput('')))
    expect(toPublicProvider(third.providers[0]).hasApiKey).toBe(false)
    const raw3 = JSON.parse(await readFile(join(root, 'model-settings.json'), 'utf8'))
    expect(raw3.providers[0].apiKeyCipher).toBeUndefined()
    expect((await getModelSettings()).apiKey).toBe('')
  })

  it('环境变量覆盖仅影响运行时网关，保存其它设置不应把测试覆盖值写回磁盘', async () => {
    await writeStoredSettings(applyProviderUpsert(normalizeStoredSettings(undefined), {
      id: 'custom', name: 'Custom', api: 'openai-completions',
      baseURL: 'https://user-real.example/v1', apiKey: 'sk-user-real',
      enabled: true, models: [{ id: 'user-real-model' }]
    }))
    process.env.WORLDWEAVER_TEST_LLM_BASE_URL = 'http://127.0.0.1:3425/v1'
    process.env.WORLDWEAVER_TEST_LLM_MODEL_ID = 'commandcode/stealth/crux-alpha:free'

    const effective = await getModelSettings()
    expect(effective.baseURL).toBe('http://127.0.0.1:3425/v1')
    expect(effective.model).toBe('commandcode/stealth/crux-alpha:free')
    expect(effective.apiKey).toBe('')
    expect(await refreshGateway()).toBeTruthy()

    // 仅调整温度，磁盘上的用户自定义端点/模型/密钥应保持不变
    await writeStoredSettings(applyGenerationDefaults(await readStoredSettings(), { temperature: 0.4 }))
    const stored = JSON.parse(await readFile(join(root, 'model-settings.json'), 'utf8'))
    expect(stored.providers.some((p: any) => p.baseURL === 'https://user-real.example/v1')).toBe(true)
    expect(stored.providers.some((p: any) => p.models.some((m: any) => m.id === 'user-real-model'))).toBe(true)
    expect(Buffer.from(stored.providers.find((p: any) => p.id === 'custom').apiKeyCipher, 'base64').toString('utf8'))
      .toBe('cipher:sk-user-real')
    expect((await getModelSettings()).temperature).toBe(0.4)
  })

  it('safeStorage 不可用时写入新密钥失败且不破坏原有设置文件', async () => {
    await writeStoredSettings(applyProviderUpsert(normalizeStoredSettings(undefined), providerInput('sk-keep')))
    electronState.encryptionAvailable = false
    await expect(writeStoredSettings(applyProviderUpsert(await readStoredSettings(), providerInput('sk-new'))))
      .rejects.toThrow('系统加密存储不可用')
    const stored = JSON.parse(await readFile(join(root, 'model-settings.json'), 'utf8'))
    expect(Buffer.from(stored.providers[0].apiKeyCipher, 'base64').toString('utf8')).toBe('cipher:sk-keep')
  })

  it('旧版单供应商配置拒绝解析并直接重建为当前默认格式，不迁移旧字段', async () => {
    const legacy = {
      provider: 'deepseek', baseURL: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat', apiKeyCipher: 'cipher:legacy'
    }
    expect(() => normalizeStoredSettings(legacy)).toThrow('零兼容策略，不迁移旧配置')
    await writeFile(join(root, 'model-settings.json'), JSON.stringify(legacy), 'utf8')

    const rebuilt = await readStoredSettings()
    expect(rebuilt.providers).toHaveLength(1)
    expect(rebuilt.providers[0].apiKeyCipher).toBeUndefined()
    expect(toProviderState(rebuilt).notice).toContain('已按当前格式重建')
    const raw = JSON.parse(await readFile(join(root, 'model-settings.json'), 'utf8'))
    expect(raw.providers).toHaveLength(1)
    expect(raw.provider).toBeUndefined()
    expect(raw.apiKeyCipher).toBeUndefined()
  })
})
