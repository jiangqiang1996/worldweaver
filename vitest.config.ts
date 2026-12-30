import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const CONFIG_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)))

export default defineConfig({
  test: {
    environment: 'node',
    // Node 将 'electron' 列为 builtin，Vite 会直接外置；测试环境别名到本地桩，
    // 使集成测试可通过 vi.mock('electron') 注入 app / safeStorage。
    alias: { electron: resolve(CONFIG_DIR, 'tests/helpers/electron-stub.ts') },
    include: ['tests/unit/**/*.spec.ts', 'tests/integration/**/*.spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      reportOnFailure: true,
      include: ['src/shared/**/*.ts', 'src/main/**/*.ts'],
      exclude: ['src/main/index.ts', 'src/preload/**', '**/*.d.ts']
    }
  },
  resolve: {
    alias: {
      '@': resolve(CONFIG_DIR, 'src'),
      '@main': resolve(CONFIG_DIR, 'src/main'),
      '@renderer': resolve(CONFIG_DIR, 'src/renderer'),
      '@shared': resolve(CONFIG_DIR, 'src/shared')
    }
  }
})
