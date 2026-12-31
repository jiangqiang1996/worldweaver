import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { closeElectronSession, launchElectronSession, navigateTo, type ElectronSession } from './helpers/electron-session'
import { unwrapIpc } from './helpers/workspace'

let session: ElectronSession | undefined

test.beforeEach(async () => {
  session = await launchElectronSession('settings')
  await navigateTo(session.page, '/settings')
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('侧栏导航过滤、多供应商与自定义模型管理、密钥加密及默认模型切换', async () => {
  const { page, userDataDir } = session!
  const field = (id: string) => page.getByTestId(id).locator('input')
  await expect(page.getByTestId('settings-nav')).toBeVisible()
  await expect(page.getByRole('heading', { name: '供应商与模型' })).toBeVisible()

  // 侧栏过滤
  await page.getByPlaceholder('检索设置项').fill('MCP')
  await expect(page.getByTestId('settings-nav-mcp')).toBeVisible()
  await expect(page.getByTestId('settings-nav-providers')).toHaveCount(0)
  await page.getByPlaceholder('检索设置项').fill('')

  // 自定义供应商 + 自定义模型 + 加密密钥
  await page.getByTestId('provider-add').click()
  await page.getByText('自定义供应商', { exact: true }).click()
  await field('provider-form-id').fill('e2e-vendor')
  await field('provider-form-name').fill('E2E Vendor')
  await field('provider-form-baseURL').fill('http://127.0.0.1:1/v1')
  await field('provider-form-apiKey').fill('sk-e2e-secret')
  await field('provider-form-model-id').fill('e2e-model')
  await page.getByTestId('provider-form-save').click()
  const card = page.getByTestId('provider-card-e2e-vendor')
  await expect(card).toBeVisible()
  await expect(card.getByText('密钥已加密')).toBeVisible()
  await expect(card.getByText('e2e-model')).toBeVisible()

  await card.getByRole('button', { name: '设为默认' }).click()
  await expect(card.getByText('默认', { exact: true })).toBeVisible()
  const pub = unwrapIpc(await page.evaluate(async () => await window.worldweaver.settings.get()))
  expect(pub.provider).toBe('e2e-vendor')
  expect(pub.model).toBe('e2e-model')
  expect(pub.baseURL).toBe('http://127.0.0.1:1/v1')
  expect(pub.hasApiKey).toBe(true)
  expect('apiKey' in pub).toBe(false)

  const raw = await readFile(join(userDataDir, 'model-settings.json'), 'utf-8')
  expect(raw).not.toContain('sk-e2e-secret')
  expect(raw).toContain('apiKeyCipher')
  expect(JSON.parse(raw).providers).toHaveLength(2)

  // 连接失败反馈（本卡片不是默认生效供应商时，走指定供应商探测）
  await card.getByRole('button', { name: '测试连接' }).click()
  await expect(card.locator('.provider-inline-note')).toContainText('模型连接失败', { timeout: 30_000 })

  // 目录预设添加第二个供应商
  await page.getByTestId('provider-add').click()
  await page.getByText('官方目录预设', { exact: true }).click()
  await page.getByRole('button', { name: /硅基流动 SiliconFlow/ }).click()
  await page.getByTestId('provider-form-save').click()
  await expect(page.getByTestId('provider-card-siliconflow')).toBeVisible()

  // 默认模型页可切换默认模型
  await page.getByTestId('settings-nav-binding').click()
  await expect(page.getByRole('heading', { name: '默认模型' })).toBeVisible()
  const state = unwrapIpc(await page.evaluate(async () => await window.worldweaver.providers.get()))
  expect(state.providers).toHaveLength(3)
  expect(state.defaultModelId).toBe('e2e-vendor:e2e-model')
})

test('从远端 /models 自动发现模型并批量加入供应商', async () => {
  const { page } = session!
  const field = (id: string) => page.getByTestId(id).locator('input')
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url?.endsWith('/models')) {
      res.end(JSON.stringify({ data: [
        { id: 'found-alpha', context_window: 32000 },
        { id: 'found-beta' }
      ] }))
    } else {
      res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  try {
    await page.getByTestId('provider-add').click()
    await page.getByText('自定义供应商', { exact: true }).click()
    await field('provider-form-id').fill('discover-gw')
    await field('provider-form-name').fill('Discover GW')
    await field('provider-form-baseURL').fill(`http://127.0.0.1:${port}/v1`)
    await page.getByTestId('provider-form-save').click()
    const card = page.getByTestId('provider-card-discover-gw')
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: '获取模型' }).click()
    await expect(card.getByText('发现 2 个模型')).toBeVisible()
    // 发现结果默认全选：取消 found-alpha，仅保留 found-beta
    await card.getByRole('checkbox', { name: 'found-alpha' }).click()
    await expect(card.getByRole('button', { name: '添加所选（1）' })).toBeVisible()
    await card.getByRole('button', { name: '添加所选（1）' }).click()
    await expect(card.locator('.provider-model-id', { hasText: 'found-beta' })).toBeVisible()
    await expect(card.locator('.provider-model-id', { hasText: 'found-alpha' })).toHaveCount(0)
    await expect.poll(async () => {
      const state = unwrapIpc(await page.evaluate(async () => await window.worldweaver.providers.get()))
      return state.providers.find((p: any) => p.id === 'discover-gw')?.models ?? []
    }).toEqual([expect.objectContaining({ id: 'found-beta' })])
    await card.getByRole('button', { name: '测试连接' }).click()
    await expect(card.locator('.provider-inline-note')).toContainText('连接成功', { timeout: 30_000 })
  } finally {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('MCP HTTP 服务启停、令牌重新生成与客户端配置示例', async () => {
  const { page } = session!
  await page.getByTestId('settings-nav-mcp').click()
  const mcpSection = page.locator('.wizard-section')
  await expect(mcpSection.getByText('已停止')).toBeVisible()
  await expect(mcpSection.getByText('2026-07-28 无状态 Streamable HTTP')).toBeVisible()

  await mcpSection.locator('.n-switch').first().click()
  const port = mcpSection.locator('.n-input-number input')
  await port.fill('3941')
  await port.press('Tab')
  await mcpSection.getByRole('button', { name: '保存并应用' }).click()
  await expect(mcpSection.getByText('运行中')).toBeVisible()
  await expect(mcpSection.getByText('http://127.0.0.1:3941/mcp', { exact: true })).toBeVisible()

  const tokenInput = mcpSection.locator('input[readonly]')
  const firstToken = await tokenInput.inputValue()
  expect(firstToken.length).toBeGreaterThan(16)
  await expect(mcpSection.getByText('Authorization')).toBeVisible()

  await mcpSection.getByRole('button', { name: '重新生成' }).click()
  await expect.poll(async () => tokenInput.inputValue()).not.toBe(firstToken)

  await mcpSection.locator('.n-switch').first().click()
  await mcpSection.getByRole('button', { name: '保存并应用' }).click()
  await expect(mcpSection.getByText('已停止')).toBeVisible()
  await expect(mcpSection.getByText('http://127.0.0.1:3941/mcp', { exact: true })).toHaveCount(0)
})

test('工作空间目录展示、主题切换与关于作者面板', async () => {
  const { page, workspaceRoot } = session!
  await page.getByTestId('settings-nav-workspace').click()
  await expect(page.getByText(workspaceRoot)).toBeVisible()
  await page.getByRole('button', { name: '切换深色主题' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByRole('button', { name: '切换浅色主题' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)

  await page.getByTestId('settings-nav-appearance').click()
  const about = page.getByTestId('about-panel')
  await expect(about).toBeVisible()
  await expect(about.getByTestId('about-author-name')).toHaveText('随心')
  await expect(about.getByText('Electron + Vue 3 + Naive UI')).toBeVisible()
  await expect(about.locator('a[href="https://github.com/jiangqiang1996/worldweaver"]')).toBeVisible()
  await expect(about.locator('a[href="https://gitee.com/jiangqiang1996/worldweaver"]')).toBeVisible()
  await expect(about.locator('img')).toHaveCount(4)
})
