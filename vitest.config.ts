import { defineConfig } from 'vitest/config'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CONFIG_DIR = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  test: {
    environment: 'node',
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
