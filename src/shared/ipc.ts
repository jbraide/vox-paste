export const IPC_CHANNELS = {
  getBootstrap: 'flow:get-bootstrap',
  updateSettings: 'flow:update-settings',
  setSecret: 'flow:set-secret',
  clearSecret: 'flow:clear-secret',
  listModels: 'flow:list-models',
  dictationCommand: 'flow:dictation-command',
  syncDictationState: 'flow:sync-dictation-state',
  recorderComplete: 'flow:recorder-complete',
  recorderFailed: 'flow:recorder-failed',
  listHistory: 'flow:list-history',
  deleteHistoryEntry: 'flow:delete-history-entry',
  clearHistory: 'flow:clear-history',
  recleanHistoryEntry: 'flow:reclean-history-entry',
  copyText: 'flow:copy-text',
  dictationState: 'flow:dictation-state',
  bootstrapChanged: 'flow:bootstrap-changed',
  navigate: 'flow:navigate'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
