import { test, expect, type Page } from '@playwright/test'
import {
  closeElectronSession, launchElectronSession, reopenElectronSession, type ElectronSession
} from './helpers/electron-session'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { openWorld, unwrapIpc } from './helpers/workspace'
import { buildEvolutionDigest, buildRelationGraph, isFirstMeetEvent } from '../../src/shared/engine/relations'
import type { WorldEvent, WorldState } from '../../src/shared/schema'

let session: ElectronSession | undefined

interface WorldBundleLike {
  project: { id: string; frontier: number; startYear: number; config: Record<string, any>; stats: Record<string, any> }
  state: WorldState
  events: WorldEvent[]
  commands: Array<{ id: string; rawText: string; intent?: { kind?: string }; status: string }>
}

async function getBundle(page: Page, worldId: string): Promise<WorldBundleLike> {
  return unwrapIpc(await page.evaluate(async (id: string) =>
    await window.worldweaver.worlds.get({ worldId: id }), worldId))
}

function baseCharacter(id: string, name: string, gender: string, age: number, regionId: string, factionId: string) {
  return {
    raw: `${name}，${gender}，${age}岁，${factionId === 'f_1' ? '青云宗弟子' : '血刀门高手'}`,
    character: {
      id, name,
      definitionRaw: `${name}，${gender}，${age}岁`,
      profile: { gender, age, birthYear: 100 - age, identity: factionId === 'f_1' ? '青云宗弟子' : '血刀门高手' },
      personality: ['沉稳'], goals: [{ text: '精进修为', priority: 1 }],
      abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
      affiliationId: factionId, locationRegionId: regionId,
      inventoryItemIds: [], relations: {},
      state: { alive: true, lifespanYears: 500, tags: [] },
      memory: { knownEventIds: [], privateNotes: [], summary: '' },
      agent: { enabled: true, importance: 'normal' },
      lineage: { parentIds: [], childIds: [], generation: 1 }
    }
  }
}

async function createRelationWorld(
  page: Page,
  opts: {
    name: string
    seed?: string
    intensity?: 'conservative' | 'balanced' | 'radical'
    sameRegion?: boolean
    config?: Record<string, unknown>
  }
): Promise<string> {
  const setting = defaultSetting()
  const chars = [
    baseCharacter('c_a', '张三', '男', 28, 'r_1', 'f_1'),
    baseCharacter('c_b', '李四', '女', 25, opts.sameRegion ? 'r_1' : 'r_1', 'f_1'),
    baseCharacter('c_c', '王五', '男', 35, opts.sameRegion ? 'r_1' : 'r_3', 'f_2')
  ]
  const config = {
    startYear: 100,
    seed: opts.seed ?? 'e2e-relations',
    evolutionIntensity: opts.intensity ?? 'balanced',
    autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false },
    ...(opts.config ?? {})
  }
  const res = await page.evaluate(async (args) => await window.worldweaver.worlds.create({
    name: args.name,
    setting: args.setting as never,
    characters: args.characters as never,
    config: args.config as never
  }), { name: opts.name, setting, characters: chars, config })
  return unwrapIpc(res).project.id
}

function nodeOf(page: Page, name: string) {
  return page.locator('.rel-svg > g').filter({ has: page.locator('.rel-node-name', { hasText: name }) })
}
async function waitForDivine(page: Page, worldId: string, count: number) {
  await expect.poll(async () => (await getBundle(page, worldId)).commands.length, { timeout: 15_000 }).toBe(count)
}
async function openNav(page: Page, label: string) {
  await page.locator('.nav-item', { hasText: label }).click()
}

