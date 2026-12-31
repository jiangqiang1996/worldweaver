// 从 docs/icon.html 渲染 WorldWeaver 应用图标，并生成跨平台的 PNG / ICO / ICNS 资源。
// 用法：node scripts/pack/generate-icon.mjs
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const htmlPath = join(root, 'docs', 'icon.html')
const buildDir = join(root, 'build')
const rendererPublicDir = join(root, 'src', 'renderer', 'public')
const helperPath = join(root, 'scripts', 'pack', 'icon-render-helper.cjs')
const electronBin = join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')

const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
// ICNS 类型码 → 像素边长（PNG 载荷，macOS 10.5+ 支持）
const ICNS_ENTRIES = [
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic08', 256],
  ['ic09', 512],
  ['ic10', 1024]
]

function buildIco(pngs) {
  const count = pngs.length
  const header = Buffer.alloc(6 + count * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  let offset = header.length
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + i * 16
    header.writeUInt8(size === 256 ? 0 : size, e)
    header.writeUInt8(size === 256 ? 0 : size, e + 1)
    header.writeUInt8(0, e + 2)
    header.writeUInt8(0, e + 3)
    header.writeUInt16LE(1, e + 4)
    header.writeUInt16LE(32, e + 6)
    header.writeUInt32LE(data.length, e + 8)
    header.writeUInt32LE(offset, e + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...pngs.map((p) => p.data)])
}

function buildIcns(pngs) {
  const bySize = new Map(pngs.map((p) => [p.size, p.data]))
  const chunks = ICNS_ENTRIES.map(([type, size]) => {
    const data = bySize.get(size)
    if (!data) throw new Error(`缺少 ICNS 所需尺寸 ${size}px`)
    const chunk = Buffer.alloc(8 + data.length)
    chunk.write(type, 0, 4, 'ascii')
    chunk.writeUInt32BE(chunk.length, 4)
    data.copy(chunk, 8)
    return chunk
  })
  const total = 8 + chunks.reduce((sum, c) => sum + c.length, 0)
  const header = Buffer.alloc(8)
  header.write('icns', 0, 4, 'ascii')
  header.writeUInt32BE(total, 4)
  return Buffer.concat([header, ...chunks])
}

function extractStandaloneSvg(html) {
  const match = html.match(/<symbol id="ww-icon"[^>]*>([\s\S]*?)<\/symbol>/)
  if (!match) throw new Error('docs/icon.html 中未找到 #ww-icon 符号定义')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${match[1]}</svg>\n`
}

async function main() {
  const html = await readFile(htmlPath, 'utf-8')
  const tmp = await mkdtemp(join(tmpdir(), 'ww-icon-'))
  try {
    const env = {
      ...process.env,
      WW_ICON_HTML: htmlPath,
      WW_ICON_SIZES: JSON.stringify(SIZES),
      WW_ICON_OUT: tmp
    }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electronBin, [helperPath], { env, stdio: 'inherit', cwd: root })
    if (result.status !== 0) throw new Error(`Electron 渲染失败，退出码 ${result.status}`)

    const pngs = []
    for (const size of SIZES) {
      const data = await readFile(join(tmp, `${size}.png`))
      // PNG IHDR 校验：确保截图尺寸与预期一致，避免空窗口/缩放误差
      if (data.length < 24 || data.readUInt32BE(16) !== size || data.readUInt32BE(20) !== size) {
        throw new Error(`${size}px PNG 尺寸校验失败`)
      }
      pngs.push({ size, data })
    }
    const bySize = new Map(pngs.map((p) => [p.size, p.data]))

    await mkdir(buildDir, { recursive: true })
    await mkdir(rendererPublicDir, { recursive: true })
    await writeFile(join(buildDir, 'icon.png'), bySize.get(512))
    await writeFile(join(buildDir, 'icon.ico'), buildIco(pngs.filter((p) => ICO_SIZES.includes(p.size))))
    await writeFile(join(buildDir, 'icon.icns'), buildIcns(pngs))
    await writeFile(join(buildDir, 'icon.svg'), extractStandaloneSvg(html))
    await writeFile(join(rendererPublicDir, 'icon.png'), bySize.get(256))
    console.log('[icon] 已生成 build/icon.{png,ico,icns,svg} 与 src/renderer/public/icon.png')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

await main()
