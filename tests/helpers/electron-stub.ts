// 测试环境 Electron API 桩：集成测试通过 vi.mock('electron') 覆盖此模块。
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const app = {
  getPath: () => join(tmpdir(), 'worldweaver-test-userdata'),
  isPackaged: false,
  on: () => undefined,
  whenReady: () => Promise.resolve()
}

export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString('utf8')
}
