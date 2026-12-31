<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { buildDueReviewQueue, type FsrsUpdate } from '@shared/fsrs'
import type { WordItem, Wordbook } from '@shared/types'
import { ALL_WORDBOOK_ID, ROOT_FOLDER } from '@shared/types'
import { sanitizeExportFilename } from '@shared/platform'
import {
  collectDescendantFolderIds,
  createDocFolderLookup,
  flattenFolderTree,
  getFolderPath,
  getWordbookScopeSummary,
  getWordsForWordbook,
  resolveWordFolderIdWithLookup
} from '@shared/wordbooks'
import { buildAnkiTsv, buildObsidianMarkdown } from '@renderer/core/vocabExport'
import { findSavedWordDefinition, lookupLocalDict } from '@renderer/data/dict'
import { cleanIpcError, refreshVocab, store, ui } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import { readMigratedLocalStorage } from '@renderer/utils/localStorage'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import VocabSidebar from '@renderer/components/vocab/VocabSidebar.vue'
import VocabLexiconTable from '@renderer/components/vocab/VocabLexiconTable.vue'
import VocabReviewStage from '@renderer/components/vocab/VocabReviewStage.vue'
import VocabWordbookModal from '@renderer/components/vocab/VocabWordbookModal.vue'
import VocabWordModal from '@renderer/components/vocab/VocabWordModal.vue'

type Mode = 'list' | 'review'
type ExportFormat = 'csv' | 'md' | 'anki' | 'obsidian'
type StoredSchedule = Pick<FsrsUpdate, 'lastReviewedAt' | 'fsrsStability' | 'fsrsDifficulty' | 'fsrsState' | 'fsrsLapses' | 'nextReviewAt'>

// 兼容旧版仅存本机的复习计划；主进程未含 FSRS 字段时按复习时间戳回填。
const SCHEDULE_KEY = 'insitu:vocab-fsrs:v1'
const LEGACY_SCHEDULE_KEY = 'bilingual-reader:vocab-fsrs:v1'
function loadSchedules(): Map<string, StoredSchedule> {
  try {
    return new Map(JSON.parse(readMigratedLocalStorage(SCHEDULE_KEY, LEGACY_SCHEDULE_KEY) ?? '[]'))
  } catch {
    return new Map()
  }
}

const schedules = ref(loadSchedules())
const reviewClock = ref(Date.now())
let reviewTimer: number | undefined

const mode = ref<Mode>('list')
const query = ref('')
const folderFilter = ref('all')
const sourceFilter = ref('all')
const knownFilter = ref<'all' | 'known' | 'unknown'>('all')
const enrichingIds = ref<Set<string>>(new Set())

const reviewStageRef = ref<InstanceType<typeof VocabReviewStage> | null>(null)
const exportMenu = ref<HTMLDetailsElement | null>(null)
const bookModalRef = ref<InstanceType<typeof VocabWordbookModal> | null>(null)
const wordModalRef = ref<InstanceType<typeof VocabWordModal> | null>(null)

let reviewSeq = 0
const reviewSession = ref<{ key: number; words: WordItem[]; scopeLabel: string } | null>(null)

/* ============ 派生数据 ============ */
const flatFolders = computed(() => flattenFolderTree(store.folders))
const docLookup = computed(() => createDocFolderLookup(store.docs))

const activeWordbook = computed<Wordbook | null>(() => {
  if (ui.activeWordbookId === ALL_WORDBOOK_ID) return null
  return store.wordbooks.find((wb) => wb.id === ui.activeWordbookId) ?? null
})

watch(
  () => store.wordbooks,
  (list) => {
    if (ui.activeWordbookId !== ALL_WORDBOOK_ID && !list.some((wb) => wb.id === ui.activeWordbookId)) {
      selectWordbook(ALL_WORDBOOK_ID)
    }
  }
)

