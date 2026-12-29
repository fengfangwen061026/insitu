import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { ReaderAnnotation } from '@shared/annotations'
import type { DocData, ParaPair } from '@shared/types'
import {
  addBookmark,
  buildPdfPageOverviews,
  deleteBookmark,
  extractDocOutline,
  extractProfileOutline,
  loadBookmarks,
  resolvePdfNativeOutline,
  updateBookmark,
  type PdfNativeOutlineNode,
  type PdfOutlineDocumentLike,
  type ReaderBookmark
} from '@renderer/core/docOutline'
import { searchDocPairs, type DocSearchHit } from '@renderer/core/docSearch'
import { clampPdfPage } from '@renderer/core/pdfInplaceHelpers'
import { createSampleDemoBookmarks, isSampleDocId } from '@renderer/core/sampleReaderSandbox'

export interface ReaderNavigationPdfCanvas {
  scrollToPage: (pageNumber: number) => boolean
  scrollToAnnotation: (annotation: ReaderAnnotation) => boolean
}

export interface ReaderNavigationTextPanes {
  scrollToAnnotation: (annotation: ReaderAnnotation) => boolean
}

export interface UseReaderNavigationOptions {
  doc: Ref<DocData | null>
  pairs: Ref<ParaPair[]>
  isPdf: Ref<boolean>
  totalPdfPages: Ref<number>
  scrollToPara: (idx: number, offsetRatio?: number) => void
  recordPdfVisiblePages: (currentPage: number, visiblePages: number[], totalPages: number) => void
  linkPara: (idx: number, sentIdx?: number) => void
  triggerAnnotationFlash: (id: string) => void
  closeAnnotationsDrawer: () => void
  getPdfCanvas: () => ReaderNavigationPdfCanvas | null
  getTextPanes: () => ReaderNavigationTextPanes | null
  focusTocJump: () => void
  focusFindBar: () => void
  subscribePdf: (docId: string, cb: (pdfDoc: PdfOutlineDocumentLike) => void) => () => void
}

/**
 * 阅读器导航与全文检索状态机：
 * 统一管理双语目录、PDF 内置书签树、按页速览、用户书签、页码/段落/批注跳转与全文搜索。
 */
