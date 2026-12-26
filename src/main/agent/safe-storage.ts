// Electron safeStorage 加密存储（对齐 ink-mind 的 fail-closed 纪律）。
// API Key 只以系统加密后的 base64 密文落盘，不识别任何明文兼容形态。
import { safeStorage } from 'electron'

export function isEncryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

export function encryptSecret(plainText: string): string {
  if (!plainText) return ''
  if (!isEncryptionAvailable()) {
    throw new Error('系统加密存储不可用，无法保存 API Key（请检查操作系统钥匙串服务）。')
  }
  const encoded = safeStorage.encryptString(plainText).toString('base64')
  if (!encoded) throw new Error('系统加密存储返回空密文')
  return encoded
}

export function decryptSecret(storedValue: string): string {
  if (!storedValue) return ''
  if (storedValue.includes(':')) throw new Error('凭据密文格式无效，请重新输入 API Key。')
  if (!isEncryptionAvailable()) throw new Error('系统加密存储不可用，无法读取 API Key。')
  const buffer = Buffer.from(storedValue, 'base64')
  if (buffer.length === 0) throw new Error('凭据密文损坏，请重新输入 API Key。')
  try {
    return safeStorage.decryptString(buffer)
  } catch {
    throw new Error('凭据密文损坏或由其他系统加密，请重新输入 API Key。')
  }
}
