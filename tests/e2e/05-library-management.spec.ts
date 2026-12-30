import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { closeElectronSession, launchElectronSession, navigateTo, type ElectronSession } from './helpers/electron-session'
import { createWorldViaApi, listWorlds } from './helpers/workspace'

let session: ElectronSession | undefined

test.beforeEach(async () => {
  session = await launchElectronSession('library-manage')
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('世界库重命名与删除二次确认', async () => {
  const { page } = session!
  await createWorldViaApi(page, { name: '库管理测试世界' })
  await navigateTo(page, '/')

  const card = page.locator('.world-card').filter({ hasText: '库管理测试世界' })
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: '重命名' }).click()
  await page.getByPlaceholder('输入新的世界名称').fill('重命名后的世界')
  await page.getByRole('button', { name: '保存' }).click()
  await expect(page.locator('.world-card').filter({ hasText: '重命名后的世界' })).toBeVisible()
  expect((await listWorlds(page))[0].name).toBe('重命名后的世界')

  await page.locator('.world-card').getByRole('button', { name: '删除' }).click()
  await expect(page.getByText('删除世界「重命名后的世界」及其全部历史与快照？此操作不可恢复。')).toBeVisible()
  await page.locator('.n-popconfirm__action').getByRole('button', { name: '确定' }).click()
  await expect(page.locator('.world-empty')).toBeVisible()
  expect(await listWorlds(page)).toHaveLength(0)
})

test('导出世界包、删除后导入恢复完整世界状态', async () => {
  const { page, app, workspaceRoot } = session!
  const worldId = await createWorldViaApi(page, { name: '导出导入世界' })
  const advance = await page.evaluate(async (id) => await window.worldweaver.worlds.advance({ worldId: id, years: 2 }), worldId)
  expect(advance.ok).toBe(true)

  const exportPath = join(workspaceRoot, 'exported.worldweaver.json')
  await app.evaluate(({ dialog }, path) => {
    const d = dialog as unknown as Record<string, unknown>
    d.showSaveDialog = async () => ({ canceled: false, filePath: path })
    d.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, exportPath)

  await navigateTo(page, '/')
  await page.locator('.world-card').getByRole('button', { name: '导出' }).click()
  await expect(page.getByText(`已导出到 ${exportPath}`)).toBeVisible()
  const exported = JSON.parse(await readFile(exportPath, 'utf-8')) as { project: { name: string; frontier: number } }
  expect(exported.project.name).toBe('导出导入世界')
  expect(exported.project.frontier).toBe(101)

  const del = await page.evaluate(async (id) => await window.worldweaver.worlds.delete({ worldId: id }), worldId)
  expect(del.ok).toBe(true)
  await page.reload()
  await expect(page.locator('.world-empty')).toBeVisible()

  await page.getByRole('button', { name: '导入世界包' }).click()
  await expect(page.locator('.wb-shell')).toBeVisible()
  await expect(page.locator('.wb-title')).toContainText('导出导入世界')
  await expect(page.locator('.wb-year')).toContainText('第 101 年')
  const worlds = await listWorlds(page)
  expect(worlds).toHaveLength(1)
})
