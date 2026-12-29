<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AnnotationSide, ReaderAnnotation } from '@shared/annotations'
import type { ParaPair } from '@shared/types'
import AppIcon from '@renderer/components/AppIcon.vue'
import ReaderPaneZoomPill from '@renderer/components/reader/ReaderPaneZoomPill.vue'
import {
  buildSentenceTextMap,
  resolveParaHighlightRanges,
  sliceHighlightedSegments,
  type HighlightSegment
} from '@renderer/core/annotationHighlight'
import type { ZoomPaneSide } from '@renderer/core/readerZoom'
import { platform } from '@renderer/utils/platform'

const props = defineProps<{
  pairs: ParaPair[]
  linkedIdx: number
  linkedSent: number
  retranslating: Set<number>
  isLiveTranslating: boolean
  leftZoom: number
  rightZoom: number
  dualSyncZoom: boolean
  annotations?: ReaderAnnotation[]
  activeAnnotationId?: string
  flashAnnotationId?: string
  findParaIdx?: number
}>()

const emit = defineEmits<{
  enMouseup: []
  enDblclick: []
  enAltClick: [event: MouseEvent]
  enForceDown: [event: Event]
  zhClick: [event: MouseEvent]
  retranslate: [index: number]
  paneInteract: [side: ZoomPaneSide]
  paneWheelZoom: [payload: { side: ZoomPaneSide; deltaY: number; deltaMode: number }]
  paneZoomIn: [side: ZoomPaneSide]
  paneZoomOut: [side: ZoomPaneSide]
  paneZoomReset: [side: ZoomPaneSide]
  beforeZoomLayout: []
  afterZoomLayout: []
  annotationClick: [payload: { annotation: ReaderAnnotation; rect: { left: number; top: number; right: number; bottom: number } }]
}>()

const paneEn = ref<HTMLElement | null>(null)
const paneZh = ref<HTMLElement | null>(null)

interface ParaRenderState {
  sentenceSegments?: HighlightSegment[][]
  plainSegments?: HighlightSegment[]
  /** 未能精确落到字符偏移时的段落侧兜底色标（兼容旧数据或重译后变动较大的段落） */
  unmatched: ReaderAnnotation[]
}

function buildSideMap(side: AnnotationSide): Map<number, ParaRenderState> {
  const byPara = new Map<number, ReaderAnnotation[]>()
  for (const item of props.annotations ?? []) {
    if (item.kind === 'doc-note' || item.side !== side || item.paraIdx < 0) continue
    const list = byPara.get(item.paraIdx)
    if (list) list.push(item)
    else byPara.set(item.paraIdx, [item])
  }

  const states = new Map<number, ParaRenderState>()
  for (const [paraIdx, list] of byPara) {
    const pair = props.pairs[paraIdx]
    if (!pair) continue
    if (pair.sentences && pair.sentences.length > 0) {
      const { fullText, spans } = buildSentenceTextMap(pair.sentences, side)
      const ranges = resolveParaHighlightRanges(fullText, list)
      const matchedIds = new Set(ranges.map((r) => r.annotation.id))
      states.set(paraIdx, {
        sentenceSegments: spans.map((span) => sliceHighlightedSegments(fullText, ranges, span.start, span.end)),
        unmatched: list.filter((item) => !matchedIds.has(item.id))
      })
    } else {
      const fullText = side === 'en' ? pair.en : pair.zh
      const ranges = resolveParaHighlightRanges(fullText, list)
      const matchedIds = new Set(ranges.map((r) => r.annotation.id))
      states.set(paraIdx, {
        plainSegments: sliceHighlightedSegments(fullText, ranges, 0, fullText.length),
        unmatched: list.filter((item) => !matchedIds.has(item.id))
      })
    }
  }
  return states
}

const enRenderMap = computed(() => buildSideMap('en'))
const zhRenderMap = computed(() => buildSideMap('zh'))

function onMarkClick(annotation: ReaderAnnotation, event: MouseEvent): void {
  const sel = window.getSelection()
  if (sel && !sel.isCollapsed && sel.toString().trim()) return
  const target = event.currentTarget as HTMLElement | null
  const r = target?.getBoundingClientRect()
  const rect = r
    ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY }
  emit('annotationClick', { annotation, rect })
}

