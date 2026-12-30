// 类型化 IPC 处理器：唯一白名单入口，返回统一 IpcResult 信封。
import { ipcMain, dialog, BrowserWindow } from 'electron'
import { join } from 'node:path'
import {
  IPC,
  type AdvancePayload, type ChapterPayload, type CharacterUpdatePayload, type ConfigPayload, type DivinePayload,
  type FastForwardPayload, type LiveSpeedPayload, type LiveStartPayload,
  type ParseCharactersPayload, type RenamePayload, type RewindPayload,
  type SnapshotPayload, type TitlebarOverlayPayload, type WorldIdPayload
} from '../../shared/ipc-channels'
import type { IpcResult } from '../../shared/schema'
import { SimulationOrchestrator, type PushEvent } from '../simulation/orchestrator'
import { getWorkspaceRoot, setWorkspaceRoot } from '../storage/locations'
import { writeTextFileAtomic, readJsonFile } from '../storage/atomic'
import { getPublicModelSettings, saveModelSettings, getGateway, refreshGateway } from '../agent/model-gateway'
import { McpHttpServer } from '../mcp/server'
import { createMcpBackend } from '../mcp/adapter'
import { loadMcpSettings, saveMcpSettings, toMcpUiSettings, type McpSettings, type McpUiSettings, type McpStatusPush } from '../mcp/settings'
import { MCP_TOOLS } from '../mcp/tools'

export type { McpStatusPush }

function ok<T>(data?: T): IpcResult<T> {
  return { ok: true, data }
}
function err(error: unknown): IpcResult<never> {
  return { ok: false, error: error instanceof Error ? error.message : String(error) }
}

export function broadcastPush(event: PushEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.PUSH, event)
  }
}

export class IpcController {
  private orchestrator: SimulationOrchestrator | null = null
  private mcpSettings: McpSettings = { enabled: false, host: '127.0.0.1', port: 3939, requireAuth: true, token: '' }
  private mcpServer: McpHttpServer | null = null
  private mcpStatusError?: string

  async start(): Promise<void> {
    const root = await getWorkspaceRoot()
    await this.bind(root)
    this.register()
    const loaded = await loadMcpSettings()
    this.mcpSettings = loaded.settings
    if (loaded.warning) console.warn('[WorldWeaver MCP]', loaded.warning)
    await this.applyMcpSettings()
  }

  private async bind(root: string): Promise<void> {
    await this.orchestrator?.dispose()
    this.orchestrator = new SimulationOrchestrator(root, broadcastPush)
    await this.orchestrator.init()
  }

  private get orchestra(): SimulationOrchestrator {
    if (!this.orchestrator) throw new Error('工作空间尚未初始化')
    return this.orchestrator
  }

