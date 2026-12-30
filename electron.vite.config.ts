import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

// main / preload / renderer 三进程分层，别名一致。
// 输出采用固定文件名且不清空目录：重复构建直接覆盖，避免旧产物累积与批量删除。
export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      emptyOutDir: false,
      minify: 'oxc',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        external: ['electron'],
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name].js'
        }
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
    // 允许通过环境变量指定依赖预构建缓存目录，便于隔离开发缓存
    cacheDir: process.env.WORLDWEAVER_VITE_CACHE,
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      emptyOutDir: false,
      minify: 'oxc',
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name].js',
          assetFileNames: 'assets/[name][extname]'
        }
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
