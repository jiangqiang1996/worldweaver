// 真实模型测试车道（开发工具，不进应用产物）
//
// 参考 ink-mind scripts/test/real-model-lane.mjs：凭据唯一落点 tests/real-model.env（已 gitignore），
// 车道固定本机免费模型网关与指定模型；本脚本只做校验 + 环境变量注入 + 子进程执行 + JSON 报告零执行门禁。
// 软件本体不读 real-model.env：main / preload / renderer / 打包链路均无引用，仅测试进程通过环境变量获得配置。
//
// 用法：
//   node scripts/test/real-model-lane.mjs --check                 只校验配置并打印掩码摘要
//   node scripts/test/real-model-lane.mjs                         缺省运行 npm run test:real:integration
//   node scripts/test/real-model-lane.mjs test:real:integration -- -t "真实模型"

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ENV_FILE = join(ROOT, 'tests', 'real-model.env')

/** 唯一允许的真实模型目标（与 AGENTS.md 一致，禁止切换候选、mock 或付费模型）。 */
export const REAL_MODEL_TEXT_BASE_URL = 'http://127.0.0.1:3425/v1'
export const REAL_MODEL_TEXT_MODEL_ID = 'commandcode/stealth/crux-alpha:free'

/** real-model.env 键 → 测试进程环境变量映射（单一真源）。 */
export const REAL_MODEL_ENV_MAP = [
  { key: 'REAL_MODEL_TARGET', target: 'WORLDWEAVER_TEST_MODEL_TARGET', required: false },
  { key: 'REAL_MODEL_TEXT_BASE_URL', target: 'WORLDWEAVER_TEST_LLM_BASE_URL', required: true },
  { key: 'REAL_MODEL_TEXT_API_KEY', target: 'WORLDWEAVER_TEST_LLM_API_KEY', required: false },
  { key: 'REAL_MODEL_TEXT_MODEL_ID', target: 'WORLDWEAVER_TEST_LLM_MODEL_ID', required: true }
]

/** 最小 dotenv 解析：KEY=VALUE、# 注释、空行、可选 export 前缀、配对引号剥离。 */
export function parseRealModelEnv(text) {
  const out = new Map()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const noExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eq = noExport.indexOf('=')
    if (eq <= 0) continue
    const key = noExport.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = noExport.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    out.set(key, value)
  }
  return out
}

export function maskSecret(value) {
  if (value === '') return '(空)'
  return `${value.slice(0, 4)}***（长度 ${value.length}）`
}

function isCredentialKey(key) { return /(KEY|SECRET|TOKEN)/i.test(key) }
function usable(value) { return typeof value === 'string' && value.trim() !== '' }

export function realModelLaneVariables(vars) {
  const env = {}
  const missing = []
  const target = (vars.get('REAL_MODEL_TARGET') ?? '').trim().toLowerCase() || 'provider'
  if (target !== 'provider') missing.push(`REAL_MODEL_TARGET=${target} 非法（真实模型车道只允许 provider）`)
  env.WORLDWEAVER_TEST_MODEL_TARGET = target
  for (const item of REAL_MODEL_ENV_MAP) {
    const value = vars.get(item.key)
    if (!usable(value)) {
      if (item.required) missing.push(item.key)
      continue
    }
    env[item.target] = value
  }
  const baseUrl = vars.get('REAL_MODEL_TEXT_BASE_URL')
  if (usable(baseUrl) && baseUrl.trim() !== REAL_MODEL_TEXT_BASE_URL) {
    missing.push(`REAL_MODEL_TEXT_BASE_URL 必须固定为 ${REAL_MODEL_TEXT_BASE_URL}`)
  }
  const modelId = vars.get('REAL_MODEL_TEXT_MODEL_ID')
  if (usable(modelId) && modelId.trim() !== REAL_MODEL_TEXT_MODEL_ID) {
    missing.push(`REAL_MODEL_TEXT_MODEL_ID 必须固定为 ${REAL_MODEL_TEXT_MODEL_ID}`)
  }
  // 真实模型车道强制 AI-only：角色行为必须来自各自 dsh agent，禁止规则兜底
  env.WORLDWEAVER_REQUIRE_CHARACTER_AGENTS = '1'
  return { env, missing }
}

export function renderSummary(vars, env) {
  const lines = []
  for (const item of REAL_MODEL_ENV_MAP) {
    const raw = vars.get(item.key)
    const shown = !usable(raw) ? '未配置' : (isCredentialKey(item.key) ? maskSecret(raw) : raw)
    lines.push(`  ${item.key} → ${item.target}  ${shown}  ${item.target in env ? '已注入' : '未注入'}${item.required ? '  [必填]' : ''}`)
  }
  return lines.join('\n')
}

export function buildChildEnv(baseEnv, laneEnv) {
  const env = { ...baseEnv }
  delete env.WORLDWEAVER_TEST_MODEL_TARGET
  for (const item of REAL_MODEL_ENV_MAP) delete env[item.target]
  return { ...env, ...laneEnv }
}

