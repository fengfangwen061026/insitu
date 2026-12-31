import { computed, reactive } from 'vue'
import {
  buildOnboardingSteps,
  buildReaderTourSteps,
  buildShortcutGroups,
  buildWhatsNewItems,
  LEGACY_ONBOARDING_STATE_STORAGE_KEY,
  LEGACY_ONBOARDING_STORAGE_KEY,
  normalizePersistedOnboardingState,
  ONBOARDING_STATE_STORAGE_KEY,
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_VERSION,
  resolveStartupOnboardingAction,
  WHATS_NEW_VERSION,
  type OnboardingStep,
  type OnboardingView,
  type PersistedOnboardingState,
  type ShortcutGroup,
  type TourMode,
  type WhatsNewItem
} from '@renderer/core/onboarding'
import { isSampleDocId, SAMPLE_DOC_ID } from '@renderer/core/sampleReaderSandbox'
import { type SettingsPageId } from '@renderer/core/settings'
import { assistantState, commercialState, openAuthModal, openSettingsPage, store, ui } from '@renderer/stores/app'
import { prefs } from '@renderer/stores/preferences'
import { platform } from '@renderer/utils/platform'
import { readMigratedLocalStorage } from '@renderer/utils/localStorage'

export const platformOnboardingSteps: OnboardingStep[] = buildOnboardingSteps(platform.os)
export const platformReaderTourSteps: OnboardingStep[] = buildReaderTourSteps(platform.os)
export const platformWhatsNewItems: WhatsNewItem[] = buildWhatsNewItems(platform.os)
export const platformShortcutGroups: ShortcutGroup[] = buildShortcutGroups(platform.os)

interface TourSnapshot {
  view: OnboardingView
  currentDocId: string | null
  lastDocId: string | null
  settingsPage: SettingsPageId
  assistantOpen: boolean
}

function readPersistedState(): PersistedOnboardingState {
  try {
    const legacyRaw = Number(
      readMigratedLocalStorage(ONBOARDING_STORAGE_KEY, LEGACY_ONBOARDING_STORAGE_KEY) ?? 0
    )
    const rawText = readMigratedLocalStorage(
      ONBOARDING_STATE_STORAGE_KEY,
      LEGACY_ONBOARDING_STATE_STORAGE_KEY
    )
    const parsed = rawText ? (JSON.parse(rawText) as unknown) : null
    return normalizePersistedOnboardingState(parsed, legacyRaw)
  } catch {
    return normalizePersistedOnboardingState(null, 0)
  }
}

export const onboardingState = reactive({
  active: false,
  mode: 'main' as TourMode,
  stepIndex: 0,
  /** 是否为首次启动自动弹出（区别于用户手动重看） */
  isFirstRunSession: false,
  whatsNewOpen: false,
  persisted: readPersistedState()
})

let snapshot: TourSnapshot | null = null
let autoTriggered = false

export const activeTourSteps = computed<OnboardingStep[]>(() =>
  onboardingState.mode === 'reader' ? platformReaderTourSteps : platformOnboardingSteps
)

export const currentOnboardingStep = computed<OnboardingStep>(
  () => activeTourSteps.value[onboardingState.stepIndex] ?? activeTourSteps.value[0]
)

function clampStepIndex(index: number, length = activeTourSteps.value.length): number {
  return Math.max(0, Math.min(length - 1, Math.floor(index)))
}

function persistState(patch: Partial<PersistedOnboardingState>): void {
  Object.assign(onboardingState.persisted, patch)
  try {
    window.localStorage.setItem(
      ONBOARDING_STATE_STORAGE_KEY,
      JSON.stringify(onboardingState.persisted)
    )
    if (onboardingState.persisted.tourVersion > 0) {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        String(onboardingState.persisted.tourVersion)
      )
    }
  } catch {
    // 忽略不可用的本地存储
  }
}

