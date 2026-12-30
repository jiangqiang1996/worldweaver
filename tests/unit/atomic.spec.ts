import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ensureDir, writeTextFileAtomic, writeJsonAtomic, readTextFile, readJsonFile,
  appendJsonl, readJsonl, writeJsonlAtomic, pathExists, deleteFile, deleteDir, listDir
} from '../../src/main/storage/atomic'

let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ww-atomic-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('原子文件与 JSONL 存储', () => {
  it('原子覆写不留临时文件，读写 JSON/文本一致', async () => {
    const target = join(root, 'nested', 'project.json')
    await writeJsonAtomic(target, { frontier: 100, name: '测试' })
    expect(await readJsonFile<{ frontier: number }>(target)).toEqual({ frontier: 100, name: '测试' })
    await writeTextFileAtomic(target, 'overwritten')
    expect(await readTextFile(target)).toBe('overwritten')
    expect(await readdir(join(root, 'nested'))).toEqual(['project.json'])
  })

  it('缺失文件返回 undefined，目录列举缺失路径返回空数组', async () => {
    expect(await readTextFile(join(root, 'missing.txt'))).toBeUndefined()
    expect(await readJsonFile(join(root, 'missing.json'))).toBeUndefined()
    expect(await pathExists(join(root, 'missing.json'))).toBe(false)
    expect(await listDir(join(root, 'no-dir'))).toEqual([])
    await ensureDir(join(root, 'a', 'b'))
    expect(await listDir(join(root, 'a'))).toEqual(['b'])
    await deleteFile(join(root, 'missing.txt'))
    await deleteDir(join(root, 'a'))
    expect(await listDir(root)).toEqual([])
  })

  it('追加与读取 JSONL 保持顺序，空数组不产生文件', async () => {
    const log = join(root, 'logs', 'events.jsonl')
    await appendJsonl(log, [])
    expect(await pathExists(log)).toBe(false)
    await appendJsonl(log, [{ seq: 1 }, { seq: 2 }])
    await appendJsonl(log, [{ seq: 3 }])
    const res = await readJsonl<{ seq: number }>(log)
    expect(res.records.map((r) => r.seq)).toEqual([1, 2, 3])
    expect(res.invalidTail).toBe(false)
    expect(res.totalLines).toBe(3)
  })

  it('尾部半行或空行被识别为 invalidTail 并保留此前完整记录', async () => {
    const log = join(root, 'events.jsonl')
    await appendJsonl(log, [{ seq: 1 }, { seq: 2 }])
    await writeFile(log, (await readFile(log, 'utf8')) + '{"seq":3,"partial":', 'utf8')
    const res = await readJsonl<{ seq: number }>(log)
    expect(res.records.map((r) => r.seq)).toEqual([1, 2])
    expect(res.invalidTail).toBe(true)
    expect(res.totalLines).toBe(3)

    await writeJsonlAtomic(log, [{ seq: 9 }])
    expect(await readJsonl(log)).toEqual({ records: [{ seq: 9 }], invalidTail: false, totalLines: 1 })
    await writeJsonlAtomic(log, [])
    expect(await readJsonl(log)).toEqual({ records: [], invalidTail: false, totalLines: 0 })
  })
})
