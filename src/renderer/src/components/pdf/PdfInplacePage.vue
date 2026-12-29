<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { PdfNormalizedRect, ReaderAnnotation } from '@shared/annotations'
import type { ParaPair } from '@shared/types'
import {
  alignCssPxToPhysical,
  hitTestPdfPair,
  type PdfOverlayItem,
  type PdfPageInfo
} from '@renderer/core/pdfInplaceHelpers'

const props = defineProps<{
  info: PdfPageInfo
  totalPages: number
  scale: number
  displayDpr: number
  mode: 'zh' | 'orig'
  pairs: ParaPair[]
  overlays: PdfOverlayItem[]
  activePairId?: string
  annotations?: ReaderAnnotation[]
  activeAnnotationId?: string
  flashAnnotationId?: string
  shouldSuppressPairClick?: () => boolean
  onCanvasRef: (page: number, el: unknown) => void
  onTextLayerRef: (page: number, el: unknown) => void
}>()

const emit = defineEmits<{
  'pair-select': [id: string]
  'annotation-click': [payload: { annotation: ReaderAnnotation; rect: { left: number; top: number; right: number; bottom: number } }]
}>()

const pageRef = ref<HTMLElement | null>(null)
const hoveredPairId = ref('')
let hoverRafId: number | null = null
let pendingHoverPoint: { clientX: number; clientY: number } | null = null

const pageCssWidth = computed(() => alignCssPxToPhysical(props.info.width * props.scale, props.displayDpr))
const pageCssHeight = computed(() => alignCssPxToPhysical(props.info.height * props.scale, props.displayDpr))

const ocrPairs = computed(() => props.pairs.filter((item) => item.origin === 'ocr'))

interface RenderedPdfHighlight {
  annotation: ReaderAnnotation
  rects: PdfNormalizedRect[]
  fallbackBox?: boolean
}

const renderedHighlights = computed<RenderedPdfHighlight[]>(() => {
  const list = props.annotations
  if (!list || list.length === 0) return []
  const out: RenderedPdfHighlight[] = []
  for (const annotation of list) {
    if (annotation.anchor?.pdfRects && annotation.anchor.pdfRects.length > 0) {
      out.push({ annotation, rects: annotation.anchor.pdfRects })
      continue
    }
    // 兼容无精确坐标的旧笔记或 AI 沉淀：根据同页段落 bbox 画出柔和段落标注框
    const pair = props.pairs.find((p) => p.bbox && props.info.width > 0 && props.info.height > 0 && (
      (annotation.side === 'zh' ? p.zh : p.en).includes(annotation.quote.trim().slice(0, 24))
    ))
    if (pair?.bbox) {
      const b = pair.bbox
      out.push({
        annotation,
        fallbackBox: true,
        rects: [
          {
            x: Math.max(0, b.x / props.info.width),
            y: Math.max(0, (props.info.height - (b.y + b.height)) / props.info.height),
            w: Math.min(1, b.width / props.info.width),
            h: Math.min(1, b.height / props.info.height)
          }
        ]
      })
    }
  }
  return out
})

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection()
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim())
}

function isPairClickBlocked(): boolean {
  return hasActiveTextSelection() || Boolean(props.shouldSuppressPairClick?.())
}

function hitTestHighlight(ev: MouseEvent): {
  annotation: ReaderAnnotation
  rect: { left: number; top: number; right: number; bottom: number }
  fallbackBox?: boolean
} | null {
  const pageEl = pageRef.value
  if (!pageEl || renderedHighlights.value.length === 0) return null
  const pageRect = pageEl.getBoundingClientRect()
  if (pageRect.width <= 0 || pageRect.height <= 0) return null
  const nx = (ev.clientX - pageRect.left) / pageRect.width
  const ny = (ev.clientY - pageRect.top) / pageRect.height

  let match: { annotation: ReaderAnnotation; r: PdfNormalizedRect; fallbackBox?: boolean } | null = null
  for (let i = renderedHighlights.value.length - 1; i >= 0; i--) {
    const entry = renderedHighlights.value[i]
    const hitRect = entry.rects.find(
      (r) => nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h
    )
    if (!hitRect) continue
    if (!entry.fallbackBox) {
      match = { annotation: entry.annotation, r: hitRect }
      break
    }
    if (!match) {
      match = { annotation: entry.annotation, r: hitRect, fallbackBox: true }
    }
  }
  if (!match) return null
  const { annotation, r, fallbackBox } = match
  return {
    annotation,
    fallbackBox,
    rect: {
      left: pageRect.left + r.x * pageRect.width,
      top: pageRect.top + r.y * pageRect.height,
      right: pageRect.left + (r.x + r.w) * pageRect.width,
      bottom: pageRect.top + (r.y + r.h) * pageRect.height
    }
  }
}

