// 冒烟测试：精读笔记工作台（主进程 IPC 参数校验与导出、纯函数筛选/归组/AI 摘要、useReaderAnnotations 状态机）
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { effectScope, ref } from 'vue'
import { dialog, ipcMain } from 'electron'
import type { ReaderAnnotation } from '../../src/shared/annotations.ts'
import type { DocData } from '../../src/shared/types.ts'

const userData = mkdtempSync(join(tmpdir(), 'reader-ann-workbench-'))
process.env.READER_TEST_USER_DATA = userData

const localStorageMem = new Map<string, string>()
const rootStyleMem = new Map<string, string>()

Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    documentElement: {
      dataset: {} as Record<string, string>,
      classList: { add: () => undefined, remove: () => undefined },
      style: {
        setProperty: (k: string, v: string) => rootStyleMem.set(k, v),
        removeProperty: (k: string) => rootStyleMem.delete(k)
      }
    }
  }
})

let ipcBacking: ReaderAnnotation[] = []
let upsertCalls = 0
let updateCalls = 0

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => localStorageMem.get(key) ?? null,
      setItem: (key: string, val: string) => { localStorageMem.set(key, val) },
      removeItem: (key: string) => { localStorageMem.delete(key) }
    },
    getSelection: () => ({ removeAllRanges: () => undefined }),
    electronAPI: {
      setWindowTheme: async () => undefined,
      writeClipboard: () => undefined,
      annotationsList: async () => [...ipcBacking],
      annotationsMigrate: async (_args: unknown) => [...ipcBacking],
      annotationsUpsert: async (input: any) => {
        upsertCalls++
        const now = Date.now()
        const next: ReaderAnnotation = {
          id: input.id,
          docId: input.docId,
          kind: input.kind ?? 'highlight',
          source: input.source ?? 'manual',
          color: input.color,
          quote: input.quote ?? '',
          pairedQuote: input.pairedQuote,
          note: input.note ?? '',
          paraIdx: input.paraIdx,
          pageNumber: input.pageNumber,
          side: input.side,
          tags: input.tags,
          resolved: input.resolved,
          anchor: input.anchor,
          createdAt: input.createdAt ?? now,
          updatedAt: now
        }
        ipcBacking = [next, ...ipcBacking.filter((item) => item.id !== next.id)]
        return [...ipcBacking]
      },
      annotationsUpdate: async ({ id, patch }: { docId: string; id: string; patch: Partial<ReaderAnnotation> }) => {
        updateCalls++
        ipcBacking = ipcBacking.map((item) => (item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item))
        return [...ipcBacking]
      },
      annotationsDelete: async ({ id }: { docId: string; id: string }) => {
        ipcBacking = ipcBacking.filter((item) => item.id !== id)
        return [...ipcBacking]
      }
    }
  }
})

const stubIpcMain = ipcMain as unknown as {
  _handlers: Map<string, (e: unknown, ...args: unknown[]) => unknown>
  removeHandler: (channel: string) => void
}
const origSaveDialog = dialog.showSaveDialog

