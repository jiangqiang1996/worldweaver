// 由 Electron 主进程加载 docs/icon.html?render=<size>，渲染标准版与紧凑版母版，
// 再通过 nativeImage.resize 生成各尺寸透明 PNG。仅作为 generate-icon.mjs 的内部渲染器。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

if (process.env.ELECTRON_RUN_AS_NODE) delete process.env.ELECTRON_RUN_AS_NODE
app.commandLine.appendSwitch('disable-gpu')

const MASTER = 1024

async function capture(win, htmlUrl, query, outPath) {
  await win.loadURL(`${htmlUrl}?${query}`)
  await win.webContents.executeJavaScript(
    'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
  )
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: MASTER, height: MASTER })
  const { width, height } = image.getSize()
  if (width !== MASTER || height !== MASTER) {
    throw new Error(`母版截图尺寸异常：${width}x${height}，期望 ${MASTER}x${MASTER}`)
  }
  fs.writeFileSync(outPath, image.toPNG())
  return image
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: MASTER,
    height: MASTER,
    useContentSize: true,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  })
  try {
    const htmlUrl = pathToFileURL(process.env.WW_ICON_HTML).href
    const outDir = process.env.WW_ICON_OUT
    const sizes = JSON.parse(process.env.WW_ICON_SIZES)

    // 标准版（完整细框 + 印章纹）与紧凑版（≤32px 去细框/印纹）
    const full = await capture(win, htmlUrl, 'render=512', path.join(outDir, 'master-full.png'))
    const compact = await capture(win, htmlUrl, 'render=16', path.join(outDir, 'master-compact.png'))
    for (const size of sizes) {
      const base = size < 33 ? compact : full
      const resized = size === MASTER ? base : base.resize({ width: size, height: size, quality: 'best' })
      fs.writeFileSync(path.join(outDir, `${size}.png`), resized.toPNG())
    }
    app.exit(0)
  } catch (err) {
    console.error('[icon-render] 渲染失败:', err)
    app.exit(1)
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
})
