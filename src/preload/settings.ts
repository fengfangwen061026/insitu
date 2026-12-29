import { ipcRenderer } from 'electron'
import type { CustomFontImportResult, CustomFontMeta, PublicSettings, SettingsInput } from '@shared/ipc'

/** 设置、LLM 连通性与自定义字体 preload 通道 */
export const settingsApi = {
  getSettings: (): Promise<PublicSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (input: SettingsInput): Promise<PublicSettings> =>
    ipcRenderer.invoke('settings:save', input),
  testLlm: (): Promise<string> => ipcRenderer.invoke('llm:test'),
  pickFontFiles: (): Promise<string[]> => ipcRenderer.invoke('fonts:pick'),
  fontsList: (): Promise<CustomFontMeta[]> => ipcRenderer.invoke('fonts:list'),
  fontsImport: (paths: string[]): Promise<CustomFontImportResult> =>
    ipcRenderer.invoke('fonts:import', paths),
  fontsReadData: (id: string): Promise<Uint8Array | null> => ipcRenderer.invoke('fonts:data', id),
  fontsRemove: (id: string): Promise<CustomFontMeta[]> => ipcRenderer.invoke('fonts:remove', id)
}