/** 非 skip、真实执行用例数校验（fail-closed：全 skip 视为零执行）。 */
export function validateTestExecutionReport(report) {
  const total = report?.numTotalTests
  const passed = report?.numPassedTests
  const failed = report?.numFailedTests
  if (![total, passed, failed].every((n) => Number.isInteger(n) && n >= 0)) {
    return { ok: false, reason: 'Vitest JSON 报告缺少有效的 numTotalTests / numPassedTests / numFailedTests' }
  }
  if (total <= 0 || passed + failed <= 0) {
    return { ok: false, reason: `零执行（总计 ${total}，通过 ${passed}，失败 ${failed}；跳过不计）` }
  }
  return { ok: true, reason: `实际执行 ${passed + failed} 个用例（总计 ${total}）` }
}

export function summarizeTestReportFailures(reportPath) {
  let report
  try { report = JSON.parse(readFileSync(reportPath, 'utf-8')) } catch { return [] }
  const lines = []
  for (const file of Array.isArray(report?.testResults) ? report.testResults : []) {
    if (file?.status === 'failed' && !Array.isArray(file?.assertionResults)) {
      lines.push(`${String(file?.name ?? 'unknown')}: ${String(file?.message ?? '测试文件失败').split('\n')[0]}`)
    }
    for (const test of Array.isArray(file?.assertionResults) ? file.assertionResults : []) {
      if (test?.status !== 'failed') continue
      const message = (Array.isArray(test.failureMessages) ? test.failureMessages.join('\n') : '').split('\n').slice(0, 6).join('\n    ')
      lines.push(`${test.title ?? 'unknown'}${message ? `\n    ${message}` : ''}`)
    }
  }
  return lines.slice(0, 20)
}

function loadLane() {
  let text
  try { text = readFileSync(ENV_FILE, 'utf-8') } catch (error) {
    return { ok: false, reason: `凭据文件读不到：${ENV_FILE}（${error instanceof Error ? error.message : String(error)}）` }
  }
  const vars = parseRealModelEnv(text)
  const { env, missing } = realModelLaneVariables(vars)
  if (missing.length > 0) return { ok: false, reason: `真实模型配置校验未通过：${missing.join('、')}（文件 ${ENV_FILE}）` }
  return { ok: true, vars, env }
}

function resolveNpmCli() {
  const fromEnv = process.env.npm_execpath
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const guess = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  return existsSync(guess) ? guess : undefined
}

async function main() {
  // 真实模型依赖本机免费模型端点（127.0.0.1:3425/v1）与未提交凭据，GitHub Actions 无法提供；
  // 车道仅用于本地验收，CI 环境一律 fail-closed 拒绝执行，避免误配后产生伪失败或伪通过。
  if (process.env.CI || process.env.GITHUB_ACTIONS) {
    console.error('[real-model-lane] 真实模型测试仅本地执行；CI / GitHub Actions 环境拒绝运行。')
    process.exitCode = 1
    return
  }
  const argv = process.argv.slice(2)
  const checkOnly = argv.includes('--check')
  const passthroughIndex = argv.indexOf('--')
  const rest = passthroughIndex >= 0 ? argv.slice(passthroughIndex + 1) : []
  const scriptName = argv.find((arg, index) => !arg.startsWith('--') && (passthroughIndex < 0 || index < passthroughIndex)) ?? 'test:real:integration'

  const lane = loadLane()
  if (!lane.ok) {
    console.error(`[real-model-lane] ${lane.reason}`)
    process.exitCode = 1
    return
  }
  console.log(`[real-model-lane] 凭据文件：${ENV_FILE}`)
  console.log(renderSummary(lane.vars, lane.env))
  if (checkOnly) {
    console.log('[real-model-lane] --check 通过：配置齐备，未运行任何测试。')
    return
  }
  const npmCli = resolveNpmCli()
  if (!npmCli) {
    console.error('[real-model-lane] 找不到 npm-cli.js，拒绝启动测试子进程')
    process.exitCode = 1
    return
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'worldweaver-real-model-'))
  const reportPath = join(tempDir, 'test-report.json')
  const reportArgs = ['--reporter=json', `--outputFile=${reportPath}`]
  const cleanup = () => rmSync(tempDir, { recursive: true, force: true })
  process.once('exit', cleanup)
  try {
    const args = [npmCli, 'run', scriptName, '--', ...rest, ...reportArgs]
    console.log(`[real-model-lane] 运行：npm run ${scriptName}`)
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: ROOT,
        stdio: 'inherit',
        env: buildChildEnv(process.env, lane.env)
      })
      child.once('error', reject)
      child.once('exit', (exitCode) => resolve(exitCode ?? 1))
    })
    if (code !== 0) {
      const failures = summarizeTestReportFailures(reportPath)
      if (failures.length) {
        console.error(`[real-model-lane] 失败用例（${failures.length} 条）：`)
        for (const line of failures) console.error(`  ✗ ${line}`)
      }
      process.exitCode = code
      return
    }
    let report
    try { report = JSON.parse(readFileSync(reportPath, 'utf-8')) } catch (error) {
      console.error(`[real-model-lane] 测试 JSON 报告缺失或损坏：${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
      return
    }
    const result = validateTestExecutionReport(report)
    if (!result.ok) console.error(`[real-model-lane] ${result.reason}`)
    else console.log(`[real-model-lane] ${result.reason}；JSON 报告校验通过。`)
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    console.error(`[real-model-lane] 启动失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  } finally {
    cleanup()
    process.removeListener('exit', cleanup)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[real-model-lane] 启动失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
