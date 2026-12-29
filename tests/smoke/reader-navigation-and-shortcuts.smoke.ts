// 冒烟测试：阅读器导航状态机（useReaderNavigation）、快捷键仲裁（useReaderShortcuts）与目录抽屉筛选/排序辅助函数
import assert from 'node:assert/strict'
import { effectScope, nextTick, ref } from 'vue'
import type { AnnotationColor, ReaderAnnotation } from '../../src/shared/annotations.ts'
import type { DocData } from '../../src/shared/types.ts'
import {
  filterOutlineItems,
  filterPageOverviews,
  sortReaderBookmarks,
  type DocOutlineItem,
  type DocPageOverviewItem,
  type ReaderBookmark
} from '../../src/renderer/src/core/docOutline.ts'
import { useReaderNavigation } from '../../src/renderer/src/composables/useReaderNavigation.ts'
import {
  createReaderShortcutHandlers,
  isEditableShortcutTarget
} from '../../src/renderer/src/composables/useReaderShortcuts.ts'

const memory = new Map<string, string>()
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value) },
      removeItem: (key: string) => { memory.delete(key) }
    }
  }
})

// 1. 纯函数：目录筛选、按页速览筛选、书签排序
const outlineFixture: DocOutlineItem[] = [
  { id: 'o1', title: '引言', subtitle: 'Introduction', level: 1, paraIdx: 0, page: 1, source: 'pdf' },
  { id: 'o2', title: '方法论', subtitle: 'Methodology', level: 1, paraIdx: 5, page: 3, source: 'pdf' }
]
assert.equal(filterOutlineItems(outlineFixture, 'method').length, 1)
assert.equal(filterOutlineItems(outlineFixture, '第3页')[0].id, 'o2')
assert.equal(filterOutlineItems(outlineFixture, '   ').length, 2)

const pageFixture: DocPageOverviewItem[] = [
  { page: 1, preview: '摘要与背景', secondary: 'Abstract', paraIdx: 0, paraCount: 2 },
  { page: 2, preview: '实验结果', secondary: 'Results', paraIdx: 2, paraCount: 3 }
]
assert.equal(filterPageOverviews(pageFixture, 'results')[0].page, 2)
assert.equal(filterPageOverviews(pageFixture, 'p1')[0].page, 1)

const bookmarkFixture: ReaderBookmark[] = [
  { id: 'b2', docId: 'd1', title: '后页', paraIdx: 8, pageNumber: 5, createdAt: 20, updatedAt: 20 },
  { id: 'b1', docId: 'd1', title: '前页晚建', paraIdx: 2, pageNumber: 2, createdAt: 30, updatedAt: 30 },
  { id: 'b0', docId: 'd1', title: '前页早建', paraIdx: 1, pageNumber: 2, createdAt: 10, updatedAt: 10 }
]
assert.deepEqual(sortReaderBookmarks(bookmarkFixture, true).map((b) => b.id), ['b0', 'b1', 'b2'])
assert.deepEqual(sortReaderBookmarks(bookmarkFixture, false).map((b) => b.id), ['b0', 'b1', 'b2'])

// 2. useReaderNavigation 状态机：跳转、PDF 内置目录订阅、书签 CRUD、全文搜索循环
const navDoc: DocData = {
  id: 'doc-nav-1',
  title: 'Nav Test',
  name: 'nav.pdf',
  sourcePath: '/tmp/nav.pdf',
  folderId: 'root',
  sourceFormat: 'pdf',
  direction: 'en-zh',
  createdAt: 1,
  updatedAt: 1,
  pct: 0,
  lastParaIdx: 0,
  lastParaId: 'p0',
  offsetRatio: 0,
  readMask: [],
  profile: null,
  pairsCount: 2,
  translatedCount: 2,
  translationStatus: 'done',
  pairs: [
    { id: 'p0', en: 'Alpha signal', zh: '阿尔法信号', zhStatus: 'done', bbox: { x: 0, y: 0, width: 100, height: 20, page: 1 } },
    { id: 'p1', en: 'Alpha conclusion', zh: '阿尔法结论', zhStatus: 'done', bbox: { x: 0, y: 0, width: 100, height: 20, page: 4 } }
  ]
}

const docRef = ref<DocData | null>(navDoc)
const pairsRef = ref(navDoc.pairs)
const isPdfRef = ref(true)
const totalPdfPagesRef = ref(5)
const scrolledPages: number[] = []
const recordedPages: number[] = []
const scrolledParas: number[] = []
const linkedParas: number[] = []
const flashedIds: string[] = []
let closedAnnDrawer = 0
let focusedToc = 0
let focusedFind = 0
let pdfOutlineUnsubscribed = 0

