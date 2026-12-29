// 冒烟测试：文件夹 CRUD、多级嵌套目录、文档移动、启动索引修复与并发落盘保护
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DocData } from '../../src/shared/types.ts'
import { ROOT_FOLDER } from '../../src/shared/types.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const assertThrows = (fn: () => unknown, pattern: RegExp, msg: string): void => {
  try {
    fn()
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err)
    assert(pattern.test(text), `${msg} (${text})`)
    return
  }
  assert(false, `${msg} (expected error)`)
}

const testUserData = mkdtempSync(join(tmpdir(), 'bilingual-reader-folder-smoke-'))
process.env.READER_TEST_USER_DATA = testUserData

// 0. 预置上次异常退出残留的 running 文档，校验首次启动自动暂停与 docs-index.json 增量维护
const dataDir = join(testUserData, 'data')
const docsDir = join(dataDir, 'docs')
mkdirSync(docsDir, { recursive: true })
const startupRunningDoc = {
  id: 'doc_running', title: '正在翻译', name: 'running.pdf', sourcePath: '/missing/running.pdf',
  folderId: ROOT_FOLDER, sourceFormat: 'pdf' as const, direction: 'en-zh' as const, createdAt: 1, updatedAt: 1,
  pct: 0, lastParaIdx: 0, lastParaId: '', offsetRatio: 0, readMask: [], profile: null,
  pairsCount: 1, translatedCount: 0, translationStatus: 'running' as const, pairs: []
}
writeFileSync(join(docsDir, 'doc_running.json'), JSON.stringify(startupRunningDoc))

const docstore = await import('../../src/main/storage/docstore.ts')

function makeDoc(id: string, folderId: string): DocData {
  return {
    id,
    title: `Title ${id}`,
    name: `${id}.md`,
    sourcePath: `/tmp/${id}.md`,
    folderId,
    sourceFormat: 'md',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 1,
    translatedCount: 0,
    translationStatus: 'pending',
    pairs: [{ id: 'p0', en: 'Hello world.', zh: '', zhStatus: 'pending' }]
  }
}

