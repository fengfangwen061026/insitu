import { app, BrowserWindow, shell } from 'electron'
import { join } from 'node:path'
import { isSafeExternalUrl } from '@shared/platform'
import { registerIpc } from './ipc'
import { applyMacDockIcon, loadAppIconImage } from './services/appIcon'
import { configureMacKeychainPolicy } from './services/keychainPolicy'
import {
  APP_USER_MODEL_ID,
  attachNativeContextMenu,
  buildBrowserWindowOptions,
  getPrimaryWorkAreaSize,
  installApplicationMenu
} from './services/platformWindow'
import { startUpdater, stopUpdater } from './services/updater'
import { migrateLegacyUserData } from './services/userDataMigration'

configureMacKeychainPolicy()

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID)
}

function focusMainWindow(): void {
  const existing = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!existing) return
  if (existing.isMinimized()) existing.restore()
  existing.show()
  existing.focus()
}

function createWindow(): void {
  const icon = process.platform !== 'darwin' ? loadAppIconImage(__dirname) : undefined
  const win = new BrowserWindow(
    buildBrowserWindowOptions({
      platform: process.platform,
      workArea: getPrimaryWorkAreaSize(),
      preloadPath: join(__dirname, '../preload/index.js'),
      icon
    })
  )

  if (process.platform !== 'darwin') {
    win.setMenuBarVisibility(false)
  }

  win.on('ready-to-show', () => win.show())
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) return
    // 清理 Chromium 按来源持久化的旧页面缩放，并禁用触控板视觉视口位图缩放以防整窗发糊
    win.webContents.setZoomLevel(0)
    void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  attachNativeContextMenu(win)
  // 防止将本地文件拖放到窗口非接收区域时触发 Chromium 整页跳转到 file://
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    event.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  migrateLegacyUserData()

  app.on('second-instance', () => {
    focusMainWindow()
  })

  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      applyMacDockIcon(__dirname)
    }
    installApplicationMenu()
    registerIpc()
    createWindow()
    startUpdater()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
      else focusMainWindow()
    })
  })
}

app.on('before-quit', () => {
  stopUpdater()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
