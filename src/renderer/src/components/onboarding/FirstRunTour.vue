<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  computeTourPopoverLayout,
  expandAndClampSpotlight,
  isPointInsideRects,
  type Rect,
  type TourPopoverLayout
} from '@renderer/core/onboarding'
import {
  activeTourSteps,
  currentOnboardingStep,
  dismissOnboarding,
  finishOnboarding,
  goToOnboardingStep,
  nextOnboardingStep,
  onboardingState,
  openSamplePreview,
  prevOnboardingStep
} from '@renderer/stores/onboarding'
import { assistantState, commercialState, refreshLlmReady } from '@renderer/stores/app'
import AppIcon from '@renderer/components/AppIcon.vue'
import TourStepVisual from '@renderer/components/onboarding/TourStepVisual.vue'

const SUB_MODAL_SELECTOR =
  '.url-modal-backdrop, .glossary-backdrop, .export-modal-backdrop, .auth-backdrop, .modal-backdrop'
const FLOATING_SPOTLIGHT_SELECTOR =
  '.find-bar, .reader-popover, .word-pop, .selection-bar, .annotation-popover, .account-credits-card'
const INTERACTIVE_ALLOW_SELECTOR =
  `.tour-card, ${FLOATING_SPOTLIGHT_SELECTOR}, .ask-float, .note-mode-bar, ${SUB_MODAL_SELECTOR}`

const cardRef = ref<HTMLElement | null>(null)
const viewport = reactive({ width: window.innerWidth, height: window.innerHeight })
const positioned = ref(false)
const extraSpotlights = ref<Rect[]>([])
const floatingSpotlights = ref<Rect[]>([])
const subModalOpen = ref(false)
const layout = ref<TourPopoverLayout>({
  x: 0,
  y: 0,
  placement: 'center',
  spotlight: null
})

let resizeObserver: ResizeObserver | null = null
let overlayObserver: MutationObserver | null = null
let rafId = 0
let settleTimers: ReturnType<typeof setTimeout>[] = []
let floatingSettleTimer: ReturnType<typeof setTimeout> | null = null
const stepTransitionName = ref<'tour-step-next' | 'tour-step-prev'>('tour-step-next')

const isReaderMode = computed(() => onboardingState.mode === 'reader')
const isCompactCard = computed(() => isReaderMode.value || Boolean(currentOnboardingStep.value.compact))
const isInteractiveStep = computed(() => Boolean(currentOnboardingStep.value.interactiveSpotlight))
const totalSteps = computed(() => activeTourSteps.value.length)
const isFirstStep = computed(() => onboardingState.stepIndex === 0)
const isLastStep = computed(() => onboardingState.stepIndex === totalSteps.value - 1)
const needsAuthSetup = computed(
  () => !isReaderMode.value && !commercialState.loggedIn && assistantState.llmReady !== true
)
const showSampleShortcut = computed(
  () => !isReaderMode.value && (isFirstStep.value || isLastStep.value)
)

const allSpotlights = computed<Rect[]>(() => {
  const list: Rect[] = []
  if (layout.value.spotlight) list.push(layout.value.spotlight)
  for (const rect of extraSpotlights.value) list.push(rect)
  for (const rect of floatingSpotlights.value) list.push(rect)
  return list
})

const cardMaxWidth = computed(() => {
  if (currentOnboardingStep.value.compact) return 364
  if (isReaderMode.value) return 420
  return currentOnboardingStep.value.placement === 'center' ? 548 : 464
})

function readTargetRect(selector?: string): Rect | null {
  if (!selector) return null
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  return { x: r.left, y: r.top, width: r.width, height: r.height }
}

function measureLayout(): void {
  if (!onboardingState.active) return
  viewport.width = window.innerWidth
  viewport.height = window.innerHeight

  const step = currentOnboardingStep.value
  const target = readTargetRect(step.targetSelector)
  const measuredCard = cardRef.value?.getBoundingClientRect()
  const cardWidth = Math.min(
    measuredCard && measuredCard.width > 0 ? measuredCard.width : cardMaxWidth.value,
    Math.max(280, viewport.width - 32)
  )
  const cardHeight = Math.min(
    measuredCard && measuredCard.height > 0 ? measuredCard.height : 380,
    Math.max(220, viewport.height - 32)
  )
  const padding = step.spotlightPadding ?? 8

  layout.value = computeTourPopoverLayout({
    target,
    viewport: { width: viewport.width, height: viewport.height },
    card: { width: cardWidth, height: cardHeight },
    preferred: step.placement,
    padding,
    gap: 16,
    margin: 16
  })

  const extras: Rect[] = []
  for (const selector of step.extraSpotlights ?? []) {
    const raw = readTargetRect(selector)
    if (raw) {
      extras.push(expandAndClampSpotlight(raw, { width: viewport.width, height: viewport.height }, 4))
    }
  }
  extraSpotlights.value = extras
  syncDynamicOverlays()
}