try {
  // 0. 启动修复与元数据索引增量一致性
  const startupMetas = docstore.listDocs()
  assert(startupMetas.length === 1 && startupMetas[0].translationStatus === 'paused', 'startup pauses disk documents left running')
  assert(
    JSON.parse(readFileSync(join(docsDir, 'doc_running.json'), 'utf-8')).translationStatus === 'paused',
    'paused status persists to document file'
  )
  assert(!('pairs' in startupMetas[0]) && !('pdfPages' in startupMetas[0]), 'index metadata excludes pairs and PDF page data')
  const builtIndex = JSON.parse(readFileSync(join(dataDir, 'docs-index.json'), 'utf-8'))
  assert(builtIndex.length === 1 && builtIndex[0].id === 'doc_running', 'first startup builds docs-index.json')
  docstore.saveReadingProgress('doc_running', { pct: 42, lastParaIdx: 2, lastParaId: 'p2', offsetRatio: 0.5, readMask: [2] })
  assert(docstore.listDocs().find((meta) => meta.id === 'doc_running')?.pct === 42, 'reading progress updates metadata index')
  docstore.deleteDoc('doc_running')
  assert(!docstore.listDocs().some((meta) => meta.id === 'doc_running'), 'deleteDoc removes document from index')

  // 1. 全新数据目录默认包含「未分类」
  const initial = docstore.listFolders()
  assert(initial.length === 1 && initial[0].id === ROOT_FOLDER && initial[0].name === '未分类', 'initializes default root folder')

  // 2. 新建文件夹：正常创建、毫秒内唯一 ID、名称校验与去重
  const f1 = docstore.createFolder('  论文精读  ')
  const f2 = docstore.createFolder('技术博客')
  assert(f1.name === '论文精读', 'trims folder name on create')
  assert(f1.id !== f2.id, 'generates distinct folder IDs within same millisecond')
  assert(docstore.listFolders().length === 3, 'persists newly created folders')
  assertThrows(() => docstore.createFolder('   '), /不能为空/, 'rejects blank folder name')
  assertThrows(() => docstore.createFolder('论文精读'), /同名/, 'rejects duplicate folder name')
  assertThrows(() => docstore.createFolder('未分类'), /同名/, 'rejects duplicate root folder name')
  assertThrows(() => docstore.createFolder('全部文件'), /保留名称/, 'rejects reserved name 全部文件')
  assertThrows(() => docstore.createFolder('x'.repeat(61)), /超过 60/, 'rejects overly long folder name')

  // 3. 重命名文件夹：正常修改、保护「未分类」、禁止空名与重名
  const renamed = docstore.renameFolder(f1.id, '前沿论文')
  assert(renamed.find((f) => f.id === f1.id)?.name === '前沿论文', 'renames custom folder')
  const noopRename = docstore.renameFolder(f1.id, '前沿论文')
  assert(noopRename.find((f) => f.id === f1.id)?.name === '前沿论文', 'allows same-name rename as no-op')
  assertThrows(() => docstore.renameFolder(ROOT_FOLDER, '默认'), /不能重命名/, 'blocks renaming root folder')
  assertThrows(() => docstore.renameFolder(f1.id, '技术博客'), /同名/, 'blocks renaming to existing name')
  assertThrows(() => docstore.renameFolder(f1.id, '  '), /不能为空/, 'blocks renaming to empty name')
  assertThrows(() => docstore.renameFolder('missing_id', '新名字'), /不存在/, 'blocks renaming missing folder')

  // 4. 文档归类、resolveFolderId 与缺失 folderId 自动补全
  const d1 = makeDoc('doc_a', f1.id)
  docstore.saveDoc(d1)
  assert(docstore.listDocs().some((meta) => meta.id === d1.id), 'saveDoc updates in-memory metadata index')
  assert(
    JSON.parse(readFileSync(join(dataDir, 'docs-index.json'), 'utf-8')).some((meta: { id: string }) => meta.id === d1.id),
    'saveDoc updates persisted docs-index.json'
  )
  assert(docstore.resolveFolderId(f1.id) === f1.id, 'resolveFolderId keeps valid folder ID')
  assert(docstore.resolveFolderId('nonexistent') === ROOT_FOLDER, 'resolveFolderId falls back to root')

  docstore.moveDoc(d1.id, f2.id)
  assert(docstore.getDoc(d1.id)?.folderId === f2.id, 'moves doc to target folder')
  assertThrows(() => docstore.moveDoc(d1.id, 'nonexistent'), /目标文件夹不存在/, 'rejects moving doc to missing folder')

  // 模拟旧数据缺失 folderId
  const rawDocPath = join(testUserData, 'data', 'docs', 'doc_legacy.json')
  const legacyDoc = makeDoc('doc_legacy', '')
  writeFileSync(rawDocPath, JSON.stringify({ ...legacyDoc, folderId: undefined }), 'utf-8')
  assert(docstore.getDoc('doc_legacy')?.folderId === ROOT_FOLDER, 'normalizeDoc backfills missing folderId to root')

  // 5. patchDoc 不覆盖并发移动的 folderId，也不复活已删文档
  docstore.moveDoc(d1.id, f1.id)
  const patched = docstore.patchDoc(d1.id, (latest) => {
    latest.translationStatus = 'done'
    latest.translatedCount = 1
  })
  assert(patched?.folderId === f1.id && patched?.translationStatus === 'done', 'patchDoc preserves latest folderId')

  docstore.deleteDoc('doc_legacy')
  const ghost = docstore.patchDoc('doc_legacy', (latest) => {
    latest.translationStatus = 'done'
  })
  assert(ghost === null && docstore.getDoc('doc_legacy') === null, 'patchDoc does not resurrect deleted doc')

  // 5.5 批量移动文档：去重、跳过已在目标文件夹项、记录缺失项、同步单词归属、校验目标文件夹
  const d2 = makeDoc('doc_b', ROOT_FOLDER)
  const d3 = makeDoc('doc_c', f2.id)
  const d4 = makeDoc('doc_d', ROOT_FOLDER)
  docstore.saveDoc(d2)
  docstore.saveDoc(d3)
  docstore.saveDoc(d4)
  docstore.addWord({
    id: 'w_doc_b',
    word: 'batch',
    phon: '/bætʃ/',
    def: '批量',
    src: 'doc_b.md',
    eg: 'Move files in batch.',
    time: '',
    docId: d2.id,
    folderId: ROOT_FOLDER
  })
  docstore.addWord({
    id: 'w_doc_d',
    word: 'untouched',
    phon: '',
    def: '未变动',
    src: 'doc_d.md',
    eg: '',
    time: '',
    docId: d4.id,
    folderId: ROOT_FOLDER
  })

  const emptyBatch = docstore.moveDocs([], f2.id)
  assert(
    emptyBatch.movedIds.length === 0 && emptyBatch.skippedIds.length === 0 && emptyBatch.missingIds.length === 0,
    'moveDocs handles empty id list as no-op'
  )

  const batchRes = docstore.moveDocs([d1.id, d2.id, d2.id, '  ', d3.id, 'doc_missing'], f2.id)
  assert(
    batchRes.folderId === f2.id &&
      batchRes.movedIds.length === 2 &&
      batchRes.movedIds.includes(d1.id) &&
      batchRes.movedIds.includes(d2.id) &&
      batchRes.skippedIds.length === 1 &&
      batchRes.skippedIds[0] === d3.id &&
      batchRes.missingIds.length === 1 &&
      batchRes.missingIds[0] === 'doc_missing',
    'moveDocs deduplicates, moves changed docs, skips already-in-target docs, and reports missing docs'
  )
  assert(
    docstore.getDoc(d1.id)?.folderId === f2.id &&
      docstore.getDoc(d2.id)?.folderId === f2.id &&
      docstore.getDoc(d3.id)?.folderId === f2.id &&
      docstore.getDoc(d4.id)?.folderId === ROOT_FOLDER,
    'moveDocs persists updated folderId for target docs without touching others'
  )
  const wordsAfterBatch = docstore.listWords()
  assert(
    wordsAfterBatch.find((w) => w.id === 'w_doc_b')?.folderId === f2.id &&
      wordsAfterBatch.find((w) => w.id === 'w_doc_d')?.folderId === ROOT_FOLDER,
    'moveDocs syncs folderId snapshot for words of moved docs only'
  )
  assertThrows(
    () => docstore.moveDocs([d1.id, d2.id], 'nonexistent_folder'),
    /目标文件夹不存在/,
    'moveDocs rejects missing target folder'
  )

  // 将 d1 移回 f1，清理临时文档以保持后续删目录测试前置一致
  docstore.moveDoc(d1.id, f1.id)
  docstore.deleteDoc(d2.id)
  docstore.deleteDoc(d3.id)
  docstore.deleteDoc(d4.id)

  // 6. 删除文件夹：保护「未分类」、默认拒绝非空、支持移回未分类并删除
  assertThrows(() => docstore.removeFolder(ROOT_FOLDER), /不能删除/, 'blocks deleting root folder')
  assertThrows(() => docstore.removeFolder(f1.id), /还有文件/, 'blocks deleting non-empty folder by default')

  const afterMoveDelete = docstore.removeFolder(f1.id, { moveDocsToRoot: true })
  assert(!afterMoveDelete.some((f) => f.id === f1.id), 'removes non-empty folder when moveDocsToRoot=true')
  assert(docstore.getDoc(d1.id)?.folderId === ROOT_FOLDER, 'moves affected docs back to root on folder delete')

  const afterEmptyDelete = docstore.removeFolder(f2.id)
  assert(afterEmptyDelete.length === 1 && afterEmptyDelete[0].id === ROOT_FOLDER, 'removes empty folder cleanly')

  // 7. 嵌套多级文件夹与非法父目录拦截
  const rootParent = docstore.createFolder('Research')
  const childFolder = docstore.createFolder('Papers', rootParent.id)
  const grandChild = docstore.createFolder('2025', childFolder.id)
  assert(grandChild.parentId === childFolder.id && docstore.listFolders().length >= 4, 'nested folders persist parent relationships')
  assertThrows(() => docstore.createFolder('Invalid', 'missing-parent'), /父文件夹不存在|不存在/, 'rejects invalid parent folder')

  // 8. 磁盘旧文档 profile.outline 为字符串数组时，getDoc 自动规范化为 { gist }[]
  const legacyProfileDoc = {
    ...makeDoc('doc_legacy_outline', ROOT_FOLDER),
    profile: {
      title: 'Legacy Outline',
      domain: '计算机科学',
      summary: '测试旧版大纲兼容',
      audience: '研究者',
      style: '论文',
      keyTerms: [{ en: 'Gaussian', zh: '高斯' }],
      outline: ['引言：背景回顾', { gist: '方法：三维高斯' }]
    }
  }
  writeFileSync(join(docsDir, 'doc_legacy_outline.json'), JSON.stringify(legacyProfileDoc))
  const loadedLegacy = docstore.getDoc('doc_legacy_outline')
  assert(
    loadedLegacy !== null &&
      loadedLegacy.profile !== null &&
      loadedLegacy.profile.outline.length === 2 &&
      loadedLegacy.profile.outline[0].gist === '引言：背景回顾' &&
      loadedLegacy.profile.outline[1].gist === '方法：三维高斯' &&
      loadedLegacy.profile.keyTerms[0].note === '',
    'getDoc normalizes legacy string[] profile.outline and missing keyTerm note on read'
  )

  console.log('\nALL FOLDER SMOKE TESTS PASSED')
} finally {
  rmSync(testUserData, { recursive: true, force: true })
}
