import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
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

test('模型设置保存、密钥加密落盘与连接测试反馈', async () => {
  const { page, userDataDir } = session!
  const modelInput = page.getByPlaceholder('deepseek-chat')
  await modelInput.fill('')
  await page.getByRole('button', { name: '测试连接' }).click()
  await expect(page.getByText('尚未配置模型名称')).toBeVisible()

  await page.getByPlaceholder('deepseek', { exact: true }).fill('e2e-vendor')
  await modelInput.fill('e2e-model')
  await page.getByPlaceholder('https://api.deepseek.com').fill('http://127.0.0.1:1/v1')
  await page.getByPlaceholder('sk-... 或留空').fill('sk-e2e-secret')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByText('设置已保存').first()).toBeVisible()
  await expect(page.getByText('API Key（已安全保存，留空表示保持不变）')).toBeVisible()

  const pub = unwrapIpc(await page.evaluate(async () => await window.worldweaver.settings.get()))
  expect(pub.provider).toBe('e2e-vendor')
  expect(pub.model).toBe('e2e-model')
  expect(pub.baseURL).toBe('http://127.0.0.1:1/v1')
  expect(pub.hasApiKey).toBe(true)
  expect('apiKey' in pub).toBe(false)

  const raw = await readFile(join(userDataDir, 'model-settings.json'), 'utf-8')
  expect(raw).not.toContain('sk-e2e-secret')
  expect(raw).toContain('apiKeyCipher')
})

test('MCP HTTP 服务启停、令牌重新生成与客户端配置示例', async () => {
  const { page } = session!
  const mcpSection = page.locator('.wizard-section').filter({ hasText: '开放 HTTP MCP 服务' })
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
  await expect(page.getByText(workspaceRoot)).toBeVisible()
  await page.getByRole('button', { name: '切换深色主题' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByRole('button', { name: '切换浅色主题' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)

  const about = page.getByTestId('about-panel')
  await expect(about).toBeVisible()
  await expect(about.getByTestId('about-author-name')).toHaveText('随心')
  await expect(about.getByText('Electron + Vue 3 + Naive UI')).toBeVisible()
  await expect(about.locator('a[href="https://github.com/jiangqiang1996/worldweaver"]')).toBeVisible()
  await expect(about.locator('a[href="https://gitee.com/jiangqiang1996/worldweaver"]')).toBeVisible()
  await expect(about.locator('img')).toHaveCount(4)
})
