import { registerAnnotationsIpc } from './annotations'
import { registerAssistantIpc } from './assistant'
import { registerCommercialIpc } from './commercial'
import { registerDocsIpc } from './docs'
import { registerExportIpc } from './export'
import { registerFoldersIpc } from './folders'
import { registerFontsIpc } from './fonts'
import { registerPlatformIpc } from './platform'
import { registerSettingsIpc } from './settings'
import { registerUpdaterIpc } from './updater'
import { registerWordsIpc } from './words'

/** 注册全部 IPC handlers（主进程侧，按业务域拆分） */
export function registerIpc(): void {
  registerPlatformIpc()
  registerSettingsIpc()
  registerCommercialIpc()
  registerFontsIpc()
  registerAssistantIpc()
  registerAnnotationsIpc()
  registerDocsIpc()
  registerExportIpc()
  registerFoldersIpc()
  registerWordsIpc()
  registerUpdaterIpc()
}
