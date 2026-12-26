import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

// 与 ink-mind 同代分层：main / preload / renderer 三进程，别名一致。
export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      minify: 'oxc',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        // 原生模块与 electron 外置（与 ink-mind 同口径，避免打包器符号冲突）
        external: ['electron', 'koffi']
      }
    },
    resolve: {
      alias: {
        '@main': resolve(__dirname, 'src/main'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  },
  preload: {
    build: {
      outDir: 'out/preload',
      minify: 'oxc',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        external: ['electron'],
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    },
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      minify: 'oxc',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') }
      }
    },
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    plugins: [
      vue(),
      AutoImport({
        imports: ['vue', 'pinia'],
        resolvers: [NaiveUiResolver()],
        dts: resolve(__dirname, 'src/renderer/auto-imports.d.ts')
      }),
      Components({
        resolvers: [NaiveUiResolver()],
        dts: resolve(__dirname, 'src/renderer/components.d.ts')
      })
    ],
  }
})
