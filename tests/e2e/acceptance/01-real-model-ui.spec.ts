import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, navigateTo, type ElectronSession } from '../helpers/electron-session'
import {
  readRealModelEnv, probeRealModelHttp, getWorldBundle, waitForModelStats,
  getPublicSettings, REAL_MODEL_BASE_URL, REAL_MODEL_ID
} from '../helpers/real-model'
import { readWorldDisk } from '../helpers/workspace-disk'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unwrapIpc } from '../helpers/workspace'

const env = readRealModelEnv()
let session: ElectronSession | undefined
let worldId = ''

test.describe.serial('真实模型 E2E 验收：渲染层 ↔ IPC ↔ 模型网关 ↔ 磁盘', () => {
  test.beforeAll(async () => { await probeRealModelHttp(env) })
  test.beforeEach(async () => {
    if (!session) session = await launchElectronSession('real-ui', { extraEnv: env.extraEnv })
  })
  test.afterAll(async () => {
    await closeElectronSession(session)
    session = undefined
  })

  test('设置页真实模型连接成功，env 覆盖生效且不污染磁盘配置', async () => {
    const { page, userDataDir } = session!
    await navigateTo(page, '/settings')
    await expect(page.getByRole('heading', { name: '供应商与模型' })).toBeVisible()
    await expect(page.getByText(REAL_MODEL_BASE_URL).first()).toBeVisible()
    await expect(page.getByText(REAL_MODEL_ID).first()).toBeVisible()

    // 点击连接前：env 覆盖仅在运行时生效，尚未写入磁盘基线
    const beforeStored = await readFile(join(userDataDir, 'model-settings.json'), 'utf-8').catch(() => '')
    if (beforeStored) {
      expect(beforeStored).not.toContain('127.0.0.1:3425')
      expect(beforeStored).not.toContain('crux-alpha')
    }

    const defaultCard = page.getByTestId('provider-card-deepseek')
    await defaultCard.getByRole('button', { name: '测试连接' }).click()
    await expect(defaultCard.getByText(`连接成功（${REAL_MODEL_ID} · 免密端点）`)).toBeVisible({ timeout: 90_000 })
    await expect(defaultCard.getByText(`可用模型：${REAL_MODEL_ID}`)).toBeVisible()

    const pub = await getPublicSettings(page)
    expect(pub.baseURL).toBe(REAL_MODEL_BASE_URL)
    expect(pub.model).toBe(REAL_MODEL_ID)
    expect(pub.hasApiKey).toBe(false)
    expect('apiKey' in pub).toBe(false)

    // 测试连接不写盘：env 覆盖既未污染磁盘供应商配置，也绝不落盘明文密钥
    const stored = await readFile(join(userDataDir, 'model-settings.json'), 'utf-8').catch(() => '')
    expect(stored).not.toContain('127.0.0.1:3425')
    expect(stored).not.toContain('crux-alpha')
    expect(stored).not.toContain('sk-')
  })

  test('四步向导经真实模型解析角色并建世界，年度推演产生模型叙事与 token 账本', async () => {
    const { page } = session!
    await navigateTo(page, '/create')
    await page.getByText('分步向导', { exact: true }).click()
    await page.getByPlaceholder('例如：玄黄纪·青云之劫').fill('真实模型 E2E 世界')
    await page.getByRole('button', { name: '下一步' }).click()
    await page.getByRole('button', { name: '下一步' }).click()
    await expect(page.getByText('用一段话定义角色 Agent')).toBeVisible()

    const raw = '陆清霜，女，二十七岁，眉间一点朱砂，太虚剑阁执剑长老，性情外冷内热，立志寻回失落的《寒潭剑谱》。'
    const raw2 = '沈砚，男，三十一岁，青云宗执事，性情沉稳，立志守护宗门山门。'
    await page.locator('textarea').first().fill(`${raw}\n${raw2}`)
    // 同一入口先验证 usedModel 标识，再走 UI 解析卡片
    const parsedIpc = unwrapIpc(await page.evaluate(async (texts) =>
      await window.worldweaver.worlds.parseCharacters({ texts }), [raw, raw2]))
    expect(parsedIpc[0].usedModel).toBe(true)
    expect(parsedIpc[0].fields.name).toContain('陆清霜')
    expect(parsedIpc[0].fields.profile.age).toBe(27)
    expect(parsedIpc[0].fields.profile.appearance).toContain('朱砂')
    expect(parsedIpc[0].fields.profile.identity).toContain('太虚剑阁')
    expect(parsedIpc[0].fields.personality.join('')).toContain('外冷内热')
    expect(parsedIpc[0].fields.goals.map((g: any) => g.text).join('')).toContain('寒潭剑谱')
    expect(parsedIpc[1].usedModel).toBe(true)
    expect(parsedIpc[1].fields.name).toContain('沈砚')

    await page.getByRole('button', { name: '解析为角色档案' }).click()
    await expect(page.getByText('已解析 2 个角色')).toBeVisible({ timeout: 180_000 })
    await expect(page.getByPlaceholder('外貌')).toHaveValue(/朱砂/)

    await page.getByRole('button', { name: '下一步' }).click()
    await page.getByRole('button', { name: '创建世界并进入工作台' }).click()
    await expect(page.locator('.wb-shell')).toBeVisible()
    await expect(page.locator('.wb-title')).toContainText('真实模型 E2E 世界')
    await expect(page.locator('.wb-year')).toContainText('第 99 年')
    worldId = (await unwrapIpc(await page.evaluate(async () => await window.worldweaver.worlds.list())))[0].id

    // 单年可能是“安静年”（引擎将琐事聚合、不产出事件）；2 个角色通常首年即相遇，最多补 3 年
    for (let step = 0; step < 3; step++) {
      const cur = await getWorldBundle(page, worldId)
      if (cur.events.length > 0) break
      await page.getByRole('button', { name: '单步 +1 年' }).click()
      // 推理型真实模型单年最多 1 次决策 + 2 次叙事，含退避重试需留足超时
      await expect.poll(async () => (await getWorldBundle(page, worldId)).project.frontier,
        { timeout: 300_000, intervals: [1000, 2000, 3000] }).toBeGreaterThan(cur.project.frontier)
    }
    const bundle = await waitForModelStats(page, worldId, 1, 1)
    expect(bundle.events.length).toBeGreaterThan(0)
    const firstEvent = bundle.events[0]
    expect(firstEvent.narrative).not.toMatch(/429|rate limit|限流|model unavailable/i)

    // 磁盘账本与叙事一致（内存 → 原子落盘闭环）
    const disk = await readWorldDisk(session!.workspaceRoot, worldId)
    expect(disk.project.stats.totalTokens).toBeGreaterThanOrEqual(bundle.project.stats.totalTokens)
    expect(disk.project.stats.totalCalls).toBeGreaterThan(0)
    expect(disk.rawEvents).toContain(firstEvent.title)

    // 调试面板展示生效模型与真实调用统计
    await page.locator('.nav-item', { hasText: '调试' }).click()
    await expect(page.getByText(`模型：${REAL_MODEL_ID}`)).toBeVisible()
    await expect(page.getByText(/调用次数：[1-9]\d* · 累计 Token：[1-9]\d*/)).toBeVisible()

    // 章节初稿走真实模型生成，非事件摘要拼装
    const chapter = unwrapIpc(await page.evaluate(async (args) =>
      await window.worldweaver.worlds.chapter(args),
      { worldId, fromYear: firstEvent.year, toYear: bundle.project.frontier }))
    expect(chapter.usedModel).toBe(true)
    expect(chapter.text.length).toBeGreaterThan(80)
    expect(chapter.text).not.toContain('第100年：')
    await page.locator('.nav-item', { hasText: '生成章节初稿' }).click()
    await expect(page.locator('.cm-content')).toBeVisible({ timeout: 180_000 })
    await expect.poll(async () => (await page.locator('.cm-content').innerText()).length,
      { timeout: 180_000 }).toBeGreaterThan(80)
    await page.keyboard.press('Escape')
  })

  test('模糊神谕经模型归一后权威生效，UI 状态与磁盘同步且回退可撤销', async () => {
    const { page, workspaceRoot } = session!
    // 显式关闭自动暂停，确保「快进 5 年」一次走满 5 个完整年度事务（默认重大事件/陨落会暂停）
    const noPause = { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
    const configured = unwrapIpc(await page.evaluate(async (args) =>
      await window.worldweaver.worlds.config({ worldId: args.worldId, config: { autoPause: args.noPause } }),
      { worldId, noPause }))
    expect(configured.autoPause).toEqual(noPause)
    const before = await getWorldBundle(page, worldId)
    const targetYear = before.project.frontier + 5
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect(page.locator('.wb-year')).toContainText(`第 ${targetYear} 年`, { timeout: 600_000 })
    await waitForModelStats(page, worldId, 10, 2)

    // 规则词表不直接命中“彻底抹掉”，必须经模型归一为可执行神谕
    const divine = '一场横贯天穹的灾劫彻底抹掉了青云宗'
    await page.locator('.divine-input').fill(divine)
    await page.locator('.divine-input').press('Control+Enter')
    await expect(page.locator('.divine-input')).toHaveValue('')
    await expect.poll(async () => {
      const b = await getWorldBundle(page, worldId)
      return b.commands.find((c: any) => c.rawText.includes('彻底抹掉'))?.status
    }, { timeout: 300_000, intervals: [500, 1000, 2000] }).toBe('applied')

    const after = await getWorldBundle(page, worldId)
    expect(after.state.factions.find((f: any) => f.id === 'f_1')?.status).toBe('destroyed')
    const cmd = after.commands.find((c: any) => c.rawText.includes('彻底抹掉'))
    expect(cmd.status).toBe('applied')
    expect(cmd.intent.interpretation).toContain('彻底抹掉')
    expect(after.project.stats.totalTokens).toBeGreaterThan(0)

    await page.locator('.nav-item', { hasText: '势力' }).click()
    await expect(page.locator('.archive-name', { hasText: '青云宗' }).locator('.ww-pill')).toHaveText('灭亡')
    const disk = await readWorldDisk(workspaceRoot, worldId)
    expect(disk.state.factions.find((f: any) => f.id === 'f_1')?.status).toBe('destroyed')
    expect(disk.commands.some((c: any) => c.rawText.includes('彻底抹掉'))).toBe(true)

    // 回退到神谕生效前一年，撤销影响与命令留痕
    const rewindYear = targetYear - 1
    await page.getByLabel('回退目标年份').fill(String(rewindYear))
    await page.getByRole('button', { name: '回退至该年' }).click()
    await expect(page.getByText('确认回退时间轴')).toBeVisible()
    await page.getByRole('button', { name: '确认回退' }).click()
    await expect(page.locator('.wb-year')).toContainText(`第 ${rewindYear} 年`, { timeout: 90_000 })
    await expect.poll(async () => (await getWorldBundle(page, worldId)).commands.some((c: any) => c.rawText.includes('彻底抹掉'))).toBe(false)
    const undone = await getWorldBundle(page, worldId)
    expect(undone.state.factions.find((f: any) => f.id === 'f_1')?.status).toBe('active')
    expect(undone.project.config.rerollCount).toBe(1)
  })
})
