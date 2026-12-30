// 真实模型 E2E 验收车道（开发工具，不进应用产物）
//
// 与 scripts/test/real-model-lane.mjs 共享 tests/real-model.env 唯一凭据源与 env 注入规则，
// 但驱动 Playwright Electron E2E：校验 Playwright JSON 报告的 stats（零执行即失败），
// 并在启动前用最小对话面探测 127.0.0.1:3425/v1，网关不可用时 fail-closed 而非静默跳过。
//
// 用法：
//   node scripts/test/real-model-e2e-lane.mjs --check
//   node scripts/test/real-model-e2e-lane.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import {
  parseRealModelEnv, realModelLaneVariables, renderSummary, buildChildEnv,
  REAL_MODEL_TEXT_BASE_URL, REAL_MODEL_TEXT_MODEL_ID
} from './real-model-lane.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ENV_FILE = join(ROOT, 'tests', 'real-model.env')
const SMOKE_TIMEOUT_MS = 60_000
const SMOKE_BACKOFF_MS = [2_000, 5_000, 10_000]

function loadLane() {
  let text
  try { text = readFileSync(ENV_FILE, 'utf-8') } catch (error) {
    return { ok: false, reason: `凭据文件读不到：${ENV_FILE}（${error instanceof Error ? error.message : String(error)}）` }
  }
  const vars = parseRealModelEnv(text)
  const { env, missing } = realModelLaneVariables(vars)
  if (missing.length > 0) return { ok: false, reason: `真实模型配置校验未通过：${missing.join('、')}` }
  return { ok: true, vars, env }
}

async function probeSmoke(env) {
  const baseUrl = env.WORLDWEAVER_TEST_LLM_BASE_URL ?? REAL_MODEL_TEXT_BASE_URL
  const modelId = env.WORLDWEAVER_TEST_LLM_MODEL_ID ?? REAL_MODEL_TEXT_MODEL_ID
  const apiKey = env.WORLDWEAVER_TEST_LLM_API_KEY ?? ''
  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const body = JSON.stringify({
    model: modelId,
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 16
  })
  const once = async () => {
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', headers, body, signal: AbortSignal.timeout(SMOKE_TIMEOUT_MS)
      })
      if (res.ok) { await res.body?.cancel().catch(() => undefined); return 'ok' }
      const text = (await res.text().catch(() => '')).slice(0, 2048)
      return res.status === 429 ? 'limited' : `http-${res.status}: ${text}`
    } catch (error) {
      return `unreachable: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  let verdict = await once()
  for (const delay of SMOKE_BACKOFF_MS) {
    if (verdict !== 'limited') break
    await new Promise((done) => setTimeout(done, delay))
    verdict = await once()
  }
  return verdict
}

export function validatePlaywrightE2EReport(report) {
  const stats = report?.stats ?? {}
  const { expected = 0, unexpected = 0, flaky = 0, skipped = 0 } = stats
  const executed = expected + unexpected + flaky
  if (![expected, unexpected, flaky, skipped].every((n) => Number.isInteger(n) && n >= 0)) {
    return { ok: false, reason: 'Playwright JSON 报告 stats 字段无效' }
  }
  if (executed <= 0) return { ok: false, reason: '零执行（真实模型 E2E 没有实际运行任何用例）' }
  if (unexpected > 0) return { ok: false, reason: `执行 ${executed} 个用例，失败 ${unexpected} 个` }
  return { ok: true, reason: `实际执行 ${executed} 个用例（通过 ${expected + flaky}，跳过 ${skipped}）` }
}

export function summarizePlaywrightFailures(report) {
  const lines = []
  for (const err of Array.isArray(report?.errors) ? report.errors : []) {
    lines.push(`全局错误: ${String(err).split('\n')[0]}`)
  }
  const walk = (suite) => {
    for (const spec of suite?.specs ?? []) {
      for (const test of spec?.tests ?? []) {
        for (const result of test?.results ?? []) {
          if (result.status === 'unexpected' || result.status === 'flaky') {
            const msg = String(result.error?.message ?? result.error ?? '').split('\n').slice(0, 5).join('\n    ')
            lines.push(`${spec.title ?? 'unknown'} [${test.projectName ?? ''}]\n    ${msg}`)
          }
        }
      }
    }
    for (const child of suite?.suites ?? []) walk(child)
  }
  for (const suite of report?.suites ?? []) walk(suite)
  return lines.slice(0, 20)
}

function resolveNpmCli() {
  const fromEnv = process.env.npm_execpath
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const guess = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  return existsSync(guess) ? guess : undefined
}

async function main() {
  // 真实模型 E2E 依赖本机免费模型端点与本地凭据，仅用于本地验收；CI 环境 fail-closed 拒绝执行。
  if (process.env.CI || process.env.GITHUB_ACTIONS) {
    console.error('[real-model-e2e-lane] 真实模型测试仅本地执行；CI / GitHub Actions 环境拒绝运行。')
    process.exitCode = 1
    return
  }
  const checkOnly = process.argv.includes('--check')
  const lane = loadLane()
  if (!lane.ok) {
    console.error(`[real-model-e2e-lane] ${lane.reason}`)
    process.exitCode = 1
    return
  }
  console.log(`[real-model-e2e-lane] 凭据文件：${ENV_FILE}`)
  console.log(renderSummary(lane.vars, lane.env))
  const verdict = await probeSmoke(lane.env)
  if (verdict !== 'ok') {
    console.error(`[real-model-e2e-lane] 真实模型冒烟失败（fail-closed，不运行空转 E2E）：${verdict}`)
    process.exitCode = 1
    return
  }
  console.log('[real-model-e2e-lane] 真实模型冒烟通过')
  if (checkOnly) {
    console.log('[real-model-e2e-lane] --check 通过：配置与模型通道齐备，未运行测试。')
    return
  }
  const npmCli = resolveNpmCli()
  if (!npmCli) {
    console.error('[real-model-e2e-lane] 找不到 npm-cli.js，拒绝启动测试子进程')
    process.exitCode = 1
    return
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'worldweaver-real-e2e-'))
  const reportPath = join(tempDir, 'playwright-report.json')
  const cleanup = () => rmSync(tempDir, { recursive: true, force: true })
  process.once('exit', cleanup)
  try {
    console.log('[real-model-e2e-lane] 运行：npm run test:e2e:acceptance')
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        npmCli, 'run', 'test:e2e:acceptance', '--', '--reporter=json'
      ], {
        cwd: ROOT, stdio: 'inherit',
        env: { ...buildChildEnv(process.env, lane.env), PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath }
      })
      child.once('error', reject)
      child.once('exit', (exitCode) => resolve(exitCode ?? 1))
    })
    let report
    try { report = JSON.parse(readFileSync(reportPath, 'utf-8')) } catch (error) {
      console.error(`[real-model-e2e-lane] Playwright JSON 报告缺失或损坏：${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
      return
    }
    const failures = summarizePlaywrightFailures(report)
    if (failures.length) {
      console.error(`[real-model-e2e-lane] 失败用例（${failures.length} 条）：`)
      for (const line of failures) console.error(`  ✗ ${line}`)
    }
    const result = validatePlaywrightE2EReport(report)
    if (!result.ok) console.error(`[real-model-e2e-lane] ${result.reason}`)
    else console.log(`[real-model-e2e-lane] ${result.reason}；JSON 报告校验通过。`)
    process.exitCode = code === 0 && result.ok ? 0 : 1
  } catch (error) {
    console.error(`[real-model-e2e-lane] 启动失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  } finally {
    cleanup()
    process.removeListener('exit', cleanup)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[real-model-e2e-lane] 启动失败：${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