const activeScopeSummary = computed(() =>
  activeWordbook.value ? getWordbookScopeSummary(activeWordbook.value, store.folders) : null
)

const activeWords = computed<WordItem[]>(() =>
  getWordsForWordbook(activeWordbook.value, store.words, store.docs, store.folders)
)

const masteredCount = computed(() => activeWords.value.filter((w) => w.known).length)
const pendingCount = computed(() => activeWords.value.length - masteredCount.value)
const masteryPct = computed(() =>
  activeWords.value.length > 0 ? Math.round((masteredCount.value / activeWords.value.length) * 100) : 0
)

function wordFolderId(word: WordItem): string | null {
  return resolveWordFolderIdWithLookup(word, docLookup.value)
}

function wordFolderPath(word: WordItem): string {
  const fid = wordFolderId(word)
  if (!fid) return ''
  return getFolderPath(fid, store.folders)
}

const folderFilterOptions = computed(() => {
  const list = !activeWordbook.value
    ? flatFolders.value
    : flatFolders.value.filter((item) => (activeScopeSummary.value?.allFolderIds ?? new Set<string>()).has(item.folder.id))
  const minDepth = list.reduce((min, item) => Math.min(min, item.depth), list[0]?.depth ?? 0)
  return list.map((item) => ({
    ...item,
    relDepth: Math.max(0, item.depth - minDepth)
  }))
})

const sources = computed(() => [...new Set(activeWords.value.map((w) => w.src).filter(Boolean))])

watch(folderFilterOptions, (options) => {
  if (folderFilter.value === 'all') return
  if (options.length <= 1 || !options.some((item) => item.folder.id === folderFilter.value)) {
    folderFilter.value = 'all'
  }
})

watch(sources, (list) => {
  if (sourceFilter.value !== 'all' && !list.includes(sourceFilter.value)) {
    sourceFilter.value = 'all'
  }
})

const hasActiveFilters = computed(
  () =>
    query.value.trim().length > 0 ||
    folderFilter.value !== 'all' ||
    sourceFilter.value !== 'all' ||
    knownFilter.value !== 'all'
)

const filteredWords = computed(() => {
  const q = query.value.trim().toLowerCase()
  const filterFolderIds = folderFilter.value === 'all'
    ? null
    : collectDescendantFolderIds([folderFilter.value], store.folders)

  return activeWords.value.filter((w) => {
    const fId = wordFolderId(w)
    const fPath = fId ? getFolderPath(fId, store.folders) : ''
    const matchesQuery =
      !q ||
      `${w.word} ${w.def} ${w.eg} ${w.src} ${fPath}`.toLowerCase().includes(q)
    const matchesFolder = !filterFolderIds || (fId !== null && filterFolderIds.has(fId))
    const matchesSource = sourceFilter.value === 'all' || w.src === sourceFilter.value
    const matchesKnown =
      knownFilter.value === 'all' || (knownFilter.value === 'known' ? Boolean(w.known) : !w.known)
    return matchesQuery && matchesFolder && matchesSource && matchesKnown
  })
})

const reviewPool = computed(() => hasActiveFilters.value ? filteredWords.value : activeWords.value)
const reviewWords = (words: readonly WordItem[]): WordItem[] => words.map((word) => {
  const saved = schedules.value.get(word.id)
  return saved && saved.lastReviewedAt === word.lastReviewedAt ? { ...saved, ...word } : word
})
const dueCount = computed(() => buildDueReviewQueue(reviewWords(reviewPool.value), reviewClock.value).length)

function bookWordCount(book: Wordbook): number {
  return getWordsForWordbook(book, store.words, store.docs, store.folders).length
}

function bookScopeLabel(book: Wordbook): string {
  const summary = getWordbookScopeSummary(book, store.folders)
  if (summary.boundFolders.length === 0) {
    return summary.missingFolderIds.length > 0 ? '原关联文件夹已移除' : '未选择文件夹'
  }
  const names = summary.boundFolders.map((f) => f.name).join('、')
  if (summary.includedSubfolders.length > 0) {
    return `${names}（含 ${summary.includedSubfolders.length} 子目录）`
  }
  return names
}

