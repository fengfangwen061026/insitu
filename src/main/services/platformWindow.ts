import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  screen,
  type BrowserWindowConstructorOptions,
  type MenuItemConstructorOptions,
  type NativeImage
} from 'electron'
import {
  getTitleBarThemeColors,
  normalizePlatformOS,
  type AppThemeName,
  type PlatformOS,
  type WindowZoomAction
} from '@shared/platform'

export const APP_USER_MODEL_ID = 'com.bilingual-reader.app'
// 比 52px .app-header 低 1px，避免遮挡顶栏底部 1px 分割线
export const TITLEBAR_OVERLAY_HEIGHT = 51

export interface WorkAreaSize {
  width: number
  height: number
}

export interface WindowBounds {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

/**
 * 按当前屏幕逻辑工作区计算初始窗口与最小尺寸：
 * 兼顾 1366×768 及 Windows 125%/150% DPI 缩放笔记本（工作区常仅 1280×672），
 * 避免窗口底栏或最小高度超出屏幕可视区域。
 */
export function computeWindowBounds(workArea?: WorkAreaSize | null): WindowBounds {
  const availW = workArea && workArea.width > 0 ? Math.floor(workArea.width) : 1480
  const availH = workArea && workArea.height > 0 ? Math.floor(workArea.height) : 920

  const minWidth = Math.min(960, availW)
  const minHeight = Math.min(600, availH)
  const width = Math.min(1480, Math.max(minWidth, availW - 40))
  const height = Math.min(920, Math.max(minHeight, availH - 40))

  return { width, height, minWidth, minHeight }
}

/** 构建三端原生窗口构造参数 */
export function buildBrowserWindowOptions(params: {
  platform?: string
  workArea?: WorkAreaSize | null
  theme?: AppThemeName
  preloadPath: string
  icon?: NativeImage
}): BrowserWindowConstructorOptions {
  const os = normalizePlatformOS(params.platform ?? process.platform)
  const bounds = computeWindowBounds(params.workArea)
  const colors = getTitleBarThemeColors(params.theme ?? 'paper')

  const base: BrowserWindowConstructorOptions = {
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.minWidth,
    minHeight: bounds.minHeight,
    backgroundColor: colors.backgroundColor,
    show: false,
    ...(params.icon ? { icon: params.icon } : {}),
    webPreferences: {
      // electron-vite emits the preload bundle as index.js in production.
      // Loading the wrong .mjs extension leaves window.electronAPI undefined
      // and makes every renderer button appear unresponsive in packaged apps.
      preload: params.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: Boolean(process.env['ELECTRON_RENDERER_URL'])
    }
  }

  if (os === 'darwin') {
    return {
      ...base,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 19 }
    }
  }

  if (os === 'win32') {
    return {
      ...base,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: colors.overlayColor,
        symbolColor: colors.symbolColor,
        height: TITLEBAR_OVERLAY_HEIGHT
      }
    }
  }

  return base
}

/** 同步主题至系统原生主题、所有窗口底色与 Windows 标题栏控制按钮颜色 */
export function applyWindowTheme(theme: AppThemeName, followSystem = false): void {
  const colors = getTitleBarThemeColors(theme)
  nativeTheme.themeSource = followSystem ? 'system' : colors.nativeThemeSource

  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.setBackgroundColor(colors.backgroundColor)
    if (process.platform === 'win32') {
      try {
        win.setTitleBarOverlay({
          color: colors.overlayColor,
          symbolColor: colors.symbolColor,
          height: TITLEBAR_OVERLAY_HEIGHT
        })
      } catch {
        // 转换器等非标题栏覆盖窗口不支持此操作
      }
    }
  }
}

