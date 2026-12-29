import { BrowserWindow, dialog, ipcMain } from 'electron'
import { FONT_DIALOG_FILTERS } from '@shared/fonts'
import {
  importCustomFonts,
  listCustomFonts,
  readCustomFontData,
  removeCustomFont
} from '../storage/fonts'

/** 注册自定义字体选择、导入、读取与删除 IPC handlers */
export function registerFontsIpc(): void {
  ipcMain.handle('fonts:pick', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options = {
      title: '选择自定义字体文件（支持 TTF / OTF / WOFF2 / WOFF）',
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      filters: FONT_DIALOG_FILTERS
    }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })

  ipcMain.handle('fonts:list', () => listCustomFonts())

  ipcMain.handle('fonts:import', (_event, paths: string[]) => importCustomFonts(paths))

  ipcMain.handle('fonts:data', (_event, id: string) => readCustomFontData(id))

  ipcMain.handle('fonts:remove', (_event, id: string) => removeCustomFont(id))
}
