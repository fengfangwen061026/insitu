<script setup lang="ts">
import { computed } from 'vue'
import type { OcrMode } from '@shared/ipc'
import type { OcrCapabilityInfo } from '@shared/platform'
import type { KeyStorageCopy } from '@renderer/core/settings'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  platformLabel: string
  keyStorageCopy: KeyStorageCopy
  encryptionAvailable: boolean
  settingsLoaded: boolean
  ocrStatus: OcrCapabilityInfo | null
  ocrRefreshing: boolean
  ocrMode: OcrMode
}>()

const emit = defineEmits<{
  'update:ocrMode': [mode: OcrMode]
  refreshOcr: []
  resetPreferences: []
}>()

const OCR_MODE_OPTIONS: { value: OcrMode; label: string; hint: string }[] = [
  {
    value: 'auto',
    label: '智能识别',
    hint: '自动识别扫描图片页以及插图中的文字（默认）'
  },
  {
    value: 'scanned-only',
    label: '仅扫描页',
    hint: '仅识别扫描图片页，加快含大量插图论文的导入速度'
  },
  {
    value: 'off',
    label: '关闭识别',
    hint: '仅提取 PDF 原有文字，跳过全部图片文字识别'
  }
]

const activeOcrModeHint = computed(
  () => OCR_MODE_OPTIONS.find((item) => item.value === props.ocrMode)?.hint ?? ''
)
</script>

<template>
  <div class="settings-subpage">
    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sliders" :size="15" class="pref-icon" />
          <span>系统环境与密钥保护</span>
        </div>
        <span
          class="head-pill"
          :class="{
            ok: settingsLoaded && encryptionAvailable,
            warn: settingsLoaded && !encryptionAvailable
          }"
        >
          {{ settingsLoaded ? (encryptionAvailable ? '系统加密可用' : '本地明文文件（0600）') : '检测中…' }}
        </span>
      </div>

      <div class="pref-card-body">
        <div class="meta-grid">
          <div class="meta-row">
            <span class="meta-key">当前系统</span>
            <span class="meta-val">{{ platformLabel }}</span>
          </div>
          <div class="meta-row">
            <span class="meta-key">密钥加密</span>
            <span class="meta-val">
              {{ settingsLoaded ? (encryptionAvailable ? keyStorageCopy.secureLabel : '仅当前用户可读明文文件（0600）') : '检测中…' }}
            </span>
          </div>
        </div>

        <div v-if="settingsLoaded && !encryptionAvailable" class="warn">
          <AppIcon name="alert" :size="14" />
          <span>{{ keyStorageCopy.fallbackWarning }}</span>
        </div>
      </div>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="layers" :size="15" class="pref-icon" />
          <span>扫描版 PDF 文字识别（OCR）</span>
        </div>
        <div class="head-right-group">
          <span class="head-pill" :class="{ ok: ocrMode !== 'off' && ocrStatus?.available }">
            {{
              ocrMode === 'off'
                ? '已关闭'
                : ocrStatus
                  ? (ocrStatus.available ? ocrStatus.label : '仅文字版')
                  : '检测中…'
            }}
          </span>
          <button
            type="button"
            class="btn btn-sm"
            :disabled="ocrRefreshing"
            @click="emit('refreshOcr')"
          >
            <AppIcon name="refresh" :size="12" :class="{ spinning: ocrRefreshing }" />
            <span>{{ ocrRefreshing ? '检测中…' : '重新检测' }}</span>
          </button>
        </div>
      </div>

      <div class="pref-card-body">
        <div class="meta-grid">
          <div class="meta-row">
            <span class="meta-key">识别能力</span>
            <span class="meta-val">
              {{ ocrStatus ? (ocrStatus.available ? '支持扫描页文字识别' : '仅提取 PDF 原有文字') : '检测中…' }}
            </span>
          </div>
          <div class="meta-row">
            <span class="meta-key">识别组件</span>
            <span class="meta-val">{{ ocrStatus ? ocrStatus.label : '检测中…' }}</span>
          </div>
        </div>

        <p v-if="ocrStatus" class="desc">{{ ocrStatus.hint }}</p>

        <div class="setting-list ocr-policy-list">
          <div class="setting-row stack">
            <div class="setting-copy">
              <span class="setting-label">识别范围</span>
              <span class="setting-hint">{{ activeOcrModeHint }}</span>
            </div>
            <div class="seg-control">
              <button
                v-for="opt in OCR_MODE_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: ocrMode === opt.value }"
                @click="emit('update:ocrMode', opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="rotate" :size="15" class="pref-icon" />
          <span>恢复默认偏好</span>
        </div>
      </div>

      <div class="pref-card-body">
        <p class="desc">
          将外观纸色、全局字体选择、阅读与查词习惯、翻译风格及文字识别设置重置为默认值；<b>已保存的 AI 接口地址、主模型、API Key 以及本地文档/单词本数据均会保留</b>。
        </p>
        <div class="actions">
          <button type="button" class="btn" @click="emit('resetPreferences')">
            <AppIcon name="rotate" :size="13" />
            <span>恢复默认偏好</span>
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.head-right-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ocr-policy-list {
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}
</style>