function applyStepEnvironment(step: OnboardingStep): void {
  if (step.useSampleDoc) {
    ui.currentDocId = SAMPLE_DOC_ID
  } else if (isSampleDocId(ui.currentDocId) && snapshot && !isSampleDocId(snapshot.currentDocId)) {
    ui.currentDocId = snapshot.currentDocId
  }

  if (step.view === 'settings') {
    openSettingsPage('appearance')
  } else if (ui.activeView !== step.view) {
    ui.activeView = step.view
  }

  if (step.requireAssistantOpen) {
    if (!prefs.assistantOpen) prefs.assistantOpen = true
  } else if (snapshot && prefs.assistantOpen !== snapshot.assistantOpen) {
    prefs.assistantOpen = snapshot.assistantOpen
  }
}

function restoreSnapshot(targetView?: OnboardingView, targetSettingsPage?: SettingsPageId): void {
  if (!snapshot) {
    if (isSampleDocId(ui.currentDocId)) {
      ui.currentDocId = ui.lastDocId
    }
    if (targetView === 'settings') {
      openSettingsPage(targetSettingsPage)
    } else if (targetView) {
      ui.activeView = targetView
    }
    return
  }
  const saved = snapshot
  snapshot = null
  prefs.assistantOpen = saved.assistantOpen
  ui.lastDocId = saved.lastDocId
  ui.currentDocId = saved.currentDocId
  ui.activeSettingsPage = targetSettingsPage ?? saved.settingsPage
  ui.activeView = targetView ?? saved.view
}

/** 统一关闭当前进行中的导览、落盘状态并按模式恢复视图 */
function closeActiveTour(targetView?: OnboardingView): TourMode {
  const mode = onboardingState.mode
  onboardingState.active = false
  if (mode === 'reader') {
    persistState({ readerTourDone: true })
    snapshot = null
    return mode
  }
  persistState({
    tourVersion: ONBOARDING_VERSION,
    whatsNewVersion: WHATS_NEW_VERSION
  })
  restoreSnapshot(targetView)
  return mode
}

/** 首次启动分流：纯新用户播放 9 步实景导览，v1 升级老用户仅弹单页「新功能速览」 */
export function maybeStartFirstRunOnboarding(): boolean {
  if (autoTriggered || onboardingState.active || onboardingState.whatsNewOpen) return false
  autoTriggered = true
  const action = resolveStartupOnboardingAction(onboardingState.persisted)
  if (action === 'full-tour') {
    persistState({
      tourVersion: ONBOARDING_VERSION,
      whatsNewVersion: WHATS_NEW_VERSION
    })
    startOnboarding({ firstRun: true })
    return true
  }
  if (action === 'whats-new') {
    setWhatsNewOpen(true)
    return true
  }
  return false
}

/** 启动或重新打开 9 步实景基础导览 */
export function startOnboarding(options?: { firstRun?: boolean; stepIndex?: number }): void {
  onboardingState.whatsNewOpen = false
  if (!snapshot) {
    snapshot = {
      view: ui.activeView,
      currentDocId: ui.currentDocId,
      lastDocId: ui.lastDocId,
      settingsPage: ui.activeSettingsPage,
      assistantOpen: prefs.assistantOpen
    }
  }
  onboardingState.mode = 'main'
  onboardingState.isFirstRunSession = Boolean(options?.firstRun)
  onboardingState.stepIndex = clampStepIndex(options?.stepIndex ?? 0, platformOnboardingSteps.length)
  onboardingState.active = true
  applyStepEnvironment(currentOnboardingStep.value)
}

/** 按步骤 ID 跳转到主导览指定章节 */
export function startOnboardingByStepId(stepId: string): void {
  const idx = platformOnboardingSteps.findIndex((step) => step.id === stepId)
  startOnboarding({ stepIndex: idx >= 0 ? idx : 0 })
}

/** 启动阅读器 3 步现场微引导（当前须已在阅读器视图中） */
export function startReaderTour(options?: { firstRun?: boolean; stepIndex?: number }): boolean {
  if (ui.activeView !== 'reader') return false
  onboardingState.whatsNewOpen = false
  snapshot = null
  onboardingState.mode = 'reader'
  onboardingState.isFirstRunSession = Boolean(options?.firstRun)
  onboardingState.stepIndex = clampStepIndex(options?.stepIndex ?? 0, platformReaderTourSteps.length)
  onboardingState.active = true
  return true
}

