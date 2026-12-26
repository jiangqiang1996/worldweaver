// 类型化 IPC 处理器：唯一白名单入口，返回统一 IpcResult 信封。
import { ipcMain, dialog, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc-channels'
import type { IpcResult } from '../../shared/schema'
import { SimulationOrchestrator, type PushEvent } from '../simulation/orchestrator'
import { getWorkspaceRoot, setWorkspaceRoot } from '../storage/locations'
import { writeTextFileAtomic, readJsonFile } from '../storage/atomic'
import { getPublicModelSettings, saveModelSettings, getGateway, refreshGateway } from '../agent/model-gateway'
import { McpHttpServer } from '../mcp/server'
import { loadMcpSettings, saveMcpSettings, toMcpUiSettings, type McpSettings, type McpUiSettings } from '../mcp/settings'
import { MCP_TOOLS } from '../mcp/tools'
import type { McpBackend } from '../mcp/tools'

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
    handle(IPC.WORLDS_CREATE, (payload: any) => this.orchestra.createWorld(payload))
    handle(IPC.WORLDS_GET, (payload: any) => this.orchestra.loadWorld(payload.worldId))
    handle(IPC.WORLDS_RENAME, (payload: any) => this.orchestra.renameWorld(payload.worldId, payload.name))
    handle(IPC.WORLDS_DELETE, (payload: any) => this.orchestra.deleteWorld(payload.worldId))
    handle(IPC.WORLDS_ADVANCE, (payload: any) => this.orchestra.advance(payload.worldId, payload.years ?? 1))
    handle(IPC.WORLDS_STEP, (payload: any) => this.orchestra.advance(payload.worldId, 1))
    handle(IPC.WORLDS_FAST_FORWARD, (payload: any) => this.orchestra.fastForward(payload.worldId, payload.targetYear))
    handle(IPC.WORLDS_PAUSE, (payload: any) => { this.orchestra.pause(payload.worldId); return true })
    handle(IPC.WORLDS_CANCEL, (payload: any) => { this.orchestra.cancel(payload.worldId); return true })
    handle(IPC.WORLDS_REWIND, (payload: any) => this.orchestra.rewind(payload.worldId, payload.targetYear, { rerollToFrontier: payload.rerollToFrontier }))
    handle(IPC.WORLDS_DIVINE, (payload: any) => this.orchestra.enqueueDivine(payload.worldId, payload.text))
    handle(IPC.WORLDS_CONFIG, (payload: any) => this.orchestra.updateConfig(payload.worldId, payload.config ?? {}))
    handle(IPC.WORLDS_STATUS, (payload: any) => this.orchestra.getRunStatus(payload.worldId))
    handle(IPC.WORLDS_SNAPSHOT, (payload: any) => this.orchestra.getSnapshot(payload.worldId, payload.year))
    handle(IPC.WORLDS_CHRONICLE, (payload: any) => this.orchestra.exportChronicle(payload.worldId, payload.options ?? {}))
    handle(IPC.WORLDS_CHAPTER, (payload: any) => this.orchestra.generateChapter(payload.worldId, payload))
    handle(IPC.WORLDS_PARSE_CHARACTERS, (payload: any) => this.orchestra.parseCharacterTexts(payload.texts ?? []))
    handle(IPC.LIVE_START, (payload: any) => this.orchestra.startLive(payload.worldId, payload.speed))
    handle(IPC.LIVE_PAUSE, (payload: any) => this.orchestra.pauseLive(payload.worldId))
    handle(IPC.LIVE_SPEED, (payload: any) => this.orchestra.setLiveSpeed(payload.worldId, payload.speed))
    handle(IPC.LIVE_VIEW, (payload: any) => this.orchestra.getLiveView(payload.worldId))
    handle(IPC.LIVE_STOP, (payload: any) => { void this.orchestra.stopLive(payload.worldId); return true })
    handle(IPC.WORLDS_EXPORT, async (payload: any) => {
      const bundle = await this.orchestra.exportWorld(payload.worldId)
      const res = await dialog.showSaveDialog({
        title: '导出世界包',
        defaultPath: join(await getWorkspaceRoot(), `${String((bundle.project as any)?.name ?? 'world')}.worldweaver.json`),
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
  }

  // ==================== 开放 HTTP MCP 服务 ====================

  private mcpBackend(): McpBackend {
    return {
      getWorkspaceInfo: () => this.orchestra.getWorkspaceInfo(),
      getPublicModelSettings,
      saveModelSettings: (payload) => saveModelSettings(payload as never),
      testModel: async () => { await refreshGateway(); return getGateway().testConnection() },
      listWorlds: () => this.orchestra.listWorlds(),
      loadWorld: (worldId) => this.orchestra.loadWorld(worldId),
      createWorld: (input) => this.orchestra.createWorld(input),
      renameWorld: (worldId, name) => this.orchestra.renameWorld(worldId, name),
      deleteWorld: (worldId) => this.orchestra.deleteWorld(worldId),
      advance: (worldId, years) => this.orchestra.advance(worldId, years),
      fastForward: (worldId, targetYear) => this.orchestra.fastForward(worldId, targetYear),
      pause: (worldId) => { this.orchestra.pause(worldId); return true },
      cancel: (worldId) => { this.orchestra.cancel(worldId); return true },
      rewind: (worldId, targetYear, opts) => this.orchestra.rewind(worldId, targetYear, opts),
      enqueueDivine: (worldId, text) => this.orchestra.enqueueDivine(worldId, text),
      updateConfig: (worldId, patch) => this.orchestra.updateConfig(worldId, patch as never),
      getRunStatus: (worldId) => this.orchestra.getRunStatus(worldId),
      getSnapshot: (worldId, year) => this.orchestra.getSnapshot(worldId, year),
      exportChronicle: (worldId, opts) => this.orchestra.exportChronicle(worldId, opts),
      generateChapter: (worldId, opts) => this.orchestra.generateChapter(worldId, opts),
      parseCharacterTexts: (raws) => this.orchestra.parseCharacterTexts(raws),
      exportWorld: (worldId) => this.orchestra.exportWorld(worldId),
      importWorld: (payload) => this.orchestra.importWorld(payload),
      startLive: (worldId, speed) => this.orchestra.startLive(worldId, speed),
      pauseLive: (worldId) => this.orchestra.pauseLive(worldId),
      setLiveSpeed: (worldId, speed) => this.orchestra.setLiveSpeed(worldId, speed),
      getLiveView: (worldId) => this.orchestra.getLiveView(worldId),
      stopLive: (worldId) => { void this.orchestra.stopLive(worldId); return true },
      getMcpStatus: () => {
        const { token: _token, ...status } = this.getMcpUiSettings()
        return { ...status, tools: MCP_TOOLS.length }
      }
    }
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
      try {
        const server = new McpHttpServer({
          host: this.mcpSettings.host === 'localhost' ? '127.0.0.1' : this.mcpSettings.host,
          port: this.mcpSettings.port,
          token: this.mcpSettings.token,
          requireAuth: this.mcpSettings.requireAuth,
          backend: this.mcpBackend(),
          legacySse: true
        })
        await server.start()
        this.mcpServer = server
        console.info(`[WorldWeaver MCP] HTTP 服务已启动：${this.getMcpUiSettings().endpoint}（${MCP_TOOLS.length} 个工具）`)
      } catch (err) {
        this.mcpStatusError = err instanceof Error ? err.message : String(err)
        console.error('[WorldWeaver MCP] 启动失败:', this.mcpStatusError)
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
