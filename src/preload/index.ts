import { contextBridge, ipcRenderer } from 'electron'
import { createFlowApi, type IpcRendererLike } from './api'

const bridge: IpcRendererLike = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (channel, listener) => {
    ipcRenderer.on(channel, listener)
  },
  removeListener: (channel, listener) => {
    ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld('flowApi', createFlowApi(bridge))