const TEXT_ZOOM_THROTTLE_MS = 64
const TEXT_ZOOM_MEASURE_DEBOUNCE_MS = 160

const appliedLeftZoom = ref(props.leftZoom)
const appliedRightZoom = ref(props.rightZoom)

const leftPaneStyle = computed(() => ({
  '--pane-zoom': String(appliedLeftZoom.value),
  '--pane-measure-zoom': String(Math.max(1, appliedLeftZoom.value))
}))

const rightPaneStyle = computed(() => ({
  '--pane-zoom': String(appliedRightZoom.value),
  '--pane-measure-zoom': String(Math.max(1, appliedRightZoom.value))
}))

interface TextScrollAnchor {
  idx: number
  ratio: number
}

function captureParaAnchor(pane: HTMLElement | null): TextScrollAnchor | null {
  if (!pane) return null
  const nodes = pane.querySelectorAll<HTMLElement>('.para')
  const count = nodes.length
  if (count === 0) return null
  const midY = pane.scrollTop + pane.clientHeight * 0.5
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const el = nodes[mid]
    if (el.offsetTop + el.offsetHeight <= midY) lo = mid + 1
    else hi = mid
  }
  const chosen = nodes[lo]
  const idx = Number(chosen.dataset.p)
  if (!Number.isInteger(idx)) return null
  const ratio = chosen.offsetHeight > 0
    ? Math.max(0, Math.min(1, (midY - chosen.offsetTop) / chosen.offsetHeight))
    : 0
  return { idx, ratio }
}

function restoreParaAnchor(pane: HTMLElement | null, anchor: TextScrollAnchor | null): void {
  if (!pane || !anchor) return
  const el = pane.querySelector<HTMLElement>(`.para[data-p="${anchor.idx}"]`)
  if (!el) return
  const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight)
  const target = el.offsetTop + anchor.ratio * el.offsetHeight - pane.clientHeight * 0.5
  pane.scrollTop = Math.max(0, Math.min(maxTop, target))
}

let zoomCommitTimer: ReturnType<typeof setTimeout> | null = null
let zoomMeasureTimer: ReturnType<typeof setTimeout> | null = null
let lastZoomCommitAt = -Infinity
let pendingLeftAnchor: TextScrollAnchor | null = null
let pendingRightAnchor: TextScrollAnchor | null = null
let zoomCommitSeq = 0

async function commitTextZoom(): Promise<void> {
  if (zoomCommitTimer !== null) {
    clearTimeout(zoomCommitTimer)
    zoomCommitTimer = null
  }
  const targetL = props.leftZoom
  const targetR = props.rightZoom
  const leftChanged = targetL !== appliedLeftZoom.value
  const rightChanged = targetR !== appliedRightZoom.value
  if (!leftChanged && !rightChanged) return

  if (leftChanged && !pendingLeftAnchor) pendingLeftAnchor = captureParaAnchor(paneEn.value)
  if (rightChanged && !pendingRightAnchor) pendingRightAnchor = captureParaAnchor(paneZh.value)

  emit('beforeZoomLayout')
  lastZoomCommitAt = performance.now()
  appliedLeftZoom.value = targetL
  appliedRightZoom.value = targetR

  const seq = ++zoomCommitSeq
  await nextTick()
  if (seq !== zoomCommitSeq) return

  if (leftChanged) restoreParaAnchor(paneEn.value, pendingLeftAnchor)
  if (rightChanged) restoreParaAnchor(paneZh.value, pendingRightAnchor)

  if (zoomMeasureTimer !== null) clearTimeout(zoomMeasureTimer)
  zoomMeasureTimer = setTimeout(() => {
    zoomMeasureTimer = null
    pendingLeftAnchor = null
    pendingRightAnchor = null
    emit('afterZoomLayout')
  }, TEXT_ZOOM_MEASURE_DEBOUNCE_MS)
}