function onHitClick(id: string, ev: MouseEvent): void {
  if (isPairClickBlocked()) return
  const hit = hitTestHighlight(ev)
  if (hit) {
    emit('annotation-click', { annotation: hit.annotation, rect: hit.rect })
    if (!hit.fallbackBox) return
  }
  emit('pair-select', id)
}

function hitTestAtClientPoint(pageEl: HTMLElement | null, clientX: number, clientY: number): ParaPair | null {
  if (!pageEl || props.info.width <= 0 || props.info.height <= 0) return null
  const rect = pageEl.getBoundingClientRect()
  const effectiveScale = rect.width > 0 ? rect.width / props.info.width : props.scale
  return hitTestPdfPair(
    props.pairs,
    props.info.height,
    effectiveScale,
    clientX - rect.left,
    clientY - rect.top
  )
}

function pairPercentStyle(pair: ParaPair): Record<string, string> {
  const b = pair.bbox!
  const w = Math.max(1, props.info.width)
  const h = Math.max(1, props.info.height)
  return {
    left: `${(b.x / w) * 100}%`,
    top: `${((h - (b.y + b.height)) / h) * 100}%`,
    width: `${(b.width / w) * 100}%`,
    height: `${(b.height / h) * 100}%`
  }
}

function ocrSelectStyle(pair: ParaPair): Record<string, string> {
  const base = pairPercentStyle(pair)
  const fontPt = Math.max(5, (pair.fontSize ?? 11) * 0.85)
  base.fontSize = `max(8px, calc(var(--scale-factor) * ${fontPt}px))`
  return base
}

function onOrigPageMove(ev: MouseEvent): void {
  if (props.mode !== 'orig' || ev.buttons !== 0) return
  pendingHoverPoint = { clientX: ev.clientX, clientY: ev.clientY }
  if (hoverRafId !== null) return
  hoverRafId = requestAnimationFrame(() => {
    hoverRafId = null
    const pt = pendingHoverPoint
    pendingHoverPoint = null
    if (!pt || props.mode !== 'orig') return
    hoveredPairId.value = hitTestAtClientPoint(pageRef.value, pt.clientX, pt.clientY)?.id ?? ''
  })
}

function onOrigPageLeave(): void {
  pendingHoverPoint = null
  if (hoverRafId !== null) {
    cancelAnimationFrame(hoverRafId)
    hoverRafId = null
  }
  hoveredPairId.value = ''
}

function onOrigPageClick(ev: MouseEvent): void {
  if (isPairClickBlocked()) return
  const hit = hitTestHighlight(ev)
  if (hit) {
    emit('annotation-click', { annotation: hit.annotation, rect: hit.rect })
    if (!hit.fallbackBox || props.mode !== 'orig') return
  }
  if (props.mode !== 'orig') return
  const matched = hitTestAtClientPoint(ev.currentTarget as HTMLElement | null, ev.clientX, ev.clientY)
  if (matched) emit('pair-select', matched.id)
}

onBeforeUnmount(() => {
  if (hoverRafId !== null) {
    cancelAnimationFrame(hoverRafId)
    hoverRafId = null
  }
})
</script>

