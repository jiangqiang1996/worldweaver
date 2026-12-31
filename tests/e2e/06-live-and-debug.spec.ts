import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, type ElectronSession } from './helpers/electron-session'
import { createWorldViaApi, openWorld, waitForFrontier } from './helpers/workspace'

let session: ElectronSession | undefined
let worldId: string

test.beforeEach(async () => {
  session = await launchElectronSession('live-debug')
  worldId = await createWorldViaApi(session.page, { name: '实时与调试 E2E 世界' })
  await openWorld(session.page, worldId)
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('上帝视角实时演化、倍速切换、角色选中与暂停', async () => {
  const { page } = session!
  const clock = page.locator('.live-clock')
  await expect(clock).toHaveText('尚未开始')
  await page.locator('.live-toolbar').getByRole('button', { name: '开始演化' }).click()
  await expect(page.locator('.live-toolbar').getByRole('button', { name: '暂停时间' })).toBeVisible()
  await expect.poll(async () => clock.textContent()).not.toBe('尚未开始')

  await page.locator('.live-toolbar').getByText('1 小时 / 秒', { exact: true }).click()
  await page.locator('.n-base-select-menu').getByText('1 天 / 秒', { exact: true }).click()
  await expect(page.locator('.live-toolbar')).toContainText('真实 1 秒 = 世界中 1 天 / 秒')

  await page.locator('.live-tab', { hasText: '角色行动' }).click()
  await expect(page.locator('.live-row').first()).toBeVisible()
  await page.locator('.live-row').first().click()
  await expect(page.locator('.live-selected')).toContainText('当前：')
  await expect(page.locator('.live-selected')).toContainText('所在：')

  await page.locator('.live-tab', { hasText: '行动日志' }).click()
  await expect.poll(async () => page.locator('.live-log-row').count()).toBeGreaterThan(0)

  await page.locator('.live-toolbar').getByRole('button', { name: '暂停时间' }).click()
  await expect(page.locator('.live-toolbar').getByRole('button', { name: '开始演化' })).toBeVisible()
})

test('重要度筛选、仅神谕筛选、档案检索、神谕留痕与调试页', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 104)

  await page.locator('.divine-input').fill('从此此界禁止斗法')
  await page.locator('.divine-input').press('Control+Enter')
  await expect(page.locator('.divine-input')).toHaveValue('')
  // 等待神谕权威落盘后再统计故事总数，避免与事件生成产生竞态
  await expect(page.locator('.ww-chat-action.divine_applied')).toBeVisible()

  await page.locator('.nav-item', { hasText: '编年故事' }).click()
  await expect(page.locator('.story-card').first()).toBeVisible()
  const total = await page.locator('.story-card').count()

  await page.getByLabel('重要度筛选').selectOption('5')
  await expect.poll(async () => page.locator('.story-card').count()).toBeGreaterThan(0)
  await expect(page.locator('.story-card:has(.ww-seal)')).toHaveCount(1)
  await expect(page.locator('.story-card .ww-seal')).toHaveText('谕')
  await page.getByPlaceholder('检索标题或正文').fill('不存在的关键词xyz')
  await expect(page.getByText('当前筛选下尚无记事')).toBeVisible()
  await page.getByPlaceholder('检索标题或正文').fill('')
  await page.getByLabel('重要度筛选').selectOption('1')
  await expect(page.locator('.story-card')).toHaveCount(total)

  await page.getByLabel('仅神谕').check()
  await expect(page.locator('.story-card')).toHaveCount(1)
  await page.getByLabel('仅神谕').uncheck()

  await page.locator('.nav-item', { hasText: '神谕' }).click()
  await expect(page.locator('.archive-row')).toHaveCount(1)
  await expect(page.locator('.archive-row').first()).toContainText('从此此界禁止斗法')
  await expect(page.locator('.archive-row').first()).toContainText('已生效')

  await page.locator('.nav-item', { hasText: '角色' }).click()
  await expect(page.locator('.archive-row')).toHaveCount(3)
  await page.locator('.archive-row').first().click()
  await expect(page.locator('.inspector-title')).toHaveText('张三')
  await page.getByRole('button', { name: '清除' }).click()
  await expect(page.getByText('点击记事或档案条目')).toBeVisible()

  await page.locator('.nav-item', { hasText: '调试' }).click()
  await expect(page.getByText('前沿年份：104 / 起始 100')).toBeVisible()
  await expect(page.getByText('主种子：e2e-seed')).toBeVisible()
  await expect(page.getByText('最近推送')).toBeVisible()
})