watch(
  [() => props.leftZoom, () => props.rightZoom],
  ([nextL, nextR], [prevL, prevR]) => {
    const leftChanged = nextL !== prevL
    const rightChanged = nextR !== prevR
    if (!leftChanged && !rightChanged) return
    if (leftChanged && !pendingLeftAnchor) pendingLeftAnchor = captureParaAnchor(paneEn.value)
    if (rightChanged && !pendingRightAnchor) pendingRightAnchor = captureParaAnchor(paneZh.value)
    emit('beforeZoomLayout')

    const elapsed = performance.now() - lastZoomCommitAt
    if (elapsed >= TEXT_ZOOM_THROTTLE_MS) {
      void commitTextZoom()
      return
    }
    if (zoomCommitTimer === null) {
      zoomCommitTimer = setTimeout(() => {
        zoomCommitTimer = null
        void commitTextZoom()
      }, Math.max(16, TEXT_ZOOM_THROTTLE_MS - elapsed))
    }
  }
)

function onPaneWheel(side: ZoomPaneSide, event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  emit('paneWheelZoom', { side, deltaY: event.deltaY, deltaMode: event.deltaMode })
}

function handleForceDown(e: Event): void {
  emit('enForceDown', e)
}

function scrollZhParaIntoView(idx: number): void {
  const zhEl = paneZh.value?.querySelector<HTMLElement>(`.para[data-p="${idx}"]`)
  zhEl?.scrollIntoView({ block: 'nearest' })
}

function scrollToAnnotation(annotation: ReaderAnnotation): boolean {
  const pane = annotation.side === 'zh' ? paneZh.value : paneEn.value
  if (!pane) return false
  const mark = pane.querySelector<HTMLElement>(`.reader-hl[data-ann-id="${CSS.escape(annotation.id)}"]`)
  if (mark) {
    mark.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return true
  }
  const para = pane.querySelector<HTMLElement>(`.para[data-p="${annotation.paraIdx}"]`)
  if (para) {
    para.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return true
  }
  return false
}

onMounted(() => {
  if (platform.os === 'darwin' && paneEn.value) {
    paneEn.value.addEventListener('webkitmouseforcedown', handleForceDown)
  }
})

onBeforeUnmount(() => {
  if (zoomCommitTimer !== null) {
    clearTimeout(zoomCommitTimer)
    zoomCommitTimer = null
  }
  if (zoomMeasureTimer !== null) {
    clearTimeout(zoomMeasureTimer)
    zoomMeasureTimer = null
  }
  if (platform.os === 'darwin' && paneEn.value) {
    paneEn.value.removeEventListener('webkitmouseforcedown', handleForceDown)
  }
})

defineExpose({
  getPaneEn: () => paneEn.value,
  getPaneZh: () => paneZh.value,
  scrollZhParaIntoView,
  scrollToAnnotation
})
</script>

