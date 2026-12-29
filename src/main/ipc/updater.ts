import { ipcMain } from 'electron'
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  openReleasePage
} from '../services/updater'

/** 注册自动更新（官网渠道 / GitHub Releases）IPC handlers */
export function registerUpdaterIpc(): void {
  ipcMain.handle('updater:getState', () => getUpdateState())
  ipcMain.handle('updater:check', () => checkForUpdates(true))
  ipcMain.handle('updater:download', () => downloadUpdate())
  ipcMain.handle('updater:install', () => installUpdate())
  ipcMain.handle('updater:openRelease', () => openReleasePage())
}
