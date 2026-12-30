import { test, expect } from '@playwright/test'
import { closeElectronSession, launchElectronSession, type ElectronSession } from './helpers/electron-session'
import { defaultSetting } from '../../src/shared/engine/defaults'
import { openWorld, unwrapIpc, waitForFrontier } from './helpers/workspace'

let session: ElectronSession | undefined
let worldId: string

test.beforeEach(async () => {
  session = await launchElectronSession('character-config')
  const page = session.page
  const setting = defaultSetting()
  const res = await page.evaluate(async (args) => {
    return await window.worldweaver.worlds.create({
      name: '角色配置与血脉 E2E',
      setting: args.setting as never,
      characters: [{
        raw: '短命，男，三十岁，青云宗弟子，寿元三载',
        character: {
          id: 'c_short', name: '短命', definitionRaw: '短命，男，三十岁，青云宗弟子，寿元三载',
          profile: { gender: '男', age: 30, birthYear: 70, identity: '青云宗弟子' },
          personality: ['沉稳'], goals: [{ text: '精进修为', priority: 1 }],
          abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
          inventoryItemIds: [], relations: {},
          state: { alive: true, lifespanYears: 3, tags: [] },
          memory: { knownEventIds: [], privateNotes: [], summary: '' },
          agent: { enabled: true, importance: 'normal', temperature: 0.4 },
          lineage: { parentIds: [], childIds: [], generation: 1 },
          affiliationId: 'f_1', locationRegionId: 'r_1'
        }
      }],
      config: {
        startYear: 100, seed: 'e2e-character',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
  }, { setting })
  worldId = unwrapIpc(res).project.id
  await openWorld(page, worldId)
})
test.afterEach(async () => {
  await closeElectronSession(session)
  session = undefined
})

test('在世角色可编辑 Agent 温度；死亡后角色列表置灰且不可编辑', async () => {
  const { page } = session!
  await page.locator('.nav-item', { hasText: '角色' }).click()
  await expect(page.locator('.archive-row')).toHaveCount(1)
  await expect(page.locator('.archive-row.dead')).toHaveCount(0)
  await page.locator('.archive-row').first().click()
  await expect(page.locator('.inspector-title')).toHaveText('短命')
  await expect(page.locator('.diff-line')).toContainText('Agent 温度：0.4')

  await page.getByRole('button', { name: '编辑角色' }).click()
  const tempInput = page.locator('.n-modal .n-form-item', { hasText: 'Agent 温度' }).locator('input')
  await tempInput.fill('1.2')
  await tempInput.press('Tab')
  await page.getByRole('button', { name: '保存角色' }).click()
  await expect(page.locator('.diff-line')).toContainText('Agent 温度：1.2')
  const saved = await page.evaluate(async (id) => {
    const b = await window.worldweaver.worlds.get({ worldId: id })
    return b.ok ? b.data?.state.characters[0].agent.temperature : -1
  }, worldId)
  expect(saved).toBe(1.2)

  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 104)
  await expect(page.locator('.archive-row.dead')).toHaveCount(1)
  await expect(page.locator('.archive-row.dead')).toContainText('已故 · 不可编辑')
  await page.locator('.archive-row.dead').click()
  await expect(page.getByText('该角色已故，档案已锁定，不可编辑。')).toBeVisible()
  await expect(page.getByRole('button', { name: '编辑角色' })).toHaveCount(0)
  const rejected = await page.evaluate(async (id) => {
    const r = await window.worldweaver.worlds.characterUpdate({ worldId: id, characterId: 'c_short', patch: { name: '篡改' } })
    return r.ok ? 'ok' : r.error
  }, worldId)
  expect(rejected).toContain('已故角色不可编辑')
})

test('相识有情的角色可自然诞生后代并留下可考血脉', async () => {
  const { page } = session!
  const setting = defaultSetting()
  const coupleId = await page.evaluate(async (args) => {
    const created = await window.worldweaver.worlds.create({
      name: '血脉 E2E',
      setting: args.setting as never,
      characters: [
        {
          raw: '云清，男，二十八岁，青云宗弟子',
          character: {
            id: 'c_a', name: '云清', definitionRaw: '云清，男，二十八岁，青云宗弟子',
            profile: { gender: '男', age: 28, birthYear: 72, identity: '青云宗弟子' },
            personality: ['温和'], goals: [{ text: '精进修为', priority: 1 }],
            abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
            inventoryItemIds: [], relations: { c_b: { affinity: 65, trust: 40, met: true } },
            state: { alive: true, lifespanYears: 500, tags: [] },
            memory: { knownEventIds: [], privateNotes: [], summary: '' },
            agent: { enabled: true, importance: 'major' },
            lineage: { parentIds: [], childIds: [], generation: 1 },
            affiliationId: 'f_1', locationRegionId: 'r_1'
          }
        },
        {
          raw: '沈微，女，二十六岁，青云宗弟子',
          character: {
            id: 'c_b', name: '沈微', definitionRaw: '沈微，女，二十六岁，青云宗弟子',
            profile: { gender: '女', age: 26, birthYear: 74, identity: '青云宗弟子' },
            personality: ['沉静'], goals: [{ text: '筑基成功', priority: 1 }],
            abilities: { powerSystemId: 'ps_1', realmIndex: 0, skills: [] },
            inventoryItemIds: [], relations: { c_a: { affinity: 65, trust: 40, met: true } },
            state: { alive: true, lifespanYears: 500, tags: [] },
            memory: { knownEventIds: [], privateNotes: [], summary: '' },
            agent: { enabled: true, importance: 'normal' },
            lineage: { parentIds: [], childIds: [], generation: 1 },
            affiliationId: 'f_1', locationRegionId: 'r_1'
          }
        }
      ],
      config: {
        startYear: 100, seed: 'e2e-lineage-1',
        autoPause: { majorEvent: false, characterDeath: false, divine: false, budget: false, modelFailure: false }
      }
    })
    return created.ok && created.data ? created.data.project.id : ''
  }, { setting })
  expect(coupleId).not.toBe('')

  await openWorld(page, coupleId)
  await page.getByRole('button', { name: '快进 5 年' }).click()
  await waitForFrontier(page, 104)
  const bundle = await page.evaluate(async (id) => {
    const b = await window.worldweaver.worlds.get({ worldId: id })
    return b.ok ? b.data : null
  }, coupleId)
  expect(bundle?.events.some((e) => e.type === 'birth')).toBe(true)
  const child = bundle?.state.characters.find((c) => c.lineage.parentIds.length > 0)
  expect(child).toBeTruthy()
  expect(child!.lineage.generation).toBe(2)
  expect(bundle?.state.characters.find((c) => c.id === 'c_a')?.lineage.childIds).toContain(child!.id)
  await page.locator('.nav-item', { hasText: '角色' }).click()
  await expect(page.locator('.archive-row', { hasText: child!.name })).toBeVisible()
})