/** 首次打开真实文档进入阅读器时自动触发 3 步现场微引导（内置样例演示不触发、不提前消费） */
export function maybeStartReaderTour(): boolean {
  if (
    onboardingState.active ||
    onboardingState.whatsNewOpen ||
    onboardingState.persisted.readerTourDone ||
    ui.activeView !== 'reader' ||
    isSampleDocId(ui.currentDocId)
  ) {
    return false
  }
  persistState({ readerTourDone: true })
  return startReaderTour({ firstRun: true })
}

/** 从设置指南页直达阅读器重看现场导览（若暂无用户文档则自动打开内置《3D 高斯泼溅》演示） */
export function openReaderTourFromGuide(): boolean {
  const realDocId =
    (ui.currentDocId && !isSampleDocId(ui.currentDocId) ? ui.currentDocId : null) ??
    (ui.lastDocId && !isSampleDocId(ui.lastDocId) ? ui.lastDocId : null) ??
    store.docs[0]?.id ??
    null
  if (!realDocId) {
    startOnboardingByStepId('reader-bilingual')
    return true
  }
  ui.currentDocId = realDocId
  ui.activeView = 'reader'
  return startReaderTour({ firstRun: false })
}

export function goToOnboardingStep(index: number): void {
  if (!onboardingState.active) return
  onboardingState.stepIndex = clampStepIndex(index)
  if (onboardingState.mode === 'main') {
    applyStepEnvironment(currentOnboardingStep.value)
  }
}

export function nextOnboardingStep(): void {
  if (!onboardingState.active) return
  if (onboardingState.stepIndex >= activeTourSteps.value.length - 1) {
    finishOnboarding()
    return
  }
  goToOnboardingStep(onboardingState.stepIndex + 1)
}

export function prevOnboardingStep(): void {
  if (!onboardingState.active) return
  if (onboardingState.stepIndex <= 0) return
  goToOnboardingStep(onboardingState.stepIndex - 1)
}

/** 跳过并关闭引导：主导览恢复启动前视图，阅读器导览留在原地 */
export function dismissOnboarding(): void {
  if (!onboardingState.active) return
  closeActiveTour()
}

/** 完成引导并收口：主导览在未登录且未配自有 Key 时弹出中央登录/配置浮窗 */
export function finishOnboarding(): void {
  if (!onboardingState.active) return
  const wasFirstRun = onboardingState.isFirstRunSession
  const mode = closeActiveTour(wasFirstRun ? 'shelf' : undefined)
  if (mode === 'main' && !commercialState.loggedIn && assistantState.llmReady !== true) {
    openAuthModal('login', true)
  }
}

/** 在真实阅读器沙盒中打开内置《3D 高斯泼溅》双语精读论文并记录已体验 */
export function openSamplePreview(): void {
  if (onboardingState.active) {
    onboardingState.active = false
    snapshot = null
    persistState({
      tourVersion: ONBOARDING_VERSION,
      whatsNewVersion: WHATS_NEW_VERSION
    })
  }
  onboardingState.whatsNewOpen = false
  persistState({ sampleVisited: true })
  ui.currentDocId = SAMPLE_DOC_ID
  ui.activeView = 'reader'
}

/** 主动退出内置样例阅读器并返回书架，同时持久化隐藏书架与新手清单中的样例入口（指南页仍可重开） */
export function closeSamplePreview(): void {
  if (isSampleDocId(ui.currentDocId)) {
    ui.currentDocId = ui.lastDocId
  }
  ui.activeView = 'shelf'
  persistState({ sampleDismissed: true })
}

/** 直接关闭并持久化隐藏书架与新手清单中的样例入口 */
export function dismissSampleEntry(): void {
  persistState({ sampleDismissed: true })
}

export function setWhatsNewOpen(open: boolean): void {
  onboardingState.whatsNewOpen = open
  persistState({ whatsNewVersion: WHATS_NEW_VERSION })
}

export function dismissGettingStartedChecklist(): void {
  persistState({ checklistDismissed: true })
}
