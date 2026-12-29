<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { parseIpcError } from '@shared/appErrors'
import type { CommercialAccountState } from '@shared/commercial'
import { DEFAULT_FONT_ID } from '@shared/fonts'
import {
  DEFAULT_LLM_TIMEOUT_SEC,
  DEFAULT_OCR_MODE,
  DEFAULT_PHONETIC_PREFERENCE,
  DEFAULT_TRANSLATE_CONCURRENCY,
  DEFAULT_TRANSLATE_STYLE,
  normalizeLlmTimeoutSec,
  normalizeOcrMode,
  normalizePhoneticPreference,
  normalizeTranslateConcurrency,
  normalizeTranslateStyle,
  type OcrMode,
  type PhoneticPreference,
  type PublicSettings,
  type TranslateStyle
} from '@shared/ipc'
import {
  describeKeyStorageMechanism,
  formatPlatformLabel,
  type OcrCapabilityInfo
} from '@shared/platform'
import {
  getLlmNavBadge,
  getSettingsPageMeta,
  getUpdaterNavBadge,
  SETTINGS_PAGES,
  type LlmConfigSummary,
  type SettingsNavBadge,
  type SettingsPageId
} from '@renderer/core/settings'
import { resolveOrderedSlideDirection } from '@renderer/core/motion'
import { cleanIpcError, refreshLlmReady, ui } from '@renderer/stores/app'
import { selectGlobalFont } from '@renderer/stores/fonts'
import { platformOnboardingSteps } from '@renderer/stores/onboarding'
import {
  effectiveTheme,
  prefs,
  resetPreferences,
  THEME_META,
  type DefaultPdfViewMode
} from '@renderer/stores/preferences'
import { updaterState } from '@renderer/stores/updater'
import { platform } from '@renderer/utils/platform'
import { toast } from '@renderer/utils/toast'
import '@renderer/components/settings/settings-shared.css'
import ConfirmDialog, { type ConfirmDialogPayload } from '@renderer/components/common/ConfirmDialog.vue'
import SettingsSidebar from '@renderer/components/settings/SettingsSidebar.vue'
import SettingsAccountPage from '@renderer/components/settings/SettingsAccountPage.vue'
import SettingsAppearancePage from '@renderer/components/settings/SettingsAppearancePage.vue'
import SettingsReadingPage from '@renderer/components/settings/SettingsReadingPage.vue'
import SettingsLlmPage, { type LlmStatusState } from '@renderer/components/settings/SettingsLlmPage.vue'
import SettingsEnvironmentPage from '@renderer/components/settings/SettingsEnvironmentPage.vue'
import SettingsGuidePage from '@renderer/components/settings/SettingsGuidePage.vue'
import UpdaterSettingsCard from '@renderer/components/UpdaterSettingsCard.vue'

const PDF_VIEW_BADGE_LABEL: Record<DefaultPdfViewMode, string> = {
  dual: '双栏',
  inplace: '原位',
  orig: '原版',
  last: '记忆'
}

const keyStorageCopy = describeKeyStorageMechanism(platform.os)
const platformLabel = formatPlatformLabel(platform.os, platform.arch)
const ocrStatus = ref<OcrCapabilityInfo | null>(null)
const ocrRefreshing = ref(false)
let ocrRequestSeq = 0
let unmounted = false
const savedLlmSummary = ref<LlmConfigSummary | null>(null)
const scrollPaneRef = ref<HTMLElement | null>(null)
const resetDialogOpen = ref(false)
const resetBusy = ref(false)

const resetConfirmDialog = computed<ConfirmDialogPayload | null>(() =>
  resetDialogOpen.value
    ? {
        title: '恢复默认偏好',
        message:
          '将重置外观纸色、全局字体选择、阅读与查词习惯、翻译风格及文字识别设置为默认值；已保存的 AI 接口地址、主模型和 API Key 会完整保留。是否继续？',
        confirmText: '恢复默认',
        danger: false
      }
    : null
)