<template>
  <!-- 文本双栏精读画布（EPUB / MD / TXT） -->
  <div class="panes" data-tour="reader-panes">
    <div
      class="pane-shell"
      @pointerdown.capture="emit('paneInteract', 'left')"
      @wheel="onPaneWheel('left', $event)"
    >
      <ReaderPaneZoomPill
        v-if="!dualSyncZoom"
        label="原文"
        :zoom="leftZoom"
        @zoom-out="emit('paneZoomOut', 'left')"
        @zoom-in="emit('paneZoomIn', 'left')"
        @reset="emit('paneZoomReset', 'left')"
      />

      <div
        ref="paneEn"
        class="pane pane-en"
        :style="leftPaneStyle"
        lang="en"
        @mouseup="emit('enMouseup')"
        @dblclick="emit('enDblclick')"
        @click="emit('enAltClick', $event)"
      >
        <div class="pane-measure">
          <div class="pane-kicker">原文 · 英文</div>
          <div
            v-for="(pair, i) in pairs"
            :key="'en' + i"
            v-memo="[
              pair,
              i === linkedIdx ? linkedSent : -2,
              enRenderMap.get(i),
              enRenderMap.has(i) ? activeAnnotationId : '',
              enRenderMap.has(i) ? flashAnnotationId : '',
              i === findParaIdx,
              retranslating.has(i)
            ]"
            :data-p="i"
            class="para"
            :class="{
              linked: i === linkedIdx && linkedSent < 0,
              annotated: Boolean(enRenderMap.get(i)?.unmatched.length),
              'find-hit': i === findParaIdx
            }"
          >
            <span
              v-if="enRenderMap.get(i)?.unmatched.length"
              class="annotation-markers"
              aria-label="本段有标注"
            >
              <i
                v-for="mark in enRenderMap.get(i)!.unmatched.slice(0, 3)"
                :key="mark.id"
                :class="mark.color"
                :title="mark.note || mark.quote"
                @click.stop="onMarkClick(mark, $event)"
              />
            </span>
            <span class="para-body">
              <template v-if="pair.sentences && pair.sentences.length">
                <template v-for="(s, j) in pair.sentences" :key="j">{{ j > 0 ? ' ' : '' }}<span
                    class="sent"
                    :data-s="j"
                    :class="{ 'sent-linked': i === linkedIdx && j === linkedSent }"
                  ><template v-if="enRenderMap.get(i)?.sentenceSegments?.[j]"><template
                        v-for="(seg, k) in enRenderMap.get(i)!.sentenceSegments![j]"
                        :key="k"
                      ><mark
                          v-if="seg.annotation"
                          class="reader-hl"
                          :class="[
                            seg.annotation.color,
                            {
                              active: seg.annotation.id === activeAnnotationId,
                              pulse: seg.annotation.id === flashAnnotationId
                            }
                          ]"
                          :data-ann-id="seg.annotation.id"
                          :title="seg.annotation.note || '点击查看或编辑批注'"
                          @click.stop="onMarkClick(seg.annotation, $event)"
                        >{{ seg.text }}<span
                            v-if="seg.showNoteBadge"
                            class="hl-note-dot"
                            aria-hidden="true"
                          /></mark><template v-else>{{ seg.text }}</template></template></template><template v-else>{{ s.en }}</template></span></template>
              </template>
              <template v-else-if="enRenderMap.get(i)?.plainSegments">
                <template v-for="(seg, k) in enRenderMap.get(i)!.plainSegments" :key="k">
                  <mark
                    v-if="seg.annotation"
                    class="reader-hl"
                    :class="[
                      seg.annotation.color,
                      {
                        active: seg.annotation.id === activeAnnotationId,
                        pulse: seg.annotation.id === flashAnnotationId
                      }
                    ]"
                    :data-ann-id="seg.annotation.id"
                    :title="seg.annotation.note || '点击查看或编辑批注'"
                    @click.stop="onMarkClick(seg.annotation, $event)"
                  >{{ seg.text }}<span
                      v-if="seg.showNoteBadge"
                      class="hl-note-dot"
                      aria-hidden="true"
                    /></mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </template>
              <template v-else>{{ pair.en }}</template>
            </span>
            <button
              v-if="pair.en.trim()"
              type="button"
              class="retranslate"
              title="重新翻译本段"
              @click.stop="emit('retranslate', i)"
            >
              <AppIcon name="refresh" :size="12" :class="{ spinning: retranslating.has(i) }" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div
      class="pane-shell"
      @pointerdown.capture="emit('paneInteract', 'right')"
      @wheel="onPaneWheel('right', $event)"
    >
      <ReaderPaneZoomPill
        v-if="!dualSyncZoom"
        label="译文"
        :zoom="rightZoom"
        @zoom-out="emit('paneZoomOut', 'right')"
        @zoom-in="emit('paneZoomIn', 'right')"
        @reset="emit('paneZoomReset', 'right')"
      />

      <div
        ref="paneZh"
        class="pane pane-zh"
        :style="rightPaneStyle"
        lang="zh-CN"
        @click="emit('zhClick', $event)"
      >
        <div class="pane-measure">
          <div class="pane-kicker">译文 · 中文</div>
          <div
            v-for="(pair, i) in pairs"
            :key="'zh' + i"
            v-memo="[
              pair,
              i === linkedIdx ? linkedSent : -2,
              zhRenderMap.get(i),
              zhRenderMap.has(i) ? activeAnnotationId : '',
              zhRenderMap.has(i) ? flashAnnotationId : '',
              i === findParaIdx,
              pair.zhStatus === 'pending' ? isLiveTranslating : false
            ]"
            :data-p="i"
            class="para"
            :class="{
              linked: i === linkedIdx && linkedSent < 0,
              pending: pair.zhStatus === 'pending',
              'pending-live': pair.zhStatus === 'pending' && isLiveTranslating,
              annotated: Boolean(zhRenderMap.get(i)?.unmatched.length),
              'find-hit': i === findParaIdx
            }"
          >
            <span
              v-if="zhRenderMap.get(i)?.unmatched.length"
              class="annotation-markers"
              aria-label="本段有标注"
            >
              <i
                v-for="mark in zhRenderMap.get(i)!.unmatched.slice(0, 3)"
                :key="mark.id"
                :class="mark.color"
                :title="mark.note || mark.quote"
                @click.stop="onMarkClick(mark, $event)"
              />
            </span>
            <span class="para-body">
              <template v-if="pair.sentences && pair.sentences.length">
                <span
                  v-for="(s, j) in pair.sentences"
                  :key="j"
                  class="sent"
                  :data-s="j"
                  :class="{ 'sent-linked': i === linkedIdx && j === linkedSent }"
                ><template v-if="zhRenderMap.get(i)?.sentenceSegments?.[j]"><template
                      v-for="(seg, k) in zhRenderMap.get(i)!.sentenceSegments![j]"
                      :key="k"
                    ><mark
                        v-if="seg.annotation"
                        class="reader-hl"
                        :class="[
                          seg.annotation.color,
                          {
                            active: seg.annotation.id === activeAnnotationId,
                            pulse: seg.annotation.id === flashAnnotationId
                          }
                        ]"
                        :data-ann-id="seg.annotation.id"
                        :title="seg.annotation.note || '点击查看或编辑批注'"
                        @click.stop="onMarkClick(seg.annotation, $event)"
                      >{{ seg.text }}<span
                          v-if="seg.showNoteBadge"
                          class="hl-note-dot"
                          aria-hidden="true"
                        /></mark><template v-else>{{ seg.text }}</template></template></template><template v-else>{{ s.zh }}</template></span>
              </template>
              <template v-else-if="zhRenderMap.get(i)?.plainSegments">
                <template v-for="(seg, k) in zhRenderMap.get(i)!.plainSegments" :key="k">
                  <mark
                    v-if="seg.annotation"
                    class="reader-hl"
                    :class="[
                      seg.annotation.color,
                      {
                        active: seg.annotation.id === activeAnnotationId,
                        pulse: seg.annotation.id === flashAnnotationId
                      }
                    ]"
                    :data-ann-id="seg.annotation.id"
                    :title="seg.annotation.note || '点击查看或编辑批注'"
                    @click.stop="onMarkClick(seg.annotation, $event)"
                  >{{ seg.text }}<span
                      v-if="seg.showNoteBadge"
                      class="hl-note-dot"
                      aria-hidden="true"
                    /></mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </template>
              <template v-else>{{ pair.zh || (pair.en.trim() ? (isLiveTranslating ? '（翻译中…）' : '（待翻译）') : '') }}</template>
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.panes {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--border-subtle);
}