<template>
  <div
    ref="pageRef"
    class="pdf-page"
    :data-page="info.page"
    :data-page-height="info.height"
    :data-pdf-mode="mode"
    :style="{
      width: pageCssWidth + 'px',
      height: pageCssHeight + 'px',
      '--scale-factor': String(scale)
    }"
    @mousemove="onOrigPageMove"
    @mouseleave="onOrigPageLeave"
    @click="onOrigPageClick"
  >
    <div class="pdf-surface">
      <canvas :ref="(el) => onCanvasRef(info.page, el)" />

      <!-- 两种 PDF 视图都保留同坐标命中层：canvas 负责完整页面，命中层以百分比定位免受缩放重绘影响。 -->
      <div class="pair-hit-layer" v-memo="[pairs, info.width, info.height, mode, activePairId, hoveredPairId]">
        <div
          v-for="p in pairs"
          :key="p.id"
          class="pair-hit"
          :class="{ selected: p.id === activePairId, hovered: mode === 'orig' && p.id === hoveredPairId, passive: mode === 'orig' }"
          :style="pairPercentStyle(p)"
          @click.stop="onHitClick(p.id, $event)"
        />
      </div>

      <!-- 原文视图：原生 PDF.js 透明文本层，支持直接拖选划词 -->
      <div
        v-if="mode === 'orig'"
        :ref="(el) => onTextLayerRef(info.page, el)"
        class="textLayer"
      />

      <!-- 扫描页 / 图内 OCR 文本透明选择层，确保无文本层 PDF 也可直接划词 -->
      <div
        v-if="mode === 'orig' && ocrPairs.length > 0"
        class="ocr-layer"
        v-memo="[ocrPairs, info.width, info.height]"
      >
        <div
          v-for="p in ocrPairs"
          :key="'ocr-' + p.id"
          class="ocr-select-box"
          :data-pair-id="p.id"
          :style="ocrSelectStyle(p)"
        >
          {{ p.en }}
        </div>
      </div>

      <template v-if="mode === 'zh'">
        <div class="zh-overlay-layer" v-memo="[overlays, activePairId]">
          <!-- 背景遮罩层统一置于译文文字下方，避免相邻行底色裁切上一行译文 -->
          <div
            v-for="o in overlays"
            :key="'mask-' + o.id"
            class="zh-mask"
            :style="o.maskStyle"
          />
          <div
            v-for="o in overlays"
            :key="o.id"
            class="zh-box"
            :data-pair-id="o.id"
            :class="{ overflow: o.overflow, clipped: o.clipped, selected: o.id === activePairId }"
            :style="o.textStyle"
            :title="o.overflow ? '本段译文较长，建议切换「双栏对照」查看完整内容' : ''"
            @click.stop="onHitClick(o.id, $event)"
          >
            {{ o.text }}
          </div>
        </div>
      </template>

      <!-- PDF 精读高亮可视化层（归一化坐标，缩放与 DPR 无关） -->
      <div v-if="renderedHighlights.length > 0" class="pdf-hl-layer">
        <template v-for="entry in renderedHighlights" :key="entry.annotation.id">
          <div
            v-for="(r, idx) in entry.rects"
            :key="entry.annotation.id + '-' + idx"
            class="pdf-hl-rect"
            :class="[
              entry.annotation.color,
              {
                fallback: entry.fallbackBox,
                active: entry.annotation.id === activeAnnotationId,
                pulse: entry.annotation.id === flashAnnotationId
              }
            ]"
            :data-ann-id="entry.annotation.id"
            :style="{
              left: r.x * 100 + '%',
              top: r.y * 100 + '%',
              width: r.w * 100 + '%',
              height: r.h * 100 + '%'
            }"
          >
            <span
              v-if="idx === entry.rects.length - 1 && entry.annotation.note.trim()"
              class="pdf-hl-pin"
              aria-hidden="true"
            />
          </div>
        </template>
      </div>
    </div>

    <div class="page-no">{{ info.page }} / {{ totalPages }}</div>
  </div>
</template>

<style scoped>
.pdf-page {
  position: relative;
  margin: 0 auto 28px;
  border-radius: 3px;
  contain: layout style;
  box-shadow: 0 8px 26px rgba(18, 16, 13, 0.14), 0 1px 4px rgba(18, 16, 13, 0.08);
}

.pdf-surface {
  position: relative;
  width: 100%;
  height: 100%;
  background: #ffffff;
  border-radius: 3px;
  filter: var(--pdf-surface-filter, none);
  transition: filter 0.2s var(--ease-out);
}

.pdf-page canvas {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 3px;
}

/* PDF.js 原生透明文本层：对齐 canvas 字形并支持流畅拖选划词 */
.textLayer {
  position: absolute;
  inset: 0;
  z-index: 2;
  overflow: clip;
  line-height: 1;
  text-align: initial;
  transform-origin: 0 0;
  user-select: text;
  -webkit-user-select: text;
}

.textLayer :deep(span),
.textLayer :deep(br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
}

.textLayer :deep(::selection) {
  background: rgba(139, 74, 43, 0.24);
  color: transparent;
}

.textLayer :deep(br::selection) {
  background: transparent;
}

/* OCR 文本透明选择层（扫描 PDF / 图内标签） */
.ocr-select-box {
  position: absolute;
  z-index: 3;
  pointer-events: auto;
  color: transparent;
  line-height: 1.15;
  overflow: hidden;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
}

.ocr-select-box::selection {
  background: rgba(139, 74, 43, 0.24);
  color: transparent;
}