const scope = effectScope()
const nav = scope.run(() =>
  useReaderNavigation({
    doc: docRef,
    pairs: pairsRef,
    isPdf: isPdfRef,
    totalPdfPages: totalPdfPagesRef,
    scrollToPara: (idx) => scrolledParas.push(idx),
    recordPdfVisiblePages: (page) => recordedPages.push(page),
    linkPara: (idx) => linkedParas.push(idx),
    triggerAnnotationFlash: (id) => flashedIds.push(id),
    closeAnnotationsDrawer: () => { closedAnnDrawer++ },
    getPdfCanvas: () => ({
      scrollToPage: (page) => {
        scrolledPages.push(page)
        return true
      },
      scrollToAnnotation: () => false
    }),
    getTextPanes: () => ({
      scrollToAnnotation: () => false
    }),
    focusTocJump: () => { focusedToc++ },
    focusFindBar: () => { focusedFind++ },
    subscribePdf: (_id, cb) => {
      cb({
        numPages: 5,
        async getOutline() {
          return [{ title: 'Chapter 1', dest: [0] }]
        },
        async getDestination() {
          return null
        },
        async getPageIndex() {
          return 0
        }
      })
      return () => { pdfOutlineUnsubscribed++ }
    }
  })
)!

await nextTick()
await new Promise((r) => setTimeout(r, 10))
assert.equal(nav.outlineItems.value[0]?.source, 'pdf')
assert.equal(nav.pageOverviews.value.length, 5)

nav.jumpToPdfPage(99)
assert.equal(scrolledPages[scrolledPages.length - 1], 5, 'jumpToPdfPage clamps out-of-range page')
assert.equal(recordedPages[recordedPages.length - 1], 5)

// 搜索命中循环前进/后退
nav.openFind()
await nextTick()
assert.equal(focusedFind, 1)
nav.findQuery.value = 'alpha'
await nextTick()
assert.equal(nav.findHits.value.length, 2)
nav.advanceFind(1)
assert.equal(nav.findIndex.value, 1)
assert.equal(scrolledPages[scrolledPages.length - 1], 4)
nav.advanceFind(1)
assert.equal(nav.findIndex.value, 0, 'advanceFind wraps around cleanly')

// 书签增删改
nav.addCurrentBookmark({ title: '重要页', paraIdx: 1, pageNumber: 4 })
assert.equal(nav.bookmarks.value.length, 1)
const bmId = nav.bookmarks.value[0].id
nav.onRenameBookmark(bmId, '  核心结论  ')
assert.equal(nav.bookmarks.value[0].title, '核心结论')
nav.onDeleteBookmark(bmId)
assert.equal(nav.bookmarks.value.length, 0)

// 批注跳转（doc-note 不触发闪光，文本模式触发 linkPara + scrollToPara 回退）
const docNoteAnn: ReaderAnnotation = {
  id: 'dn1', docId: navDoc.id, kind: 'doc-note', source: 'manual', color: 'amber',
  quote: '', note: 'doc', paraIdx: -1, side: 'zh', createdAt: 1, updatedAt: 1
}
nav.jumpToAnnotation(docNoteAnn)
assert.equal(flashedIds.length, 0)

isPdfRef.value = false
await nextTick()
assert.equal(pdfOutlineUnsubscribed, 1, 'switching out of PDF unsubscribes shared PDF listener')
const hlAnn: ReaderAnnotation = {
  id: 'hl1', docId: navDoc.id, kind: 'highlight', source: 'manual', color: 'amber',
  quote: 'Alpha', note: '', paraIdx: 1, side: 'en', createdAt: 1, updatedAt: 1
}
nav.jumpToAnnotation(hlAnn)
assert.deepEqual(flashedIds, ['hl1'])
assert.deepEqual(linkedParas, [1])
assert.deepEqual(scrolledParas, [1])

nav.openTocJump()
await nextTick()
assert.equal(nav.tocOpen.value, true)
assert.equal(closedAnnDrawer, 1)
assert.equal(focusedToc, 1)
scope.stop()

// 3. useReaderShortcuts：输入态识别、快捷键路由与 Esc 逐级收起链
const plainInput = { dataset: {}, closest: (sel: string) => (sel.includes('input') ? ({} as Element) : null) } as unknown as EventTarget
const armedCapture = {
  dataset: { noteCapture: 'armed' },
  closest: () => ({} as Element)
} as unknown as EventTarget
const bodyTarget = { dataset: {}, closest: () => null } as unknown as EventTarget
assert.equal(isEditableShortcutTarget(plainInput), true)
assert.equal(isEditableShortcutTarget(armedCapture), false, 'armed note capture textarea must not block reader shortcuts')
assert.equal(isEditableShortcutTarget(bodyTarget), false)

