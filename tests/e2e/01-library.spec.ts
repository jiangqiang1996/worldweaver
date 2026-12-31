import { test, expect } from '@playwright/test'
import {
  closeElectronSession,
  getIpcChannels,
  launchElectronSession,
  navigateTo,
  type ElectronSession
} from './helpers/electron-session'
import { IPC } from '../../src/shared/ipc-channels'

let session: ElectronSession | undefined

test.beforeEach(async () => {
  session = await launchElectronSession('library')
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('首启世界库展示空态、工作空间隔离与完整 IPC 白名单', async () => {
  const { page, app, workspaceRoot } = session!
  await expect(page.locator('.world-empty')).toBeVisible()
  await expect(page.locator('.world-empty')).toContainText('尚无世界')
  await expect(page.locator('.wb-topbar')).toContainText('WorldWeaver')
  await expect(page.locator('.wb-topbar')).toContainText(workspaceRoot)

  const channels = await getIpcChannels(app)
  // PUSH 为主进程单向推送频道，不注册 invoke handler
  const invokeChannels = Object.values(IPC).filter((c) => c !== IPC.PUSH)
  expect(channels).toEqual(expect.arrayContaining(invokeChannels))
  expect(channels).toHaveLength(invokeChannels.length)
})

test('明暗主题切换持久化，设置页与创建向导可正常路由', async () => {
  const { page } = session!
  const themeButton = page.getByRole('button', { name: '深色' })
  await themeButton.click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  expect(await page.evaluate(() => localStorage.getItem('ww-theme'))).toBe('dark')

  await page.getByRole('button', { name: '浅色' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)

  await navigateTo(page, '/settings')
  await expect(page.getByTestId('settings-nav-providers')).toBeVisible()
  await expect(page.getByRole('heading', { name: '供应商与模型' })).toBeVisible()
  await page.getByTestId('settings-nav-mcp').click()
  await expect(page.getByRole('heading', { name: '开放 HTTP MCP 服务' })).toBeVisible()
  await page.getByTestId('settings-nav-workspace').click()
  await expect(page.getByRole('heading', { name: '本地工作空间' })).toBeVisible()

  await navigateTo(page, '/create')
  await expect(page.getByText('创建世界')).toBeVisible()
  await expect(page.getByTestId('natural-world-input')).toBeVisible()
  await page.getByText('分步向导', { exact: true }).click()
  await expect(page.locator('.n-card-header__main', { hasText: '基本信息' })).toBeVisible()
})