test.describe.serial('关系网、自我演化与一键交互 E2E', () => {
  test.beforeEach(async () => {
    if (!session) session = await launchElectronSession('relations-evolution')
  })
  test.afterAll(async () => {
    await closeElectronSession(session)
    session = undefined
  })

  test('零输入一键牵线：素昧平生 → 初次相识 → 情谊加深 → 保持路人，且一键按钮与引擎状态一致', async () => {
    const { page } = session!
    const worldId = await createRelationWorld(page, { name: '一键关系世界', seed: 'rel-one-click' })
    await openWorld(page, worldId)
    await openNav(page, '关系网')

    await expect(page.locator('.rel-toolbar')).toContainText('已相识 0 对')
    await expect(page.locator('.rel-toolbar')).toContainText('素昧平生 3 对')
    await expect(page.locator('.rel-toolbar')).toContainText('长期路人 3 人')

    await nodeOf(page, '张三').click()
    await expect(page.locator('.rel-detail')).toContainText('尚与任何人素昧平生')
    await page.getByLabel('牵线对象').selectOption('c_b')
    await page.getByRole('button', { name: '安排与 李四 相识' }).click()
    await waitForDivine(page, worldId, 1)

    await expect(page.locator('.rel-toolbar')).toContainText('已相识 1 对')
    await expect(page.locator('.rel-toolbar')).toContainText('长期路人 1 人')
    const afterMeet = await getBundle(page, worldId)
    expect(afterMeet.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.met).toBe(true)
    expect(afterMeet.state.characters.find(c => c.id === 'c_b')?.relations.c_a?.met).toBe(true)
    expect(afterMeet.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.affinity).toBeGreaterThanOrEqual(4)
    expect(afterMeet.commands.at(-1)?.intent?.kind).toBe('relation')
    expect(buildRelationGraph(afterMeet.state, afterMeet.events).stats.acquaintancePairs).toBe(1)

    // 点击关系边查看详情，并从关系里程碑跳转到检查器
    await page.locator('.rel-svg line').first().click()
    await expect(page.locator('.rel-detail')).toContainText('张三 ↔ 李四')
    await expect(page.locator('.rel-detail')).toContainText('初识')
    await page.locator('.rel-detail').getByRole('button', { name: /查看首次交集/ }).click()
    await expect(page.locator('.inspector-title')).toContainText('神谕·张三与李四初次相识')
    await expect(page.locator('.inspector-body')).toContainText('互通姓名')
    await openNav(page, '关系网')

    await nodeOf(page, '张三').click()
    await page.getByLabel('牵线对象').selectOption('c_b')
    await page.getByRole('button', { name: '加深情谊' }).click()
    await waitForDivine(page, worldId, 2)
    const afterBond = await getBundle(page, worldId)
    expect(afterBond.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.affinity).toBeGreaterThanOrEqual(29)
    expect(afterBond.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.label).toBe('挚友')
    await expect(page.locator('.rel-milestone')).not.toHaveCount(0)

    await page.getByRole('button', { name: '保持路人' }).click()
    await waitForDivine(page, worldId, 3)
    const afterAvoid = await getBundle(page, worldId)
    expect(afterAvoid.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.met).toBe(false)
    expect(afterAvoid.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.label).toBe('路人')
    await expect(page.locator('.rel-toolbar')).toContainText('已相识 0 对')
    await expect(page.locator('.rel-toolbar')).toContainText('长期路人 3 人')

    // 神谕「保持路人」应持续生效：推进多年也不会自然凑合这对角色
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect.poll(async () => (await getBundle(page, worldId)).project.frontier).toBe(105)
    await expect(page.locator('.wb-year')).toContainText('第 105 年')
    const later = await getBundle(page, worldId)
    expect(later.state.characters.find(c => c.id === 'c_a')?.relations.c_b?.met).toBe(false)
    expect(later.events.some(e =>
      e.year > 100 && ['encounter', 'conflict'].includes(e.type) &&
      e.participantIds.includes('c_a') && e.participantIds.includes('c_b')
    )).toBe(false)
    const graph = buildRelationGraph(later.state, later.events)
    await expect(page.locator('.rel-toolbar')).toContainText(`素昧平生 ${graph.stats.strangerPairs} 对`)
  })

  test('一键自动演化、节奏与强度调节、预算触顶自动停止', async () => {
    const { page } = session!
    const worldId = await createRelationWorld(page, { name: '自我演化世界', seed: 'auto-evolve', sameRegion: true })
    await openWorld(page, worldId)
    await openNav(page, '自我演化')
    await expect(page.getByTestId('ev-years')).toHaveText('0')

    await page.getByLabel('演化强度').selectOption('radical')
    await expect.poll(async () => (await getBundle(page, worldId)).project.config.evolutionIntensity).toBe('radical')
    await page.getByLabel('演化节奏').selectOption('250')

    await page.getByTestId('auto-evolve-toggle').click()
    await expect(page.getByTestId('auto-evolve-toggle')).toHaveText('停止演化')
    await expect.poll(async () => (await getBundle(page, worldId)).project.frontier, { timeout: 25_000 })
      .toBeGreaterThanOrEqual(102)
    await page.getByTestId('auto-evolve-toggle').click()
    await expect(page.getByTestId('auto-evolve-toggle')).toHaveText('自动演化')

    const stopped = await getBundle(page, worldId)
    await page.waitForTimeout(1000)
    expect((await getBundle(page, worldId)).project.frontier).toBe(stopped.project.frontier)

    const digest = buildEvolutionDigest(stopped.state, stopped.events, stopped.project.startYear, stopped.project.frontier)
    expect(digest.yearsSimulated).toBeGreaterThanOrEqual(3)
    await expect(page.getByTestId('ev-years')).toHaveText(String(digest.yearsSimulated))
    await expect(page.getByTestId('ev-first-meetings')).toHaveText(String(digest.counts.firstMeetings))
    await expect(page.getByTestId('ev-encounters')).toHaveText(String(digest.counts.encounters))

    // 预算硬熔断时自动演化必须自行停下，而不是无限点击推进
    const budgetWorld = await createRelationWorld(page, {
      name: '自动演化熔断世界', seed: 'auto-budget',
      config: { budgets: { perYearTokens: 0, totalTokens: 5_000_000, hardStop: true }, autoPause: { budget: true } }
    })
    await openWorld(page, budgetWorld)
    await page.getByTestId('auto-evolve-toggle').click()
    await expect(page.getByTestId('auto-evolve-toggle')).toHaveText('自动演化', { timeout: 20_000 })
    const status = unwrapIpc(await page.evaluate(async (id: string) =>
      await window.worldweaver.worlds.status({ worldId: id }), budgetWorld))
    expect(status.lastMessage).toContain('年度 token 预算触顶')
    expect((await getBundle(page, budgetWorld)).project.frontier).toBe(100)
  })

  test('演化强度影响自发相识，演化简报与关系网始终与事件日志一致', async () => {
    const { page } = session!
    const conservative = await createRelationWorld(page, {
      name: '保守演化世界', seed: 'rel-rewind', intensity: 'conservative', sameRegion: true
    })
    const radical = await createRelationWorld(page, {
      name: '激进演化世界', seed: 'rel-rewind', intensity: 'radical', sameRegion: true
    })

    const results: Array<{ id: string; firstMeetings: number; acquaintancePairs: number }> = []
    for (const id of [conservative, radical]) {
      await openWorld(page, id)
      await page.getByRole('button', { name: '快进 5 年' }).click()
      await expect.poll(async () => (await getBundle(page, id)).project.frontier).toBe(104)
      await page.getByRole('button', { name: '快进 5 年' }).click()
      await expect.poll(async () => (await getBundle(page, id)).project.frontier).toBe(109)
      await expect(page.locator('.wb-year')).toContainText('第 109 年')
      const bundle = await getBundle(page, id)
      const graph = buildRelationGraph(bundle.state, bundle.events)
      const digest = buildEvolutionDigest(bundle.state, bundle.events, bundle.project.startYear, bundle.project.frontier)

      await openNav(page, '关系网')
      await expect(page.locator('.rel-toolbar')).toContainText(`已相识 ${graph.stats.acquaintancePairs} 对`)
      await expect(page.locator('.rel-toolbar')).toContainText(`初次相识 ${graph.stats.firstMeetings} 次`)
      await expect(page.locator('.rel-toolbar')).toContainText(`长期路人 ${graph.stats.isolatedCharacters} 人`)

      await openNav(page, '自我演化')
      await expect(page.getByTestId('ev-first-meetings')).toHaveText(String(digest.counts.firstMeetings))
      await expect(page.getByTestId('ev-isolated')).toHaveText(String(digest.isolatedCharacters.length))
      await expect(page.getByTestId('ev-years')).toHaveText(String(digest.yearsSimulated))
      if (digest.counts.firstMeetings > 0) {
        await expect(page.locator('.ev-row').filter({ hasText: '初识' })).not.toHaveCount(0)
      }
      results.push({
        id, firstMeetings: digest.counts.firstMeetings, acquaintancePairs: graph.stats.acquaintancePairs
      })
    }
    expect(results[0].firstMeetings).toBeGreaterThan(0)
    expect(results[1].firstMeetings).toBeGreaterThanOrEqual(results[0].firstMeetings)
  })

  test('回退后关系网与演化简报不残留未来相识，重启后仍保持一致', async () => {
    const { page } = session!
    const worldId = await createRelationWorld(page, { name: '关系回退世界', seed: 'rel-rewind', sameRegion: true })
    await openWorld(page, worldId)
    await page.getByRole('button', { name: '快进 5 年' }).click()
    await expect.poll(async () => (await getBundle(page, worldId)).project.frontier).toBe(104)
    await expect(page.locator('.wb-year')).toContainText('第 104 年')
    const before = await getBundle(page, worldId)
    const futureMeet = before.events.filter(e =>
      e.year > 100 && isFirstMeetEvent(e))
    expect(futureMeet.length).toBeGreaterThan(0)

    await page.getByLabel('回退目标年份').fill('100')
    await page.getByRole('button', { name: '回退至该年' }).click()
    await expect(page.getByText('确认回退时间轴')).toBeVisible()
    await page.getByRole('button', { name: '确认回退' }).click()
    await expect(page.locator('.wb-year')).toContainText('第 100 年')

    const after = await getBundle(page, worldId)
    expect(after.events.every(e => e.year <= 100)).toBe(true)
    expect(after.events.some(e => e.id === futureMeet[0].id)).toBe(false)
    const graph = buildRelationGraph(after.state, after.events)
    const digest = buildEvolutionDigest(after.state, after.events, after.project.startYear, after.project.frontier)
    await openNav(page, '关系网')
    await expect(page.locator('.rel-toolbar')).toContainText(`已相识 ${graph.stats.acquaintancePairs} 对`)
    await expect(page.locator('.rel-toolbar')).toContainText(`初次相识 ${graph.stats.firstMeetings} 次`)
    await openNav(page, '自我演化')
    await expect(page.getByTestId('ev-first-meetings')).toHaveText(String(digest.counts.firstMeetings))

    // 重启 Electron 后从磁盘恢复，关系网与简报仍与事件日志一致
    session = await reopenElectronSession(session!)
    await openWorld(session.page, worldId)
    await openNav(session.page, '关系网')
    await expect(session.page.locator('.rel-toolbar')).toContainText(`已相识 ${graph.stats.acquaintancePairs} 对`)
    await expect(session.page.locator('.rel-milestone')).toHaveCount(Math.min(8, digest.firstMeetings.length))
  })
})
