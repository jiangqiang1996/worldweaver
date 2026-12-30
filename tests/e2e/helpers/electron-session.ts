import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rmWithRetry } from '../../helpers/cleanup'

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
export const appPath = join(projectRoot, 'out', 'main', 'index.js')
export const e2eResultsRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'test-results')
export const VIEWPORT = { width: 1440, height: 900 }
const MIN_WINDOW = { minWidth: 1080, minHeight: 680 }

export async function launchElectronApp(userDataDir: string, extraEnv: Record<string, string> = {}): Promise<ElectronApplication> {
  const coverageEnv: Record<string, string> = process.env.WORLDWEAVER_COVERAGE_DIR
    ? { NODE_V8_COVERAGE: process.env.WORLDWEAVER_COVERAGE_DIR }
    : {}
  return electron.launch({
    args: [appPath, `--user-data-dir=${userDataDir}`, '--force-device-scale-factor=1'],
    cwd: projectRoot,
    env: { ...process.env, NODE_ENV: 'test', ...coverageEnv, ...extraEnv },
    timeout: 60_000
  })
}

/** 物理 resize + 主进程内容区与渲染器 innerWidth/innerHeight 双对账，禁止 CSS 仿真视口。 */
export async function setViewport(
  app: ElectronApplication,
  page: Page,
  target: { width: number; height: number },
  options?: { exact?: boolean }
): Promise<void> {
  const targetUrl = page.url()
  const { width, height, area } = await app.evaluate(
    ({ screen }, { size, minimum }) => {
      const work = screen.getPrimaryDisplay().workArea
      const width = Math.max(Math.min(size.width, work.width), minimum.minWidth)
      const height = Math.max(Math.min(size.height, Math.max(work.height - 48, 240)), minimum.minHeight)
      return { width, height, area: { width: work.width, height: work.height } }
    },
    { size: target, minimum: MIN_WINDOW }
  )
  if (width !== target.width || height !== target.height) {
    console.warn(`[e2e] setViewport 被宿主工作区钳制: 请求 ${target.width}x${target.height} → 实际 ${width}x${height}（工作区 ${area.width}x${area.height}）`)
  }
  const exact = options?.exact !== false
  let lastSize = ''
  let converged = false
  for (let attempt = 0; attempt < 100; attempt++) {
    const probe = await app.evaluate(({ BrowserWindow, screen }, { size, url }) => {
      const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      const current = wins.find((w) => w.webContents.getURL() === url) ?? (wins.length === 1 ? wins[0] : undefined)
      if (!current) return { match: false, w: 0, h: 0 }
      const bounds = current.getContentBounds()
      if (bounds.width === size.width && bounds.height === size.height) return { match: true, w: bounds.width, h: bounds.height }
      if (current.isMinimized()) current.restore()
      if (current.isMaximized()) current.unmaximize()
      const work = screen.getPrimaryDisplay().workArea
      current.setContentBounds({
        x: work.x + Math.round((work.width - size.width) / 2),
        y: work.y + Math.round((work.height - size.height) / 2),
        width: size.width,
        height: size.height
      }, process.platform !== 'darwin')
      const after = current.getContentBounds()
      return { match: after.width === size.width && after.height === size.height, w: after.width, h: after.height }
    }, { size: { width, height }, url: targetUrl })
    const [renderW, renderH] = await page.evaluate(() => [window.innerWidth, window.innerHeight])
    lastSize = `窗口 ${probe.w}×${probe.h}，视口 ${renderW}×${renderH}`
    if (probe.match && renderW === width && renderH === height) { converged = true; break }
    if (!exact && probe.w > 0 && probe.w === renderW && probe.h === renderH) { converged = true; break }
    const { promise, resolve: settle } = Promise.withResolvers<void>()
    setTimeout(settle, 100)
    await promise
  }
  if (!converged) throw new Error(`setViewport：窗口内容区与渲染视口 10s 内未收敛到 ${width}x${height}（${lastSize}）`)
}

export interface ElectronSession {
  app: ElectronApplication
  page: Page
  userDataDir: string
  workspaceRoot: string
  consoleErrors: string[]
  extraEnv: Record<string, string>
}