const llmForm = reactive({
  baseUrl: '',
  model: '',
  key: '',
  translateConcurrency: DEFAULT_TRANSLATE_CONCURRENCY,
  translateModel: '',
  assistantModel: '',
  llmTimeoutSec: DEFAULT_LLM_TIMEOUT_SEC,
  translateStyle: DEFAULT_TRANSLATE_STYLE as TranslateStyle,
  translateCustomPrompt: '',
  autoTranslateOnImport: true,
  phoneticPreference: DEFAULT_PHONETIC_PREFERENCE as PhoneticPreference,
  assistantCustomPrompt: '',
  ocrMode: DEFAULT_OCR_MODE as OcrMode
})

const llmStatus = reactive<LlmStatusState>({
  loaded: false,
  keySet: false,
  encryption: false,
  keyNeedsReentry: false,
  saving: false,
  testing: false,
  result: ''
})

const commercial = ref<CommercialAccountState | null>(null)
let unsubscribeBalance: (() => void) | undefined
const activePage = computed<SettingsPageId>(() => ui.activeSettingsPage)
const activeMeta = computed(() => getSettingsPageMeta(activePage.value))
const ORDERED_PAGE_IDS = SETTINGS_PAGES.map((p) => p.id)
const subpageTransitionName = ref<'subpage-slide-down' | 'subpage-slide-up'>('subpage-slide-down')

const sidebarVersionText = computed(() => `v${updaterState.build.version}`)

const navBadges = computed<Partial<Record<SettingsPageId, SettingsNavBadge>>>(() => ({
  appearance: {
    text: prefs.followSystemTheme ? '自动' : THEME_META[effectiveTheme.value].name,
    tone: 'neutral'
  },
  reading: {
    text: PDF_VIEW_BADGE_LABEL[prefs.defaultPdfViewMode],
    tone: 'neutral'
  },
  llm: commercial.value?.aiMode === 'hosted' ? { text: '原页积分', tone: 'neutral' } : getLlmNavBadge(savedLlmSummary.value),
  account: commercial.value?.loggedIn ? { text: '已登录', tone: 'ok' } : undefined,
  environment:
    llmForm.ocrMode === 'off'
      ? { text: '已关闭', tone: 'neutral' }
      : ocrStatus.value
        ? {
            text: ocrStatus.value.available ? '识别可用' : '仅文字版',
            tone: ocrStatus.value.available ? 'ok' : 'neutral'
          }
        : {
            text: '检测中',
            tone: 'neutral'
          },
  updates: getUpdaterNavBadge(updaterState.status, updaterState.build.version),
  guide: {
    text: `${platformOnboardingSteps.length} 步`,
    tone: 'neutral'
  }
}))

function applyLoadedSettings(s: PublicSettings): void {
  llmForm.baseUrl = s.baseUrl
  llmForm.model = s.model
  llmForm.translateConcurrency = normalizeTranslateConcurrency(s.translateConcurrency)
  llmForm.translateModel = s.translateModel
  llmForm.assistantModel = s.assistantModel
  llmForm.llmTimeoutSec = normalizeLlmTimeoutSec(s.llmTimeoutSec)
  llmForm.translateStyle = normalizeTranslateStyle(s.translateStyle)
  llmForm.translateCustomPrompt = s.translateCustomPrompt
  llmForm.autoTranslateOnImport = s.autoTranslateOnImport
  llmForm.phoneticPreference = normalizePhoneticPreference(s.phoneticPreference)
  llmForm.assistantCustomPrompt = s.assistantCustomPrompt
  llmForm.ocrMode = normalizeOcrMode(s.ocrMode)
  llmStatus.keySet = s.keySet
  llmStatus.encryption = s.encryptionAvailable
  llmStatus.keyNeedsReentry = Boolean(s.keyNeedsReentry)
  llmStatus.loaded = true
  savedLlmSummary.value = {
    baseUrl: s.baseUrl,
    model: s.model,
    keySet: s.keySet
  }
}