/** 跨平台应用菜单模板：macOS 保留标准系统菜单，Windows / Linux 隐藏菜单条但保留编辑与窗口快捷键 */
export function buildApplicationMenuTemplate(
  platform: PlatformOS = normalizePlatformOS(process.platform),
  isDev = Boolean(process.env['ELECTRON_RENDERER_URL'])
): MenuItemConstructorOptions[] {
  const editSubmenu: MenuItemConstructorOptions[] = [
    { role: 'undo', label: '撤销' },
    { role: 'redo', label: '重做' },
    { type: 'separator' },
    { role: 'cut', label: '剪切' },
    { role: 'copy', label: '复制' },
    { role: 'paste', label: '粘贴' },
    { role: 'selectAll', label: '全选' }
  ]

  const sendZoom =
    (action: WindowZoomAction): MenuItemConstructorOptions['click'] =>
    (_item, win) => {
      const target =
        win instanceof BrowserWindow && !win.isDestroyed()
          ? win
          : BrowserWindow.getFocusedWindow()
      if (target && !target.isDestroyed()) {
        target.webContents.send('window:zoom', action)
      }
    }

  const viewSubmenu: MenuItemConstructorOptions[] = [
    ...(isDev
      ? [
          { role: 'reload' as const, label: '重新加载' },
          { role: 'forceReload' as const, label: '强制重新加载' },
          { role: 'toggleDevTools' as const, label: '开发者工具' },
          { type: 'separator' as const }
        ]
      : []),
    { label: '实际大小', accelerator: 'CommandOrControl+0', click: sendZoom('reset') },
    { label: '放大', accelerator: 'CommandOrControl+=', click: sendZoom('in') },
    { label: '缩小', accelerator: 'CommandOrControl+-', click: sendZoom('out') },
    { type: 'separator' },
    { role: 'togglefullscreen', label: '切换全屏' }
  ]

  if (platform === 'darwin') {
    return [
      {
        label: '原页',
        submenu: [
          { role: 'about', label: '关于原页' },
          { type: 'separator' },
          { role: 'services', label: '服务' },
          { type: 'separator' },
          { role: 'hide', label: '隐藏原页' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { role: 'quit', label: '退出原页' }
        ]
      },
      { label: '编辑', submenu: editSubmenu },
      { label: '视图', submenu: viewSubmenu },
      {
        label: '窗口',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'zoom', label: '缩放' },
          { type: 'separator' },
          { role: 'front', label: '前置全部窗口' }
        ]
      }
    ]
  }

  return [
    {
      label: '文件',
      submenu: [{ role: 'quit', label: '退出' }]
    },
    { label: '编辑', submenu: editSubmenu },
    { label: '视图', submenu: viewSubmenu }
  ]
}

export function installApplicationMenu(): void {
  const os = normalizePlatformOS(process.platform)
  const menu = Menu.buildFromTemplate(buildApplicationMenuTemplate(os))
  Menu.setApplicationMenu(menu)
}

/** 为输入控件和文本选区挂载本地化右键菜单（不干扰自定义 contextmenu.prevent 交互） */
export function attachNativeContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const items: MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      items.push(
        { role: 'undo', label: '撤销', enabled: params.editFlags.canUndo },
        { role: 'redo', label: '重做', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', label: '剪切', enabled: params.editFlags.canCut },
        { role: 'copy', label: '复制', enabled: params.editFlags.canCopy },
        { role: 'paste', label: '粘贴', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: '全选', enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText.trim()) {
      items.push({ role: 'copy', label: '复制' })
    }
    if (items.length === 0) return
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}

export function getPrimaryWorkAreaSize(): WorkAreaSize | null {
  return screen.getPrimaryDisplay().workAreaSize
}

/** 更新系统任务栏 / Dock 角标（macOS Dock badge + Linux setBadgeCount） */
export function setAppUpdateBadge(active: boolean): void {
  if (process.platform === 'darwin' && app?.dock?.setBadge) {
    try {
      app.dock.setBadge(active ? '1' : '')
    } catch {
      // best-effort
    }
    return
  }
  if (process.platform === 'linux') {
    app.setBadgeCount(active ? 1 : 0)
  }
}