function sameRects(a: Rect[], b: Rect[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (r, i) => r.x === b[i].x && r.y === b[i].y && r.width === b[i].width && r.height === b[i].height
  )
}

function readFloatingSpotlights(): Rect[] {
  if (!isInteractiveStep.value) return []
  const rects: Rect[] = []
  for (const el of document.querySelectorAll<HTMLElement>(FLOATING_SPOTLIGHT_SELECTOR)) {
    const r = el.getBoundingClientRect()
    // 跳过 1×1 隐形 IME 捕获盒等不可见元素
    if (r.width <= 1 || r.height <= 1) continue
    rects.push(
      expandAndClampSpotlight(
        { x: r.left, y: r.top, width: r.width, height: r.height },
        { width: viewport.width, height: viewport.height },
        4
      )
    )
  }
  return rects
}

function syncDynamicOverlays(): void {
  subModalOpen.value = Boolean(document.querySelector(SUB_MODAL_SELECTOR))
  const prevCount = floatingSpotlights.value.length
  const next = readFloatingSpotlights()
  if (!sameRects(floatingSpotlights.value, next)) {
    floatingSpotlights.value = next
  }
  if (next.length > prevCount) {
    if (floatingSettleTimer) clearTimeout(floatingSettleTimer)
    floatingSettleTimer = setTimeout(() => {
      floatingSettleTimer = null
      if (onboardingState.active) syncDynamicOverlays()
    }, 260)
  }
}

function startOverlayObserver(): void {
  if (overlayObserver || typeof MutationObserver === 'undefined') return
  overlayObserver = new MutationObserver((records) => {
    if (records.every((r) => (r.target as Element | null)?.closest?.('.tour-root'))) return
    syncDynamicOverlays()
  })
  overlayObserver.observe(document.body, { childList: true, subtree: true })
}

function stopOverlayObserver(): void {
  overlayObserver?.disconnect()
  overlayObserver = null
}

function clearSettleTimers(): void {
  for (const timer of settleTimers) clearTimeout(timer)
  settleTimers = []
  if (floatingSettleTimer) {
    clearTimeout(floatingSettleTimer)
    floatingSettleTimer = null
  }
}

function scheduleMeasure(revealAfterMeasure = false): void {
  if (rafId) cancelAnimationFrame(rafId)
  clearSettleTimers()
  void nextTick(() => {
    rafId = requestAnimationFrame(() => {
      measureLayout()
      // 第二帧确认布局稳定后再显现，避免首次打开时从 (0, 0) 发生位置过渡
      rafId = requestAnimationFrame(() => {
        measureLayout()
        if (revealAfterMeasure) {
          positioned.value = true
        }
      })
    })
  })
  // 若跨视图切换或抽屉展开正处于过渡中，在动画收尾阶段补测，确保聚光环严丝合缝贴合
  const step = currentOnboardingStep.value
  if (step.targetSelector || step.extraSpotlights?.length || step.readerScene) {
    settleTimers.push(
      setTimeout(() => {
        if (onboardingState.active) measureLayout()
      }, 190),
      setTimeout(() => {
        if (onboardingState.active) measureLayout()
      }, 420),
      setTimeout(() => {
        if (onboardingState.active) measureLayout()
      }, 680)
    )
  }
}

function onWindowResize(): void {
  if (onboardingState.active) measureLayout()
}

function isEditableFocused(): boolean {
  const el = document.activeElement as HTMLElement | null
  if (!el) return false
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  )
}

function onGuardPointer(e: MouseEvent): void {
  if (!onboardingState.active || !isInteractiveStep.value || subModalOpen.value) return
  const target = e.target
  if (target instanceof Element && target.closest(INTERACTIVE_ALLOW_SELECTOR)) return
  if (isPointInsideRects(e.clientX, e.clientY, allSpotlights.value)) return
  e.preventDefault()
  e.stopPropagation()
}