function selectPage(page: SettingsPageId): void {
  ui.activeSettingsPage = page
}

function closeResetDialog(): void {
  if (resetBusy.value) return
  resetDialogOpen.value = false
}

watch(activePage, (next, prev) => {
  const dir = resolveOrderedSlideDirection(prev, next, ORDERED_PAGE_IDS)
  subpageTransitionName.value = dir === 'backward' ? 'subpage-slide-up' : 'subpage-slide-down'
  if (scrollPaneRef.value) {
    scrollPaneRef.value.scrollTop = 0
  }
})

async function loadInitialSettings(): Promise<void> {
  try {
    const s = await window.electronAPI.getSettings()
    if (unmounted) return
    applyLoadedSettings(s)
  } catch (e) {
    if (unmounted) return
    toast(cleanIpcError(e, '读取设置失败，请重试'))
  }
}

async function loadInitialOcrStatus(): Promise<void> {
  const seq = ++ocrRequestSeq
  const ocr = await window.electronAPI.getOcrStatus().catch(() => null)
  if (unmounted || seq !== ocrRequestSeq) return
  ocrStatus.value = ocr
}

onMounted(() => {
  unsubscribeBalance = window.electronAPI.onCommercialBalanceChanged((state) => { commercial.value = state })
  void window.electronAPI.commercialStatus().then(state => { if (!unmounted) commercial.value = state }).catch(() => {})
  void loadInitialSettings()
  void loadInitialOcrStatus()
})

onBeforeUnmount(() => {
  unmounted = true
  unsubscribeBalance?.()
})

async function saveLlmConnection(): Promise<void> {
  if (llmStatus.saving || !llmStatus.loaded) return
  llmStatus.saving = true
  try {
    const saved = await window.electronAPI.saveSettings({
      baseUrl: llmForm.baseUrl,
      model: llmForm.model,
      key: llmForm.key ? llmForm.key : undefined,
      translateConcurrency: normalizeTranslateConcurrency(llmForm.translateConcurrency),
      translateModel: llmForm.translateModel,
      assistantModel: llmForm.assistantModel,
      llmTimeoutSec: normalizeLlmTimeoutSec(llmForm.llmTimeoutSec)
    })
    llmForm.baseUrl = saved.baseUrl
    llmForm.model = saved.model
    llmForm.key = ''
    llmForm.translateConcurrency = saved.translateConcurrency
    llmForm.translateModel = saved.translateModel
    llmForm.assistantModel = saved.assistantModel
    llmForm.llmTimeoutSec = saved.llmTimeoutSec
    llmStatus.keySet = saved.keySet
    llmStatus.encryption = saved.encryptionAvailable
    llmStatus.keyNeedsReentry = Boolean(saved.keyNeedsReentry)
    savedLlmSummary.value = {
      baseUrl: saved.baseUrl,
      model: saved.model,
      keySet: saved.keySet
    }
    void refreshLlmReady()
    toast('模型配置已保存')
  } catch (e) {
    toast(cleanIpcError(e, '保存设置失败'))
  } finally {
    llmStatus.saving = false
  }
}

async function saveCustomPrompts(): Promise<void> {
  if (llmStatus.saving || !llmStatus.loaded) return
  llmStatus.saving = true
  try {
    const saved = await window.electronAPI.saveSettings({
      translateCustomPrompt: llmForm.translateCustomPrompt,
      assistantCustomPrompt: llmForm.assistantCustomPrompt
    })
    llmForm.translateCustomPrompt = saved.translateCustomPrompt
    llmForm.assistantCustomPrompt = saved.assistantCustomPrompt
    toast('补充要求已保存')
  } catch (e) {
    toast(cleanIpcError(e, '保存补充要求失败'))
  } finally {
    llmStatus.saving = false
  }
}

