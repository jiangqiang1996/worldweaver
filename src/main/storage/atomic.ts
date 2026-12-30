// 原子文件 IO：临时文件 + rename 写入、JSON/JSONL 追加与读取。
// 所有世界数据落盘都经此模块，保证年度事务提交点不会出现半写入文件（FR-11.1 / FR-11.3）。
import {
  mkdir, readFile, writeFile, appendFile, rename, rm, readdir
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

let tempCounter = 0

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

function tempName(target: string): string {
  tempCounter += 1
  return join(
    dirname(target),
    `.${target.split(/[\\/]/).pop()}.tmp-${process.pid}-${tempCounter}`
  )
}

/** 原子写文本：同目录临时文件写完后 rename 覆盖目标（本地文件系统 rename 对文件为原子操作）。 */
export async function writeTextFileAtomic(path: string, content: string): Promise<void> {
  await ensureDir(dirname(path))
  const tmp = tempName(path)
  await writeFile(tmp, content, 'utf8')
  let lastErr: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rename(tmp, path)
      return
    } catch (err) {
      lastErr = err
      // Windows 上目标被短暂占用时 rename 可能 EPERM/EACCES，退避后重试。
      await new Promise((r) => setTimeout(r, 40 * (attempt + 1)))
    }
  }
  try { await rm(tmp, { force: true }) } catch (cleanupErr) {
    console.warn('[atomic] 临时文件清理失败:', tmp, cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr))
  }
  throw lastErr instanceof Error ? lastErr : new Error(`原子写入失败: ${path}`)
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await writeTextFileAtomic(path, JSON.stringify(value, null, 2))
}

export async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
    throw err
  }
}

export async function readJsonFile<T = unknown>(path: string): Promise<T | undefined> {
  const raw = await readTextFile(path)
  if (raw === undefined || raw.trim() === '') return undefined
  return JSON.parse(raw) as T
}

/** 追加一批对象为 JSONL（每行一个 JSON）。单次 appendFile 写入整批，崩溃最多留下尾部半行。 */
export async function appendJsonl(path: string, objects: unknown[]): Promise<void> {
  if (objects.length === 0) return
  await ensureDir(dirname(path))
  const chunk = objects.map((o) => JSON.stringify(o)).join('\n') + '\n'
  await appendFile(path, chunk, 'utf8')
}

export interface JsonlReadResult<T> {
  records: T[]
  /** 最后是否遇到无法解析的半行/损坏行（追加式日志崩溃恢复的信号）。 */
  invalidTail: boolean
  totalLines: number
}

/** 逐行读取 JSONL；遇到首个解析失败行即停止（追加日志的损坏只可能在尾部）。 */
export async function readJsonl<T = unknown>(path: string): Promise<JsonlReadResult<T>> {
  const raw = await readTextFile(path)
  if (raw === undefined) return { records: [], invalidTail: false, totalLines: 0 }
  const lines = raw.split(/\r?\n/)
  const records: T[] = []
  let invalidTail = false
  let totalLines = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    totalLines += 1
    try {
      records.push(JSON.parse(trimmed) as T)
    } catch {
      invalidTail = true
      break
    }
  }
  return { records, invalidTail, totalLines }
}

/** 重写整个 JSONL（回退截断 / 崩溃恢复压缩时使用；正常追加走 appendJsonl）。 */
export async function writeJsonlAtomic(path: string, objects: unknown[]): Promise<void> {
  const content = objects.length ? objects.map((o) => JSON.stringify(o)).join('\n') + '\n' : ''
  await writeTextFileAtomic(path, content)
}

export async function pathExists(path: string): Promise<boolean> {
  return (await readTextFile(path)) !== undefined
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export async function deleteFile(path: string): Promise<void> {
  try {
    await rm(path, { force: true })
  } catch (err) {
    if (!isMissing(err)) throw err
  }
}

export async function deleteDir(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (err) {
    if (!isMissing(err)) throw err
  }
}

export async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw err
  }
}