try {
  // 1. 主进程 annotations IPC 校验与导出通道
  const docstore = await import('../../src/main/storage/docstore.ts')
  const { registerAnnotationsIpc } = await import('../../src/main/ipc/annotations.ts')
  registerAnnotationsIpc()

  const invoke = async (channel: string, ...args: unknown[]) => {
    const handler = stubIpcMain._handlers.get(channel)
    assert.ok(handler, `handler registered for ${channel}`)
    return handler({}, ...args)
  }

  const testDoc: DocData = {
    id: 'doc_ipc_ann',
    title: 'IPC Notes Paper',
    name: 'ipc-notes.pdf',
    sourcePath: '/tmp/ipc-notes.pdf',
    folderId: 'root',
    sourceFormat: 'pdf',
    direction: 'en-zh',
    createdAt: 100,
    updatedAt: 100,
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: {
      title: 'IPC Notes Paper',
      domain: '系统',
      summary: '摘要',
      audience: '工程',
      style: '论文',
      keyTerms: [{ en: 'IPC', zh: '进程通信', note: '' }],
      outline: []
    },
    pairsCount: 2,
    translatedCount: 2,
    translationStatus: 'done',
    pairs: [
      { id: 'p0', en: 'First sentence.', zh: '第一句。', zhStatus: 'done', bbox: { x: 0, y: 0, width: 100, height: 20, page: 1 } },
      { id: 'p1', en: 'Second sentence.', zh: '第二句。', zhStatus: 'done', bbox: { x: 0, y: 30, width: 100, height: 20, page: 2 } }
    ]
  }
  docstore.saveDoc(testDoc)

  await assert.rejects(
    () => invoke('annotations:upsert', { docId: testDoc.id, color: 'purple', quote: 'x', note: '', paraIdx: 0, side: 'en' }),
    /标注颜色无效/
  )
  await assert.rejects(
    () => invoke('annotations:upsert', { docId: testDoc.id, color: 'amber', quote: 'x', note: '', paraIdx: 0, side: 'fr' }),
    /标注栏位无效/
  )
  await assert.rejects(
    () => invoke('annotations:update', { docId: testDoc.id, id: 'a1', patch: { resolved: 'yes' } }),
    /布尔值/
  )

  const upserted = (await invoke('annotations:upsert', {
    id: 'ipc_a1',
    docId: testDoc.id,
    color: 'blue',
    quote: 'First sentence.',
    note: '为何如此？ #核心',
    paraIdx: 0,
    pageNumber: 1,
    side: 'en'
  })) as ReaderAnnotation[]
  assert.equal(upserted.length, 1)
  assert.deepEqual(upserted[0].tags, ['核心'])

  const updatedViaIpc = (await invoke('annotations:update', {
    docId: testDoc.id,
    id: 'ipc_a1',
    patch: { resolved: true }
  })) as ReaderAnnotation[]
  assert.equal(updatedViaIpc[0].resolved, true)

  const listedAll = (await invoke('annotations:listAll')) as ReaderAnnotation[]
  assert.equal(listedAll.length, 1)

  const exportPath = join(userData, 'exported-notes.md')
  ;(dialog as any).showSaveDialog = async () => ({ canceled: false, filePath: exportPath })
  const exportRes = (await invoke('annotations:exportFile', { docId: testDoc.id, template: 'obsidian' })) as {
    canceled: boolean
    filePath?: string
  }
  assert.equal(exportRes.canceled, false)
  const exportedContent = readFileSync(exportPath, 'utf-8')
  assert.match(exportedContent, /^---\n/)
  assert.match(exportedContent, /为何如此？/)

  ;(dialog as any).showSaveDialog = async () => ({ canceled: true })
  const canceledRes = (await invoke('annotations:exportFile', { docId: testDoc.id })) as { canceled: boolean }
  assert.equal(canceledRes.canceled, true)

  await assert.rejects(() => invoke('annotations:exportFile', { docId: 'missing_doc' }), /找不到要导出的文档/)

  const afterDelete = (await invoke('annotations:delete', { docId: testDoc.id, id: 'ipc_a1' })) as ReaderAnnotation[]
  assert.equal(afterDelete.length, 0)

  // 2. 纯函数筛选、标签聚合、章节归组与 AI 提示词构建
  const {
    buildAiAnnotationPrompt,
    collectAnnotationTags,
    filterAnnotations,
    formatAnnotationLocation,
    groupAnnotationsByChapter
  } = await import('../../src/renderer/src/core/annotations.ts')

  const sampleNotes: ReaderAnnotation[] = [
    {
      id: 'n1',
      docId: testDoc.id,
      kind: 'highlight',
      source: 'manual',
      color: 'amber',
      quote: 'Attention mechanism',
      pairedQuote: '注意力机制',
      note: '关键概念 #架构 #重点',
      paraIdx: 0,
      pageNumber: 1,
      side: 'en',
      tags: ['架构', '重点'],
      createdAt: 10,
      updatedAt: 10
    },
    {
      id: 'n2',
      docId: testDoc.id,
      kind: 'highlight',
      source: 'manual',
      color: 'blue',
      quote: 'Scaling factor',
      note: '为什么除以根号 d_k？ #数学',
      paraIdx: 4,
      pageNumber: 2,
      side: 'en',
      tags: ['数学'],
      createdAt: 20,
      updatedAt: 30
    },
    {
      id: 'n3',
      docId: testDoc.id,
      kind: 'highlight',
      source: 'manual',
      color: 'blue',
      quote: 'Resolved question',
      note: '已懂',
      paraIdx: 5,
      side: 'zh',
      resolved: true,
      createdAt: 25,
      updatedAt: 25
    },
    {
      id: 'n4',
      docId: testDoc.id,
      kind: 'doc-note',
      source: 'selection-ask',
      color: 'green',
      quote: '',
      note: '全篇核心提炼 #架构',
      paraIdx: -1,
      side: 'zh',
      tags: ['架构'],
      createdAt: 40,
      updatedAt: 40
    },
    {
      id: 'n5',
      docId: testDoc.id,
      kind: 'highlight',
      source: 'manual',
      color: 'rose',
      quote: 'Pure highlight only',
      note: '',
      paraIdx: 2,
      side: 'en',
      createdAt: 15,
      updatedAt: 15
    }
  ]

  assert.equal(formatAnnotationLocation(sampleNotes[0], true), 'P1 · 第 1 段 · 原文')
  assert.equal(formatAnnotationLocation(sampleNotes[0], false), 'P1 · 第 1 段')
  assert.equal(formatAnnotationLocation(sampleNotes[3], true), '全文笔记')

  assert.deepEqual(collectAnnotationTags(sampleNotes).slice(0, 1), ['架构'])
  assert.deepEqual(
    filterAnnotations(sampleNotes, { color: 'all', kind: 'questions', tag: '', query: '', sortOrder: 'position' }).map((n) => n.id),
    ['n2']
  )
  assert.deepEqual(
    filterAnnotations(sampleNotes, { color: 'all', kind: 'highlight-only', tag: '', query: '', sortOrder: 'position' }).map((n) => n.id),
    ['n5']
  )
  assert.deepEqual(
    filterAnnotations(sampleNotes, { color: 'all', kind: 'ai', tag: '', query: '', sortOrder: 'position' }).map((n) => n.id),
    ['n4']
  )
  assert.deepEqual(
    filterAnnotations(sampleNotes, { color: 'all', kind: 'all', tag: '', query: '注意力机制', sortOrder: 'position' }).map((n) => n.id),
    ['n1']
  )

  const chapters = [
    { id: 'c1', title: '第一章 引言', paraIdx: 1 },
    { id: 'c2', title: '第二章 方法', paraIdx: 4 }
  ]
  const grouped = groupAnnotationsByChapter(
    filterAnnotations(sampleNotes, { color: 'all', kind: 'all', tag: '', query: '', sortOrder: 'position' }),
    chapters,
    true,
    'position'
  )
  assert.deepEqual(
    grouped.map((g) => g.title),
    ['全文笔记与总结', '文档开头', '第一章 引言', '第二章 方法']
  )
  const flatRecent = groupAnnotationsByChapter(sampleNotes, chapters, true, 'recent')
  assert.equal(flatRecent.length, 1)
  assert.equal(flatRecent[0].title, '')

  const questionsPrompt = buildAiAnnotationPrompt('questions', sampleNotes)
  assert.ok(questionsPrompt && questionsPrompt.includes('Scaling factor') && !questionsPrompt.includes('Resolved question'))
  assert.equal(buildAiAnnotationPrompt('questions', [sampleNotes[0], sampleNotes[2]]), null)
  const summaryPrompt = buildAiAnnotationPrompt('summary', sampleNotes)
  assert.ok(summaryPrompt && summaryPrompt.includes('精读总结') && summaryPrompt.includes('全篇核心提炼'))

  // 3. useReaderAnnotations 状态机实测（笔记模式、去重合并、全文笔记、AI 问答沉淀、撤销创建与恢复删除）
  const { useReaderAnnotations } = await import('../../src/renderer/src/composables/useReaderAnnotations.ts')
  const { store } = await import('../../src/renderer/src/stores/app.ts')
  store.docs = [{ ...testDoc, annotationCount: 0 }]

  const scope = effectScope()
  const docRef = ref<DocData | null>(testDoc)
  const pairsRef = ref(testDoc.pairs)
  const activeIdxRef = ref(0)
  let drawerOpenedCount = 0
  let flushCount = 0

  const ann = scope.run(() =>
    useReaderAnnotations({
      doc: docRef,
      pairs: pairsRef,
      activeIdx: activeIdxRef,
      onOpenDrawer: () => { drawerOpenedCount++ },
      onFlushPopover: () => { flushCount++ }
    })
  )!

  await new Promise((r) => setTimeout(r, 10))
  assert.equal(ann.noteMode.value, false)
  ann.toggleNoteMode()
  assert.equal(ann.noteMode.value, true)
  assert.equal(ann.isNoteAutoHighlightActive(), true)

  ann.setPenColor('blue')
  await ann.handleNoteModeAutoSelection({
    context: { selectedText: 'First sentence.', sourceSide: 'en', paraIdx: 0, pageNumber: 1 },
    rect: { left: 10, top: 20, right: 80, bottom: 40 }
  })
  assert.equal(ann.annotations.value.length, 1)
  assert.equal(ann.annotations.value[0].color, 'blue')
  assert.equal(ann.annotations.value[0].pairedQuote, '第一句。')
  assert.equal(ann.isArmedForTyping.value, true)
  assert.equal(ann.canUndo.value, true)
  assert.equal(store.docs[0].annotationCount, 1)

  // 同位置重复划选：合并更新而非重复新建
  const prevUpserts = upsertCalls
  const prevUpdates = updateCalls
  await ann.addSelectionAnnotation({
    context: { selectedText: 'First sentence.', sourceSide: 'en', paraIdx: 0, pageNumber: 1 },
    color: 'rose',
    withNote: true
  })
  assert.equal(upsertCalls, prevUpserts, 'duplicate selection should not create a second annotation')
  assert.equal(updateCalls, prevUpdates + 1, 'duplicate selection should update existing annotation')
  assert.equal(ann.annotations.value[0].color, 'rose')
  assert.equal(ann.popover.mode, 'editing')

  // AI 划词回复沉淀：有划词合并高亮，无划词存全文笔记
  await ann.saveSelectionAskReply({
    context: { selectedText: '', sourceSide: 'zh', paraIdx: 0 },
    question: '总结这段',
    reply: '核心是进程通信。'
  })
  assert.equal(ann.annotations.value.length, 2)
  assert.equal(ann.annotations.value[0].kind, 'doc-note')
  assert.equal(ann.annotations.value[0].source, 'selection-ask')

  // 撤销上一次创建（删除刚创建的 doc-note）
  assert.equal(await ann.undoLastAction(), true)
  assert.equal(ann.annotations.value.length, 1)

  // 删除后再撤销恢复快照
  const targetId = ann.annotations.value[0].id
  await ann.deleteById(targetId)
  assert.equal(ann.annotations.value.length, 0)
  assert.equal(await ann.undoLastAction(), true)
  assert.equal(ann.annotations.value.length, 1)
  assert.equal(ann.annotations.value[0].id, targetId)

  ann.openDrawerWithFocus()
  assert.equal(ann.annotationsOpen.value, true)
  assert.equal(drawerOpenedCount, 1)
  ann.exitNoteMode()
  assert.equal(ann.noteMode.value, false)
  assert.equal(ann.popover.open, false)
  assert.ok(flushCount >= 2)
  ann.cleanup()
  scope.stop()

  console.log('ALL READER ANNOTATIONS WORKBENCH SMOKE TESTS PASSED')
} finally {
  ;(dialog as any).showSaveDialog = origSaveDialog
  for (const ch of [
    'annotations:list',
    'annotations:listAll',
    'annotations:upsert',
    'annotations:update',
    'annotations:delete',
    'annotations:migrate',
    'annotations:exportFile'
  ]) {
    stubIpcMain.removeHandler(ch)
  }
  rmSync(userData, { recursive: true, force: true })
}
