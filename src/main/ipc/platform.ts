import { clipboard, ipcMain } from 'electron'
import type { AppThemeName } from '@shared/platform'
import { detectOcrCapability } from '../parsers/ocr'
import { applyWindowTheme } from '../services/platformWindow'

/** 注册跨平台窗口主题同步、剪贴板写入与本机能力（OCR 等）探测 IPC handlers */
export function registerPlatformIpc(): void {
  ipcMain.handle('window:setTheme', (_event, theme: AppThemeName, followSystem?: boolean) => {
    if (theme === 'paper' || theme === 'sepia' || theme === 'ink') {
      applyWindowTheme(theme, Boolean(followSystem))
    }
  })

  ipcMain.on('window:writeClipboard', (_event, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text)
  })

  ipcMain.handle('platform:ocrStatus', (_event, forceRefresh?: boolean) =>
    detectOcrCapability(Boolean(forceRefresh))
  )
}
