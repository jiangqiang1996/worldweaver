// 把主进程编排器能力适配为 MCP 后端端口；主进程 IPC 与集成测试共用同一份适配器。
import type { SimulationOrchestrator } from '../simulation/orchestrator'
import type { McpBackend } from './tools'

export function createMcpBackend(orchestra: () => SimulationOrchestrator): McpBackend {
  return {
    listWorlds: () => orchestra().listWorlds(),
    loadWorld: (worldId) => orchestra().loadWorld(worldId),
    createWorld: (input) => orchestra().createWorld(input),
    renameWorld: (worldId, name) => orchestra().renameWorld(worldId, name),
    deleteWorld: (worldId) => orchestra().deleteWorld(worldId),
    advance: (worldId, years) => orchestra().advance(worldId, years),
    fastForward: (worldId, targetYear) => orchestra().fastForward(worldId, targetYear),
    pause: (worldId) => { orchestra().pause(worldId); return true },
    cancel: (worldId) => { orchestra().cancel(worldId); return true },
    rewind: (worldId, targetYear, opts) => orchestra().rewind(worldId, targetYear, opts),
    enqueueDivine: (worldId, text) => orchestra().enqueueDivine(worldId, text),
    updateConfig: (worldId, patch) => orchestra().updateConfig(worldId, patch as never),
    updateCharacter: (worldId, characterId, patch) => orchestra().updateCharacter(worldId, characterId, patch as never),
    getRunStatus: (worldId) => orchestra().getRunStatus(worldId),
    getSnapshot: (worldId, year) => orchestra().getSnapshot(worldId, year),
    exportChronicle: (worldId, opts) => orchestra().exportChronicle(worldId, opts),
    generateChapter: (worldId, opts) => orchestra().generateChapter(worldId, opts),
    parseCharacterTexts: (raws) => orchestra().parseCharacterTexts(raws),
    exportWorld: (worldId) => orchestra().exportWorld(worldId),
    importWorld: (payload) => orchestra().importWorld(payload),
    startLive: (worldId, speed) => orchestra().startLive(worldId, speed),
    pauseLive: (worldId) => orchestra().pauseLive(worldId),
    setLiveSpeed: (worldId, speed) => orchestra().setLiveSpeed(worldId, speed),
    getLiveView: (worldId) => orchestra().getLiveView(worldId),
    stopLive: (worldId) => orchestra().stopLive(worldId)
  }
}
