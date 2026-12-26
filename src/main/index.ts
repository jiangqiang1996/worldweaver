// Electron 主进程入口：单实例锁、窗口、安全策略与 IPC 生命周期。
import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { refreshGateway } from './agent/model-gateway'
import { IpcController } from './ipc/handlers'

// 自愈清理 ELECTRON_RUN_AS_NODE：宿主环境若带该变量启动，Electron 会把入口当纯 Node 脚本执行，
// 导致 "electron" 内置模块无命名导出而启动即崩。本进程是 GUI 桌面应用，引导最早期清掉。
if (process.env.ELECTRON_RUN_AS_NODE) delete process.env.ELECTRON_RUN_AS_NODE

const controller = new IpcController()
let mainWindow: BrowserWindow | null = null

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    await refreshGateway()
    await controller.start()
    await createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow()
    })
  }).catch((err) => {
    console.error('[WorldWeaver] 启动失败:', err)
    app.quit()
  })
}

async function createWindow(): Promise<void> {
  const preload = join(__dirname, '../preload/index.cjs')
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    title: '世界织者 WorldWeaver',
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => { mainWindow = null })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    await mainWindow.loadURL(devUrl)
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void controller.stop()
})
