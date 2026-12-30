// 全平台打包驱动（参考 ink-mind）：build → electron-builder，按 pack.config.json 的平台/口味矩阵展开目标。
// 用法：node scripts/pack/dist.mjs [win|mac|linux|all] [all|setup|portable|zip] [--arch=x64] [--target=zip] [--dir] [--fresh]
//   平台缺省 = win；产物缺省 = Windows x64 zip（未显式给口味/目标时只出 `win zip --arch=x64`）。
//   --dir 显式只产出免安装目录（win-unpacked / mac* / linux-unpacked，按宿主架构）。
//   --arch / --target 从 pack.config.json 的 archFlags 与该口味目标清单里取子集（缺省 = 全量），
//   合法值校验在昂贵构建之前完成；--dir 按宿主架构产出单架构目录，与 --arch 互斥。
//   --fresh 跳过 electron-vite build 以外的缓存（当前不缓存构建；保留参数与 ink-mind 口径一致）。
// 宿主限制降级：mac 的 dmg/zip 均依赖 macOS 宿主、linux AppImage 依赖 linux 宿主，异宿主自动剔除并记日志。
// 无签名策略：不配置任何代码签名证书，macOS 仅 ad-hoc 重签（identity=-）以保证修改 app 包后可正常运行。
// 全程输出 tee 到 logs/dist-<时间戳>.log（日志落盘，出问题凭日志定位）。
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { once } from 'node:events'

const osPlatform = () => process.platform

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const CONFIG_PATH = join(ROOT, 'pack.config.json')

