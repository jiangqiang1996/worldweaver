import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, navigateTo, type ElectronSession } from './helpers/electron-session'
import { listWorlds } from './helpers/workspace'
import { defaultSetting } from '../../src/shared/engine/defaults'

let session: ElectronSession | undefined

test.beforeEach(async () => {
  session = await launchElectronSession('wizard')
  await navigateTo(session.page, '/create')
  await expect(session.page.getByText('创建世界', { exact: true })).toBeVisible()
  await session.page.getByText('分步向导', { exact: true }).click()
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('基本信息校验、Ctrl+Enter 步进与设定卡片增删', async () => {
  const { page } = session!
  const nameInput = page.getByPlaceholder('例如：玄黄纪·青云之劫')
  await nameInput.fill('')
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText('请填写世界名称')).toBeVisible()

  await nameInput.fill('E2E 步进世界')
  await page.keyboard.press('Control+Enter')
  await expect(page.getByText('宏观世界设定')).toBeVisible()

  await expect(page.getByText('区域 (3)')).toBeVisible()
  await expect(page.getByText('势力 (2)')).toBeVisible()
  await page.getByRole('button', { name: '+ 添加区域' }).click()
  await expect(page.getByText('区域 (4)')).toBeVisible()
  await page.locator('.entity-row').last().getByRole('button', { name: '删除' }).click()
  await expect(page.getByText('区域 (3)')).toBeVisible()
})

test('设定 JSON 实时校验与切回卡片视图', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByText('自由文本 / JSON').click()
  const editor = page.locator('.cm-content')
  await expect(editor).toBeVisible()

  await editor.fill('{ invalid json')
  await expect(page.getByRole('alert').filter({ hasText: 'Expected property name' })).toBeVisible()
  await page.getByRole('button', { name: '校验并应用到卡片' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Expected property name' })).toBeVisible()

  const custom = defaultSetting()
  custom.regions[0].name = 'JSON 直接步进生效的区域'
  await editor.fill(JSON.stringify(custom, null, 2))
  await expect(page.getByRole('alert').filter({ hasText: 'Expected property name' })).toHaveCount(0)
  // 在 JSON 模式下直接步进，应校验并应用当前文本，而不是遗留旧卡片设定
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText('用一段话定义角色 Agent')).toBeVisible()
  await page.getByRole('button', { name: '上一步' }).click()
  await expect(page.getByText('自由文本 / JSON')).toBeVisible()
  await page.getByText('结构化卡片').click()
  await expect(page.getByPlaceholder('名称', { exact: true }).first()).toHaveValue('JSON 直接步进生效的区域')

  await page.getByText('自由文本 / JSON').click()
  await editor.fill(JSON.stringify(defaultSetting(), null, 2))
  await page.getByRole('button', { name: '校验并应用到卡片' }).click()
  await expect(page.getByText('设定校验通过')).toBeVisible()
  await expect(page.getByText('结构化卡片')).toBeVisible()
})

test('角色一段话解析、编辑与完整四步创建流程', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.getByText('用一段话定义角色 Agent')).toBeVisible()

  await page.getByRole('button', { name: '填入示例角色' }).click()
  await expect(page.getByText('3 段角色描述')).toBeVisible()
  await page.getByRole('button', { name: '解析为角色档案' }).click()
  await expect(page.locator('.n-card .n-form-item').first()).toBeVisible()
  await expect(page.getByText('已解析 3 个角色')).toBeVisible()

  await page.getByRole('button', { name: '+ 手动添加角色' }).click()
  await expect(page.getByText('已解析 3 个角色')).toBeVisible() // 手动添加不覆盖解析计数
  await expect(page.getByRole('button', { name: '移除' })).toHaveCount(4)
  await page.getByRole('button', { name: '移除' }).last().click()
  await expect(page.getByRole('button', { name: '移除' })).toHaveCount(3)

  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.locator('.n-card-header__main', { hasText: '模拟参数' })).toBeVisible()
  await expect(page.getByText('回退默认行为')).toBeVisible()

  await page.getByRole('button', { name: '创建世界并进入工作台' }).click()
  await expect(page.locator('.wb-shell')).toBeVisible()
  await expect(page.locator('.wb-title')).toContainText('玄黄纪·青云之劫')
  const worlds = await listWorlds(page)
  expect(worlds).toHaveLength(1)
  expect(worlds[0].name).toBe('玄黄纪·青云之劫')
})

test('配置角色 Agent 温度并随世界创建持久化', async () => {
  const { page } = session!
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '填入示例角色' }).click()
  await page.getByRole('button', { name: '解析为角色档案' }).click()
  await expect(page.getByText('已解析 3 个角色')).toBeVisible()

  const tempInput = page.locator('.n-card .n-form-item', { hasText: 'Agent 温度' }).first().locator('input')
  await tempInput.fill('0.6')
  await tempInput.press('Tab')
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '创建世界并进入工作台' }).click()
  await expect(page.locator('.wb-shell')).toBeVisible()

  const temperature = await page.evaluate(async () => {
    const worlds = await window.worldweaver.worlds.list()
    if (!worlds.ok || !worlds.data?.length) return -1
    const bundle = await window.worldweaver.worlds.get({ worldId: worlds.data[0].id })
    return bundle.ok ? bundle.data?.state.characters[0].agent.temperature ?? -1 : -1
  })
  expect(temperature).toBe(0.6)
})
