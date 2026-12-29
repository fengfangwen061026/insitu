<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ReaderAnnotation } from '@shared/annotations'
import type { DocData, PdfPageRotation } from '@shared/types'
import PdfInplace from '@renderer/components/pdf/PdfInplace.vue'
import ReaderPaneZoomPill from '@renderer/components/reader/ReaderPaneZoomPill.vue'
import {
  createPdfDualSyncScroll,
  type PdfDualSyncScrollController
} from '@renderer/composables/usePdfDualSyncScroll'
import type { PdfPaneHandle } from '@renderer/composables/useReaderSelectionAsk'
import type { PdfScrollAnchor } from '@renderer/core/pdfInplaceHelpers'
import type { ZoomPaneSide } from '@renderer/core/readerZoom'

const props = defineProps<{
  doc: DocData
  viewMode: 'inplace' | 'orig' | 'dual'
  activePairId: string
  annotations?: ReaderAnnotation[]
  activeAnnotationId?: string
  flashAnnotationId?: string
  shouldSuppressPairClick?: () => boolean
  initialPage?: number
  leftZoom: number
  rightZoom: number
  dualSyncZoom: boolean
  previewRotations?: Readonly<Record<number, PdfPageRotation>>
}>()

const emit = defineEmits<{
  'page-visible': [page: number, visiblePages: number[], totalPages: number]
  'pair-select': [id: string]
  'annotation-click': [payload: { annotation: ReaderAnnotation; rect: { left: number; top: number; right: number; bottom: number } }]
  'load-error': [message: string]
  paneInteract: [side: ZoomPaneSide]
  paneWheelZoom: [payload: { side: ZoomPaneSide; deltaY: number; deltaMode: number }]
  paneZoomIn: [side: ZoomPaneSide]
  paneZoomOut: [side: ZoomPaneSide]
  paneZoomReset: [side: ZoomPaneSide]
}>()

const pdfDualHost = ref<HTMLElement | null>(null)
const pdfDualPaneWidth = ref(0)
interface PdfCanvasPaneHandle extends PdfPaneHandle {
  captureScrollAnchor: (align?: 'top' | 'center') => PdfScrollAnchor | null
  getBasePageRotation: (page: number) => PdfPageRotation | undefined
}

const pdfSingle = ref<PdfCanvasPaneHandle | null>(null)
const pdfEn = ref<PdfCanvasPaneHandle | null>(null)
const pdfZh = ref<PdfCanvasPaneHandle | null>(null)
const pendingScrollAnchor = ref<PdfScrollAnchor | null>(null)

let dualSyncController: PdfDualSyncScrollController | null = null

const singleSide = computed<ZoomPaneSide>(() => (props.viewMode === 'inplace' ? 'right' : 'left'))

watch(
  () => props.doc.id,
  () => {
    pendingScrollAnchor.value = null
  }
)

watch(
  () => props.viewMode,
  (nextMode, prevMode) => {
    if (!prevMode || (prevMode === 'dual') === (nextMode === 'dual')) return
    const captured =
      prevMode === 'dual'
        ? (nextMode === 'inplace'
          ? (pdfZh.value?.captureScrollAnchor('top') ?? pdfEn.value?.captureScrollAnchor('top'))
          : (pdfEn.value?.captureScrollAnchor('top') ?? pdfZh.value?.captureScrollAnchor('top')))
        : pdfSingle.value?.captureScrollAnchor('top')
    if (captured) {
      pendingScrollAnchor.value = captured
    }
  }
)

function onPaneWheel(side: ZoomPaneSide, event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  emit('paneWheelZoom', { side, deltaY: event.deltaY, deltaMode: event.deltaMode })
}

function onBeforePaneScaleLayout(): void {
  dualSyncController?.suppressSync(320)
}

function onAfterPaneScaleLayout(): void {
  dualSyncController?.scheduleMeasure()
}

watch(pdfDualHost, (el, _prev, onCleanup) => {
  if (!el) {
    pdfDualPaneWidth.value = 0
    return
  }
  const updateWidth = (): void => {
    pdfDualPaneWidth.value = Math.max(0, Math.floor((el.clientWidth - 1) / 2))
  }
  updateWidth()
  const obs = new ResizeObserver(updateWidth)
  obs.observe(el)
  onCleanup(() => obs.disconnect())
})

watch(
  [() => pdfEn.value?.getHost() ?? null, () => pdfZh.value?.getHost() ?? null],
  ([leftHost, rightHost], _prev, onCleanup) => {
    if (!leftHost || !rightHost) {
      dualSyncController = null
      return
    }
    const controller = createPdfDualSyncScroll({
      leftPane: leftHost,
      rightPane: rightHost,
      isHorizontalSyncEnabled: () =>
        props.dualSyncZoom && Math.abs(props.leftZoom - props.rightZoom) < 0.005
    })
    dualSyncController = controller
    onCleanup(() => {
      controller.destroy()
      if (dualSyncController === controller) {
        dualSyncController = null
      }
    })
  }
)

function scrollToPage(page: number): boolean {
  if (props.viewMode !== 'dual') {
    return pdfSingle.value?.scrollToPage(page) ?? false
  }
  dualSyncController?.suppressSync(160)
  const leftOk = pdfEn.value?.scrollToPage(page) ?? false
  const rightOk = pdfZh.value?.scrollToPage(page) ?? false
  dualSyncController?.suppressSync(160)
  return leftOk || rightOk
}

