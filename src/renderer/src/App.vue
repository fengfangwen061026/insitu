<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { resolveViewTransitionName } from '@renderer/core/motion'
import { createReaderWindowZoomGuard } from '@renderer/core/readerZoom'
import { dispatchReaderZoomCommand } from '@renderer/composables/useReaderZoom'
import { useSlidingIndicator } from '@renderer/composables/useSlidingIndicator'
import { initAssistant, initImportProgressListener, loadAll, refreshLlmReady, store, ui } from '@renderer/stores/app'
import { initCustomFonts } from '@renderer/stores/fonts'
import { maybeStartFirstRunOnboarding } from '@renderer/stores/onboarding'
import { initUpdater } from '@renderer/stores/updater'
import { dismissToast, pauseToastTimer, resumeToastTimer, toast, toastState } from '@renderer/utils/toast'
import appIconUrl from '@renderer/assets/app-icon.png'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountAuthModal from '@renderer/components/commercial/AccountAuthModal.vue'
import RechargeModal from '@renderer/components/commercial/RechargeModal.vue'
import FirstRunTour from '@renderer/components/onboarding/FirstRunTour.vue'
import WhatsNewModal from '@renderer/components/onboarding/WhatsNewModal.vue'
import ShelfView from '@renderer/views/ShelfView.vue'
import ReaderView from '@renderer/views/ReaderView.vue'
import VocabView from '@renderer/views/VocabView.vue'
import SettingsView from '@renderer/views/SettingsView.vue'

let unsubscribeZoomCommand: (() => void) | null = null

const windowZoomGuard = createReaderWindowZoomGuard({
  getZoomLevel: () => window.electronAPI.getWindowZoomLevel(),
  setZoomLevel: (level) => window.electronAPI.setWindowZoomLevel(level),
  applyWindowZoom: (action) => window.electronAPI.applyWindowZoom(action)
})

watch(
  () => ui.activeView,
  (view) => {
    windowZoomGuard.syncView(view === 'reader')
  },
  { immediate: true, flush: 'sync' }
)

onMounted(async () => {
  unsubscribeZoomCommand = window.electronAPI.onZoomCommand((action) => {
    windowZoomGuard.handleZoomCommand(
      ui.activeView === 'reader',
      action,
      dispatchReaderZoomCommand
    )
  })
  initImportProgressListener()
  const startupTasks: Array<{ name: string; run: Promise<unknown> }> = [
    { name: 'loadAll', run: store.loaded ? Promise.resolve() : loadAll() },
    { name: 'initCustomFonts', run: initCustomFonts() },
    { name: 'initUpdater', run: initUpdater() },
    { name: 'initAssistant', run: initAssistant() }
  ]
  const results = await Promise.allSettled(startupTasks.map((task) => task.run))
  results.forEach((result, idx) => {
    if (result.status === 'rejected') {
      console.error(`[startup] ${startupTasks[idx].name} failed:`, result.reason)
    }
  })
  maybeStartFirstRunOnboarding()
})

const navTrackRef = ref<HTMLElement | null>(null)
const {
  indicatorStyle: navIndicatorStyle,
  indicatorVisible: navIndicatorVisible,
  indicatorAnimated: navIndicatorAnimated
} = useSlidingIndicator({
  containerRef: navTrackRef,
  activeSelector: '.nav-tab.active',
  mode: 'pill',
  deps: () => [ui.activeView, store.words.length]
})

const viewTransitionName = ref<'view-slide-left' | 'view-slide-right' | 'view-fade'>('view-fade')
watch(
  () => ui.activeView,
  (next, prev) => {
    viewTransitionName.value = resolveViewTransitionName(prev, next)
  }
)

const toastBumping = ref(false)
let toastBumpTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => toastState.seq,
  (seq) => {
    if (seq <= 1 || !toastState.show) return
    toastBumping.value = false
    if (toastBumpTimer) clearTimeout(toastBumpTimer)
    requestAnimationFrame(() => {
      toastBumping.value = true
      toastBumpTimer = setTimeout(() => {
        toastBumping.value = false
        toastBumpTimer = null
      }, 360)
    })
  }
)

