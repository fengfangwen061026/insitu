import { computed, nextTick, onBeforeUnmount, reactive, type ComputedRef, type Ref } from 'vue'
import { isAiConfigOrAuthErrorCode, parseIpcError } from '@shared/appErrors'
import type { DocData, DocProfile, ParaPair, WordItem } from '@shared/types'
import {
  extractSentenceContaining,
  formatWordTime,
  getFolderPath,
  getMatchingWordbooksForFolder,
  normalizeWordText
} from '@shared/wordbooks'
import type { WordPopoverState } from '@renderer/components/reader/ReaderWordPopover.vue'
import {
  buildWordbookHint,
  computeWordPopoverPosition,
  normalizeLookupWord,
  tokenizeEnglishWords,
  type ReaderTextToken
} from '@renderer/core/readerHelpers'
import { lemmatize } from '@renderer/core/lemmatize'
import { isSampleDocId } from '@renderer/core/sampleReaderSandbox'
import { lookupLocalDict } from '@renderer/data/dict'
import { commercialState, store } from '@renderer/stores/app'
import { prefs } from '@renderer/stores/preferences'
import { toast } from '@renderer/utils/toast'

const WORD_POP_WIDTH = 352

interface UseReaderWordLookupOptions {
  doc: Ref<DocData | null>
  profile: Ref<DocProfile | null>
  activePdfPair: ComputedRef<ParaPair | null>
  getPaneEn: () => HTMLElement | null
  onBeforeOpenPop: () => void
}

