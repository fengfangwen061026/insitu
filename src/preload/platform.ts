import { ipcRenderer, webFrame } from 'electron'
import {
  createPlatformInfo,
  type AppThemeName,
  type OcrCapabilityInfo,
  type PlatformInfo,
  type WindowZoomAction
} from '@shared/platform'

const platformInfo: PlatformInfo = createPlatformInfo(process.platform, process.arch)

const clampWindowZoomLevel = (level: number): number =>
  Number.isFinite(level) ? Math.max(-3, Math.min(3, level)) : 0

/** 平台信息、原生窗口主题同步、剪贴板与窗口缩放 preload 通道 */
export const platformApi = {
  platform: platformInfo,
  setWindowTheme: (theme: AppThemeName, followSystem?: boolean): Promise<void> =>
    ipcRenderer.invoke('window:setTheme', theme, Boolean(followSystem)),
  getOcrStatus: (forceRefresh?: boolean): Promise<OcrCapabilityInfo> =>
    ipcRenderer.invoke('platform:ocrStatus', Boolean(forceRefresh)),
  writeClipboard: (text: string): void => ipcRenderer.send('window:writeClipboard', text),
  onZoomCommand: (cb: (action: WindowZoomAction) => void): (() => void) => {
    const handler = (_event: unknown, action: WindowZoomAction): void => cb(action)
    ipcRenderer.on('window:zoom', handler)
    return () => ipcRenderer.off('window:zoom', handler)
  },
  getWindowZoomLevel: (): number => webFrame.getZoomLevel(),
  setWindowZoomLevel: (level: number): void => {
    webFrame.setZoomLevel(clampWindowZoomLevel(level))
  },
  applyWindowZoom: (action: WindowZoomAction): void => {
    if (action === 'reset') {
      webFrame.setZoomLevel(0)
      return
    }
    const next = clampWindowZoomLevel(webFrame.getZoomLevel() + (action === 'in' ? 0.5 : -0.5))
    webFrame.setZoomLevel(next)
  }
}
