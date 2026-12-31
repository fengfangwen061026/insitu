import { ipcMain } from 'electron'
import { isValidAvatarValue, normalizeNickname } from '@shared/commercial'
import { isExportFormat } from '@shared/export'
import { computeDocumentHash } from '../services/exporter'
import { getDoc } from '../storage/docstore'
import * as commercial from '../services/commercial/client'
import { handleIpcWithErrorCode } from './validators'

const text = (value: unknown, max = 500): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('参数无效')
  return value.trim()
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw new Error('参数无效')
  return value as Record<string, unknown>
}
const email = (value: unknown): string => {
  const address = text(value, 320).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error('请输入有效的邮箱地址')
  return address
}

export function registerCommercialIpc(): void {
  ipcMain.handle('commercial:status', () => commercial.status())
  ipcMain.handle('commercial:setConfig', (_e, value: unknown) => {
    const input = record(value)
    if (input.apiBaseUrl !== undefined && (typeof input.apiBaseUrl !== 'string' || input.apiBaseUrl.length > 2048)) {
      throw new Error('地址无效')
    }
    if (input.aiMode !== undefined && input.aiMode !== 'hosted' && input.aiMode !== 'byok') throw new Error('模式无效')
    return commercial.setConfig({
      apiBaseUrl: input.apiBaseUrl === undefined ? undefined : input.apiBaseUrl.trim(),
      aiMode: input.aiMode
    })
  })
  ipcMain.handle('commercial:sendCode', (_e, value: unknown) => commercial.sendCode(email(record(value).email)))
  ipcMain.handle('commercial:login', (_e, value: unknown) => {
    const input = record(value)
    const code = text(input.code, 6)
    if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位邮箱验证码')
    return commercial.login(email(input.email), code)
  })
  ipcMain.handle('commercial:logout', () => commercial.logout())
  ipcMain.handle('commercial:deleteAccount', () => commercial.deleteAccount())
  ipcMain.handle('commercial:updateProfile', (_e, value: unknown) => {
    const input = record(value)
    if (input.nickname !== undefined && typeof input.nickname !== 'string') throw new Error('昵称无效')
    if (input.avatar !== undefined && !isValidAvatarValue(input.avatar)) throw new Error('头像格式或大小无效')
    return commercial.updateProfile({
      nickname: input.nickname === undefined ? undefined : normalizeNickname(input.nickname),
      avatar: input.avatar
    })
  })
  ipcMain.handle('commercial:packages', () => commercial.packages())
  handleIpcWithErrorCode('commercial:createOrder', (_e, value: unknown) => {
    const input = record(value)
    return commercial.createOrder(text(input.skuId, 128), text(input.idempotencyKey, 128))
  })
  ipcMain.handle('commercial:pollOrder', (_e, value: unknown) => commercial.pollOrder(text(record(value).idempotencyKey, 128)))
  ipcMain.handle('commercial:ledger', () => commercial.ledger())
  ipcMain.handle('commercial:authorizeExport', (_e, value: unknown) => {
    const input = record(value)
    if (!isExportFormat(input.format)) throw new Error('导出格式无效')
    const docId = text(input.docId, 256)
    if (!/^[a-zA-Z0-9_-]+$/.test(docId)) throw new Error('文档编号无效')
    const doc = getDoc(docId)
    if (!doc) throw new Error('找不到要导出的文档')
    return commercial.authorizeExport({ docHash: computeDocumentHash(doc), revision: Math.max(0, Math.trunc(doc.updatedAt || 0)), format: input.format })
  })
  ipcMain.handle('commercial:completeExport', (_e, value: unknown) => {
    const input = record(value)
    if (!isExportFormat(input.format)) throw new Error('导出格式无效')
    return commercial.completeExport({ jti: text(input.jti, 200), docHash: text(input.docHash, 256), format: input.format })
  })
}
