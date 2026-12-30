/**
 * 测试共享工具：带重试的临时目录清理。
 * Windows 上文件句柄未释放时 fs.rm 会抛 EBUSY/ENOTEMPTY/EPERM，退避重试若干次。
 */
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

function assertSafeCleanupTarget(target: string): void {
  const tmpRoot = resolve(tmpdir()).replace(/\\/g, '/').toLowerCase()
  const resolved = resolve(target).replace(/\\/g, '/').toLowerCase()
  if (!target.trim() || resolved === tmpRoot || !resolved.startsWith(tmpRoot + '/')) {
    throw new Error(`rmWithRetry 拒绝清理临时目录之外的路径: "${target}"`)
  }
}

export async function rmWithRetry(target: string, attempts = 5): Promise<void> {
  assertSafeCleanupTarget(target)
  const maxAttempts = Number.isFinite(attempts) ? Math.max(1, Math.trunc(attempts)) : 1
  for (let i = 0; i < maxAttempts; i++) {
    try {
      await rm(target, { recursive: true, force: true })
      return
    } catch (e: unknown) {
      const code = (e as { code?: string } | null)?.code
      if ((code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM') && i < maxAttempts - 1) {
        const { promise, resolve: settle } = Promise.withResolvers<void>()
        setTimeout(settle, 200 * (i + 1))
        await promise
        continue
      }
      throw e
    }
  }
}
