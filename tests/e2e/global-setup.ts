import { mkdir, rm } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { projectRoot } from './helpers/electron-session'

export default async function globalSetup(): Promise<void> {
  const dir = process.env.WORLDWEAVER_COVERAGE_DIR
  if (!dir) return
  const target = resolve(projectRoot, dir)
  const rel = relative(resolve(projectRoot), target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`WORLDWEAVER_COVERAGE_DIR 必须是仓库内子目录：${dir}`)
  }
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true })
}