  private register(): void {
    const handle = (channel: string, fn: (payload: any) => Promise<unknown> | unknown) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (_event, payload: any) => {
        try {
          return ok(await fn(payload))
        } catch (error) {
          return err(error)
        }
      })
    }

    handle(IPC.WORKSPACE_GET, async () => this.orchestra.getWorkspaceInfo())
    handle(IPC.WORKSPACE_PICK, async () => {
      const res = await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择 WorldWeaver 工作空间' })
      if (res.canceled || !res.filePaths[0]) return null
      const root = res.filePaths[0]
      await setWorkspaceRoot(root)
      await this.bind(root)
      return this.orchestra.getWorkspaceInfo()
    })

    handle(IPC.SETTINGS_GET, async () => getPublicModelSettings())
    handle(IPC.SETTINGS_SAVE, async (payload: Record<string, unknown>) => saveModelSettings(payload as never))
    handle(IPC.MODEL_TEST, async () => {
      await refreshGateway()
      return getGateway().testConnection()
    })

    handle(IPC.WORLDS_LIST, () => this.orchestra.listWorlds())
    handle(IPC.WORLDS_CREATE, (payload: Parameters<SimulationOrchestrator['createWorld']>[0]) => this.orchestra.createWorld(payload))
    handle(IPC.WORLDS_GET, (payload: WorldIdPayload) => this.orchestra.loadWorld(payload.worldId))
    handle(IPC.WORLDS_RENAME, (payload: RenamePayload) => this.orchestra.renameWorld(payload.worldId, payload.name))
    handle(IPC.WORLDS_DELETE, (payload: WorldIdPayload) => this.orchestra.deleteWorld(payload.worldId))
    handle(IPC.WORLDS_ADVANCE, (payload: AdvancePayload) => this.orchestra.advance(payload.worldId, payload.years ?? 1))
    handle(IPC.WORLDS_FAST_FORWARD, (payload: FastForwardPayload) => this.orchestra.fastForward(payload.worldId, payload.targetYear))
    handle(IPC.WORLDS_PAUSE, (payload: WorldIdPayload) => { this.orchestra.pause(payload.worldId); return true })
    handle(IPC.WORLDS_CANCEL, (payload: WorldIdPayload) => { this.orchestra.cancel(payload.worldId); return true })
    handle(IPC.WORLDS_REWIND, (payload: RewindPayload) => this.orchestra.rewind(payload.worldId, payload.targetYear, { rerollToFrontier: payload.rerollToFrontier }))
    handle(IPC.WORLDS_DIVINE, (payload: DivinePayload) => this.orchestra.enqueueDivine(payload.worldId, payload.text))
    handle(IPC.WORLDS_CONFIG, (payload: ConfigPayload) => this.orchestra.updateConfig(payload.worldId, payload.config ?? {}))
    handle(IPC.WORLDS_CHARACTER_UPDATE, (payload: CharacterUpdatePayload) =>
      this.orchestra.updateCharacter(payload.worldId, payload.characterId, payload.patch as never))
    handle(IPC.WORLDS_STATUS, (payload: WorldIdPayload) => this.orchestra.getRunStatus(payload.worldId))
    handle(IPC.WORLDS_SNAPSHOT, (payload: SnapshotPayload) => this.orchestra.getSnapshot(payload.worldId, payload.year))
    handle(IPC.WORLDS_CHRONICLE, (payload: WorldIdPayload & { options?: Parameters<SimulationOrchestrator['exportChronicle']>[1] }) =>
      this.orchestra.exportChronicle(payload.worldId, payload.options ?? {}))
    handle(IPC.WORLDS_CHAPTER, (payload: ChapterPayload) => this.orchestra.generateChapter(payload.worldId, payload))
    handle(IPC.WORLDS_PARSE_CHARACTERS, (payload: ParseCharactersPayload) => this.orchestra.parseCharacterTexts(payload.texts ?? []))
    handle(IPC.LIVE_START, (payload: LiveStartPayload) => this.orchestra.startLive(payload.worldId, payload.speed))
    handle(IPC.LIVE_PAUSE, (payload: WorldIdPayload) => this.orchestra.pauseLive(payload.worldId))
    handle(IPC.LIVE_SPEED, (payload: LiveSpeedPayload) => this.orchestra.setLiveSpeed(payload.worldId, payload.speed))
    handle(IPC.LIVE_VIEW, (payload: WorldIdPayload) => this.orchestra.getLiveView(payload.worldId))
    handle(IPC.WORLDS_EXPORT, async (payload: WorldIdPayload) => {
      const bundle = await this.orchestra.exportWorld(payload.worldId)
      const project = bundle.project as { name?: string }
      const res = await dialog.showSaveDialog({
        title: '导出世界包',
        defaultPath: join(await getWorkspaceRoot(), `${project.name ?? 'world'}.worldweaver.json`),
        filters: [{ name: 'WorldWeaver 世界包', extensions: ['json'] }]
      })
      if (res.canceled || !res.filePath) return { canceled: true }
      await writeTextFileAtomic(res.filePath, JSON.stringify(bundle, null, 2))
      return { canceled: false, filePath: res.filePath }
    })
    handle(IPC.WORLDS_IMPORT, async () => {
      const res = await dialog.showOpenDialog({
        title: '导入世界包',
        properties: ['openFile'],
        filters: [{ name: 'WorldWeaver 世界包', extensions: ['json'] }]
      })
      if (res.canceled || !res.filePaths[0]) return { canceled: true }
      const payload = await readJsonFile<unknown>(res.filePaths[0])
      const id = await this.orchestra.importWorld(payload)
      return { canceled: false, worldId: id }
    })

    handle(IPC.MCP_SETTINGS_GET, () => this.getMcpUiSettings())
    handle(IPC.MCP_SETTINGS_SAVE, (payload: Record<string, unknown>) => this.updateMcpSettings(payload ?? {}))
    handle(IPC.MCP_TOKEN_REGENERATE, () => this.updateMcpSettings({ regenerateToken: true }))

    // 自定义标题栏：渲染层按当前明暗主题同步 Windows 覆盖按钮配色（仅 win32 生效）。
    handle(IPC.TITLEBAR_SET_OVERLAY, async (payload: TitlebarOverlayPayload | undefined) => {
      if (process.platform !== 'win32') return false
      const win = BrowserWindow.getAllWindows()[0]
      if (!win || win.isDestroyed()) return false
      const options: { color?: string; symbolColor?: string; height?: number } = {}
      if (payload?.color) options.color = payload.color
      if (payload?.symbolColor) options.symbolColor = payload.symbolColor
      if (typeof payload?.height === 'number') options.height = payload.height
      win.setTitleBarOverlay(options)
      return true
    })
  }

  // ==================== 开放 HTTP MCP 服务 ====================

  private mcpBackend() {
    return createMcpBackend(() => this.orchestra)
  }

  private getMcpUiSettings(): McpUiSettings {
    const runtime = {
      running: this.mcpServer?.running ?? false,
      port: this.mcpServer?.port,
      error: this.mcpStatusError
    }
    return toMcpUiSettings(this.mcpSettings, runtime)
  }

  private async applyMcpSettings(): Promise<void> {
    await this.mcpServer?.stop()
    this.mcpServer = null
    this.mcpStatusError = undefined
    if (this.mcpSettings.enabled) {
      if (this.mcpSettings.requireAuth && !this.mcpSettings.token) {
        // 令牌解密失败时绝不能以空令牌启动鉴权服务，否则 requireAuth 形同虚设
        this.mcpStatusError = 'MCP 令牌读取失败，请重新生成令牌后重试。'
        console.error('[WorldWeaver MCP] 启动失败:', this.mcpStatusError)
      } else {
        try {
          const server = new McpHttpServer({
            host: this.mcpSettings.host === 'localhost' ? '127.0.0.1' : this.mcpSettings.host,
            port: this.mcpSettings.port,
            token: this.mcpSettings.token,
            requireAuth: this.mcpSettings.requireAuth,
            backend: this.mcpBackend()
          })
          await server.start()
          this.mcpServer = server
          console.info(`[WorldWeaver MCP] HTTP 服务已启动：${this.getMcpUiSettings().endpoint}（${MCP_TOOLS.length} 个工具）`)
        } catch (err) {
          this.mcpStatusError = err instanceof Error ? err.message : String(err)
          console.error('[WorldWeaver MCP] 启动失败:', this.mcpStatusError)
        }
      }
    }
    const { token: _token, ...status } = this.getMcpUiSettings()
    broadcastPush({ type: 'mcp:status', status })
  }

  private async updateMcpSettings(input: Record<string, unknown>): Promise<McpUiSettings> {
    this.mcpSettings = await saveMcpSettings(input as never)
    await this.applyMcpSettings()
    return this.getMcpUiSettings()
  }

  async stop(): Promise<void> {
    await this.mcpServer?.stop()
    this.mcpServer = null
    await this.orchestrator?.dispose()
    this.orchestrator = null
    for (const channel of Object.values(IPC)) ipcMain.removeHandler(channel)
  }
}