function onKeydown(e: KeyboardEvent): void {
  if (!onboardingState.active || subModalOpen.value) return

  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    dismissOnboarding()
    return
  }

  // 可交互步骤中用户正在输入框/批注框打字时，不拦截方向键与回车
  if (isInteractiveStep.value && isEditableFocused()) return

  if (e.key === 'ArrowRight') {
    e.preventDefault()
    e.stopImmediatePropagation()
    nextOnboardingStep()
    return
  }

  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    e.stopImmediatePropagation()
    prevOnboardingStep()
    return
  }

  if (e.key === 'Enter') {
    const active = document.activeElement as HTMLElement | null
    if (active && active.closest('.tour-card') && active.tagName === 'BUTTON') {
      return
    }
    e.preventDefault()
    e.stopImmediatePropagation()
    if (isLastStep.value) {
      finishOnboarding()
    } else {
      nextOnboardingStep()
    }
  }
}

watch(
  () => [onboardingState.active, onboardingState.mode, onboardingState.stepIndex] as const,
  ([active, mode, stepIndex], prev) => {
    if (!active) {
      positioned.value = false
      extraSpotlights.value = []
      floatingSpotlights.value = []
      subModalOpen.value = false
      stopOverlayObserver()
      clearSettleTimers()
      return
    }
    const justOpened = !prev || !prev[0] || prev[1] !== mode
    if (justOpened) {
      positioned.value = false
    } else if (prev && stepIndex !== prev[2]) {
      stepTransitionName.value = stepIndex > prev[2] ? 'tour-step-next' : 'tour-step-prev'
    }
    if (currentOnboardingStep.value.visual === 'theme-and-llm' && assistantState.llmReady === null) {
      void refreshLlmReady()
    }
    startOverlayObserver()
    syncDynamicOverlays()
    scheduleMeasure(justOpened)
  },
  { immediate: true }
)

watch(subModalOpen, (open) => {
  if (!open && onboardingState.active) {
    measureLayout()
  }
})

watch(cardRef, (el) => {
  resizeObserver?.disconnect()
  if (!el || typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(() => {
    if (onboardingState.active) measureLayout()
  })
  resizeObserver.observe(el)
})

onMounted(() => {
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('mousedown', onGuardPointer, true)
  window.addEventListener('click', onGuardPointer, true)
})

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
  clearSettleTimers()
  stopOverlayObserver()
  resizeObserver?.disconnect()
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('mousedown', onGuardPointer, true)
  window.removeEventListener('click', onGuardPointer, true)
})

const cardStyle = computed(() => ({
  left: `${layout.value.x}px`,
  top: `${layout.value.y}px`,
  width: `min(${cardMaxWidth.value}px, calc(100vw - 32px))`
}))

