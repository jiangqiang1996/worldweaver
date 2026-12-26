// 工作空间根目录解析与记忆（userData 下的指针文件）。默认 Documents/WorldWeaver。
import { app } from 'electron'
import { join } from 'node:path'
import { readTextFile, writeTextFileAtomic } from './atomic'
import { ensureWorkspace } from './workspace'

function locationFile(): string {
  return join(app.getPath('userData'), 'workspace-location.json')
}

export async function getWorkspaceRoot(): Promise<string> {
  try {
    const raw = await readTextFile(locationFile())
    if (raw) {
      const obj = JSON.parse(raw) as { root?: unknown }
      if (obj && typeof obj.root === 'string' && obj.root) {
        await ensureWorkspace(obj.root)
        return obj.root
      }
    }
  } catch {
    /* 指针损坏则回退默认 */
  }
  const fallback = join(app.getPath('documents'), 'WorldWeaver')
  await ensureWorkspace(fallback)
  try {
    await writeTextFileAtomic(locationFile(), JSON.stringify({ root: fallback }))
  } catch {
    /* 记不住也不阻塞 */
  }
  return fallback
}

export async function setWorkspaceRoot(root: string): Promise<void> {
  await ensureWorkspace(root)
  await writeTextFileAtomic(locationFile(), JSON.stringify({ root }))
}