.pane-shell {
  position: relative;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.pane {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow-y: auto;
  overscroll-behavior: contain;
  text-rendering: auto;
  padding: 36px 40px 58vh;
}

.pane-measure {
  max-width: calc(var(--reader-measure, 650px) * var(--pane-measure-zoom, 1));
  margin: 0 auto;
}

.pane-kicker {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wider);
  color: var(--ink-faint);
  padding: 0 16px 16px;
  margin-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
  user-select: none;
}

.pane-en {
  background: var(--bg-reader);
  font-family: var(--reader-en-font);
  font-size: calc(var(--reader-en-size) * var(--pane-zoom, 1));
  line-height: var(--reader-en-leading);
  color: var(--ink-primary);
}

.pane-zh {
  background: var(--bg-reader-alt);
  font-family: var(--reader-zh-font);
  font-size: calc(var(--reader-zh-size) * var(--pane-zoom, 1));
  line-height: var(--reader-zh-leading);
  letter-spacing: var(--reader-zh-tracking);
  hanging-punctuation: allow-end;
  line-break: strict;
  color: var(--ink-primary);
}

.para {
  position: relative;
  contain: layout style;
  padding: 12px 18px;
  border-radius: 9px;
  transition: background-color 0.14s var(--ease-out);
  margin-bottom: 10px;
}

.para.find-hit {
  background: color-mix(in srgb, var(--amber-soft) 78%, transparent);
  box-shadow: inset 0 0 0 1px var(--amber-border);
}