export async function launchElectronSession(
  name: string,
  options?: { viewport?: { width: number; height: number }; viewportExact?: boolean; extraEnv?: Record<string, string> }
): Promise<ElectronSession> {
  const extraEnv = options?.extraEnv ?? {}
  const userDataDir = await mkdtemp(join(tmpdir(), `ww-e2e-userdata-${name}-`))
  const workspaceRoot = await mkdtemp(join(tmpdir(), `ww-e2e-workspace-${name}-`))
  await mkdir(userDataDir, { recursive: true })
  await writeFile(join(userDataDir, 'workspace-location.json'), JSON.stringify({ root: workspaceRoot }), 'utf-8')

  let app: ElectronApplication | undefined
  try {
    app = await launchElectronApp(userDataDir, extraEnv)
    const consoleErrors: string[] = []
    const attach = (target: Page) => {
      target.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(`console.error: ${message.text()}`)
      })
      target.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}\n${error.stack ?? '(无堆栈)'}`))
    }
    const page = await app.firstWindow({ timeout: 60_000 })
    attach(page)
    app.on('window', attach)
    await page.evaluate(() => localStorage.clear()).catch(() => undefined)
    await expect.poll(async () => {
      try {
        const res = await page.evaluate(async () => await window.worldweaver.workspace.get())
        return res.ok ? res.data?.root : undefined
      } catch {
        return undefined
      }
    }, { timeout: 60_000 }).toBe(workspaceRoot)
    await setViewport(app, page, options?.viewport ?? VIEWPORT, { exact: options?.viewportExact !== false })
    await expect.poll(async () => page.locator('.ww-page, .wb-shell').count(), { timeout: 60_000 }).toBeGreaterThan(0)
    return { app, page, userDataDir, workspaceRoot, consoleErrors, extraEnv }
  } catch (e) {
    await app?.close().catch(() => undefined)
    await rmWithRetry(userDataDir).catch((err) => console.warn('[e2e] 临时 userData 清理失败:', userDataDir, err))
    await rmWithRetry(workspaceRoot).catch((err) => console.warn('[e2e] 临时工作空间清理失败:', workspaceRoot, err))
    throw e
  }
}

/** 复用同一 userData/workspace 与环境变量重启 Electron，验证真实磁盘恢复链路。 */
export async function reopenElectronSession(previous: ElectronSession): Promise<ElectronSession> {
  await closeElectronApp(previous.app)
  const app = await launchElectronApp(previous.userDataDir, previous.extraEnv)
  const consoleErrors: string[] = []
  const attach = (target: Page) => {
    target.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`console.error: ${message.text()}`)
    })
    target.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}\n${error.stack ?? '(无堆栈)'}`))
  }
  const page = await app.firstWindow({ timeout: 60_000 })
  attach(page)
  app.on('window', attach)
  await expect.poll(async () => {
    try {
      const res = await page.evaluate(async () => await window.worldweaver.workspace.get())
      return res.ok ? res.data?.root : undefined
    } catch {
      return undefined
    }
  }, { timeout: 60_000 }).toBe(previous.workspaceRoot)
  await setViewport(app, page, VIEWPORT, { exact: true })
  await expect.poll(async () => page.locator('.ww-page, .wb-shell').count(), { timeout: 60_000 }).toBeGreaterThan(0)
  return {
    app, page, userDataDir: previous.userDataDir, workspaceRoot: previous.workspaceRoot,
    consoleErrors, extraEnv: previous.extraEnv
  }
}

const ELECTRON_CLOSE_TIMEOUT_MS = 120_000
async function closeElectronApp(app: ElectronApplication): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const closed = app.close().then(() => 'closed' as const, () => 'closed' as const)
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), ELECTRON_CLOSE_TIMEOUT_MS) })
  const outcome = await Promise.race([closed, timeout])
  if (timer) clearTimeout(timer)
  if (outcome === 'closed') return
  console.warn(`[e2e] Electron 进程 ${ELECTRON_CLOSE_TIMEOUT_MS}ms 内未优雅退出，强制结束进程树`)
  const child = app.process()
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => { if (!settled) { settled = true; resolve() } }
    const killTimer = setTimeout(done, 5_000)
    child.once('exit', () => { clearTimeout(killTimer); done() })
    try {
      if (child.exitCode !== null || child.killed) { done(); return }
      if (process.platform === 'win32' && typeof child.pid === 'number') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } else {
        child.kill('SIGKILL')
      }
    } catch { done() }
  })
  throw new Error(`Electron 进程在 ${ELECTRON_CLOSE_TIMEOUT_MS}ms 内未退出（已强制结束）`)
}

export async function closeElectronSession(session: ElectronSession | undefined): Promise<void> {
  if (!session) return
  await closeElectronApp(session.app)
  await rmWithRetry(session.userDataDir).catch((err) => console.warn('[e2e] 临时 userData 清理失败:', session.userDataDir, err))
  await rmWithRetry(session.workspaceRoot).catch((err) => console.warn('[e2e] 临时工作空间清理失败:', session.workspaceRoot, err))
  if (session.consoleErrors.length) throw new Error(`渲染进程控制台异常:\n${session.consoleErrors.join('\n')}`)
}

export async function navigateTo(page: Page, hash: string): Promise<void> {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`
  await page.evaluate((h) => { window.location.hash = h }, normalized)
  await page.waitForFunction((expected) => window.location.hash === expected, normalized, { timeout: 60_000 })
}

export async function getIpcChannels(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(async ({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<unknown, unknown> })._invokeHandlers
    if (!handlers) throw new Error('Electron ipcMain._invokeHandlers 不可用')
    return Array.from(handlers.keys()).map(String).filter((c) => c.startsWith('ww:'))
  })
}
