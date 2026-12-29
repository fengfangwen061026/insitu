import { isPrimaryModifierEvent, type PlatformInfo } from '@shared/platform'

export const platform: PlatformInfo = window.electronAPI.platform

/** 在 Vue 挂载前将平台标识写入 <html>，确保首帧即应用对应三端标题栏与字体样式 */
export function initPlatformDocumentAttr(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.platform = platform.os
}

export function isPrimaryMod(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isPrimaryModifierEvent(event, platform.os)
}
