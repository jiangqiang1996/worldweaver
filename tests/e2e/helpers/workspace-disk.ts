/** E2E 磁盘落盘断言工具：验证内存状态 → 原子写入 → 重启恢复的数据闭环。 */
import { readFile, readdir, appendFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface WorldDiskLayout {
  project: any
  setting: any
  state: any
  events: any[]
  commands: any[]
  snapshots: number[]
  rawEvents: string
  rawCommands: string
}

export async function readWorldDisk(workspaceRoot: string, worldId: string): Promise<WorldDiskLayout> {
  const dir = join(workspaceRoot, 'worlds', worldId)
  const rawEvents = await readFile(join(dir, 'events.jsonl'), 'utf-8')
  const rawCommands = await readFile(join(dir, 'divine.jsonl'), 'utf-8')
  // 崩溃恢复测试可能在半行残留被清理前读取：容错跳过损坏行，原始文本仍由 rawEvents 严格断言
  const parseJsonl = (text: string) => text.split(/\r?\n/).filter((line) => line.trim()).flatMap((line) => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
  const snapshots = (await readdir(join(dir, 'snapshots')))
    .filter((file) => /^-?\d+\.json$/.test(file))
    .map((file) => Number(file.replace(/\.json$/, '')))
    .sort((a, b) => a - b)
  return {
    project: JSON.parse(await readFile(join(dir, 'project.json'), 'utf-8')),
    setting: JSON.parse(await readFile(join(dir, 'setting.json'), 'utf-8')),
    state: JSON.parse(await readFile(join(dir, 'state.json'), 'utf-8')),
    events: parseJsonl(rawEvents),
    commands: parseJsonl(rawCommands),
    snapshots,
    rawEvents,
    rawCommands
  }
}

/** 模拟崩溃：向事件日志追加半行与未来年份非法记录，重启时触发崩溃恢复截断。 */
export async function injectCorruptEventTail(workspaceRoot: string, worldId: string, futureYear: number): Promise<void> {
  const file = join(workspaceRoot, 'worlds', worldId, 'events.jsonl')
  await appendFile(file, `{"id":"evt_corrupt_future","year":${futureYear},"sequence":999999,"type":"broken"\n`, 'utf-8')
  await appendFile(file, '{"id":"evt_half_line","year":', 'utf-8')
}
