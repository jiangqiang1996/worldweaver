import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const upperDrive = (p) => (process.platform === 'win32' ? p.replace(/^([a-z]):/, (_m, d) => `${d.toUpperCase()}:`) : p)
const projectRoot = upperDrive(resolve(dirname(fileURLToPath(import.meta.url)), '../..'))

// Vitest 4.1.12 在 Windows 上以小写盘符 cwd 启动时，worker 进程加载
// @vitest/runner 的 file:// URL 与 Vite 模块图解析出的 URL 大小写不同，
// 导致 runner 被加载两份、测试收集阶段报 “Vitest failed to find the runner”。
// 启动前将 cwd 盘符规范化为大写，保证两条加载路径一致。
if (process.platform === 'win32' && /^[a-z]:/.test(process.cwd())) {
  process.chdir(upperDrive(process.cwd()))
}

const cli = resolve(projectRoot, 'node_modules/vitest/vitest.mjs')
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: process.env
})
if (result.error) throw result.error
process.exit(result.status ?? 1)
