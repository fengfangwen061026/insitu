import { contextBridge } from 'electron'
import { annotationsApi } from './annotations'
import { assistantApi } from './assistant'
import { commercialApi } from './commercial'
import { docsApi } from './docs'
import { platformApi } from './platform'
import { settingsApi } from './settings'
import { updaterApi } from './updater'
import { wordsApi } from './words'

const api = {
  ...platformApi,
  ...settingsApi,
  ...assistantApi,
  ...docsApi,
  ...annotationsApi,
  ...commercialApi,
  ...wordsApi,
  ...updaterApi
}

export type ElectronAPI = typeof api

contextBridge.exposeInMainWorld('electronAPI', api)
