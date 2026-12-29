import { ipcMain } from 'electron'
import * as docstore from '../storage/docstore'
import { requireId, requireRecord, requireString } from './validators'

/** 注册文件夹管理 IPC handlers */
export function registerFoldersIpc(): void {
  ipcMain.handle('folders:list', () => docstore.listFolders())

  ipcMain.handle('folders:create', (_e, input: string | { name: string; parentId?: string | null }) => {
    if (typeof input === 'string') return docstore.createFolder(requireString(input, '文件夹名称', 60))
    const args = requireRecord(input, '创建文件夹参数')
    const name = requireString(args.name, '文件夹名称', 60)
    const parentId = args.parentId === undefined || args.parentId === null
      ? null
      : requireId(args.parentId, '父文件夹 ID')
    return docstore.createFolder(name, parentId)
  })

  ipcMain.handle('folders:rename', (_e, args: { id: string; name: string }) => {
    requireRecord(args, '重命名文件夹参数')
    requireId(args.id, '文件夹 ID')
    requireString(args.name, '文件夹名称', 60)
    return docstore.renameFolder(args.id, args.name)
  })

  ipcMain.handle('folders:remove', (_e, args: { id: string; moveDocsToRoot?: boolean }) => {
    requireRecord(args, '删除文件夹参数')
    requireId(args.id, '文件夹 ID')
    if (args.moveDocsToRoot !== undefined && typeof args.moveDocsToRoot !== 'boolean') {
      throw new Error('移动到未分类选项必须是布尔值')
    }
    return docstore.removeFolder(args.id, { moveDocsToRoot: args.moveDocsToRoot })
  })
}
