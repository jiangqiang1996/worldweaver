import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, type ElectronSession } from '../helpers/electron-session'
import { createWorldViaApi, openWorld, unwrapIpc } from '../helpers/workspace'
import {
  readRealModelEnv, probeRealModelHttp, startMcpInSettings, findFreePort,
  callMcpTool, mcpToolResult, getWorldBundle, waitForModelStats, getLiveView
} from '../helpers/real-model'
import { readWorldDisk } from '../helpers/workspace-disk'

const env = readRealModelEnv()
let session: ElectronSession | undefined

test.describe.serial('真实模型 E2E 验收：实时对白与 MCP 跨进程闭环', () => {
  test.beforeAll(async () => { await probeRealModelHttp(env) })
  test.beforeEach(async () => {
    if (!session) session = await launchElectronSession('real-mcp', { extraEnv: env.extraEnv })
  })
  test.afterAll(async () => {
    await closeElectronSession(session)
    session = undefined
  })

  test('实时模式经真实模型生成对白，暂停后活动与统计账本完整落盘', async () => {
    const { page, workspaceRoot } = session!
    const worldId = await createWorldViaApi(page, { name: '真实模型实时世界', startYear: 100, seed: 'real-live-e2e' })
    await openWorld(page, worldId)

    await page.locator('.live-toolbar').getByRole('button', { name: '开始演化' }).click()
    // startLive 会先用真实模型结算起始年，再推送 live frame；首帧可能耗时超过默认断言超时
    await expect(page.locator('.live-toolbar').getByRole('button', { name: '暂停时间' })).toBeVisible({ timeout: 180_000 })

    // 1 月/秒快速触发角色相遇与真实模型对白；实时帧存在后调速才会同步至工具栏
    await page.locator('.live-toolbar').getByText('1 小时 / 秒', { exact: true }).click()
    await page.locator('.n-base-select-menu').getByText('1 月 / 秒', { exact: true }).click()
    await expect(page.locator('.live-toolbar')).toContainText('真实 1 秒 = 世界中 1 月 / 秒', { timeout: 30_000 })

    await expect.poll(async () => (await getLiveView(page, worldId)).stats.totalDialogues,
      { timeout: 180_000, intervals: [500, 1000, 2000] }).toBeGreaterThan(0)

    await page.locator('.live-toolbar').getByRole('button', { name: '暂停时间' }).click()
    // stopLive 等待在途真实模型对白 tick 结算后再落盘并回推暂停帧
    await expect(page.locator('.live-toolbar').getByRole('button', { name: '开始演化' })).toBeVisible({ timeout: 180_000 })

    const live = await getLiveView(page, worldId)
    expect(live.running).toBe(false)
    expect(live.activities.some((a: any) => a.kind === 'dialogue')).toBe(true)
    const bundle = await waitForModelStats(page, worldId, 1, 1)
    expect(bundle.project.stats.totalTokens).toBeGreaterThan(0)

    // flushLive 已把对白事件与 token 账本写入磁盘
    const disk = await readWorldDisk(workspaceRoot, worldId)
    expect(disk.project.stats.totalTokens).toBeGreaterThan(0)
    expect(disk.rawEvents.length).toBeGreaterThan(0)
  })

  test('设置页启动 MCP 后，外部 HTTP 调用真实模型并推送更新至渲染层', async () => {
    const { page, workspaceRoot } = session!
    const worldId = await createWorldViaApi(page, { name: '真实模型 MCP 世界', startYear: 100, seed: 'real-mcp-e2e' })
    const port = await findFreePort()
    const { endpoint, token } = await startMcpInSettings(page, port)

    // 鉴权失败必须拒绝，成功请求携带 Bearer 令牌与协议版本
    const denied = await callMcpTool(endpoint, token, 'world_get', { worldId }, { tokenOverride: 'wrong-token' })
    expect(denied.status).toBe(401)

    const parsedText = mcpToolResult(await callMcpTool(endpoint, token, 'parse_characters', {
      texts: ['苏婉，女，二十二岁，青云宗外门弟子，性情清冷，目标是寻回失落剑谱。']
    }))
    const parsed = JSON.parse(parsedText)
    expect(parsed[0].usedModel).toBe(true)
    expect(parsed[0].fields.name).toContain('苏婉')
    expect(parsed[0].fields.profile.age).toBe(22)

    // 打开工作台，验证外部 MCP 写入能经主进程 push 实时反映到 UI（无刷新）
    await openWorld(page, worldId)
    const advanceResult = mcpToolResult(await callMcpTool(endpoint, token, 'world_advance', { worldId, years: 1 }))
    expect(JSON.parse(advanceResult)).toBe(100)
    await expect(page.locator('.wb-year')).toContainText('第 100 年')
    await waitForModelStats(page, worldId, 1, 1)

    // MCP 下达神谕：渲染层的神谕计数与故事流应通过 push 自动更新
    const divineResult = mcpToolResult(await callMcpTool(endpoint, token, 'world_divine', {
      worldId, text: '从此此界禁止任何人在青云山斗法'
    }))
    expect(JSON.parse(divineResult).applied).toBe(true)
    await expect.poll(async () => (await getWorldBundle(page, worldId)).commands.length).toBe(1)
    await page.locator('.nav-item', { hasText: '神谕' }).click()
    await expect(page.locator('.archive-row').filter({ hasText: '从此此界禁止任何人在青云山斗法' })).toBeVisible()

    const disk = await readWorldDisk(workspaceRoot, worldId)
    expect(disk.project.frontier).toBe(100)
    expect(disk.commands.length).toBe(1)
    expect(disk.project.stats.totalTokens).toBeGreaterThan(0)
  })
})
