import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic, readJsonFile, writeTextFileAtomic } from '../../src/main/storage/atomic'
import {
  acquireWorkspaceLock,
  isWorkspaceLockHolderActive,
  LOCK_STALE_MS,
  type WorkspaceLockRecord
} from '../../src/main/storage/workspace'

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'ww-lock-'))
}

describe('工作空间锁（崩溃残留 / PID 复用自愈）', () => {
  it('旧格式残留锁的 PID 被其它进程复用时自动接管', async () => {
    const root = await tempRoot()
    const lock = join(root, '.lock')
    await writeJsonAtomic(lock, { pid: 6620 })

    const acquired = await acquireWorkspaceLock(root, process.pid, {
      isActiveHolder: async () => false
    })
    const record = await readJsonFile<WorkspaceLockRecord>(lock)
    expect(record?.pid).toBe(process.pid)
    expect(record?.token).toBeTruthy()
    expect(typeof record?.heartbeatAt).toBe('number')
    await acquired.release()
    expect(await readJsonFile(lock)).toBeUndefined()
  })

  it('心跳超时的陈旧锁自动接管（无需注入探测）', async () => {
    const root = await tempRoot()
    const lock = join(root, '.lock')
    await writeJsonAtomic(lock, {
      pid: process.pid,
      token: 'old-token',
      heartbeatAt: Date.now() - LOCK_STALE_MS - 1000
    })
    expect(await isWorkspaceLockHolderActive({ pid: process.pid, heartbeatAt: Date.now() - LOCK_STALE_MS - 1000 }))
      .toBe(false)

    const acquired = await acquireWorkspaceLock(root, process.pid + 1)
    expect((await readJsonFile<WorkspaceLockRecord>(lock))?.token).not.toBe('old-token')
    await acquired.release()
  })

  it('活跃 WorldWeaver 实例持锁时拒绝启动并保留原锁', async () => {
    const root = await tempRoot()
    const lock = join(root, '.lock')
    await writeJsonAtomic(lock, { pid: 4242, token: 'live-token', heartbeatAt: Date.now() })

    await expect(acquireWorkspaceLock(root, process.pid, {
      isActiveHolder: async () => true
    })).rejects.toThrow('工作空间正被另一 WorldWeaver 实例（PID 4242）占用')
    expect((await readJsonFile<WorkspaceLockRecord>(lock))?.token).toBe('live-token')
  })

  it('损坏的锁文件自动接管', async () => {
    const root = await tempRoot()
    const lock = join(root, '.lock')
    await writeTextFileAtomic(lock, '{broken json')

    const acquired = await acquireWorkspaceLock(root, process.pid)
    expect((await readJsonFile<WorkspaceLockRecord>(lock))?.pid).toBe(process.pid)
    await acquired.release()
  })

  it('释放锁时只删除自己令牌对应的锁，不误删新持有者', async () => {
    const root = await tempRoot()
    const lock = join(root, '.lock')
    const first = await acquireWorkspaceLock(root, process.pid)
    await writeJsonAtomic(lock, { pid: process.pid + 1, token: 'new-holder', heartbeatAt: Date.now() })

    await first.release()
    expect((await readJsonFile<WorkspaceLockRecord>(lock))?.token).toBe('new-holder')
  })

  if (process.platform === 'win32') {
    it('Windows 上 PID 复用为系统/其它进程时不认定为活跃 WorldWeaver 实例', async () => {
      // 当前测试进程为 node.exe，非 WorldWeaver.exe / electron.exe
      expect(await isWorkspaceLockHolderActive({ pid: process.pid, heartbeatAt: Date.now() })).toBe(false)
    })
  }
})
