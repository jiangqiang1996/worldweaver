import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, type ElectronSession } from './helpers/electron-session'
import { createWorldViaApi, openWorld, waitForFrontier } from './helpers/workspace'

let session: ElectronSession | undefined
let worldId: string

test.beforeEach(async () => {
  session = await launchElectronSession('workbench')
  worldId = await createWorldViaApi(session.page, { name: '工作台 E2E 世界' })
  await openWorld(session.page, worldId)
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('单步与快进推演、故事流筛选、编年索引与检查器联动', async () => {
  const { page } = session!
  await expect(page.locator('.wb-year')).toContainText('第 99 年')
  await page.getByRole('button', { name: '单步 +1 年' }).click()
  await waitForFrontier(page, 100)
  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 105)

  await page.locator('.nav-item', { hasText: '编年故事' }).click()
  await expect(page.locator('.story-card').first()).toBeVisible()
  await page.locator('.story-card').first().click()
  await expect(page.locator('.inspector-title')).toBeVisible()
  await expect(page.locator('.inspector-label', { hasText: '状态变更' })).toBeVisible()

  await page.getByPlaceholder('检索标题或正文').fill('不存在的关键词xyz')
  await expect(page.getByText('当前筛选下尚无记事')).toBeVisible()
  await page.getByPlaceholder('检索标题或正文').fill('')

  await page.getByRole('button', { name: '编年索引' }).click()
  await expect(page.locator('.chronicle-table tbody tr').first()).toBeVisible()
  await page.getByRole('button', { name: '世界变迁' }).click()
  await expect(page.getByText('格局变迁')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(page.getByText('点击记事或档案条目')).toBeVisible()
})

test('时间轴只能回退不能向前拖、历史回看与危险回退二次确认', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 104)
  const target = page.getByLabel('回退目标年份')

  await target.fill('999999')
  await expect(page.getByRole('button', { name: '快进至该年' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '回退至该年' })).toBeDisabled()
  await expect(page.locator('.wb-year')).toContainText('第 104 年')
  await expect(page.locator('.timeline-frontier')).toHaveAttribute('title', /不可向前拖动/)
  // 点击时间轴最右端仅回看前沿，不会推进世界
  const axis = page.locator('.timeline-axis')
  const box = await axis.boundingBox()
  if (box) await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2)
  await expect(page.locator('.wb-year')).toContainText('第 104 年')

  await page.getByRole('button', { name: '回看起点' }).click()
  await expect(page.getByText('回看第 100 年（只读）')).toBeVisible()
  await page.locator('.nav-item', { hasText: '编年故事' }).click()
  await expect(page.locator('.lookback-bar')).toContainText('第 100 年末的只读快照')
  await page.locator('.lookback-bar').getByRole('button', { name: '回到前沿' }).click()
  await expect(page.locator('.lookback-bar')).toHaveCount(0)

  await target.fill('100')
  await page.getByRole('button', { name: '回退至该年' }).click()
  await expect(page.getByText('确认回退时间轴')).toBeVisible()
  await page.getByRole('button', { name: '取消' }).click()
  await expect(page.locator('.wb-year')).toContainText('第 104 年')

  await page.getByRole('button', { name: '回退至该年' }).click()
  await page.getByRole('button', { name: '确认回退' }).click()
  await waitForFrontier(page, 100)
  await expect(page.getByText('已回退至第 100 年并重新采样')).toBeVisible()
})

test('神谕 Ctrl+Enter 生效与记录、编年史/章节弹窗及档案检查器', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 104)

  const divine = page.locator('.divine-input')
  await divine.fill('从此此界禁止斗法')
  await divine.press('Control+Enter')
  await expect(divine).toHaveValue('')
  await page.locator('.nav-item', { hasText: '神谕' }).click()
  await expect(page.getByText('从此此界禁止斗法').last()).toBeVisible()
  await expect(page.getByText('已生效', { exact: true })).toBeVisible()

  await page.locator('.nav-item', { hasText: '角色' }).click()
  await expect(page.locator('.archive-row').first()).toBeVisible()
  await page.locator('.archive-row').first().click()
  await expect(page.locator('.inspector-title')).toHaveText('张三')

  await page.locator('.nav-item', { hasText: '导出编年史' }).click()
  await expect(page.getByText('编年史导出（Markdown）')).toBeVisible()
  await expect(page.locator('.cm-content')).toContainText('编年史')
  await page.keyboard.press('Escape')
  await expect(page.getByText('编年史导出（Markdown）')).toHaveCount(0)

  await page.locator('.nav-item', { hasText: '生成章节初稿' }).click()
  await expect(page.getByText('章节初稿（只读生成，不改变模拟状态）')).toBeVisible()
  await page.getByRole('button', { name: '下载 .md' }).click()
})