export function useReaderNavigation(opts: UseReaderNavigationOptions) {
  const bookmarks = ref<ReaderBookmark[]>([])
  const pdfNativeOutline = ref<PdfNativeOutlineNode[]>([])
  const tocOpen = ref(false)
  const findOpen = ref(false)
  const findQuery = ref('')
  const findHits = ref<DocSearchHit[]>([])
  const findIndex = ref(0)

  const outlineItems = computed(() =>
    opts.doc.value ? extractDocOutline(opts.doc.value, pdfNativeOutline.value) : []
  )
  const profileOutlineItems = computed(() =>
    opts.doc.value ? extractProfileOutline(opts.doc.value) : []
  )
  const pageOverviews = computed(() =>
    opts.isPdf.value && opts.doc.value
      ? buildPdfPageOverviews(opts.pairs.value, opts.totalPdfPages.value)
      : []
  )

  watch(
    () => opts.doc.value?.id,
    (id) => {
      if (!id) {
        bookmarks.value = []
        return
      }
      bookmarks.value = isSampleDocId(id) ? createSampleDemoBookmarks() : loadBookmarks(id)
    },
    { immediate: true }
  )

  watch(
    [() => opts.doc.value?.id, opts.isPdf],
    ([id, pdfMode], _prev, onCleanup) => {
      pdfNativeOutline.value = []
      if (!id || !pdfMode) return
      let cancelled = false
      const unsubscribe = opts.subscribePdf(id, (pdfDoc) => {
        void resolvePdfNativeOutline(pdfDoc).then((items) => {
          if (!cancelled && opts.doc.value?.id === id) {
            pdfNativeOutline.value = items
          }
        })
      })
      onCleanup(() => {
        cancelled = true
        unsubscribe()
      })
    },
    { immediate: true }
  )

  watch([opts.pairs, findQuery], () => {
    findHits.value = searchDocPairs(opts.pairs.value, findQuery.value)
    findIndex.value = findHits.value.length ? Math.min(findIndex.value, findHits.value.length - 1) : 0
  })

  function jumpToPdfPage(pageNumber: number): void {
    if (!opts.isPdf.value || opts.totalPdfPages.value <= 0) return
    const target = clampPdfPage(pageNumber, opts.totalPdfPages.value)
    if (!opts.getPdfCanvas()?.scrollToPage(target)) return
    opts.recordPdfVisiblePages(target, [target], opts.totalPdfPages.value)
  }

  function jumpToPara(paraIdx: number, pageNumber?: number): void {
    if (opts.isPdf.value) {
      const targetPage = pageNumber ?? (paraIdx >= 0 ? opts.pairs.value[paraIdx]?.bbox?.page : undefined)
      if (targetPage) jumpToPdfPage(targetPage)
      return
    }
    if (paraIdx >= 0) {
      opts.scrollToPara(paraIdx, 0.5)
    }
  }

  function jumpToAnnotation(annotation: ReaderAnnotation): void {
    if (annotation.kind === 'doc-note') return
    opts.triggerAnnotationFlash(annotation.id)
    if (opts.isPdf.value) {
      if (opts.getPdfCanvas()?.scrollToAnnotation(annotation)) {
        const targetPage =
          annotation.pageNumber ??
          (annotation.paraIdx >= 0 ? opts.pairs.value[annotation.paraIdx]?.bbox?.page : undefined)
        if (targetPage && opts.totalPdfPages.value > 0) {
          const clamped = clampPdfPage(targetPage, opts.totalPdfPages.value)
          opts.recordPdfVisiblePages(clamped, [clamped], opts.totalPdfPages.value)
        }
        return
      }
      jumpToPara(annotation.paraIdx, annotation.pageNumber)
      return
    }
    if (annotation.paraIdx >= 0) opts.linkPara(annotation.paraIdx)
    if (!opts.getTextPanes()?.scrollToAnnotation(annotation)) {
      jumpToPara(annotation.paraIdx, annotation.pageNumber)
    }
  }

  function toggleToc(): void {
    opts.closeAnnotationsDrawer()
    tocOpen.value = !tocOpen.value
  }

  function openTocJump(): void {
    opts.closeAnnotationsDrawer()
    tocOpen.value = true
    void nextTick(() => opts.focusTocJump())
  }

  function addCurrentBookmark(payload: {
    title: string
    paraIdx: number
    pageNumber?: number
    excerpt?: string
  }): void {
    if (!opts.doc.value) return
    if (isSampleDocId(opts.doc.value.id)) {
      const now = Date.now()
      bookmarks.value = [
        ...bookmarks.value,
        {
          id: `sample_bm_${now.toString(36)}`,
          docId: opts.doc.value.id,
          title: payload.title,
          paraIdx: payload.paraIdx,
          pageNumber: payload.pageNumber,
          excerpt: payload.excerpt,
          createdAt: now,
          updatedAt: now
        }
      ]
      return
    }
    bookmarks.value = [
      ...bookmarks.value,
      addBookmark({
        docId: opts.doc.value.id,
        title: payload.title,
        paraIdx: payload.paraIdx,
        pageNumber: payload.pageNumber,
        excerpt: payload.excerpt
      })
    ]
  }

  function onDeleteBookmark(id: string): void {
    if (!opts.doc.value) return
    if (isSampleDocId(opts.doc.value.id)) {
      bookmarks.value = bookmarks.value.filter((item) => item.id !== id)
      return
    }
    deleteBookmark(opts.doc.value.id, id)
    bookmarks.value = loadBookmarks(opts.doc.value.id)
  }

  function onRenameBookmark(id: string, title: string): void {
    if (!opts.doc.value || !title.trim()) return
    if (isSampleDocId(opts.doc.value.id)) {
      const nextTitle = title.trim()
      bookmarks.value = bookmarks.value.map((item) =>
        item.id === id ? { ...item, title: nextTitle, updatedAt: Date.now() } : item
      )
      return
    }
    updateBookmark(opts.doc.value.id, id, { title: title.trim() })
    bookmarks.value = loadBookmarks(opts.doc.value.id)
  }

  function openFind(): void {
    findOpen.value = true
    void nextTick(() => opts.focusFindBar())
  }

  function advanceFind(direction: number): void {
    if (!findHits.value.length) return
    findIndex.value = (findIndex.value + direction + findHits.value.length) % findHits.value.length
    const hit = findHits.value[findIndex.value]
    if (hit) jumpToPara(hit.paraIdx, hit.page)
  }

  return {
    bookmarks,
    tocOpen,
    findOpen,
    findQuery,
    findHits,
    findIndex,
    outlineItems,
    profileOutlineItems,
    pageOverviews,
    jumpToPdfPage,
    jumpToPara,
    jumpToAnnotation,
    toggleToc,
    openTocJump,
    addCurrentBookmark,
    onDeleteBookmark,
    onRenameBookmark,
    openFind,
    advanceFind
  }
}
