import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

// Vite's dev client needs its WebSocket and the React refresh preamble.
const DEVELOPMENT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

function htmlCspPlugin(isDevelopment: boolean): Plugin {
  return {
    name: 'flow-html-csp',
    enforce: 'pre',
    transformIndexHtml(html) {
      return html.replace(/__FLOW_CSP__/g, isDevelopment ? DEVELOPMENT_CSP : PRODUCTION_CSP)
    }
  }
}

export default defineConfig(({ command }) => {
  const isDevelopment = command === 'serve'

  return {
    main: {
      build: {
        rollupOptions: {
          input: {
            index: resolve('src/main/index.ts'),
            probe: resolve('src/probe/main.ts')
          }
        }
      }
    },
    preload: {},
    renderer: {
      root: resolve('src/renderer'),
      plugins: [htmlCspPlugin(isDevelopment), react()],
      build: {
        rollupOptions: {
          input: {
            dashboard: resolve('src/renderer/index.html'),
            overlay: resolve('src/renderer/overlay.html'),
            probe: resolve('src/renderer/probe.html'),
            shortcutProbe: resolve('src/renderer/shortcut-probe.html')
          }
        }
      }
    }
  }
})