const calls: string[] = []
const state = {
  noteMode: true,
  canUndo: true,
  findOpen: false,
  canTocJump: true,
  selectionBar: true,
  wordPop: true,
  toolbarPop: true,
  annPop: true,
  exportModal: true,
  glossaryModal: true,
  annDrawer: true,
  tocOpen: true,
  askFloat: true
}

const { onGlobalKeyDown, onGlobalMouseDown } = createReaderShortcutHandlers({
  os: 'darwin',
  isNoteMode: () => state.noteMode,
  setPenColor: (c: AnnotationColor) => calls.push(`pen:${c}`),
  canUndoAnnotation: () => state.canUndo,
  undoAnnotation: () => { calls.push('undo') },
  isFindOpen: () => state.findOpen,
  openFind: () => { state.findOpen = true; calls.push('openFind') },
  closeFind: () => { state.findOpen = false; calls.push('closeFind') },
  canOpenTocJump: () => state.canTocJump,
  openTocJump: () => calls.push('openTocJump'),
  zoomIn: () => calls.push('zoomIn'),
  zoomOut: () => calls.push('zoomOut'),
  resetZoom: () => calls.push('resetZoom'),
  isSelectionBarOpen: () => state.selectionBar,
  closeSelectionBar: () => { state.selectionBar = false; calls.push('closeSelectionBar') },
  isWordPopOpen: () => state.wordPop,
  closeWordPop: () => { state.wordPop = false; calls.push('closeWordPop') },
  dismissToolbarOnEscape: () => {
    if (!state.toolbarPop) return false
    state.toolbarPop = false
    calls.push('dismissToolbar')
    return true
  },
  handleToolbarOutsideMouseDown: () => calls.push('toolbarOutside'),
  isAnnotationPopoverOpen: () => state.annPop,
  flushAndCloseAnnotationPopover: () => { state.annPop = false; calls.push('closeAnnPop') },
  isExportModalOpen: () => state.exportModal,
  closeExportModal: () => { state.exportModal = false; calls.push('closeExport') },
  isGlossaryModalOpen: () => state.glossaryModal,
  closeGlossaryModal: () => { state.glossaryModal = false; calls.push('closeGlossary') },
  isAnnotationsDrawerOpen: () => state.annDrawer,
  closeAnnotationsDrawer: () => { state.annDrawer = false; calls.push('closeAnnDrawer') },
  isTocOpen: () => state.tocOpen,
  closeToc: () => { state.tocOpen = false; calls.push('closeToc') },
  exitNoteMode: () => { state.noteMode = false; calls.push('exitNoteMode') },
  isAskFloatOpen: () => state.askFloat,
  closeAskFloat: () => { state.askFloat = false; calls.push('closeAskFloat') }
})

const makeKey = (overrides: Partial<KeyboardEvent> & { target?: EventTarget }): KeyboardEvent =>
  ({
    key: '',
    code: '',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: armedCapture,
    preventDefault: () => undefined,
    ...overrides
  }) as KeyboardEvent

onGlobalKeyDown(makeKey({ altKey: true, code: 'Digit3', key: '£' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: 'z' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: 'g' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: '+' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: '-' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: '0' }))
onGlobalKeyDown(makeKey({ metaKey: true, key: 'f' }))
// 输入框内不触发快捷键
onGlobalKeyDown(makeKey({ metaKey: true, key: 'z', target: plainInput }))

assert.deepEqual(calls, ['pen:blue', 'undo', 'openTocJump', 'zoomIn', 'zoomOut', 'resetZoom', 'openFind'])

// Esc 严格按优先级逐级收起：find -> selectionBar -> wordPop -> toolbar -> annPop -> export -> glossary -> annDrawer -> toc -> noteMode -> askFloat
calls.length = 0
for (let i = 0; i < 11; i++) {
  onGlobalKeyDown(makeKey({ key: 'Escape', target: bodyTarget }))
}
assert.deepEqual(calls, [
  'closeFind',
  'closeSelectionBar',
  'closeWordPop',
  'dismissToolbar',
  'closeAnnPop',
  'closeExport',
  'closeGlossary',
  'closeAnnDrawer',
  'closeToc',
  'exitNoteMode',
  'closeAskFloat'
])

// 点击外部区域时收起浮层并通知顶栏
calls.length = 0
state.selectionBar = true
state.annPop = true
state.wordPop = true
onGlobalMouseDown({ target: bodyTarget } as unknown as MouseEvent)
assert.deepEqual(calls, ['closeSelectionBar', 'closeAnnPop', 'closeWordPop', 'toolbarOutside'])

console.log('ALL READER NAVIGATION & SHORTCUTS SMOKE TESTS PASSED')
