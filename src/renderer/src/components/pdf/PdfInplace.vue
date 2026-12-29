<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ReaderAnnotation } from '@shared/annotations'
import type { DocData, ParaPair, PdfPageRotation } from '@shared/types'
import type { PdfOverlayItem, PdfScrollAnchor } from '@renderer/core/pdfInplaceHelpers'
import { usePdfDocumentRenderer } from '@renderer/composables/usePdfDocumentRenderer'
import PdfInplacePage from '@renderer/components/pdf/PdfInplacePage.vue'

const EMPTY_PAIRS: ParaPair[] = []
const EMPTY_OVERLAYS: PdfOverlayItem[] = []
const EMPTY_ROTATIONS: Readonly<Record<number, PdfPageRotation>> = {}

const props = defineProps<{
  doc: DocData
  /** 原 PDF canvas；zh 在同一页面坐标上叠加译文 */
  mode: 'zh' | 'orig'
  activePairId?: string
  annotations?: ReaderAnnotation[]
  activeAnnotationId?: string
  flashAnnotationId?: string
  shouldSuppressPairClick?: () => boolean
  initialPage?: number
  initialAnchor?: PdfScrollAnchor | null
  fitNarrow?: boolean
  paneWidth?: number
  zoom?: number
  previewRotations?: Readonly<Record<number, PdfPageRotation>>
}>()

const emit = defineEmits<{
  (e: 'page-visible', page: number, visiblePages: number[], totalPages: number): void
  (e: 'pair-select', id: string): void
  (e: 'annotation-click', payload: { annotation: ReaderAnnotation; rect: { left: number; top: number; right: number; bottom: number } }): void
  (e: 'load-error', message: string): void
  (e: 'before-scale-layout'): void
  (e: 'after-scale-layout'): void
}>()

const host = ref<HTMLElement | null>(null)

const pairPageById = computed(() => {
  const map = new Map<string, number>()
  for (const pair of props.doc.pairs) {
    if (pair.bbox) map.set(pair.id, pair.bbox.page)
  }
  return map
})

const activePairPage = computed(() =>
  props.activePairId ? (pairPageById.value.get(props.activePairId) ?? -1) : -1
)

const annotationsByPage = computed(() => {
  const map: Record<number, ReaderAnnotation[]> = {}
  const targetSide = props.mode === 'zh' ? 'zh' : 'en'
  for (const item of props.annotations ?? []) {
    if (item.kind === 'doc-note' || item.side !== targetSide) continue
    const page = item.pageNumber ?? (item.paraIdx >= 0 ? props.doc.pairs[item.paraIdx]?.bbox?.page : undefined)
    if (!page) continue
    const list = map[page] ?? (map[page] = [])
    list.push(item)
  }
  return map
})

const {
  loading,
  error,
  pageInfos,
  scale,
  displayDpr,
  stageStyle,
  pairsByPage,
  overlays,
  setCanvasRef,
  setTextLayerRef,
  getPageText,
  getBasePageRotation,
  captureScrollAnchor,
  scrollToPage
} = usePdfDocumentRenderer({
  host,
  getDoc: () => props.doc,
  getMode: () => props.mode,
  onPageVisible: (page, visiblePages, totalPages) => emit('page-visible', page, visiblePages, totalPages),
  onLoadError: (message) => emit('load-error', message),
  onBeforeScaleLayout: () => emit('before-scale-layout'),
  onAfterScaleLayout: () => emit('after-scale-layout'),
  initialPage: () => props.initialPage ?? 1,
  initialAnchor: () => props.initialAnchor ?? null,
  fitNarrow: () => props.fitNarrow ?? false,
  paneWidth: () => props.paneWidth,
  zoom: () => props.zoom ?? 1,
  previewRotations: () => props.previewRotations ?? EMPTY_ROTATIONS
})

defineExpose({ host, getHost: () => host.value, getPageText, getBasePageRotation, captureScrollAnchor, scrollToPage })
</script>

<template>
  <div ref="host" class="pdf-inplace">
    <div v-if="loading" class="pdf-tip">正在加载 PDF…</div>
    <div v-else-if="error" class="pdf-tip err">{{ error }}</div>
    <div v-else class="pdf-pages-stage" :style="stageStyle">
      <PdfInplacePage
        v-for="info in pageInfos"
        :key="info.page"
        :info="info"
        :total-pages="pageInfos.length"
        :scale="scale"
        :display-dpr="displayDpr"
        :mode="mode"
        :pairs="previewRotations?.[info.page] !== undefined ? EMPTY_PAIRS : (pairsByPage[info.page] ?? EMPTY_PAIRS)"
        :overlays="previewRotations?.[info.page] !== undefined ? EMPTY_OVERLAYS : (overlays[info.page] ?? EMPTY_OVERLAYS)"
        :active-pair-id="activePairPage === info.page ? activePairId : undefined"
        :annotations="previewRotations?.[info.page] !== undefined ? undefined : annotationsByPage[info.page]"
        :active-annotation-id="activeAnnotationId"
        :flash-annotation-id="flashAnnotationId"
        :should-suppress-pair-click="shouldSuppressPairClick"
        :on-canvas-ref="setCanvasRef"
        :on-text-layer-ref="setTextLayerRef"
        @pair-select="emit('pair-select', $event)"
        @annotation-click="emit('annotation-click', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.pdf-inplace {
  position: relative;
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--bg-pdf-desk);
}

.pdf-pages-stage {
  min-width: 100%;
  width: fit-content;
  padding: 22px 16px 60vh;
}

.pdf-tip {
  text-align: center;
  color: var(--ink-muted);
  padding: 48px 20px;
  font-size: var(--text-base);
  line-height: var(--leading-normal);
}

.pdf-tip.err {
  color: var(--danger);
}
</style>