if (!existsSync(CONFIG_PATH)) {
  console.error('[dist] 缺少 pack.config.json，无法读取平台矩阵')
  process.exit(1)
}
let config
try {
  config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
} catch (err) {
  console.error(`[dist] pack.config.json 解析失败：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
if (!config || typeof config !== 'object' || !config.platforms || typeof config.platforms !== 'object') {
  console.error('[dist] pack.config.json 缺少 platforms 对象，无法展开平台矩阵')
  process.exit(1)
}

// ---------- 参数解析 ----------
const args = process.argv.slice(2)
const fresh = args.includes('--fresh')
const flagValueIndexes = new Set()
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if ((arg === '--arch' || arg === '--target') && index + 1 < args.length && !args[index + 1].startsWith('--')) {
    flagValueIndexes.add(index + 1)
  }
}
const positional = args.filter((a, index) => !a.startsWith('--') && a !== 'dir' && !flagValueIndexes.has(index))
const platformArg = positional[0] ?? 'win'
const flavor = positional[1] ?? 'all'

const flagList = (name) => {
  const eq = args.find((a) => a.startsWith(`--${name}=`))
  const flag = eq ?? args.find((a) => a === `--${name}`)
  if (flag === undefined) return null
  const raw = eq !== undefined
    ? eq.slice(name.length + 3)
    : args[args.indexOf(flag) + 1] ?? ''
  if (!raw || raw.startsWith('--')) {
    console.error(`[dist] --${name} 未给出取值（如 --${name}=x64）`)
    process.exit(1)
  }
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean)
  if (!list.length) {
    console.error(`[dist] --${name} 取值非法（如 --${name}=x64）`)
    process.exit(1)
  }
  return list
}
const archFilter = flagList('arch')
const targetFilter = flagList('target')
const explicitDir = args.includes('--dir') || args.includes('dir')
const flavorExplicit = positional.length >= 2
const defaultZip = !explicitDir && !flavorExplicit && targetFilter === null
const dirOnly = explicitDir
const effectiveFlavor = defaultZip ? 'zip' : flavor
const effectiveArchFilter = dirOnly ? null : (archFilter ?? (flavorExplicit ? null : ['x64']))

if (explicitDir && (flavorExplicit || targetFilter !== null)) {
  console.error('[dist] --dir 与口味/目标互斥：--dir 只产出免安装目录；要指定产物请去掉 --dir 并显式给出目标（如 --target=zip）')
  process.exit(1)
}
if (dirOnly && archFilter) {
  console.error('[dist] --dir 与 --arch 互斥：--dir 按宿主架构产出单个免安装目录，请去掉 --arch')
  process.exit(1)
}

const platforms =
  platformArg === 'all' ? Object.keys(config.platforms) : platformArg.split(',')
for (const p of platforms) {
  const entry = config.platforms[p]
  if (!entry || typeof entry !== 'object') {
    console.error(`[dist] 平台 "${p}" 的 pack.config.json 条目无效（应为对象），可选：${Object.keys(config.platforms).join(' | ')} | all | dir`)
    process.exit(1)
  }
  if (!entry.flavors || typeof entry.flavors !== 'object') {
    console.error(`[dist] 平台 ${p} 缺少 flavors 配置（pack.config.json 结构损坏）`)
    process.exit(1)
  }
  if (!Array.isArray(entry.archFlags)) {
    console.error(`[dist] 平台 ${p} 的 archFlags 无效（应为数组，pack.config.json 结构损坏）`)
    process.exit(1)
  }
  for (const [flavorName, targets] of Object.entries(entry.flavors)) {
    if (!Array.isArray(targets)) {
      console.error(`[dist] 平台 ${p} 的口味 "${flavorName}" 目标清单无效（应为数组，pack.config.json 结构损坏）`)
      process.exit(1)
    }
  }
}
// 口味/架构/目标前置校验：错误参数在昂贵构建前失败
if (!dirOnly) {
  for (const p of platforms) {
    const entry = config.platforms[p]
    if (!entry.flavors[effectiveFlavor]) {
      console.error(`[dist] 平台 ${p} 无口味 "${effectiveFlavor}"，可选：${Object.keys(entry.flavors).join(' | ')}`)
      process.exit(1)
    }
    if (targetFilter) {
      const allowed = entry.flavors[effectiveFlavor]
      const unknown = targetFilter.filter((t) => !allowed.includes(t))
      if (unknown.length) {
        console.error(
          `[dist] 平台 ${p} 口味 ${effectiveFlavor} 无目标 ${unknown.join(' | ')}，可选：${allowed.join(' | ') || '无'}`,
        )
        process.exit(1)
      }
    }
    if (effectiveArchFilter) {
      const allowed = entry.archFlags.map((f) => f.replace(/^--/, ''))
      const unknown = effectiveArchFilter.filter((a) => !allowed.includes(a))
      if (unknown.length) {
        console.error(`[dist] 平台 ${p} 无架构 ${unknown.join(' | ')}，可选：${allowed.join(' | ')}`)
        process.exit(1)
      }
    }
  }
}

// ---------- 日志落盘 ----------
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const logDir = join(ROOT, config.logDir ?? 'logs')
await mkdir(logDir, { recursive: true })
const logPath = join(logDir, `dist-${stamp}.log`)
const logStream = createWriteStream(logPath, { flags: 'a' })
logStream.on('error', (err) => {
  console.error(`[dist] 日志写入失败：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
function log(line) {
  console.log(line)
  logStream.write(line + '\n')
}

log(
  `[dist] 平台=${platforms.join(',')} 口味=${effectiveFlavor} 目标=${targetFilter?.join(',') ?? '全部'} 架构=${effectiveArchFilter?.join(',') ?? '全部'} dirOnly=${dirOnly} defaultZip=${defaultZip} fresh=${fresh} 宿主=${osPlatform()}`,
)
if (defaultZip) log('[dist] 未指定口味/目标：默认产出 zip（平台缺省 win、架构缺省 x64；--arch 可覆盖）')
log(`[dist] 日志文件：${logPath}`)

// ---------- 子进程执行（stdout/stderr 同时进控制台与日志） ----------
function run(label, script, scriptArgs) {
  return new Promise((resolve, reject) => {
    log(`[dist] ▶ ${label}: ${process.execPath} ${script} ${scriptArgs.join(' ')}`)
    const child = spawn(process.execPath, [script, ...scriptArgs], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      // 无签名策略：关闭证书自动探测，避免构建机上的无关证书触发误签名
      env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    })
    const pipe = (stream, name) =>
      stream.on('data', (chunk) => {
        process[name].write(chunk)
        logStream.write(chunk)
      })
    pipe(child.stdout, 'stdout')
    pipe(child.stderr, 'stderr')
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${label} 退出码 ${code}${signal ? `（信号 ${signal}）` : ''}`))
    })
  })
}

// ---------- 打包后运行时依赖审计（fail-closed） ----------
// electron-builder 只收集 dependencies，不收集 peerDependencies；dsh/cordis 体系通过 peer
// 依赖运行时导入 @deepseek-ai/dsh-error 等包。开发机 node_modules 向上查找会掩盖缺失，
// 但安装到用户机器或便携版解压到临时目录后会直接 ERR_MODULE_NOT_FOUND。此处逐包核对 asar。
const require = createRequire(import.meta.url)
const asar = require('@electron/asar')

async function findAsars(dir, depth = 0, out = []) {
  if (depth > 6 || !existsSync(dir)) return out
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await findAsars(full, depth + 1, out)
    else if (entry.name === 'app.asar') out.push(full)
  }
  return out
}

function auditAsar(asarPath) {
  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const norm = (p) => p.replace(/\\/g, '/').replace(/^\//, '')
  const native = (p) => (process.platform === 'win32' ? p.replace(/\//g, '\\') : p)
  const pkgPaths = asar.listPackage(asarPath).map(norm)
    .filter((p) => p.endsWith('/package.json') || p === 'package.json')
  const present = new Set()
  for (const p of pkgPaths) {
    const m = p.match(/^node_modules\/(.+)\/package\.json$/)
    if (m) present.add(m[1])
  }
  const required = new Set(Object.keys(rootPkg.dependencies ?? {}))
  for (const p of pkgPaths) {
    const j = JSON.parse(asar.extractFile(asarPath, native(p)).toString('utf8'))
    for (const name of Object.keys(j.peerDependencies ?? {})) {
      if (name.startsWith('@deepseek-ai/') && existsSync(join(ROOT, 'node_modules', name, 'package.json'))) {
        required.add(name)
      }
    }
  }
  const missing = [...required].filter((n) => !present.has(n)).sort()
  if (missing.length) {
    throw new Error(`asar 缺少运行时依赖（${asarPath}）：${missing.join(', ')}`)
  }
  log(`[dist] ✔ asar 依赖审计通过：${required.size} 个必需包均在内（${asarPath}）`)
}

const buildStartedAt = Date.now()
let builtCount = 0
try {
  // 多平台共用一次前端/主进程构建
  await run('electron-vite build', join(ROOT, 'node_modules/electron-vite/bin/electron-vite.js'), ['build'])

  // 平台间刻意串行：electron-builder 的下载缓存与 dist/ 产物目录在多平台并发写时互相踩踏
  for (const name of platforms) {
    const entry = config.platforms[name]
    const builderArgs = [`--${name}`]

    if (dirOnly) {
      const hostSpecs = entry.targetHosts ?? {}
      const hostAdmissible = !Object.keys(hostSpecs).length
        || Object.values(hostSpecs).some((spec) => (spec.hosts ?? []).includes(osPlatform()))
      if (!hostAdmissible) {
        log(`[dist] ⚠ ${name}: --dir 免安装目录在本机 ${osPlatform()} 不可构建（该平台工具链宿主受限），跳过`)
        continue
      }
      builderArgs.push('--dir', '--publish', 'never')
    } else {
      let targets = entry.flavors[effectiveFlavor]
      if (targetFilter) targets = targets.filter((t) => targetFilter.includes(t))
      const hostSpecs = entry.targetHosts ?? {}
      const blockedOnHost = (t) => hostSpecs[t] && !(hostSpecs[t].hosts ?? []).includes(osPlatform())
      const dropped = targets.filter(blockedOnHost)
      if (dropped.length) {
        targets = targets.filter((t) => !blockedOnHost(t))
        const detail = dropped
          .map((t) => `${t}→需 ${(hostSpecs[t].hosts ?? []).join('/')} 宿主（${hostSpecs[t].reason ?? '工具链宿主受限'}）`)
          .join('；')
        log(`[dist] ⚠ ${name}: 本机 ${osPlatform()} 降级剔除目标：${detail}（剩余：${targets.join(', ') || '无'}）`)
      }
      if (!targets.length) {
        log(`[dist] ⚠ ${name}: 降级后无可构建目标，跳过该平台`)
        continue
      }
      const archFlags = effectiveArchFilter
        ? entry.archFlags.filter((f) => effectiveArchFilter.includes(f.replace(/^--/, '')))
        : entry.archFlags
      builderArgs.push(...targets, ...archFlags, '--publish', 'never')
    }

    // 无签名：macOS 修改 Electron fuses/包内容后必须 ad-hoc 重签（identity=-），否则应用无法启动。
    // 这不是代码签名证书，与 ink-mind 未配置证书时的默认行为一致。
    if (name === 'mac') builderArgs.push('--config.mac.identity=-')

    await run(`electron-builder ${name}`, join(ROOT, 'node_modules/electron-builder/cli.js'), builderArgs)
    builtCount++
    log(`[dist] ✔ ${name} 完成${dirOnly ? '（--dir）' : `（${effectiveFlavor}）`}`)
  }

  if (builtCount === 0) {
    throw new Error(`所有请求平台（${platforms.join(',')}）均无可构建目标或零产物：${dirOnly ? '--dir 免安装目录未产出任何平台' : `口味 ${effectiveFlavor} 的目标全部依赖 ${osPlatform()} 之外的宿主`}，请换宿主构建或改口味`)
  }
  let audited = 0
  for (const p of await findAsars(join(ROOT, 'dist'))) {
    const info = await stat(p)
    if (info.mtimeMs >= buildStartedAt - 60_000) {
      auditAsar(p)
      audited++
    }
  }
  if (audited === 0) throw new Error('本次构建未产出可审计的 app.asar，依赖审计失败')
  log(`[dist] 构建成功（${dirOnly ? '--dir' : builtCount + ' 个平台'}），产物见 dist/`)
} catch (error) {
  log(`[dist] ✖ 失败：${error instanceof Error ? error.message : String(error)}`)
  logStream.end()
  await Promise.race([
    once(logStream, 'finish'),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ])
  process.exit(1)
} finally {
  logStream.end()
}
