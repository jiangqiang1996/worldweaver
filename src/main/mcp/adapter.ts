// 把主进程编排器能力适配为 MCP 后端端口；主进程 IPC 与集成测试共用同一份适配器。
import { getPublicModelSettings, saveModelSettings, getGateway, refreshGateway } from '../agent/model-gateway'
import type { SimulationOrchestrator } from '../simulation/orchestrator'
import type { McpBackend } from './tools'

export interface McpBackendHost {
  orchestra(): SimulationOrchestrator
  getMcpStatus(): Record<string, unknown>
}

export function createMcpBackend(host: McpBackendHost): McpBackend {
  return {
    getWorkspaceInfo: () => host.orchestra().getWorkspaceInfo(),
    getPublicModelSettings,
    saveModelSettings: (payload) => saveModelSettings(payload as never),
    testModel: async () => { await refreshGateway(); return getGateway().testConnection() },
    listWorlds: () => host.orchestra().listWorlds(),
    loadWorld: (worldId) => host.orchestra().loadWorld(worldId),
    createWorld: (input) => host.orchestra().createWorld(input),
    renameWorld: (worldId, name) => host.orchestra().renameWorld(worldId, name),
    deleteWorld: (worldId) => host.orchestra().deleteWorld(worldId),
    advance: (worldId, years) => host.orchestra().advance(worldId, years),
    fastForward: (worldId, targetYear) => host.orchestra().fastForward(worldId, targetYear),
    pause: (worldId) => { host.orchestra().pause(worldId); return true },
    cancel: (worldId) => { host.orchestra().cancel(worldId); return true },
    rewind: (worldId, targetYear, opts) => host.orchestra().rewind(worldId, targetYear, opts),
    enqueueDivine: (worldId, text) => host.orchestra().enqueueDivine(worldId, text),
    updateConfig: (worldId, patch) => host.orchestra().updateConfig(worldId, patch as never),
    getRunStatus: (worldId) => host.orchestra().getRunStatus(worldId),
    getSnapshot: (worldId, year) => host.orchestra().getSnapshot(worldId, year),
    exportChronicle: (worldId, opts) => host.orchestra().exportChronicle(worldId, opts),
    generateChapter: (worldId, opts) => host.orchestra().generateChapter(worldId, opts),
    parseCharacterTexts: (raws) => host.orchestra().parseCharacterTexts(raws),
    exportWorld: (worldId) => host.orchestra().exportWorld(worldId),
    importWorld: (payload) => host.orchestra().importWorld(payload),
    startLive: (worldId, speed) => host.orchestra().startLive(worldId, speed),
    pauseLive: (worldId) => host.orchestra().pauseLive(worldId),
    setLiveSpeed: (worldId, speed) => host.orchestra().setLiveSpeed(worldId, speed),
    getLiveView: (worldId) => host.orchestra().getLiveView(worldId),
    stopLive: (worldId) => { void host.orchestra().stopLive(worldId); return true },
    getMcpStatus: () => host.getMcpStatus()
  }
}