.para.annotated {
  padding-left: 24px;
}

.annotation-markers {
  position: absolute;
  left: 7px;
  top: 15px;
  display: flex;
  gap: 3px;
  cursor: pointer;
}

.annotation-markers i {
  display: block;
  width: 5px;
  height: 18px;
  border-radius: 4px;
  background: var(--hl-amber-solid);
}

.annotation-markers i.green { background: var(--hl-green-solid); }
.annotation-markers i.blue { background: var(--hl-blue-solid); }
.annotation-markers i.rose { background: var(--hl-rose-solid); }

/* 字符级精读高亮 */
.reader-hl {
  --hl-bg: var(--hl-amber-bg);
  --hl-bg-strong: var(--hl-amber-bg-strong);
  --hl-border: var(--hl-amber-border);
  --hl-solid: var(--hl-amber-solid);
  color: inherit;
  background: var(--hl-bg);
  border-radius: 3px;
  padding: 1px 1px 0;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
  cursor: pointer;
  transition: background-color 0.16s var(--ease-out), box-shadow 0.18s var(--ease-out);
}

.reader-hl.green {
  --hl-bg: var(--hl-green-bg);
  --hl-bg-strong: var(--hl-green-bg-strong);
  --hl-border: var(--hl-green-border);
  --hl-solid: var(--hl-green-solid);
}

.reader-hl.blue {
  --hl-bg: var(--hl-blue-bg);
  --hl-bg-strong: var(--hl-blue-bg-strong);
  --hl-border: var(--hl-blue-border);
  --hl-solid: var(--hl-blue-solid);
}

.reader-hl.rose {
  --hl-bg: var(--hl-rose-bg);
  --hl-bg-strong: var(--hl-rose-bg-strong);
  --hl-border: var(--hl-rose-border);
  --hl-solid: var(--hl-rose-solid);
}

.reader-hl:hover,
.reader-hl.active {
  background: var(--hl-bg-strong);
  box-shadow: inset 0 -2px 0 var(--hl-border);
}

.reader-hl.pulse {
  animation: hl-focus-pulse 1.15s var(--ease-out);
}

.hl-note-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--hl-solid);
  margin-left: 2px;
  vertical-align: super;
  user-select: none;
  pointer-events: none;
}

@keyframes hl-focus-pulse {
  0% { box-shadow: 0 0 0 0 var(--hl-border); }
  45% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--hl-solid) 35%, transparent); }
  100% { box-shadow: inset 0 -2px 0 var(--hl-border); }
}

.para[data-active='true']:not(.linked) {
  background: var(--para-active-bg);
  box-shadow: inset 2.5px 0 0 var(--para-active-bar);
}

.para.linked {
  background: var(--para-linked-bg);
  box-shadow: inset 2.5px 0 0 var(--accent);
}

.para.pending {
  color: var(--ink-muted);
  font-style: italic;
}

.para.pending-live {
  animation: motion-breath-fade 2.4s var(--ease-breath) infinite;
}

.sent {
  border-radius: 4px;
  padding: 1px 0;
  transition: background 0.18s var(--ease-out), box-shadow 0.18s var(--ease-out);
}

.sent.sent-linked {
  background: var(--para-linked-bg);
  box-shadow: inset 0 -1.5px 0 var(--para-linked-border);
}

.retranslate {
  position: absolute;
  right: 8px;
  top: 8px;
  opacity: 0;
  pointer-events: none;
  transform: translateY(3px) scale(0.92);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-muted);
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: var(--shadow-xs);
  transition:
    opacity 0.18s var(--ease-decel),
    color 0.16s var(--ease-decel),
    border-color 0.16s var(--ease-decel),
    background-color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.para:hover .retranslate,
.retranslate:focus-visible {
  opacity: 1;
  pointer-events: auto;
  transform: translateY(0) scale(1);
}

.retranslate:hover {
  color: var(--accent-ink);
  border-color: var(--accent-ring);
  background: var(--accent-soft);
}

.retranslate:active {
  transform: scale(0.9);
  transition-duration: var(--dur-press);
}

.spinning {
  animation: spin 0.8s linear infinite;
}
</style>
