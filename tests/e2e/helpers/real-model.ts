/**
 * 真实模型 E2E 验收接缝：
 * - 凭据由 scripts/test/real-model-e2e-lane.mjs 从 tests/real-model.env 注入环境变量；
 * - Electron 主进程 model-gateway 通过 WORLDWEAVER_TEST_LLM_* 覆盖网关（不写回磁盘设置）；
 * - 同时提供 MCP HTTP 调用与端口工具，验证「渲染层 ↔ IPC ↔ 编排器 ↔ 真实模型 ↔ 磁盘 ↔ MCP」闭环。
 */
import { expect, type Page } from '@playwright/test'
import { createServer } from 'node:net'
import { unwrapIpc } from './workspace'

export const REAL_MODEL_BASE_URL = 'http://127.0.0.1:3425/v1'
export const REAL_MODEL_ID = 'commandcode/stealth/crux-alpha:free'
export const MCP_PROTOCOL_VERSION = '2026-07-28'

export interface RealModelEnv {
  baseUrl: string
  modelId: string
  apiKey: string
  extraEnv: Record<string, string>
}

/** 读取车道注入的真实模型环境；缺项直接失败，杜绝静默回退成规则引擎。 */
export function readRealModelEnv(): RealModelEnv {
  const baseUrl = (process.env.WORLDWEAVER_TEST_LLM_BASE_URL ?? '').trim()
  const modelId = (process.env.WORLDWEAVER_TEST_LLM_MODEL_ID ?? '').trim()
  const apiKey = (process.env.WORLDWEAVER_TEST_LLM_API_KEY ?? '').trim()
  if (baseUrl !== REAL_MODEL_BASE_URL || modelId !== REAL_MODEL_ID) {
    throw new Error(`真实模型 E2E 需经车道注入 ${REAL_MODEL_BASE_URL} / ${REAL_MODEL_ID}，当前：${baseUrl} / ${modelId}`)
  }
  const extraEnv: Record<string, string> = {
    WORLDWEAVER_TEST_LLM_BASE_URL: baseUrl,
    WORLDWEAVER_TEST_LLM_MODEL_ID: modelId
  }
  if (apiKey) extraEnv.WORLDWEAVER_TEST_LLM_API_KEY = apiKey
  return { baseUrl, modelId, apiKey, extraEnv }
}

/** 启动前最小对话面探测，网关不可用时快速失败。 */
export async function probeRealModelHttp(env: RealModelEnv): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (env.apiKey) headers.authorization = `Bearer ${env.apiKey}`
  const res = await fetch(`${env.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: env.modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 }),
    signal: AbortSignal.timeout(60_000)
  })
  if (!res.ok) throw new Error(`真实模型冒烟失败：HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
  await res.body?.cancel().catch(() => undefined)
}

/** 通过 preload 白名单读取当前世界包（含统计账本、事件、神谕与快照年份）。 */
export async function getWorldBundle(page: Page, worldId: string): Promise<any> {
  const res = await page.evaluate(async (id) => await window.worldweaver.worlds.get({ worldId: id }), worldId)
  return unwrapIpc(res)
}

/** 轮询统计账本，确认真实模型调用确实发生并落盘。 */
export async function waitForModelStats(page: Page, worldId: string, minTokens = 1, minCalls = 1): Promise<any> {
  let bundle: any
  await expect.poll(async () => {
    bundle = await getWorldBundle(page, worldId)
    return bundle.project.stats.totalTokens
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBeGreaterThanOrEqual(minTokens)
  expect(bundle.project.stats.totalCalls).toBeGreaterThanOrEqual(minCalls)
  return bundle
}

export async function getPublicSettings(page: Page): Promise<any> {
  return unwrapIpc(await page.evaluate(async () => await window.worldweaver.settings.get()))
}

/** 读取实时模拟当前帧；未开启实时模拟时 fail-fast。 */
export async function getLiveView(page: Page, worldId: string): Promise<any> {
  const data = unwrapIpc(await page.evaluate(async (id) => await window.worldweaver.live.view({ worldId: id }), worldId))
  if (!data) throw new Error('实时模拟帧为空（实时模拟尚未启动或已结束）')
  return data
}

export async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

/** 在设置页开启 MCP HTTP 服务，返回端点与 Bearer 令牌。 */
export async function startMcpInSettings(page: Page, port: number): Promise<{ endpoint: string; token: string }> {
  await page.evaluate(() => { window.location.hash = '#/settings' })
  await page.getByTestId('settings-nav-mcp').click()
  const mcpSection = page.locator('.wizard-section')
  await expect(mcpSection.getByText('已停止')).toBeVisible()
  if (!(await mcpSection.locator('.n-switch').first().getAttribute('class'))?.includes('n-switch--active')) {
    await mcpSection.locator('.n-switch').first().click()
  }
  const portInput = mcpSection.locator('.n-input-number input')
  await portInput.fill(String(port))
  await portInput.press('Tab')
  await mcpSection.getByRole('button', { name: '保存并应用' }).click()
  await expect(mcpSection.getByText('运行中')).toBeVisible()
  const endpoint = `http://127.0.0.1:${port}/mcp`
  await expect(mcpSection.getByText(endpoint, { exact: true })).toBeVisible()
  const token = await mcpSection.locator('input[readonly]').inputValue()
  expect(token.length).toBeGreaterThan(16)
  return { endpoint, token }
}

export async function callMcpTool(
  endpoint: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  opts?: { tokenOverride?: string; id?: number }
): Promise<{ status: number; body: any }> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      authorization: `Bearer ${opts?.tokenOverride ?? token}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: opts?.id ?? 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(600_000)
  })
  const text = await res.text()
  let body: any = null
  try { body = JSON.parse(text) } catch { /* 空响应 */ }
  return { status: res.status, body }
}

export function mcpToolResult(response: any): string {
  const result = response && typeof response === 'object' && 'body' in response ? response.body : response
  if (response && typeof response.status === 'number' && response.status !== 200) {
    throw new Error(`MCP HTTP ${response.status}：${JSON.stringify(result)}`)
  }
  if (result?.error) throw new Error(`MCP RPC 错误：${JSON.stringify(result.error)}`)
  if (result?.result?.isError) throw new Error(`MCP 工具执行失败：${String(result.result.content?.[0]?.text ?? '')}`)
  const content = result?.result?.content
  if (!Array.isArray(content) || !content[0]?.text) throw new Error(`MCP 工具返回异常：${JSON.stringify(result)}`)
  return String(content[0].text)
}
