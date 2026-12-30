import { expect, type Page } from '@playwright/test'
import { defaultSetting, sampleCharacterTexts } from '../../../src/shared/engine/defaults'
import type { IpcResult } from '../../../src/shared/schema'
import { navigateTo } from './electron-session'

/** 解包 IPC 信封：失败时直接抛错，同时为 TypeScript 提供确定类型。 */
export function unwrapIpc<T>(res: IpcResult<T>): T {
  if (!res.ok) throw new Error(res.error)
  if (res.data === undefined) throw new Error('IPC 返回缺少 data')
  return res.data
}

export interface CreateWorldOptions {
  name?: string
  startYear?: number
  seed?: string
  autoPauseAllOff?: boolean
  config?: Record<string, unknown>
}

/** 通过 preload 白名单 API 快速建立世界，用于非向导主题的用例前置条件。 */
export async function createWorldViaApi(page: Page, opts: CreateWorldOptions = {}): Promise<string> {
  const setting = defaultSetting()
  const texts = sampleCharacterTexts()
  const parsed = await page.evaluate(async (raws: string[]) => await window.worldweaver.worlds.parseCharacters({ texts: raws }), texts)
  const parsedChars = unwrapIpc(parsed)
  const res = await page.evaluate(async (args) => {
    return await window.worldweaver.worlds.create({
      name: args.name,
      setting: args.setting as never,
      characters: args.characters.map((c) => ({
        raw: c.raw,
        character: c.character
      })),
      config: args.config as never
    })
  }, {
    name: opts.name ?? 'E2E 测试世界',
    setting,
    characters: parsedChars.map((c) => ({
      raw: c.fields.definitionRaw || c.fields.name,
      character: c.fields as unknown as Record<string, unknown>
    })),
      config: {
        startYear: opts.startYear ?? 100,
        seed: opts.seed ?? 'e2e-seed',
        autoPause: {
          majorEvent: false,
          characterDeath: false,
          divine: false,
          budget: false,
          modelFailure: false
        },
        ...((opts.config ?? {}) as Record<string, unknown>)
      }
  })
  return unwrapIpc(res).project.id
}

export async function openWorld(page: Page, worldId: string): Promise<void> {
  await navigateTo(page, `/world/${worldId}`)
  await expect(page.locator('.wb-shell')).toBeVisible()
}

export async function waitForFrontier(page: Page, year: number): Promise<void> {
  await expect(page.locator('.wb-year')).toContainText(`第 ${year} 年`)
}

export async function listWorlds(page: Page): Promise<Array<{ id: string; name: string; frontier: number }>> {
  const res = await page.evaluate(async () => await window.worldweaver.worlds.list())
  return unwrapIpc(res).map((w) => ({ id: w.id, name: w.name, frontier: w.frontier }))
}
