import { tmpdir } from 'node:os'
import { join } from 'node:path'

export class BrowserWindow {
  static getAllWindows() {
    return []
  }
  static getFocusedWindow() {
    return null
  }
  isDestroyed() {
    return true
  }
  destroy() {}
}
const appListeners = new Map()
export const app = {
  getPath: () => process.env.READER_TEST_USER_DATA || join(tmpdir(), 'reader-test'),
  getAppPath: () => process.cwd(),
  getVersion: () => '0.0.1',
  isPackaged: false,
  isReady: () => false,
  on: (event, listener) => {
    const list = appListeners.get(event) || []
    list.push(listener)
    appListeners.set(event, list)
  },
  emit: (event, ...args) => {
    for (const listener of [...(appListeners.get(event) || [])]) listener(...args)
  },
  commandLine: {
    appendSwitch: () => {}
  },
  quit: () => {},
  requestSingleInstanceLock: () => true,
  setAppUserModelId: () => {},
  setBadgeCount: () => true,
  dock: { setBadge: () => {}, setIcon: () => {} }
}
export const webUtils = {
  getPathForFile: () => ''
}
export const nativeImage = {
  createFromBuffer: (buf) => {
    const empty = !buf || buf.length === 0
    return { isEmpty: () => empty }
  },
  createFromPath: (filePath) => {
    const empty = !filePath
    return { isEmpty: () => empty }
  },
  createEmpty: () => ({ isEmpty: () => true })
}
export const nativeTheme = {
  themeSource: 'system',
  shouldUseDarkColors: false
}
export const screen = {
  getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } })
}
export const Menu = {
  buildFromTemplate: (template) => ({ template, popup: () => {} }),
  setApplicationMenu: () => {}
}
let clipboardText = ''
export const clipboard = {
  writeText: (text) => {
    clipboardText = text
  },
  readText: () => clipboardText
}
export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.from(''),
  decryptString: () => ''
}
export const dialog = {
  showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  showSaveDialog: async () => ({ canceled: true })
}
const ipcHandlers = new Map()
const ipcListeners = new Map()
export const ipcMain = {
  handle: (channel, listener) => {
    if (ipcHandlers.has(channel)) {
      throw new Error(`Attempted to register a second handler for '${channel}'`)
    }
    ipcHandlers.set(channel, listener)
  },
  on: (channel, listener) => {
    const listeners = ipcListeners.get(channel) || []
    listeners.push(listener)
    ipcListeners.set(channel, listeners)
  },
  _listeners: ipcListeners,
  removeHandler: (channel) => {
    ipcHandlers.delete(channel)
  },
  _handlers: ipcHandlers
}
export const net = {
  fetch: (...args) => globalThis.fetch(...args)
}
export const shell = {
  openExternal: async () => {},
  openPath: async () => '',
  showItemInFolder: () => {}
}
export const powerMonitor = {
  on: () => {},
  removeListener: () => {}
}
export class Notification {
  static isSupported() {
    return false
  }
  show() {}
}