/* 原文遮罩层：位于所有译文文字下方，按局部画布背景色融合，绝不裁切相邻行译文 */
.zh-mask {
  position: absolute;
  z-index: 2;
  pointer-events: none;
  border-radius: 1px;
}

/* 译文文字层：透明底独立渲染在遮罩上方，保证清晰可读、不互相遮挡且支持划词 */
.zh-box {
  position: absolute;
  z-index: 3;
  pointer-events: auto;
  background: transparent;
  color: #1c1917;
  box-sizing: border-box;
  padding: 0;
  margin: 0;
  overflow: visible;
  text-align: left;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: break-word;
  cursor: text;
  user-select: text;
  -webkit-user-select: text;
  font-family: var(--font-ui);
}

.zh-box.clipped {
  overflow: hidden;
}

.zh-box.overflow {
  outline: 1px dashed #d97706;
}

.zh-box.selected {
  background: rgba(139, 74, 43, 0.14);
  outline: 2px solid #8b4a2b;
  border-radius: 2px;
  z-index: 4;
}

/* PDF 精读荧光笔高亮层（纯视觉覆盖完全穿透，由页面点击坐标命中测试，绝不阻断文本拖选） */
.pdf-hl-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
}

.pdf-hl-rect {
  --hl-bg: var(--hl-amber-bg);
  --hl-bg-strong: var(--hl-amber-bg-strong);
  --hl-border: var(--hl-amber-border);
  --hl-solid: var(--hl-amber-solid);
  position: absolute;
  pointer-events: none;
  background: var(--hl-bg);
  mix-blend-mode: var(--hl-pdf-blend, multiply);
  border-radius: 2px;
  transition: background-color 0.16s var(--ease-out), outline-color 0.16s var(--ease-out);
}

.pdf-hl-rect.green {
  --hl-bg: var(--hl-green-bg);
  --hl-bg-strong: var(--hl-green-bg-strong);
  --hl-border: var(--hl-green-border);
  --hl-solid: var(--hl-green-solid);
}

.pdf-hl-rect.blue {
  --hl-bg: var(--hl-blue-bg);
  --hl-bg-strong: var(--hl-blue-bg-strong);
  --hl-border: var(--hl-blue-border);
  --hl-solid: var(--hl-blue-solid);
}

.pdf-hl-rect.rose {
  --hl-bg: var(--hl-rose-bg);
  --hl-bg-strong: var(--hl-rose-bg-strong);
  --hl-border: var(--hl-rose-border);
  --hl-solid: var(--hl-rose-solid);
}

.pdf-hl-rect.fallback {
  background: color-mix(in srgb, var(--hl-bg) 55%, transparent);
  border-left: 3px solid var(--hl-solid);
}

.pdf-hl-rect.active {
  background: var(--hl-bg-strong);
  outline: 1.5px solid var(--hl-border);
}

.pdf-hl-rect.pulse {
  animation: pdf-hl-pulse 1.15s var(--ease-out);
}

.pdf-hl-pin {
  position: absolute;
  right: -4px;
  top: -4px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--hl-solid);
  border: 1.5px solid #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  pointer-events: none;
}

@keyframes pdf-hl-pulse {
  0% { outline: 2px solid var(--hl-solid); box-shadow: 0 0 0 0 var(--hl-border); }
  45% { outline: 2px solid var(--hl-solid); box-shadow: 0 0 0 6px color-mix(in srgb, var(--hl-solid) 35%, transparent); }
  100% { outline: 1.5px solid var(--hl-border); box-shadow: none; }
}

.pair-hit-layer,
.ocr-layer,
.zh-overlay-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.pair-hit-layer { z-index: 1; }
.zh-overlay-layer { z-index: 2; }
.ocr-layer { z-index: 3; }

.pair-hit {
  position: absolute;
  z-index: 1;
  pointer-events: auto;
  cursor: pointer;
  background: transparent;
  border-radius: 3px;
  transition: background 0.15s, outline 0.15s;
}

.pair-hit.passive {
  pointer-events: none;
}

.pair-hit:hover,
.pair-hit.hovered {
  background: rgba(139, 74, 43, 0.09);
}

.pair-hit.selected {
  background: rgba(139, 74, 43, 0.06);
  outline: 1.5px solid rgba(139, 74, 43, 0.65);
}

.page-no {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: -22px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: var(--leading-snug);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  padding: 1px 9px;
  border-radius: 999px;
  box-shadow: var(--shadow-xs);
  user-select: none;
}
</style>
