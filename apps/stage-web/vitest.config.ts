import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

function clientVuePlugin(): Plugin {
  const base = vue()
  const origTransform = base.transform
  return {
    ...base,
    transform(code, id) {
      if (typeof origTransform === 'function')
        return origTransform.call(this, code, id, { ssr: false })
      if (origTransform && typeof origTransform.handler === 'function')
        return origTransform.handler.call(this, code, id, { ssr: false })
      return null
    },
  }
}

export default defineConfig({
  plugins: [clientVuePlugin()],
  resolve: { alias: [{ find: /^@aisling\/core$/, replacement: fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)) }] },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
