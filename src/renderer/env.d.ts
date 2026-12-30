/// <reference types="vite/client" />

import type { FlowApi } from '../preload/api'

declare global {
  interface Window {
    flowApi: FlowApi
  }
}

export {}