async function updateTranslateStyle(style: TranslateStyle): Promise<void> {
  const prev = llmForm.translateStyle
  llmForm.translateStyle = style
  try {
    const saved = await window.electronAPI.saveSettings({ translateStyle: style })
    llmForm.translateStyle = saved.translateStyle
  } catch (e) {
    llmForm.translateStyle = prev
    toast(cleanIpcError(e, '保存译文风格失败'))
  }
}

async function updateAutoTranslate(enabled: boolean): Promise<void> {
  const prev = llmForm.autoTranslateOnImport
  llmForm.autoTranslateOnImport = enabled
  try {
    const saved = await window.electronAPI.saveSettings({ autoTranslateOnImport: enabled })
    llmForm.autoTranslateOnImport = saved.autoTranslateOnImport
  } catch (e) {
    llmForm.autoTranslateOnImport = prev
    toast(cleanIpcError(e, '保存自动翻译开关失败'))
  }
}

async function updatePhoneticPreference(value: PhoneticPreference): Promise<void> {
  const prev = llmForm.phoneticPreference
  llmForm.phoneticPreference = value
  try {
    const saved = await window.electronAPI.saveSettings({ phoneticPreference: value })
    llmForm.phoneticPreference = saved.phoneticPreference
  } catch (e) {
    llmForm.phoneticPreference = prev
    toast(cleanIpcError(e, '保存音标偏好失败'))
  }
}

async function updateOcrMode(mode: OcrMode): Promise<void> {
  const prev = llmForm.ocrMode
  llmForm.ocrMode = mode
  try {
    const saved = await window.electronAPI.saveSettings({ ocrMode: mode })
    llmForm.ocrMode = saved.ocrMode
  } catch (e) {
    llmForm.ocrMode = prev
    toast(cleanIpcError(e, '保存文字识别设置失败'))
  }
}

async function refreshOcrStatus(): Promise<void> {
  if (ocrRefreshing.value) return
  ocrRefreshing.value = true
  const seq = ++ocrRequestSeq
  try {
    const ocr = await window.electronAPI.getOcrStatus(true)
    if (unmounted || seq !== ocrRequestSeq) return
    ocrStatus.value = ocr
    toast(ocr.available ? `已检测到 ${ocr.label}` : '当前未检测到可用的文字识别组件')
  } catch (e) {
    if (!unmounted) {
      toast(cleanIpcError(e, '重新检测文字识别组件失败'))
    }
  } finally {
    if (!unmounted) {
      ocrRefreshing.value = false
    }
  }
}

async function confirmResetPreferences(): Promise<void> {
  if (resetBusy.value) return
  resetBusy.value = true
  try {
    resetPreferences()
    await selectGlobalFont(DEFAULT_FONT_ID)
    const saved = await window.electronAPI.saveSettings({
      translateConcurrency: DEFAULT_TRANSLATE_CONCURRENCY,
      translateModel: '',
      assistantModel: '',
      llmTimeoutSec: DEFAULT_LLM_TIMEOUT_SEC,
      translateStyle: DEFAULT_TRANSLATE_STYLE,
      translateCustomPrompt: '',
      autoTranslateOnImport: true,
      phoneticPreference: DEFAULT_PHONETIC_PREFERENCE,
      assistantCustomPrompt: '',
      ocrMode: DEFAULT_OCR_MODE
    })
    applyLoadedSettings(saved)
    resetDialogOpen.value = false
    toast('已恢复默认偏好（已保留 AI 接口与密钥）')
  } catch (e) {
    toast(cleanIpcError(e, '恢复默认偏好失败'))
  } finally {
    resetBusy.value = false
  }
}

async function testLlmConnection(): Promise<void> {
  if (llmStatus.testing) return
  llmStatus.testing = true
  llmStatus.result = ''
  llmStatus.errorCode = undefined
  try {
    const reply = await window.electronAPI.testLlm()
    llmStatus.result = '✓ 连接正常：' + reply
  } catch (e) {
    const parsed = parseIpcError(e)
    llmStatus.result = '✗ ' + parsed.message
    llmStatus.errorCode = parsed.code
  } finally {
    llmStatus.testing = false
  }
}
</script>