/** 阅读器语境查词浮窗、手势取词（双击 / Alt+单击 / macOS 重按）与生词本自动收录 */
export function useReaderWordLookup(options: UseReaderWordLookupOptions) {
  const pop = reactive<WordPopoverState>({
    show: false,
    loading: false,
    failed: false,
    needRecharge: false,
    needSettings: false,
    x: 0,
    y: 0,
    word: '',
    wordId: '',
    phon: '',
    pos: '',
    def: '',
    eg: '',
    source: '',
    ctx: '',
    term: '',
    booksHint: '',
    inBook: false,
    sampleMode: false
  })

  const pdfWordTokens = computed<ReaderTextToken[]>(() =>
    tokenizeEnglishWords(options.activePdfPair.value?.en ?? '')
  )

  const currentDocWordSet = computed(() => {
    const id = options.doc.value?.id
    const name = options.doc.value?.name
    const set = new Set<string>()
    for (const w of store.words) {
      if ((id && w.docId === id) || (!w.docId && name && w.src === name)) {
        set.add(normalizeWordText(w.word))
      }
    }
    return set
  })

  const matchedWordbooks = computed(() =>
    getMatchingWordbooksForFolder(options.doc.value?.folderId, store.wordbooks, store.folders)
  )

  const vocabLabel = computed(() => matchedWordbooks.value[0]?.name ?? '单词本')
  const currentFolderPath = computed(() => getFolderPath(options.doc.value?.folderId, store.folders))
  let lookupSeq = 0

  onBeforeUnmount(() => {
    lookupSeq++
  })

  function wordAtPoint(x: number, y: number): { word: string; rect: DOMRect } | null {
    let range: Range | null = document.caretRangeFromPoint(x, y)
    if (!range && document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(x, y)
      if (pos) {
        range = document.createRange()
        range.setStart(pos.offsetNode, pos.offset)
      }
    }
    if (!range || !range.startContainer || range.startContainer.nodeType !== 3) return null
    const node = range.startContainer
    const text = node.textContent ?? ''
    let s = range.startOffset
    let e = s
    while (s > 0 && /[\w'-]/.test(text[s - 1])) s--
    while (e < text.length && /[\w'-]/.test(text[e])) e++
    if (s === e) return null
    const r = document.createRange()
    r.setStart(node, s)
    r.setEnd(node, e)
    return { word: text.slice(s, e), rect: r.getBoundingClientRect() }
  }

  function adjustPopPosition(rect: DOMRect, token: number): void {
    void nextTick(() => {
      requestAnimationFrame(() => {
        if (lookupSeq !== token || !pop.show) return
        const el = document.querySelector<HTMLElement>('.word-pop')
        if (!el) return
        const pos = computeWordPopoverPosition(
          rect,
          { width: el.offsetWidth || WORD_POP_WIDTH, height: el.offsetHeight || 200 },
          { width: window.innerWidth, height: window.innerHeight }
        )
        pop.x = pos.x
        pop.y = pos.y
      })
    })
  }

  function fillPop(
    r: { phon?: string; pos?: string; def?: string; eg?: string },
    source: string,
    docEg: string,
    rect: DOMRect,
    token: number
  ): void {
    if (lookupSeq !== token) return
    pop.phon = r.phon || ''
    pop.pos = r.pos ?? ''
    pop.def = r.def ?? ''
    pop.eg = r.eg || docEg
    pop.source = source
    pop.loading = false
    pop.failed = false
    pop.needRecharge = false
    pop.needSettings = false
    adjustPopPosition(rect, token)
  }

  function findWordInCurrentDoc(word: string): WordItem | undefined {
    const candidates = new Set(lemmatize(word).map(normalizeWordText))
    const docId = options.doc.value?.id
    const docName = options.doc.value?.name
    return store.words.find((v) => {
      if (!candidates.has(normalizeWordText(v.word))) return false
      if (docId && v.docId) return v.docId === docId
      if (!v.docId && docName) return v.src === docName
      return false
    })
  }

  /** 先查当前文档，再复用所有文档的有释义词条，词形候选由 lemmatize 统一处理。 */
  function findWordInAllDocs(word: string): WordItem | undefined {
    const candidates = new Set(lemmatize(word).map(normalizeWordText))
    const current = findWordInCurrentDoc(word)
    if (current?.def) return current
    return store.words.find((v) => candidates.has(normalizeWordText(v.word)) && Boolean(v.def))
  }

  function buildBooksHint(): string {
    return buildWordbookHint(
      currentFolderPath.value,
      matchedWordbooks.value.map((wb) => wb.name)
    )
  }

  async function addToBook(
    word: string,
    phon: string,
    pos: string,
    def: string,
    eg: string,
    token: number
  ): Promise<void> {
    if (lookupSeq !== token) return
    const existing = findWordInCurrentDoc(word)
    if (existing && (existing.def || !def)) {
      pop.inBook = true
      pop.wordId = existing.id
      pop.booksHint = buildBooksHint()
      return
    }
    const now = Date.now()
    const newId = existing?.id ?? `w${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const doc = options.doc.value
    const item: WordItem = {
      id: newId,
      word,
      phon,
      ...(pos ? { pos } : {}),
      def,
      src: doc?.name ?? '—',
      eg,
      time: formatWordTime(now),
      createdAt: now,
      ...(doc?.id ? { docId: doc.id } : {}),
      ...(doc?.folderId ? { folderId: doc.folderId } : {}),
      known: false
    }
    store.words = await window.electronAPI.wordsAdd(item)
    const saved = findWordInCurrentDoc(word)
    if (lookupSeq === token) {
      pop.wordId = saved?.id ?? newId
      pop.inBook = true
      pop.booksHint = buildBooksHint()
    }
    const books = matchedWordbooks.value.map((wb) => `「${wb.name}」`)
    toast(
      books.length > 0
        ? `「${word}」已收录至 ${books.join('、')}`
        : `「${word}」已自动加入单词本`
    )
  }

  async function lookupWord(rawWord: string, rect: DOMRect, explicitSentence = ''): Promise<void> {
    const word = normalizeLookupWord(rawWord)
    if (!word) return
    const token = ++lookupSeq

    let docEg = explicitSentence.trim()
    const paneEn = options.getPaneEn()
    if (!docEg && paneEn) {
      paneEn.querySelectorAll('.para').forEach((el) => {
        if (docEg) return
        const e = el as HTMLElement
        const r = e.getBoundingClientRect()
        if (r.top <= rect.top + 4 && r.bottom >= rect.top - 4) {
          docEg = extractSentenceContaining(e.textContent ?? '', word)
        }
      })
    }
    const profile = options.profile.value
    const sampleMode = isSampleDocId(options.doc.value?.id)
    const termHit = profile?.keyTerms.find((t) => t.en.toLowerCase() === word)
    const existingInDoc = sampleMode ? undefined : findWordInCurrentDoc(word)
    const cachedAcrossDocs = sampleMode ? undefined : findWordInAllDocs(word)

    // 浮窗先出，进入查询态
    options.onBeforeOpenPop()
    pop.word = word
    pop.wordId = existingInDoc?.id ?? ''
    pop.pos = ''
    pop.phon = ''
    pop.def = ''
    pop.eg = docEg
    pop.ctx = profile ? `语境释义 · ${profile.domain}` : ''
    pop.term = termHit ? `术语表译法：${termHit.zh}${termHit.note ? `（${termHit.note}）` : ''}` : ''
    pop.booksHint = sampleMode ? '' : buildBooksHint()
    pop.inBook = Boolean(existingInDoc)
    pop.sampleMode = sampleMode
    pop.failed = false
    pop.needRecharge = false
    pop.needSettings = false
    pop.x = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - WORD_POP_WIDTH - 12))
    pop.y = Math.max(12, rect.bottom + 10)
    pop.show = true
    adjustPopPosition(rect, token)

    const hit = lookupLocalDict(word)
    if (sampleMode) {
      if (hit) {
        fillPop(hit, '离线词典 · 样例演示', docEg, rect, token)
      } else {
        pop.loading = false
        pop.failed = false
        pop.source = '离线词典 · 样例演示'
        pop.def = '内置词典暂未收录该词；导入自己的文档并启用 AI 后，可结合上下文实时生成语境释义。'
        adjustPopPosition(rect, token)
      }
      return
    }
    if (prefs.lookupStrategy === 'local-first' && hit) {
      fillPop(hit, '离线词典', docEg, rect, token)
      if (prefs.autoAddVocab) {
        await addToBook(word, hit.phon, hit.pos ?? '', hit.def, hit.eg || docEg, token)
      }
      return
    }

    if (existingInDoc?.def) {
      fillPop(
        { phon: existingInDoc.phon, pos: existingInDoc.pos, def: existingInDoc.def, eg: existingInDoc.eg },
        '本文已收录',
        docEg,
        rect,
        token
      )
      pop.inBook = true
      return
    }

    if (prefs.lookupStrategy === 'local-first' && cachedAcrossDocs?.def) {
      fillPop(
        { phon: cachedAcrossDocs.phon, pos: cachedAcrossDocs.pos, def: cachedAcrossDocs.def, eg: cachedAcrossDocs.eg },
        '来自单词本',
        docEg || cachedAcrossDocs.eg,
        rect,
        token
      )
      if (prefs.autoAddVocab) {
        await addToBook(word, cachedAcrossDocs.phon, cachedAcrossDocs.pos ?? '', cachedAcrossDocs.def, docEg || cachedAcrossDocs.eg, token)
      }
      return
    }

    pop.loading = true
    pop.source = 'AI 查询中…'
    try {
      const result = await window.electronAPI.lookupWord({
        word,
        context: {
          docTitle: options.doc.value?.title ?? options.doc.value?.name ?? '',
          domain: profile?.domain ?? '未定位',
          terms: (profile?.keyTerms ?? []).map((t) => `${t.en} ${t.zh}`),
          sentence: docEg
        }
      })
      if (lookupSeq !== token) return
      fillPop(
        { phon: result.phon, pos: result.pos, def: result.def, eg: result.eg },
        'AI 语境释义',
        docEg,
        rect,
        token
      )
      if (prefs.autoAddVocab) {
        await addToBook(word, result.phon, result.pos, result.def, result.eg || docEg, token)
      }
    } catch (err) {
      if (lookupSeq !== token) return
      const { code, message: cleanedMsg } = parseIpcError(err)
      const needRecharge = code === 'CREDITS_EXHAUSTED'
      const needSettings = !needRecharge && isAiConfigOrAuthErrorCode(code)
      const fallbackReason = needRecharge
        ? '积分不足'
        : needSettings && commercialState.aiMode === 'hosted'
          ? '未登录'
          : 'AI 暂不可用'
      if (hit) {
        fillPop(hit, `离线词典（${fallbackReason}）`, docEg, rect, token)
        if (prefs.autoAddVocab) {
          await addToBook(word, hit.phon, hit.pos ?? '', hit.def, hit.eg || docEg, token)
        }
        return
      }
      const fallbackCached = findWordInAllDocs(word)
      if (fallbackCached) {
        fillPop(
          { phon: fallbackCached.phon, pos: fallbackCached.pos, def: fallbackCached.def, eg: docEg || fallbackCached.eg },
          `来自单词本（${fallbackReason}）`,
          docEg,
          rect,
          token
        )
        if (prefs.autoAddVocab) {
          await addToBook(word, fallbackCached.phon, fallbackCached.pos ?? '', fallbackCached.def, docEg || fallbackCached.eg, token)
        }
        return
      }
      pop.loading = false
      pop.failed = true
      pop.needRecharge = needRecharge
      pop.needSettings = needSettings
      pop.source = '查询失败'
      pop.def = needRecharge || needSettings ? cleanedMsg : `查询失败：${cleanedMsg}`
      adjustPopPosition(rect, token)
    }
  }

  async function addCurrentToBook(): Promise<void> {
    if (!pop.word) return
    const token = lookupSeq
    await addToBook(pop.word, pop.phon === '—' ? '' : pop.phon, pop.pos, pop.def, pop.eg, token)
  }

  async function addManualFallback(): Promise<void> {
    if (!pop.word) return
    const token = lookupSeq
    await addToBook(pop.word, pop.phon === '—' ? '' : pop.phon, pop.pos, '', pop.eg, token)
    if (lookupSeq === token) {
      pop.failed = false
    }
  }

  async function undoWord(): Promise<void> {
    const target = pop.wordId
      ? store.words.find((v) => v.id === pop.wordId)
      : findWordInCurrentDoc(pop.word)
    closePop()
    if (target) {
      store.words = await window.electronAPI.wordsRemove(target.id)
      toast('已从单词本移除')
    }
  }

  function closePop(): void {
    lookupSeq++
    pop.loading = false
    pop.show = false
  }

  function onPdfWordClick(token: ReaderTextToken, ev: MouseEvent): void {
    if (!token.isWord) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && sel.toString().trim()) return
    const target = ev.currentTarget as HTMLElement | null
    const rect = target?.getBoundingClientRect() ?? new DOMRect(ev.clientX, ev.clientY, 1, 1)
    const sentence = extractSentenceContaining(options.activePdfPair.value?.en ?? '', token.normalized)
    void lookupWord(token.normalized, rect, sentence)
  }

  function onEnDblClick(): void {
    if (!prefs.dblClickLookup) return
    const sel = window.getSelection()
    const text = sel ? sel.toString().trim() : ''
    if (text && /^[a-zA-Z'’-]+$/.test(text) && sel!.rangeCount > 0) {
      void lookupWord(text, sel!.getRangeAt(0).getBoundingClientRect())
    }
  }

  /** Windows / Linux / macOS 通用快捷查词：Alt+单击（macOS 为 Option+单击）直接查询光标下单词 */
  function onEnAltClick(e: MouseEvent): void {
    if (!e.altKey || e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button')) return
    const w = wordAtPoint(e.clientX, e.clientY)
    if (w) {
      e.preventDefault()
      window.getSelection()?.removeAllRanges()
      void lookupWord(w.word, w.rect)
    }
  }

  function onEnForceDown(e: Event): void {
    const forceEvent = e as MouseEvent & { webkitForce?: number }
    if ((forceEvent.webkitForce ?? 0) >= 2) {
      const w = wordAtPoint(forceEvent.clientX, forceEvent.clientY)
      if (w) {
        window.getSelection()?.removeAllRanges()
        void lookupWord(w.word, w.rect)
      }
    }
  }

  /** 在左栏正文中定位指定英文词的屏幕坐标并弹出离线查词浮窗（供实景引导演示使用） */
  function lookupWordInPane(targetWord: string, paraIdx = 0): boolean {
    const paneEn = options.getPaneEn()
    if (!paneEn || !targetWord.trim()) return false
    const container =
      paneEn.querySelector<HTMLElement>(`.para[data-p="${paraIdx}"]`) ?? paneEn
    const needle = targetWord.trim().toLowerCase()
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let node: Node | null = walker.nextNode()
    while (node) {
      const text = node.textContent ?? ''
      const idx = text.toLowerCase().indexOf(needle)
      if (idx >= 0) {
        const range = document.createRange()
        range.setStart(node, idx)
        range.setEnd(node, idx + needle.length)
        const rect = range.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          void lookupWord(text.slice(idx, idx + needle.length), rect)
          return true
        }
      }
      node = walker.nextNode()
    }
    return false
  }

  return {
    pop,
    pdfWordTokens,
    currentDocWordSet,
    matchedWordbooks,
    vocabLabel,
    currentFolderPath,
    lookupWord,
    lookupWordInPane,
    addCurrentToBook,
    addManualFallback,
    undoWord,
    closePop,
    onPdfWordClick,
    onEnDblClick,
    onEnAltClick,
    onEnForceDown
  }
}