const spotlightStyle = computed(() => {
  const s = layout.value.spotlight
  if (!s) return undefined
  return {
    left: `${s.x}px`,
    top: `${s.y}px`,
    width: `${s.width}px`,
    height: `${s.height}px`
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay-fade">
      <div
        v-if="onboardingState.active"
        class="tour-root"
        :class="{ interactive: isInteractiveStep, suspended: subModalOpen }"
        @mousedown.stop
        @click.stop
      >
        <!-- SVG 全屏多区镂空遮罩：规避任意祖先 z-index / overflow 堆叠上下文限制 -->
        <svg
          class="tour-backdrop-svg"
          :width="viewport.width"
          :height="viewport.height"
          :viewBox="`0 0 ${viewport.width} ${viewport.height}`"
          aria-hidden="true"
        >
          <defs>
            <mask id="bilingual-tour-spotlight-mask">
              <rect x="0" y="0" :width="viewport.width" :height="viewport.height" fill="white" />
              <rect
                v-for="(spot, idx) in allSpotlights"
                :key="idx"
                :x="spot.x"
                :y="spot.y"
                :width="spot.width"
                :height="spot.height"
                rx="12"
                ry="12"
                fill="black"
              />
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            :width="viewport.width"
            :height="viewport.height"
            class="tour-backdrop-fill"
            mask="url(#bilingual-tour-spotlight-mask)"
          />
        </svg>

        <!-- 主高亮定位环 -->
        <div v-if="layout.spotlight" class="tour-spotlight-ring" :style="spotlightStyle" aria-hidden="true" />

        <!-- 引导说明浮层卡片 -->
        <section
          ref="cardRef"
          class="tour-card"
          :class="{ ready: positioned, compact: isCompactCard }"
          :style="cardStyle"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="`tour-title-${currentOnboardingStep.id}`"
          @mousedown.stop
          @click.stop
        >
          <header class="tour-header">
            <div class="tour-kicker-row">
              <span class="tour-kicker">
                <AppIcon name="compass" :size="12" />
                <span>{{ currentOnboardingStep.kicker }}</span>
              </span>
              <span class="tour-step-counter">{{ onboardingState.stepIndex + 1 }} / {{ totalSteps }}</span>
            </div>

            <button
              type="button"
              class="btn btn-ghost btn-icon tour-close-btn"
              title="跳过引导（Esc）"
              aria-label="跳过引导"
              @click="dismissOnboarding"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <!-- 可点击分步进度轨 -->
          <nav class="tour-progress-bar" aria-label="引导步骤">
            <button
              v-for="(step, idx) in activeTourSteps"
              :key="step.id"
              type="button"
              class="tour-progress-seg"
              :class="{
                active: idx === onboardingState.stepIndex,
                passed: idx < onboardingState.stepIndex
              }"
              :title="`${idx + 1}. ${step.title}`"
              :aria-label="`跳至第 ${idx + 1} 步：${step.title}`"
              :aria-current="idx === onboardingState.stepIndex ? 'step' : undefined"
              @click="goToOnboardingStep(idx)"
            />
          </nav>

          <div class="tour-body">
            <Transition :name="stepTransitionName" mode="out-in">
              <div :key="currentOnboardingStep.id" class="tour-step-pane">
                <h2 :id="`tour-title-${currentOnboardingStep.id}`" class="tour-title">
                  {{ currentOnboardingStep.title }}
                </h2>
                <p class="tour-summary">{{ currentOnboardingStep.summary }}</p>

                <TourStepVisual v-if="currentOnboardingStep.visual" :kind="currentOnboardingStep.visual" />

                <ul class="tour-highlights">
                  <li v-for="item in currentOnboardingStep.highlights" :key="item.title" class="tour-hl-item">
                    <span class="tour-hl-icon">
                      <AppIcon :name="item.icon" :size="14" />
                    </span>
                    <div class="tour-hl-text">
                      <span class="tour-hl-title">{{ item.title }}</span>
                      <span class="tour-hl-detail">{{ item.detail }}</span>
                    </div>
                  </li>
                </ul>

                <div v-if="currentOnboardingStep.interactionHint" class="tour-try-hint">
                  <AppIcon name="sparkle" :size="12" class="tour-try-icon" />
                  <span>{{ currentOnboardingStep.interactionHint }}</span>
                </div>
              </div>
            </Transition>
          </div>

          <footer class="tour-footer">
            <div class="tour-footer-left">
              <button
                v-if="showSampleShortcut"
                type="button"
                class="btn btn-ghost btn-sm tour-sample-btn"
                title="免登录、不消耗积分，直接在阅读器体验《3D 高斯泼溅》样例"
                @click="openSamplePreview()"
              >
                <AppIcon name="book-open" :size="12" />
                <span>{{ isLastStep ? '继续试读样例' : '直接试读样例' }}</span>
              </button>
              <button
                v-else-if="!isLastStep"
                type="button"
                class="btn btn-ghost btn-sm"
                @click="dismissOnboarding"
              >
                跳过引导
              </button>
              <span v-else class="tour-kbd-hint">← / → 切换步骤</span>
            </div>

            <div class="tour-footer-right">
              <button
                v-if="!isFirstStep"
                type="button"
                class="btn btn-sm"
                @click="prevOnboardingStep"
              >
                <AppIcon name="arrow-left" :size="13" />
                <span>上一步</span>
              </button>

              <button
                v-if="isFirstStep && !isReaderMode"
                type="button"
                class="btn btn-primary btn-sm"
                @click="nextOnboardingStep"
              >
                <span>开始导览</span>
                <AppIcon name="arrow-right" :size="13" />
              </button>

              <button
                v-else-if="!isLastStep"
                type="button"
                class="btn btn-primary btn-sm"
                @click="nextOnboardingStep"
              >
                <span>下一步</span>
                <AppIcon name="arrow-right" :size="13" />
              </button>

              <button
                v-else-if="isReaderMode"
                type="button"
                class="btn btn-primary btn-sm"
                @click="finishOnboarding()"
              >
                <AppIcon name="check" :size="13" />
                <span>开始精读</span>
              </button>

              <button
                v-else
                type="button"
                class="btn btn-primary btn-sm"
                @click="finishOnboarding()"
              >
                <AppIcon :name="needsAuthSetup ? 'arrow-right' : 'check'" :size="13" />
                <span>{{ needsAuthSetup ? '完成导览，登录或配置接口' : '开始使用' }}</span>
              </button>
            </div>
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.tour-root {
  position: fixed;
  inset: 0;
  z-index: 340;
  -webkit-app-region: no-drag;
}

.tour-root.interactive,
.tour-root.interactive .tour-backdrop-svg {
  pointer-events: none;
}

.tour-root.suspended,
.tour-root.suspended .tour-card {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}

.tour-backdrop-svg {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: block;
}

.tour-backdrop-fill {
  fill: var(--tour-backdrop-fill, rgba(20, 18, 15, 0.56));
}

.tour-spotlight-ring {
  position: fixed;
  border-radius: 12px;
  border: 2px solid var(--accent);
  box-shadow: 0 0 0 4px var(--accent-ring), var(--shadow-md);
  pointer-events: none;
  animation: motion-spotlight-breath var(--dur-breath) var(--ease-breath) infinite;
  transition:
    left var(--dur-spring) var(--ease-spring-snappy),
    top var(--dur-spring) var(--ease-spring-snappy),
    width var(--dur-spring) var(--ease-spring-snappy),
    height var(--dur-spring) var(--ease-spring-snappy);
  z-index: 345;
}

.tour-card {
  position: fixed;
  z-index: 350;
  pointer-events: auto;
  max-height: calc(100vh - 32px);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  opacity: 0;
  transform: translateY(12px) scale(0.96);
  transition:
    opacity 0.22s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.tour-card.ready {
  opacity: 1;
  transform: translateY(0) scale(1);
  transition:
    left var(--dur-spring-gentle) var(--ease-spring-gentle),
    top var(--dur-spring-gentle) var(--ease-spring-gentle),
    opacity 0.22s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.tour-header {
  padding: 14px 16px 8px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}

.tour-card.compact .tour-header {
  padding: 12px 14px 6px 16px;
}

.tour-kicker-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.tour-kicker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 3px 9px;
  border-radius: 999px;
  letter-spacing: var(--tracking-wide);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tour-step-counter {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.tour-close-btn {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.tour-progress-bar {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 5px;
  padding: 0 20px 10px;
  flex-shrink: 0;
}

.tour-card.compact .tour-progress-bar {
  padding: 0 16px 8px;
}

.tour-progress-seg {
  height: 4px;
  border: none;
  border-radius: 999px;
  background: var(--bg-recessed);
  cursor: pointer;
  padding: 0;
  transition: background 0.18s var(--ease-out), transform 0.14s var(--ease-out);
}

.tour-progress-seg:hover {
  background: var(--border-strong);
  transform: scaleY(1.3);
}

.tour-progress-seg.passed {
  background: var(--accent-soft-strong);
}

.tour-progress-seg.active {
  background: var(--accent);
}

.tour-body {
  padding: 4px 20px 16px;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
}

.tour-card.compact .tour-body {
  padding: 2px 16px 12px;
}

.tour-step-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tour-card.compact .tour-step-pane {
  gap: 10px;
}

.tour-step-next-enter-active,
.tour-step-prev-enter-active {
  transition:
    opacity 0.22s var(--ease-decel),
    transform 0.32s var(--ease-spring-gentle);
}

.tour-step-next-leave-active,
.tour-step-prev-leave-active {
  transition:
    opacity 0.11s var(--ease-accel),
    transform 0.11s var(--ease-accel);
}

.tour-step-next-enter-from {
  opacity: 0;
  transform: translateX(14px);
}

.tour-step-next-leave-to {
  opacity: 0;
  transform: translateX(-10px);
}

.tour-step-prev-enter-from {
  opacity: 0;
  transform: translateX(-14px);
}

.tour-step-prev-leave-to {
  opacity: 0;
  transform: translateX(10px);
}

.tour-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
}

.tour-card.compact .tour-title {
  font-size: var(--text-lg);
}

.tour-summary {
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-secondary);
}

.tour-card.compact .tour-summary {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.tour-highlights {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tour-hl-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.tour-hl-icon {
  width: 25px;
  height: 25px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.tour-hl-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.tour-hl-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.tour-card.compact .tour-hl-title {
  font-size: var(--text-xs);
}

.tour-hl-detail {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.tour-try-hint {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  color: var(--accent-ink);
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
}

.tour-try-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.tour-footer {
  padding: 12px 20px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}

.tour-card.compact .tour-footer {
  padding: 10px 16px 12px;
}

.tour-footer-left,
.tour-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tour-sample-btn {
  color: var(--accent-ink);
}

.tour-kbd-hint {
  font-size: var(--text-2xs);
  color: var(--ink-faint);
}
</style>
