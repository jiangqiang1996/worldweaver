import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, navigateTo, type ElectronSession } from './helpers/electron-session'

let session: ElectronSession | undefined

test.beforeEach(async () => {
  session = await launchElectronSession('assistants')
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('自然语言创建世界观与角色：AI 解析为结构并应用于向导或直接创建', async () => {
  const { page } = session!
  await navigateTo(page, '/create')
  await expect(page.getByTestId('natural-world-input')).toBeVisible()
  await page.getByTestId('natural-world-input').fill([
    '《天剑纪》',
    '玄黄纪第120年开始，天剑宗与血刀门争夺灵脉，规则：境界不可越境。',
    '区域有天剑峰、后山禁地，宝物有青云印、血刀，修仙境界分为炼气、筑基、金丹。',
    '陆离，男，二十五岁，天剑宗弟子，性格沉稳，目标是问鼎剑道。'
  ].join('\n'))
  await page.getByTestId('natural-parse-btn').click()
  const preview = page.getByTestId('natural-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('天剑纪')
  await expect(preview).toContainText('角色 1')

  // 应用到分步向导后，结构化字段与角色卡片均已填入
  await page.getByRole('button', { name: /应用到分步向导/ }).click()
  await expect(page.getByPlaceholder('例如：玄黄纪·青云之劫')).toHaveValue('天剑纪')
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText('用一段话定义角色 Agent')).toBeVisible()
  await expect(page.getByRole('button', { name: '解析为角色档案' })).toBeVisible()
})

test('全局助手通过对话创建项目，输入区支持联网开关与斜杠命令', async () => {
  const { page } = session!
  await navigateTo(page, '/')
  await page.getByTestId('global-assistant-open').click()
  const drawer = page.getByTestId('global-assistant-drawer')
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: '联网搜索', exact: true })).toBeVisible()

  const input = drawer.locator('.ww-chat-input textarea')
  await input.fill('/')
  await expect(drawer.locator('#ww-slash-menu')).toBeVisible()
  await expect(drawer.locator('#ww-slash-menu')).toContainText('/search')
  await input.press('Escape')
  await expect(drawer.locator('#ww-slash-menu')).toHaveCount(0)

  await input.fill('直接创建一个仙侠世界《对话创建纪》，起始 110 年，陆离，男，二十五岁，天剑宗弟子')
  await input.press('Enter')
  // 创建成功后抽屉自动收起并进入工作台
  await expect(page.locator('.wb-title')).toContainText('对话创建纪', { timeout: 30_000 })
})

test('项目级助手即神谕：Ctrl+Enter 权威生效、Shift+Enter 换行与联网开关', async () => {
  const { page } = session!
  await navigateTo(page, '/create')
  await page.getByTestId('natural-world-input').fill('《神谕对话纪》，张三，男，三十岁，青云宗大弟子。')
  await page.getByTestId('natural-parse-btn').click()
  await expect(page.getByTestId('natural-preview')).toBeVisible()
  await page.getByTestId('natural-create-btn').click()
  await expect(page.locator('.wb-title')).toContainText('神谕对话纪')

  const input = page.locator('.divine-input')
  await expect(page.getByTestId('project-assistant').locator('button.ww-chat-tool')).toHaveText(/联网搜索/)
  await input.fill('第一行')
  await input.press('Shift+Enter')
  await input.type('第二行')
  await expect(input).toHaveValue('第一行\n第二行')

  await input.fill('从此此界禁止在青云山斗法')
  await input.press('Control+Enter')
  await expect(input).toHaveValue('')
  await expect(page.locator('.ww-chat-action.divine_applied')).toBeVisible({ timeout: 30_000 })
  await page.locator('.nav-item', { hasText: '神谕' }).click()
  await expect(page.getByText('从此此界禁止在青云山斗法').first()).toBeVisible()
})