<template>
  <div class="view settings-view">
    <SettingsSidebar
      :active-page="activePage"
      :badges="navBadges"
      :version-text="sidebarVersionText"
      @select="selectPage"
    />

    <section class="settings-main">
      <header class="settings-head">
        <Transition :name="subpageTransitionName" mode="out-in">
          <div :key="activePage" class="settings-head-copy">
            <h1 class="settings-title">{{ activeMeta.title }}</h1>
            <p class="settings-sub">{{ activeMeta.description }}</p>
          </div>
        </Transition>
      </header>

      <div ref="scrollPaneRef" class="settings-scroll">
        <div class="settings-page-wrap">
          <Transition :name="subpageTransitionName" mode="out-in">
            <SettingsAppearancePage v-if="activePage === 'appearance'" key="appearance" />

            <SettingsReadingPage
              v-else-if="activePage === 'reading'"
              key="reading"
              :phonetic-preference="llmForm.phoneticPreference"
              @update:phonetic-preference="updatePhoneticPreference"
            />

            <SettingsLlmPage
              v-else-if="activePage === 'llm'"
              key="llm"
              v-model:base-url="llmForm.baseUrl"
              v-model:model="llmForm.model"
              v-model:api-key="llmForm.key"
              v-model:translate-concurrency="llmForm.translateConcurrency"
              v-model:translate-model="llmForm.translateModel"
              v-model:assistant-model="llmForm.assistantModel"
              v-model:llm-timeout-sec="llmForm.llmTimeoutSec"
              v-model:translate-custom-prompt="llmForm.translateCustomPrompt"
              v-model:assistant-custom-prompt="llmForm.assistantCustomPrompt"
              :translate-style="llmForm.translateStyle"
              :auto-translate-on-import="llmForm.autoTranslateOnImport"
              :status="llmStatus"
              :ai-mode="commercial?.aiMode"
              @open-account="selectPage('account')"
              @open-recharge="ui.rechargeOpen = true"
              :key-storage-copy="keyStorageCopy"
              @save-connection="saveLlmConnection"
              @save-prompts="saveCustomPrompts"
              @update:translate-style="updateTranslateStyle"
              @update:auto-translate-on-import="updateAutoTranslate"
              @test="testLlmConnection"
            />

            <SettingsAccountPage v-else-if="activePage === 'account'" key="account" />

            <SettingsEnvironmentPage
              v-else-if="activePage === 'environment'"
              key="environment"
              :platform-label="platformLabel"
              :key-storage-copy="keyStorageCopy"
              :encryption-available="llmStatus.encryption"
              :settings-loaded="llmStatus.loaded"
              :ocr-status="ocrStatus"
              :ocr-refreshing="ocrRefreshing"
              :ocr-mode="llmForm.ocrMode"
              @update:ocr-mode="updateOcrMode"
              @refresh-ocr="refreshOcrStatus"
              @reset-preferences="resetDialogOpen = true"
            />

            <div v-else-if="activePage === 'updates'" key="updates" class="settings-subpage">
              <UpdaterSettingsCard />
            </div>

            <SettingsGuidePage v-else-if="activePage === 'guide'" key="guide" />
          </Transition>
        </div>
      </div>
    </section>

    <ConfirmDialog
      :dialog="resetConfirmDialog"
      :busy="resetBusy"
      @close="closeResetDialog"
      @confirm="confirmResetPreferences"
    />
  </div>
</template>

<style scoped>
.settings-view {
  background: var(--bg-surface);
  overflow: hidden;
}

.settings-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-subtle);
}

.settings-head {
  min-height: 62px;
  padding: 12px 28px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
}

.settings-head-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.settings-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
}

.settings-sub {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.settings-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 28px 48px;
}

.settings-page-wrap {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
}

@media (max-width: 760px) {
  .settings-view {
    flex-direction: column;
  }

  .settings-head {
    padding: 12px 18px;
  }

  .settings-scroll {
    padding: 18px 16px 36px;
  }
}
</style>