/* ============ 切换单词本 & 筛选 ============ */
function selectWordbook(id: string): void {
  ui.activeWordbookId = id
  mode.value = 'list'
  folderFilter.value = 'all'
  sourceFilter.value = 'all'
}

function resetFilters(): void {
  query.value = ''
  folderFilter.value = 'all'
  sourceFilter.value = 'all'
  knownFilter.value = 'all'
}

function goRead(): void {
  ui.activeView = ui.currentDocId ? 'reader' : 'shelf'
}

/* ============ 弹窗触发 ============ */
function openAddWordModal(): void {
  const defaultFolderId = activeWordbook.value
    ? (activeScopeSummary.value?.boundFolders[0]?.id ?? store.folders[0]?.id ?? ROOT_FOLDER)
    : (folderFilter.value !== 'all' ? folderFilter.value : (store.folders[0]?.id ?? ROOT_FOLDER))
  wordModalRef.value?.openAdd(defaultFolderId)
}

function openEditWordModal(item: WordItem): void {
  wordModalRef.value?.openEdit(item)
}

/* ============ 词条操作与 AI 补全 ============ */
async function toggleKnown(item: WordItem): Promise<void> {
  const nextKnown = !item.known
  store.words = await window.electronAPI.wordsUpdate({
    id: item.id,
    known: nextKnown,
    lastReviewedAt: Date.now()
  })
  toast(nextKnown ? `「${item.word}」已标记为已掌握` : `「${item.word}」已重置为待复习`)
}

async function saveReview(id: string, update: FsrsUpdate): Promise<void> {
  const { known, reviewCount, ...schedule } = update
  const words = await window.electronAPI.wordsUpdate({ id, known, reviewCount, ...schedule })
  store.words = words
  if (!words.some((word) => word.id === id)) return
  schedules.value.set(id, schedule)
  persistSchedules()
}

function persistSchedules(): void {
  try {
    window.localStorage.setItem(SCHEDULE_KEY, JSON.stringify([...schedules.value]))
  } catch {
    toast('复习进度暂时无法保存，但本次仍可继续复习')
  }
}

async function enrichWord(item: WordItem): Promise<void> {
  if (enrichingIds.value.has(item.id)) return
  const dictHit = lookupLocalDict(item.word)
  if (dictHit) {
    store.words = await window.electronAPI.wordsUpdate({
      id: item.id,
      phon: item.phon || dictHit.phon,
      pos: item.pos || dictHit.pos,
      def: dictHit.def
    })
    toast(`已补全「${item.word}」释义`)
    return
  }
  const savedHit = findSavedWordDefinition(store.words, item.word, item.id)
  if (savedHit) {
    store.words = await window.electronAPI.wordsUpdate({
      id: item.id,
      phon: item.phon || savedHit.phon,
      pos: item.pos || savedHit.pos,
      def: savedHit.def,
      eg: item.eg || savedHit.eg
    })
    toast(`已从单词本复用「${item.word}」释义`)
    return
  }
  enrichingIds.value.add(item.id)
  try {
    const fPath = wordFolderPath(item)
    const result = await window.electronAPI.lookupWord({
      word: item.word,
      context: {
        docTitle: item.src,
        domain: fPath || '通用英文',
        terms: [],
        sentence: item.eg
      }
    })
    store.words = await window.electronAPI.wordsUpdate({
      id: item.id,
      phon: result.phon || item.phon,
      pos: result.pos || item.pos,
      def: result.def || item.def,
      eg: item.eg || result.eg
    })
    toast(`已通过 AI 补全「${item.word}」`)
  } catch (err) {
    toast(`补全失败：${cleanIpcError(err)}`, { tone: 'error' })
  } finally {
    enrichingIds.value.delete(item.id)
  }
}

