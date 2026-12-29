import type { DocMeta } from '@shared/types'
import { ROOT_FOLDER } from '@shared/types'

/** 去除 Electron IPC 错误包装前缀，返回适合展示给用户的错误提示 */
export function cleanShelfErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback
  const cleaned = err.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim()
  return cleaned || fallback
}

/** 判断事件目标是否处于文本可编辑控件中（避免拦截输入框内快捷键） */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) {
    return target.type !== 'checkbox' && target.type !== 'radio' && target.type !== 'button'
  }
  const tag = target.tagName
  return tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/** 解析文档所属文件夹 ID，若文件夹已被删除则回落到「未分类」 */
export function resolveDocFolderId(
  doc: { folderId?: string },
  validFolderIds: ReadonlySet<string>
): string {
  return doc.folderId && validFolderIds.has(doc.folderId) ? doc.folderId : ROOT_FOLDER
}

/** 按当前文件夹与搜索词筛选书架文档 */
export function filterShelfDocs(
  docs: DocMeta[],
  activeFolder: string,
  validFolderIds: ReadonlySet<string>,
  searchQuery: string
): { folderDocs: DocMeta[]; visibleDocs: DocMeta[] } {
  const folderDocs =
    activeFolder === 'all'
      ? docs
      : docs.filter((d) => resolveDocFolderId(d, validFolderIds) === activeFolder)

  const q = searchQuery.trim().toLowerCase()
  if (!q) return { folderDocs, visibleDocs: folderDocs }

  const visibleDocs = folderDocs.filter((d) => {
    const haystack = `${d.name} ${d.title} ${d.profile?.domain ?? ''} ${d.profile?.summary ?? ''}`.toLowerCase()
    return haystack.includes(q)
  })
  return { folderDocs, visibleDocs }
}

/** 计算单击或 Shift 区间连选后的新选中 ID 列表 */
export function computeNextSelection(
  visibleDocIds: string[],
  currentSelected: Iterable<string>,
  anchorId: string | null,
  targetId: string,
  shiftKey: boolean
): string[] {
  const next = new Set(currentSelected)
  const willSelect = !next.has(targetId)

  if (shiftKey && anchorId) {
    const anchorIdx = visibleDocIds.indexOf(anchorId)
    const targetIdx = visibleDocIds.indexOf(targetId)
    if (anchorIdx >= 0 && targetIdx >= 0) {
      const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx]
      for (let i = start; i <= end; i++) {
        if (willSelect) next.add(visibleDocIds[i])
        else next.delete(visibleDocIds[i])
      }
      return [...next]
    }
  }

  if (willSelect) next.add(targetId)
  else next.delete(targetId)
  return [...next]
}

/** 格式化批量移动文件夹结果的 Toast 提示文案 */
export function formatBatchMoveToast(
  res: { movedIds: string[]; skippedIds: string[]; missingIds: string[] },
  targetName: string,
  createdFolderName?: string
): string {
  if (createdFolderName) {
    return res.movedIds.length > 0
      ? `已创建「${targetName}」并加入 ${res.movedIds.length} 个文件`
      : `已创建文件夹「${targetName}」`
  }
  if (res.movedIds.length > 0) {
    if (res.skippedIds.length > 0) {
      return `已将 ${res.movedIds.length} 个文件加入「${targetName}」（${res.skippedIds.length} 个已在该文件夹）`
    }
    if (res.missingIds.length > 0) {
      return `已将 ${res.movedIds.length} 个文件加入「${targetName}」（${res.missingIds.length} 个文件已不存在）`
    }
    return `已将 ${res.movedIds.length} 个文件加入「${targetName}」`
  }
  if (res.skippedIds.length > 0) {
    return `所选文件已在「${targetName}」中`
  }
  return '未找到可移动的文件'
}

/** 解析续翻完成后的错误提示；无错误时返回 null */
export function resolveContinueTranslateError(
  doc: Pick<DocMeta, 'translationStatus' | 'translationError'> | null | undefined,
  progress?: { phase: string; message: string } | null
): string | null {
  if (doc?.translationStatus === 'done') return null
  const docErr = doc?.translationError?.trim()
  if (docErr) return docErr
  if (progress?.phase === 'error') {
    const progressMsg = progress.message.trim()
    return progressMsg || '翻译已暂停，请检查网络连接或 AI 服务设置后重试'
  }
  if (doc?.translationStatus === 'error') {
    return '翻译失败，请检查网络连接或 AI 服务设置后重试'
  }
  return null
}