function scrollToAnnotation(annotation: ReaderAnnotation): boolean {
  const targetPage =
    annotation.pageNumber ?? (annotation.paraIdx >= 0 ? props.doc.pairs[annotation.paraIdx]?.bbox?.page : undefined)
  if (!targetPage) return false
  const ok = scrollToPage(targetPage)
  if (!ok) return false

  // 若具备归一化高亮坐标，精确定位到页面内目标垂直位置而非仅停留在页顶
  const firstRect = annotation.anchor?.pdfRects?.[0]
  if (firstRect) {
    const hosts =
      props.viewMode === 'dual'
        ? [pdfEn.value?.getHost(), pdfZh.value?.getHost()].filter((h): h is HTMLElement => Boolean(h))
        : [pdfSingle.value?.getHost()].filter((h): h is HTMLElement => Boolean(h))
    dualSyncController?.suppressSync(220)
    for (const host of hosts) {
      const pageEl = host.querySelector<HTMLElement>(`.pdf-page[data-page="${targetPage}"]`)
      if (!pageEl) continue
      const targetY = pageEl.offsetTop + firstRect.y * pageEl.offsetHeight - host.clientHeight * 0.32
      host.scrollTop = Math.max(0, Math.min(host.scrollHeight - host.clientHeight, targetY))
    }
  }
  return true
}

function getBasePageRotation(page: number): PdfPageRotation | undefined {
  return (
    pdfSingle.value?.getBasePageRotation(page) ??
    pdfEn.value?.getBasePageRotation(page) ??
    pdfZh.value?.getBasePageRotation(page)
  )
}

defineExpose({
  getPdfSingle: () => pdfSingle.value,
  getPdfEn: () => pdfEn.value,
  getPdfZh: () => pdfZh.value,
  getBasePageRotation,
  scrollToPage,
  scrollToAnnotation
})
</script>

<template>
  <div class="pdf-canvas-shell">
    <Transition name="view-fade" mode="out-in">
    <!-- PDF 单栏（原位译文 / 原版 PDF，同实例原位切换模式以保留滚动位置与画布） -->
    <div
      v-if="viewMode !== 'dual'"
      :key="'single-' + doc.id"
      class="inplace-wrap"
      @wheel="onPaneWheel(singleSide, $event)"
    >
      <PdfInplace
        ref="pdfSingle"
        :doc="doc"
        :mode="viewMode === 'inplace' ? 'zh' : 'orig'"
        :zoom="viewMode === 'inplace' ? rightZoom : leftZoom"
        :active-pair-id="activePairId"
        :annotations="annotations"
        :active-annotation-id="activeAnnotationId"
        :flash-annotation-id="flashAnnotationId"
        :should-suppress-pair-click="shouldSuppressPairClick"
        :initial-page="initialPage"
        :initial-anchor="pendingScrollAnchor"
        :preview-rotations="previewRotations"
        @page-visible="(page, visiblePages, totalPages) => emit('page-visible', page, visiblePages, totalPages)"
        @pair-select="emit('pair-select', $event)"
        @annotation-click="emit('annotation-click', $event)"
        @load-error="emit('load-error', $event)"
      />
    </div>

    <!-- PDF 左右双栏（支持独立横向平移与双栏独立缩放，由页级锚点同步纵向对齐） -->
    <div v-else :key="'dual-' + doc.id" ref="pdfDualHost" class="pdf-dual">
      <div
        class="pdf-pane"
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
        <PdfInplace
          ref="pdfEn"
          :doc="doc"
          mode="orig"
          fit-narrow
          :pane-width="pdfDualPaneWidth"
          :zoom="leftZoom"
          :active-pair-id="activePairId"
          :annotations="annotations"
          :active-annotation-id="activeAnnotationId"
          :flash-annotation-id="flashAnnotationId"
          :should-suppress-pair-click="shouldSuppressPairClick"
          :initial-page="initialPage"
          :initial-anchor="pendingScrollAnchor"
          :preview-rotations="previewRotations"
          @page-visible="(page, visiblePages, totalPages) => emit('page-visible', page, visiblePages, totalPages)"
          @pair-select="emit('pair-select', $event)"
          @annotation-click="emit('annotation-click', $event)"
          @load-error="emit('load-error', $event)"
          @before-scale-layout="onBeforePaneScaleLayout"
          @after-scale-layout="onAfterPaneScaleLayout"
        />
      </div>
      <div
        class="pdf-pane"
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
        <PdfInplace
          ref="pdfZh"
          :doc="doc"
          mode="zh"
          fit-narrow
          :pane-width="pdfDualPaneWidth"
          :zoom="rightZoom"
          :active-pair-id="activePairId"
          :annotations="annotations"
          :active-annotation-id="activeAnnotationId"
          :flash-annotation-id="flashAnnotationId"
          :should-suppress-pair-click="shouldSuppressPairClick"
          :initial-page="initialPage"
          :initial-anchor="pendingScrollAnchor"
          :preview-rotations="previewRotations"
          @pair-select="emit('pair-select', $event)"
          @annotation-click="emit('annotation-click', $event)"
          @load-error="emit('load-error', $event)"
          @before-scale-layout="onBeforePaneScaleLayout"
          @after-scale-layout="onAfterPaneScaleLayout"
        />
      </div>
    </div>
    </Transition>
  </div>
</template>

<style scoped>
.pdf-canvas-shell {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
}

.inplace-wrap {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
}

.pdf-dual {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--border-subtle);
}

.pdf-pane {
  position: relative;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--bg-pdf-desk);
}
</style>
