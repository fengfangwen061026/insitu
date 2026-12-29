<script setup lang="ts">
import type { PhoneticPreference } from '@shared/ipc'
import {
  prefs,
  type DefaultPdfViewMode,
  type LookupStrategy
} from '@renderer/stores/preferences'
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  phoneticPreference: PhoneticPreference
}>()

const emit = defineEmits<{
  'update:phoneticPreference': [value: PhoneticPreference]
}>()

const PDF_VIEW_OPTIONS: { value: DefaultPdfViewMode; label: string }[] = [
  { value: 'dual', label: '双栏对照' },
  { value: 'inplace', label: '原位译文' },
  { value: 'orig', label: '原版 PDF' },
  { value: 'last', label: '记住上次' }
]

const LOOKUP_STRATEGY_OPTIONS: { value: LookupStrategy; label: string }[] = [
  { value: 'local-first', label: '本地词典优先' },
  { value: 'llm-first', label: 'AI 语境优先' }
]

const PHONETIC_OPTIONS: { value: PhoneticPreference; label: string }[] = [
  { value: 'us', label: '美式音标' },
  { value: 'uk', label: '英式音标' }
]
</script>

<template>
  <div class="settings-subpage">
    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="book-open" :size="15" class="pref-icon" />
          <span>阅读视图、缩放与滚屏</span>
        </div>
      </div>

      <div class="pref-card-body">
        <div class="setting-list">
          <div class="setting-row stack">
            <div class="setting-copy">
              <span class="setting-label">PDF 默认打开视图</span>
              <span class="setting-hint">打开 PDF 或自动转换为 PDF 的文档时默认使用的阅读视图</span>
            </div>
            <div class="seg-control">
              <button
                v-for="opt in PDF_VIEW_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.defaultPdfViewMode === opt.value }"
                @click="prefs.defaultPdfViewMode = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">文本双栏同步滚动</span>
              <span class="setting-hint">阅读双栏文本（EPUB / Markdown / TXT 等）时滚动一栏自动对齐另一栏；关闭后可自由独立滚动</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.dualSyncScroll"
              aria-label="文本双栏同步滚动"
              @click="prefs.dualSyncScroll = !prefs.dualSyncScroll"
            />
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">双栏同步放大缩小</span>
              <span class="setting-hint">双栏对照阅读时缩放任一栏会同步缩放另一栏；关闭后可分别为原文与译文独立调整缩放比例</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.dualSyncZoom"
              aria-label="双栏同步放大缩小"
              @click="prefs.dualSyncZoom = !prefs.dualSyncZoom"
            />
          </div>
        </div>
      </div>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="search" :size="15" class="pref-icon" />
          <span>查词与划词习惯</span>
        </div>
      </div>

      <div class="pref-card-body">
        <div class="setting-list">
          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">查词后自动收录到单词本</span>
              <span class="setting-hint">关闭后仅展示释义，需要收录时再点击浮窗里的「加入单词本」</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.autoAddVocab"
              aria-label="查词后自动收录到单词本"
              @click="prefs.autoAddVocab = !prefs.autoAddVocab"
            />
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">查词释义来源</span>
              <span class="setting-hint">「本地词典优先」极速离线；「AI 语境优先」结合当前文档领域与原句释义</span>
            </div>
            <div class="seg-control inline">
              <button
                v-for="opt in LOOKUP_STRATEGY_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.lookupStrategy === opt.value }"
                @click="prefs.lookupStrategy = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">音标偏好</span>
              <span class="setting-hint">AI 语境查词返回音标时优先使用的注音体系</span>
            </div>
            <div class="seg-control inline">
              <button
                v-for="opt in PHONETIC_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: phoneticPreference === opt.value }"
                @click="emit('update:phoneticPreference', opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">双击英文单词直接查词</span>
              <span class="setting-hint">关闭后双击仅选中单词便于复制；Alt/Option + 单击和顶栏「更多 → 手动查词」仍可用</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.dblClickLookup"
              aria-label="双击英文单词直接查词"
              @click="prefs.dblClickLookup = !prefs.dblClickLookup"
            />
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">划选文字后弹出快捷操作条</span>
              <span class="setting-hint">关闭后拖选复制时不弹出「问 AI / 查词」浮条，可随时点击顶栏按钮触发</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.selectionBarEnabled"
              aria-label="划选文字后弹出快捷操作条"
              @click="prefs.selectionBarEnabled = !prefs.selectionBarEnabled"
            />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