async function remove(id: string): Promise<void> {
  const w = store.words.find((item) => item.id === id)
  if (!w) return
  store.words = await window.electronAPI.wordsRemove(id)
  if (schedules.value.delete(id)) persistSchedules()
  toast(`已删除「${w.word}」`)
}

/* ============ 复习模式入口 ============ */
function startReview(reviewAll = false): void {
  const bookTitle = activeWordbook.value?.name ?? '全部单词'
  const pool = reviewWords(reviewAll ? activeWords.value : reviewPool.value)
  reviewClock.value = Date.now()
  const words = buildDueReviewQueue(pool, reviewClock.value)
  if (reviewAll) {
    const queued = new Set(words.map((word) => word.id))
    words.push(...pool.filter((word) => !queued.has(word.id)))
  }
  if (words.length === 0) {
    toast(pool.length === 0 ? '当前范围没有可复习的单词' : '当前暂无待复习的单词')
    return
  }
  const scope = reviewAll ? '全部单词' : hasActiveFilters.value ? '当前筛选' : '今日待复习'
  reviewSession.value = { key: ++reviewSeq, words, scopeLabel: `${bookTitle} · ${scope}` }
  mode.value = 'review'
}

function backToList(): void {
  mode.value = 'list'
}

async function exportWords(format: ExportFormat): Promise<void> {
  if (exportMenu.value) exportMenu.value.open = false
  const wordbookId = activeWordbook.value?.id ?? ALL_WORDBOOK_ID
  const rawName = activeWordbook.value ? `单词本-${activeWordbook.value.name}` : '全部单词'
  const safeName = sanitizeExportFilename(rawName, '全部单词')

  try {
    if (format === 'anki' || format === 'obsidian') {
      const title = activeWordbook.value?.name ?? '全部单词'
      const isAnki = format === 'anki'
      const text = isAnki ? buildAnkiTsv(activeWords.value, title) : buildObsidianMarkdown(activeWords.value, title)
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeName}-${format}.${isAnki ? 'txt' : 'md'}`
      try {
        link.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      return
    }
    const res = await window.electronAPI.wordsExportFile({
      format,
      wordbookId,
      suggestedName: safeName
    })
    if (res.canceled) return
    toast(`已导出「${res.fileName || `${safeName}.${format}`}」`)
  } catch (err) {
    toast(`导出失败：${cleanIpcError(err, '请检查保存位置后重试')}`, { tone: 'error' })
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (bookModalRef.value?.isOpen() || wordModalRef.value?.isOpen()) {
    if (e.key === 'Escape') {
      bookModalRef.value?.closeAll()
      wordModalRef.value?.close()
    }
    return
  }
  if (mode.value !== 'review') return
  reviewStageRef.value?.handleKeyDown(e)
}

onMounted(async () => {
  window.addEventListener('keydown', onKeyDown)
  reviewTimer = window.setInterval(() => { reviewClock.value = Date.now() }, 30_000)
  await refreshVocab()
})

onBeforeUnmount(() => {
  window.clearInterval(reviewTimer)
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div class="view vocab-view">
    <VocabSidebar
      :active-wordbook-id="ui.activeWordbookId"
      :total-words-count="store.words.length"
      :wordbooks="store.wordbooks"
      :book-word-count="bookWordCount"
      :book-scope-label="bookScopeLabel"
      @select="selectWordbook"
      @create="bookModalRef?.openCreate()"
      @edit="bookModalRef?.openEdit($event)"
      @delete="bookModalRef?.openDelete($event)"
    />

    <!-- 右侧：当前单词本详情 / 闪卡复习 -->
    <section class="vocab-main">
      <div class="vocab-head" data-tour="vocab-head">
        <div class="head-left">
          <h1 class="vocab-title">
            {{ mode === 'review' ? '闪卡复习' : (activeWordbook ? activeWordbook.name : '全部单词') }}
          </h1>

          <div v-if="mode === 'list'" class="mastery-summary">
            <span class="stat-item">共 <b>{{ activeWords.length }}</b> 词</span>
            <span class="stat-dot" />
            <span class="stat-item sage">已掌握 <b>{{ masteredCount }}</b></span>
            <span class="stat-dot" />
            <span class="stat-item amber">待复习 <b>{{ pendingCount }}</b></span>
            <div v-if="activeWords.length > 0" class="mini-mastery-bar" :title="`掌握率 ${masteryPct}%`">
              <div class="mini-mastery-fill" :style="{ width: masteryPct + '%' }" />
            </div>
          </div>
        </div>

        <div v-if="mode === 'list'" class="head-actions">
          <button v-if="activeWordbook" class="btn btn-ghost btn-sm" @click="bookModalRef?.openEdit(activeWordbook)">
            <AppIcon name="sliders" :size="13" />
            <span>范围</span>
          </button>
          <button class="btn btn-sm" @click="openAddWordModal">
            <AppIcon name="plus" :size="13" />
            <span>添加单词</span>
          </button>
          <button class="btn btn-primary btn-sm" @click="startReview(false)">
            <AppIcon name="sparkle" :size="13" />
            <span>开始复习</span>
            <span class="due-badge" title="当前范围内需要复习的单词和新词">今日待复习 {{ dueCount }} 个</span>
          </button>
          <details ref="exportMenu" class="export-group">
            <summary class="btn btn-ghost btn-sm" @keydown.esc="exportMenu?.removeAttribute('open')">
              <AppIcon name="export" :size="12" />
              导出
              <AppIcon name="chevron-down" :size="11" />
            </summary>
            <div class="export-options" role="group" aria-label="导出格式" @keydown.esc="exportMenu?.querySelector('summary')?.focus(); exportMenu?.removeAttribute('open')">
              <button type="button" class="btn btn-ghost btn-sm" @click="exportWords('csv')">CSV 表格 (.csv)</button>
              <button type="button" class="btn btn-ghost btn-sm" @click="exportWords('md')">Markdown 文档 (.md)</button>
              <button type="button" class="btn btn-ghost btn-sm" @click="exportWords('anki')">Anki 记忆卡 (.txt)</button>
              <button type="button" class="btn btn-ghost btn-sm" @click="exportWords('obsidian')">Obsidian 笔记 (.md)</button>
            </div>
          </details>
        </div>
        <div v-else class="head-actions">
          <button class="btn btn-sm" @click="backToList">
            <AppIcon name="arrow-left" :size="13" />
            <span>返回词表</span>
          </button>
        </div>
      </div>

      <!-- 自定义单词本的文件夹收录范围条 -->
      <MotionCollapse :open="mode === 'list' && Boolean(activeWordbook && activeScopeSummary)" unmount-on-close>
        <div v-if="activeWordbook && activeScopeSummary" class="scope-strip">
          <span class="scope-label">收录范围</span>
          <span v-for="f in activeScopeSummary.boundFolders" :key="f.id" class="scope-pill">
            <AppIcon name="folder" :size="11" />
            <span>{{ getFolderPath(f.id, store.folders) || f.name }}</span>
          </span>
          <span
            v-if="activeScopeSummary.includedSubfolders.length > 0"
            class="scope-sub-pill"
            :title="activeScopeSummary.includedSubfolders.map((f) => getFolderPath(f.id, store.folders) || f.name).join('、')"
          >
            + 含 {{ activeScopeSummary.includedSubfolders.length }} 个子文件夹
          </span>
          <span v-if="activeScopeSummary.missingFolderIds.length > 0" class="scope-warn">
            <AppIcon name="alert" :size="12" />
            <span>有 {{ activeScopeSummary.missingFolderIds.length }} 个原关联文件夹已删除</span>
            <button class="mini-btn" @click="bookModalRef?.openEdit(activeWordbook)">调整范围</button>
          </span>
        </div>
      </MotionCollapse>

      <Transition name="stage-morph" mode="out-in">
        <!-- 列表模式 -->
        <VocabLexiconTable
          v-if="mode === 'list'"
          key="list"
          v-model:query="query"
          v-model:folder-filter="folderFilter"
          v-model:source-filter="sourceFilter"
          v-model:known-filter="knownFilter"
          :folder-filter-options="folderFilterOptions"
          :sources="sources"
          :has-active-filters="hasActiveFilters"
          :filtered-words="filteredWords"
          :total-active-count="activeWords.length"
          :active-wordbook="activeWordbook"
          :has-current-doc="Boolean(ui.currentDocId)"
          :enriching-ids="enrichingIds"
          :word-folder-path="wordFolderPath"
          @reset-filters="resetFilters"
          @toggle-known="toggleKnown"
          @enrich="enrichWord"
          @edit="openEditWordModal"
          @remove="remove"
          @add-word="openAddWordModal"
          @go-read="goRead"
        />

        <!-- 闪卡复习模式 -->
        <VocabReviewStage
          v-else-if="reviewSession"
          key="review"
          ref="reviewStageRef"
          :session-key="reviewSession.key"
          :words="reviewSession.words"
          :scope-label="reviewSession.scopeLabel"
          :word-folder-path="wordFolderPath"
          :save-review="saveReview"
          @back="backToList"
          @restart="startReview"
        />
      </Transition>
    </section>

    <VocabWordbookModal
      ref="bookModalRef"
      :flat-folders="flatFolders"
      :word-folder-id="wordFolderId"
      @created="selectWordbook"
    />

    <VocabWordModal
      ref="wordModalRef"
      :flat-folders="flatFolders"
      :doc-lookup="docLookup"
      :active-wordbook="activeWordbook"
      :has-bound-folders="(activeScopeSummary?.boundFolders.length ?? 0) > 0"
      :word-folder-id="wordFolderId"
    />
  </div>
</template>

<style scoped>
.vocab-view {
  background: var(--bg-surface);
}

.vocab-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-surface);
}

.vocab-head {
  min-height: 62px;
  padding: 10px 24px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.head-left {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
  flex-wrap: wrap;
}

.vocab-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
}

.mastery-summary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.stat-item b {
  font-variant-numeric: tabular-nums;
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.stat-item.sage b {
  color: var(--sage);
}

.stat-item.amber b {
  color: var(--amber);
}

.stat-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--border-strong);
}

.mini-mastery-bar {
  width: 56px;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-recessed);
  overflow: hidden;
  margin-left: 2px;
}

.mini-mastery-fill {
  height: 100%;
  background: var(--sage);
  border-radius: 999px;
  transition: width 0.42s var(--ease-spring-gentle);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
  flex-wrap: wrap;
}

.due-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  color: var(--accent-ink);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.export-group {
  position: relative;
}

.export-group summary {
  list-style: none;
}

.export-group summary::-webkit-details-marker {
  display: none;
}

.export-options {
  position: absolute;
  z-index: 5;
  top: calc(100% + 4px);
  right: 0;
  display: grid;
  min-width: max-content;
  padding: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-md);
}

.export-options .btn {
  justify-content: flex-start;
}

.scope-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  padding: 9px 24px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  font-size: var(--text-xs);
}

.scope-label {
  color: var(--ink-muted);
  font-weight: var(--weight-medium);
}

.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  border-radius: 999px;
  padding: 2px 10px;
  font-weight: var(--weight-medium);
}

.scope-sub-pill {
  background: var(--sage-soft);
  color: var(--sage);
  border-radius: 999px;
  padding: 2px 10px;
  font-weight: var(--weight-medium);
}

.scope-warn {
  color: var(--amber);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