onBeforeUnmount(() => {
  unsubscribeZoomCommand?.()
  unsubscribeZoomCommand = null
  if (toastBumpTimer) clearTimeout(toastBumpTimer)
})

function openReaderTab(): void {
  if (!ui.currentDocId) {
    if (ui.lastDocId) {
      ui.currentDocId = ui.lastDocId
    } else {
      toast('请先从书架选择一篇文档打开')
      return
    }
  }
  ui.activeView = 'reader'
}
</script>

<template>
  <header class="app-header">
    <div class="header-left">
      <div class="app-brand" title="返回书架" @click="ui.activeView = 'shelf'">
        <span class="brand-mark">
          <img class="brand-mark-img" :src="appIconUrl" alt="" width="28" height="28" draggable="false" />
        </span>
        <span class="brand-text">
          原页
          <span class="brand-sub">Insitu</span>
        </span>
      </div>
    </div>

    <nav
      ref="navTrackRef"
      class="nav-segmented"
      :class="{ 'has-indicator': navIndicatorVisible }"
      aria-label="主导航"
    >
      <span
        class="nav-indicator"
        :class="{ 'no-animate': !navIndicatorAnimated }"
        :style="navIndicatorStyle"
        aria-hidden="true"
      />
      <button class="nav-tab" :class="{ active: ui.activeView === 'shelf' }" @click="ui.activeView = 'shelf'">
        <AppIcon name="shelf" :size="14" />
        <span>书架</span>
      </button>
      <button
        class="nav-tab"
        data-tour="nav-reader"
        :class="{ active: ui.activeView === 'reader' }"
        @click="openReaderTab"
      >
        <AppIcon name="book-open" :size="14" />
        <span>阅读器</span>
      </button>
      <button class="nav-tab" :class="{ active: ui.activeView === 'vocab' }" @click="ui.activeView = 'vocab'">
        <AppIcon name="vocab" :size="14" />
        <span>单词本</span>
        <Transition name="chip-pop">
          <span v-if="store.words.length > 0" class="nav-count">{{ store.words.length }}</span>
        </Transition>
      </button>
    </nav>

    <div class="header-right" aria-hidden="true" />
  </header>

  <main class="app-stage">
    <Transition :name="viewTransitionName" mode="out-in">
      <ShelfView v-if="ui.activeView === 'shelf'" key="shelf" />
      <ReaderView v-else-if="ui.activeView === 'reader'" :key="'reader-' + (ui.currentDocId ?? 'none')" />
      <VocabView v-else-if="ui.activeView === 'vocab'" key="vocab" />
      <SettingsView v-else-if="ui.activeView === 'settings'" key="settings" />
    </Transition>
  </main>

  <FirstRunTour />
  <WhatsNewModal />
  <AccountAuthModal />
  <RechargeModal
    v-if="ui.rechargeOpen"
    @close="ui.rechargeOpen = false; void refreshLlmReady()"
    @paid="void refreshLlmReady()"
  />

  <Teleport to="body">
    <div
      class="toast"
      :class="{ show: toastState.show, bump: toastBumping, 'is-error': toastState.tone === 'error' }"
      :role="toastState.tone === 'error' ? 'alert' : 'status'"
      :aria-live="toastState.tone === 'error' ? 'assertive' : 'polite'"
      @mouseenter="pauseToastTimer"
      @mouseleave="resumeToastTimer"
    >
      <AppIcon v-if="toastState.tone === 'error'" name="alert" :size="15" class="toast-icon" />
      <span class="toast-text">{{ toastState.text }}</span>
      <button
        v-if="toastState.tone === 'error'"
        type="button"
        class="toast-close"
        title="关闭提示"
        aria-label="关闭提示"
        @click="dismissToast"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </div>
  </Teleport>
</template>
