import { nextTick, onBeforeUnmount, watch, type Ref } from 'vue'
import type { DocData } from '@shared/types'
import { SAMPLE_DEMO_ASK_PREVIEW, type SampleDemoAskPreview } from '@renderer/core/sampleReaderSandbox'
import { currentOnboardingStep, onboardingState } from '@renderer/stores/onboarding'

interface UseReaderTourSceneOptions {
  doc: Ref<DocData | null>
  noteMode: Ref<boolean>
  annotationsOpen: Ref<boolean>
  tocOpen: Ref<boolean>
  scrollToPara: (idx: number, offsetRatio?: number) => void
  linkPara: (idx: number, sentIdx?: number) => void
  clearLink: () => void
  lookupWordInPane: (word: string, paraIdx?: number) => boolean
  closeWordPop: () => void
  closeSelectionBar: () => void
  closeAnnotationPopover: () => void
  closeFind: () => void
  closeGlossaryModal: () => void
  closeExportModal: () => void
  closeToolbarPopovers: () => void
  exitNoteMode: () => void
  openDemoAsk: (preview: SampleDemoAskPreview) => void
  closeDemoAsk: () => void
}

/**
 * 响应主导览阅读器实景步骤（readerScene），自动编排《3D 高斯泼溅》演示页面的真实子界面状态，
 * 并在离开步骤或退出导览时干净复位所有临时面板。
 */
export function useReaderTourScene(opts: UseReaderTourSceneOptions): void {
  let sceneApplied = false
  let pendingTimers: ReturnType<typeof setTimeout>[] = []

  function clearTimers(): void {
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers = []
  }

  function closeFloatingOverlays(): void {
    opts.closeWordPop()
    opts.closeSelectionBar()
    opts.closeAnnotationPopover()
    opts.closeFind()
    opts.closeGlossaryModal()
    opts.closeExportModal()
    opts.closeToolbarPopovers()
  }

  function resetTransientPanels(): void {
    closeFloatingOverlays()
    opts.exitNoteMode()
    opts.annotationsOpen.value = false
    opts.tocOpen.value = false
    opts.closeDemoAsk()
    opts.clearLink()
  }

  function applyScene(): void {
    clearTimers()
    const isMainTour = onboardingState.active && onboardingState.mode === 'main'
    const step = currentOnboardingStep.value
    const scene = isMainTour && step.view === 'reader' ? step.readerScene : undefined

    if (!scene || !opts.doc.value) {
      if (sceneApplied) {
        sceneApplied = false
        resetTransientPanels()
      }
      return
    }

    sceneApplied = true
    closeFloatingOverlays()

    if (scene.noteMode) {
      opts.noteMode.value = true
    } else {
      opts.exitNoteMode()
    }
    opts.annotationsOpen.value = Boolean(scene.annotationsOpen)
    opts.tocOpen.value = Boolean(scene.tocOpen)

    if (scene.demoAskOpen) {
      opts.openDemoAsk(SAMPLE_DEMO_ASK_PREVIEW)
    } else {
      opts.closeDemoAsk()
    }

    const targetPara = scene.scrollToPara
    const targetSent = scene.linkedSent ?? -1
    const lookupWord = scene.demoLookupWord

    void nextTick(() => {
      if (targetPara !== undefined) {
        // 等双栏同步控制器在挂载后的下一帧完成初始化，避免被初始滚位覆盖
        pendingTimers.push(
          setTimeout(() => {
            if (!onboardingState.active) return
            opts.scrollToPara(targetPara, 0.25)
            opts.linkPara(targetPara, targetSent)
          }, 60)
        )
      }
      if (lookupWord) {
        // 等滚位与视口过渡稳定后再按屏幕坐标定位英文词弹出真实离线查词浮窗
        pendingTimers.push(
          setTimeout(() => {
            if (!onboardingState.active) return
            opts.lookupWordInPane(lookupWord, targetPara ?? 0)
          }, 260)
        )
      }
    })
  }

  watch(
    () => [
      onboardingState.active,
      onboardingState.mode,
      onboardingState.stepIndex,
      opts.doc.value?.id
    ] as const,
    () => {
      applyScene()
    },
    { immediate: true }
  )

  onBeforeUnmount(() => {
    clearTimers()
  })
}
