import { app, nativeImage, type NativeImage } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 加载应用图标：优先从打包态 app.asar / 开发态源码读取 PNG Buffer，
 * 避免 macOS AppKit 直接解析 asar 虚拟路径失败；必要时回退到 bundle 内 icon.icns。
 */
export function loadAppIconImage(baseDir: string): NativeImage | undefined {
  const pngPath = join(baseDir, '../../resources/icon.png')
  if (existsSync(pngPath)) {
    try {
      const buf = readFileSync(pngPath)
      const img = nativeImage.createFromBuffer(buf)
      if (!img.isEmpty()) return img
    } catch {
      // 读取或解码失败时继续尝试回退路径
    }
  }

  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    const fallbackNames =
      process.platform === 'win32'
        ? ['icon.ico', 'icon.png']
        : process.platform === 'darwin'
          ? ['icon.icns', 'icon.png']
          : ['icon.png']
    for (const fileName of fallbackNames) {
      const fallbackPath = join(process.resourcesPath, fileName)
      if (!existsSync(fallbackPath)) continue
      try {
        const img = nativeImage.createFromPath(fallbackPath)
        if (!img.isEmpty()) return img
      } catch {
        // 图标加载失败时继续尝试下一回退路径
      }
    }
  }

  return undefined
}

/**
 * macOS 启动时显式设置运行态 Dock 图标（开发态与打包态均生效），
 * 确保即使系统图标缓存尚未刷新，运行中的 Dock 图标也立即显示最新版本。
 */
export function applyMacDockIcon(baseDir: string): void {
  if (process.platform !== 'darwin' || !app?.dock?.setIcon) return
  const img = loadAppIconImage(baseDir)
  if (!img) return
  try {
    app.dock.setIcon(img)
  } catch {
    // 运行态 Dock 图标设置仅作 best-effort
  }
}
