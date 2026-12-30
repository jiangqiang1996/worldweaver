import { test, expect, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  closeElectronSession, launchElectronSession, navigateTo, reopenElectronSession,
  type ElectronSession
} from './helpers/electron-session'
import { createWorldViaApi, listWorlds, openWorld, unwrapIpc } from './helpers/workspace'
import { readWorldDisk, injectCorruptEventTail } from './helpers/workspace-disk'
import { hashState } from '../../src/shared/hash'

let session: ElectronSession | undefined

async function getBundle(page: Page, worldId: string): Promise<any> {
  return unwrapIpc(await page.evaluate(async (id: string) => await window.worldweaver.worlds.get({ worldId: id }), worldId))
}

test.describe.serial('深层数据流与业务不变式 E2E', () => {
  test.beforeEach(async () => {
    if (!session) session = await launchElectronSession('data-flow')
  })
  test.afterAll(async () => {
    await closeElectronSession(session)
    session = undefined
  })

  test('年度事务、神谕与快照原子落盘，重启 Electron 后完整恢复', async () => {
    const { page, workspaceRoot } = session!
    const worldId = await createWorldViaApi(page, { name: '落盘闭环世界', seed: 'restart-e2e' })
    await openWorld(page, worldId)
    await page.getByRole('button', { name: '单步 +1 年' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 100 年')
    await page.locator('.divine-input').fill('从此此界禁止斗法')
    await page.locator('.divine-input').press('Control+Enter')
    // 等待年度/神谕事务完整提交（project.json 为唯一提交点）：以磁盘账本与事件数一致为准
    await expect.poll(async () => {
      const disk = await readWorldDisk(workspaceRoot, worldId)
      const evInStats = Object.values(disk.project.stats.eventsByYear as Record<string, number>)
        .reduce((a: number, b: number) => a + b, 0)
      return disk.commands.length === 1 && evInStats === disk.events.length
    }, { timeout: 30_000 }).toBe(true)

    const bundle = await getBundle(session!.page, worldId)
    const disk = await readWorldDisk(workspaceRoot, worldId)
    expect(disk.project.frontier).toBe(100)
    expect(disk.events.length).toBe(bundle.events.length)
    expect(disk.commands.length).toBe(1)
    expect(disk.snapshots).toContain(100)
    expect(Object.values(disk.project.stats.eventsByYear as Record<string, number>)
      .reduce((a: number, b: number) => a + b, 0)).toBe(disk.events.length)
    const snap100 = JSON.parse(await readFile(join(workspaceRoot, 'worlds', worldId, 'snapshots', '100.json'), 'utf-8'))
    expect(snap100.stateHash).toBe(hashState(disk.state))
    expect(disk.rawEvents).not.toContain('"id":"evt_corrupt')

    // 关闭并复用同一 userData/workspace 重启：验证磁盘是唯一事实来源
    session = await reopenElectronSession(session!)
    const restored = await getBundle(session!.page, worldId)
    expect(restored.project.frontier).toBe(bundle.project.frontier)
    expect(restored.events.length).toBe(bundle.events.length)
    expect(restored.commands.length).toBe(bundle.commands.length)
    expect(restored.project.stats).toEqual(bundle.project.stats)
    await openWorld(session!.page, worldId)
    await expect(session!.page.locator('.wb-year')).toContainText('第 100 年')
  })

  test('配置不可变约束、嵌套补丁浅合并与预算硬熔断自动暂停', async () => {
    const { page, workspaceRoot } = session!
    const worldId = await createWorldViaApi(page, {
      name: '预算熔断世界',
      config: { budgets: { perYearTokens: 200_000, totalTokens: 5_000_000, hardStop: true } }
    })
    const badStart: any = await page.evaluate(async (id: string) =>
      await window.worldweaver.worlds.config({ worldId: id, config: { startYear: 777 } as never }), worldId)
    expect(badStart.ok).toBe(false)
    expect(badStart.error).toContain('起始年份')

    const badReroll: any = await page.evaluate(async (id: string) =>
      await window.worldweaver.worlds.config({ worldId: id, config: { rerollCount: 99 } as never }), worldId)
    expect(badReroll.ok).toBe(false)
    expect(badReroll.error).toContain('重演计数')

    const patched = unwrapIpc(await page.evaluate(async (id: string) =>
      await window.worldweaver.worlds.config({
        worldId: id,
        config: { budgets: { perYearTokens: 0 }, autoPause: { budget: true } } as never
      }), worldId))
    expect(patched.budgets.perYearTokens).toBe(0)
    expect(patched.budgets.hardStop).toBe(true)
    expect(patched.budgets.totalTokens).toBe(5_000_000)
    expect(patched.autoPause.budget).toBe(true)
    expect(patched.autoPause.majorEvent).toBe(false)
    expect(patched.seed).toBe('e2e-seed')

    await openWorld(page, worldId)
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 100 年')
    await expect.poll(async () => (await getBundle(page, worldId)).project.frontier).toBe(100)
    await expect(page.locator('.wb-status').filter({ hasText: '已暂停' })).toBeVisible()
    const status = unwrapIpc(await page.evaluate(async (id: string) =>
      await window.worldweaver.worlds.status({ worldId: id }), worldId))
    expect(status.lastMessage).toContain('年度 token 预算触顶')
    expect((await readWorldDisk(workspaceRoot, worldId)).project.config.budgets.perYearTokens).toBe(0)
  })

  test('回退重演不变式：历史哈希与旧事件不变，未来重新采样且盐/次数递增', async () => {
    const { page } = session!
    const worldId = await createWorldViaApi(page, { name: '回退不变式世界', seed: 'rewind-e2e' })
    await openWorld(page, worldId)
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 104 年')
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 109 年')

    const before = await getBundle(page, worldId)
    const beforeOld = before.events.filter((e: any) => e.year <= 104)
    expect(beforeOld.length).toBeGreaterThan(0)

    await page.getByLabel('回退目标年份').fill('104')
    await page.getByRole('button', { name: '回退至该年' }).click()
    await expect(page.getByText('确认回退时间轴')).toBeVisible()
    await page.locator('.n-checkbox').filter({ hasText: '回退后立即以新随机源重演到原前沿' }).click()
    await page.getByRole('button', { name: '确认回退' }).click()
    // 回退重演期间避免高频 IPC get（loadWorld 会做崩溃恢复检查），以 UI 推送为准等待完成
    await expect(page.locator('.wb-status.ww-num')).toContainText('重演 1', { timeout: 60_000 })
    await expect(page.locator('.wb-year')).toContainText('第 109 年', { timeout: 60_000 })
    await expect(page.locator('.lookback-bar')).toHaveCount(0)

    const after = await getBundle(page, worldId)
    expect(after.project.config.rerollSalt).toBeTruthy()
    const afterOld = after.events.filter((e: any) => e.year <= 104)
    expect(afterOld.map((e: any) => [e.id, e.sequence, e.title, e.narrative, e.effects]))
      .toEqual(beforeOld.map((e: any) => [e.id, e.sequence, e.title, e.narrative, e.effects]))
    const seqs = after.events.map((e: any) => e.sequence)
    expect(new Set(seqs).size).toBe(seqs.length)

    await page.locator('.nav-item', { hasText: '调试' }).click()
    await expect(page.getByText('回退次数：1')).toBeVisible()
    await expect(page.getByText(new RegExp(`盐：${after.project.config.rerollSalt}`))).toBeVisible()
  })

  test('崩溃恢复截断半行事件与未来快照，统计账本同步重算', async () => {
    const { page, workspaceRoot } = session!
    const worldId = await createWorldViaApi(page, { name: '崩溃恢复世界', seed: 'crash-e2e' })
    await openWorld(page, worldId)
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 104 年')

    const clean = await getBundle(page, worldId)
    await injectCorruptEventTail(workspaceRoot, worldId, 109)
    const snapDir = join(workspaceRoot, 'worlds', worldId, 'snapshots')
    await writeFile(join(snapDir, '109.json'), await readFile(join(snapDir, '104.json'), 'utf-8'))

    await page.reload()
    // 崩溃恢复可能由渲染层重连时的首次 worlds.get 触发并消费 recoveryNote，
    // 因此以落盘清理结果与恢复后的内存/磁盘一致性作为不变式断言。
    await expect.poll(async () => {
      const disk = await readWorldDisk(workspaceRoot, worldId)
      return !disk.rawEvents.includes('evt_half_line') &&
        !disk.rawEvents.includes('evt_corrupt_future') &&
        !disk.snapshots.includes(109)
    }, { timeout: 30_000 }).toBe(true)
    const recovered = await getBundle(page, worldId)
    expect(recovered.events.length).toBe(clean.events.length)
    expect(recovered.project.frontier).toBe(104)
    expect(Object.keys(recovered.project.stats.eventsByYear as Record<string, number>)
      .every((y) => Number(y) <= 104)).toBe(true)
    expect(recovered.project.stats.totalTokens).toBe(
      Object.values(recovered.project.stats.tokensByYear as Record<string, number>)
        .reduce((a: number, b: number) => a + b, 0))
    const disk = await readWorldDisk(workspaceRoot, worldId)
    expect(disk.snapshots).not.toContain(109)
    expect(disk.rawEvents).not.toContain('evt_half_line')
    expect(disk.rawEvents).not.toContain('evt_corrupt_future')
  })

  test('多世界隔离：外部创建/重命名/删除经推送即时刷新，删除当前世界清空工作台', async () => {
    const { page } = session!
    const initialCount = (await listWorlds(page)).length
    const worldA = await createWorldViaApi(page, { name: '隔离世界 A' })
    const worldB = await createWorldViaApi(page, { name: '隔离世界 B' })
    await openWorld(page, worldA)
    await expect(page.locator('.wb-title')).toContainText('隔离世界 A')

    const worldC = await createWorldViaApi(page, { name: '隔离世界 C' })
    const renamed = await page.evaluate(async (args) =>
      await window.worldweaver.worlds.rename({ worldId: args.worldId, name: '隔离世界 B2' }), { worldId: worldB })
    expect(renamed.ok).toBe(true)

    await navigateTo(page, '/')
    await expect(page.locator('.world-card').filter({ hasText: '隔离世界 A' })).toBeVisible()
    await expect(page.locator('.world-card').filter({ hasText: '隔离世界 B2' })).toBeVisible()
    await expect(page.locator('.world-card').filter({ hasText: '隔离世界 C' })).toBeVisible()
    expect((await listWorlds(page)).map((w) => w.id)).toEqual(expect.arrayContaining([worldA, worldB, worldC]))

    await openWorld(page, worldA)
    await expect(page.locator('.wb-title')).toContainText('隔离世界 A')
    await page.evaluate(async (id) => await window.worldweaver.worlds.delete({ worldId: id }), worldA)
    await expect(page.locator('.wb-shell')).toHaveCount(0)
    expect((await listWorlds(page)).some((w) => w.id === worldA)).toBe(false)
    expect(await listWorlds(page)).toHaveLength(initialCount + 2) // 新增 A/B/C 后删除 A，仅余 B/C
  })

  test('非法世界包导入被拒绝且不影响现有世界，合法包可恢复', async () => {
    const { page, app, workspaceRoot } = session!
    const initialCount = (await listWorlds(page)).length
    await createWorldViaApi(page, { name: '导入校验世界' })
    const exportPath = join(workspaceRoot, 'roundtrip.worldweaver.json')
    await app.evaluate(({ dialog }, path) => {
      const d = dialog as unknown as Record<string, unknown>
      d.showSaveDialog = async () => ({ canceled: false, filePath: path })
      d.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, exportPath)

    await navigateTo(page, '/')
    const countWithSource = (await listWorlds(page)).length
    await page.locator('.world-card').filter({ hasText: '导入校验世界' }).getByRole('button', { name: '导出' }).click()
    await expect(page.getByText(`已导出到 ${exportPath}`)).toBeVisible()
    const valid = await readFile(exportPath, 'utf-8')

    // 1) 前沿年份缺少对应快照：导入校验必须在写入任何文件之前拒绝
    const broken = JSON.parse(valid)
    broken.project.id = 'w_import_frontier_e2e'
    broken.project.frontier = 999999
    await writeFile(exportPath, JSON.stringify(broken), 'utf-8')
    await page.getByRole('button', { name: '导入世界包' }).click()
    await expect(page.getByText(/世界包缺少前沿第 999999 年快照/)).toBeVisible({ timeout: 15_000 })
    expect(await listWorlds(page)).toHaveLength(countWithSource)

    // 2) 状态哈希与前沿快照不一致：检测到篡改后拒绝，且不污染现有世界
    const hashBroken = JSON.parse(valid)
    hashBroken.project.id = 'w_import_hash_e2e'
    hashBroken.state.rules.push('篡改后的额外公理')
    await writeFile(exportPath, JSON.stringify(hashBroken), 'utf-8')
    await page.getByRole('button', { name: '导入世界包' }).click()
    await expect(page.getByText(/前沿第 .* 年快照与当前状态哈希不一致/)).toBeVisible({ timeout: 15_000 })
    expect(await listWorlds(page)).toHaveLength(countWithSource)

    // 3) 合法副本（新 id/名称）可完整导入并直接进入工作台
    const copy = JSON.parse(valid)
    copy.project.id = 'w_import_valid_e2e'
    copy.project.name = '导入恢复世界'
    await writeFile(exportPath, JSON.stringify(copy), 'utf-8')
    await page.getByRole('button', { name: '导入世界包' }).click()
    await expect(page.locator('.wb-shell')).toBeVisible()
    await expect(page.locator('.wb-title')).toContainText('导入恢复世界')
    expect(await listWorlds(page)).toHaveLength(countWithSource + 1)
  })
})
