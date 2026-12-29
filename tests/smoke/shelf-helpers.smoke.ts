// 冒烟测试：书架纯逻辑助手（错误文案清洗、目录与搜索筛选、Shift 区间连选、批量移动提示与续翻报错）
import type { DocMeta } from '../../src/shared/types.ts'
import { ROOT_FOLDER } from '../../src/shared/types.ts'
import {
  cleanShelfErrorMessage,
  computeNextSelection,
  filterShelfDocs,
  formatBatchMoveToast,
  resolveContinueTranslateError,
  resolveDocFolderId
} from '../../src/renderer/src/core/shelfHelpers.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function makeDoc(id: string, name: string, folderId: string, domain = '', summary = ''): DocMeta {
  return {
    id,
    name,
    title: name,
    folderId,
    sourceFormat: 'pdf',
    pairsCount: 10,
    translatedCount: 10,
    pct: 0,
    lastParaIdx: 0,
    addedAt: 1,
    translationStatus: 'done',
    profile: domain || summary ? { domain, summary, keyTerms: [] } : null
  }
}

// 1) cleanShelfErrorMessage
assert(
  cleanShelfErrorMessage(new Error("Error invoking remote method 'docs:import': Error: 权限不足"), '失败') === '权限不足',
  '去除 Electron IPC 错误包装前缀'
)
assert(cleanShelfErrorMessage('not-error', '默认兜底') === '默认兜底', '非 Error 对象返回兜底文案')

// 2) resolveDocFolderId & filterShelfDocs
const validFolders = new Set([ROOT_FOLDER, 'f-ai', 'f-sys'])
assert(resolveDocFolderId({ folderId: 'deleted' }, validFolders) === ROOT_FOLDER, '失效文件夹回落到未分类')
assert(resolveDocFolderId({ folderId: 'f-ai' }, validFolders) === 'f-ai', '有效文件夹保留原值')

const docs = [
  makeDoc('d1', 'Attention Is All You Need', 'f-ai', '深度学习', 'Transformer 架构'),
  makeDoc('d2', 'Raft Consensus', 'f-sys', '分布式系统', '共识算法'),
  makeDoc('d3', 'Orphan Note', 'missing-folder', '随笔', '未归档笔记')
]

const rootFiltered = filterShelfDocs(docs, ROOT_FOLDER, validFolders, '')
assert(rootFiltered.visibleDocs.map((d) => d.id).join(',') === 'd3', '未分类筛选包含失效文件夹文档')

const searchFiltered = filterShelfDocs(docs, 'all', validFolders, 'transformer')
assert(searchFiltered.folderDocs.length === 3 && searchFiltered.visibleDocs.map((d) => d.id).join(',') === 'd1', '支持按摘要关键词筛选')

// 3) computeNextSelection（单击与 Shift 区间连选 / 反选）
const ids = ['d1', 'd2', 'd3', 'd4', 'd5']
const s1 = computeNextSelection(ids, [], null, 'd2', false)
assert(s1.join(',') === 'd2', '单击选中单个文档')

const s2 = computeNextSelection(ids, s1, 'd2', 'd4', true)
assert(s2.join(',') === 'd2,d3,d4', 'Shift 正向区间连选')

const s3 = computeNextSelection(ids, s2, 'd4', 'd2', true)
assert(s3.length === 0, 'Shift 对已选目标执行区间取消选中')

// 4) formatBatchMoveToast
assert(
  formatBatchMoveToast({ movedIds: ['d1', 'd2'], skippedIds: [], missingIds: [] }, 'AI 论文', 'AI 论文') ===
    '已创建「AI 论文」并加入 2 个文件',
  '新建并移动文案正确'
)
assert(
  formatBatchMoveToast({ movedIds: ['d1'], skippedIds: ['d2'], missingIds: [] }, 'AI 论文') ===
    '已将 1 个文件加入「AI 论文」（1 个已在该文件夹）',
  '部分跳过文案正确'
)
assert(
  formatBatchMoveToast({ movedIds: [], skippedIds: ['d1'], missingIds: [] }, 'AI 论文') ===
    '所选文件已在「AI 论文」中',
  '全部已在目标目录文案正确'
)
assert(
  formatBatchMoveToast({ movedIds: [], skippedIds: [], missingIds: ['d1'] }, 'AI 论文') ===
    '未找到可移动的文件',
  '无可移动文件文案正确'
)

// 5) resolveContinueTranslateError（续翻失败透出明确提示）
assert(
  resolveContinueTranslateError({ translationStatus: 'paused', translationError: 'LLM 鉴权失败（401）' }) ===
    'LLM 鉴权失败（401）',
  'paused 文档优先返回持久化 translationError'
)
assert(
  resolveContinueTranslateError(
    { translationStatus: 'paused' },
    { phase: 'error', message: '请先在设置中配置 API Key' }
  ) === '请先在设置中配置 API Key',
  '文档字段未同步时回落读取 error 阶段进度文案'
)
assert(
  resolveContinueTranslateError({ translationStatus: 'error' }) === '翻译失败，请检查网络连接或 AI 服务设置后重试',
  'error 状态无具体文案时返回兜底提示'
)
assert(
  resolveContinueTranslateError(
    { translationStatus: 'done', translationError: '旧错误' },
    { phase: 'done', message: '完成' }
  ) === null,
  '已完成翻译的文档不误报错误'
)
assert(
  resolveContinueTranslateError({ translationStatus: 'pending' }, { phase: 'translate', message: '进行中' }) === null,
  '正常进行或待翻译文档返回 null'
)
