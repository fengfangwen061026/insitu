<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  buildCustomFontPreviewFamily,
  formatFontSizeBytes,
  getPresetPreviewFontFamily,
  PRESET_FONTS,
  toCustomFontId,
  type CustomFontMeta,
  type PresetFontDefinition
} from '@shared/fonts'
import {
  currentFontName,
  customFonts,
  deleteCustomFont,
  importCustomFontPaths,
  importingFonts,
  pickAndImportCustomFonts,
  preloadCustomFontsForPreview,
  selectGlobalFont,
  type ImportCustomFontsOutcome
} from '@renderer/stores/fonts'
import { prefs } from '@renderer/stores/preferences'
import { platform } from '@renderer/utils/platform'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'

const isWindows = platform.os === 'win32'
const dragOver = ref(false)
const importErrors = ref<string[]>([])
const deletingId = ref<string | null>(null)
let dragDepth = 0

onMounted(() => {
  void preloadCustomFontsForPreview()
})

function isCustomFontActive(font: CustomFontMeta): boolean {
  return prefs.fontId === toCustomFontId(font.id)
}

async function onSelectPreset(preset: PresetFontDefinition): Promise<void> {
  if (prefs.fontId === preset.id) return
  await selectGlobalFont(preset.id)
  toast(preset.id === 'system' ? '已恢复系统默认字体' : `已全局应用「${preset.name}」`)
}

async function onSelectCustom(font: CustomFontMeta): Promise<void> {
  const targetId = toCustomFontId(font.id)
  if (prefs.fontId === targetId) return
  const ok = await selectGlobalFont(targetId)
  if (!ok) {
    toast(`字体「${font.name}」加载失败，请重新导入`)
  } else if (prefs.fontId === targetId) {
    toast(`已全局应用自定义字体「${font.name}」`)
  }
}

function handleImportOutcome(outcome: ImportCustomFontsOutcome): void {
  importErrors.value = outcome.errors

  if (outcome.appliedFont) {
    if (outcome.importedCount > 1) {
      toast(`已导入 ${outcome.importedCount} 款字体，并全局应用「${outcome.appliedFont.name}」`)
    } else if (outcome.importedCount === 1) {
      toast(`已导入并全局应用「${outcome.appliedFont.name}」`)
    } else if (outcome.duplicateCount > 0) {
      toast(`字体「${outcome.appliedFont.name}」已在本地库中，已为您应用`)
    }
    return
  }

  if (outcome.errors.length > 0) {
    toast(outcome.errors[0])
  }
}

async function onPickImport(): Promise<void> {
  if (importingFonts.value) return
  importErrors.value = []
  try {
    const outcome = await pickAndImportCustomFonts()
    if (outcome) handleImportOutcome(outcome)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '导入字体失败，请重试'
    importErrors.value = [msg]
    toast(msg)
  }
}

function isFileDrag(e: DragEvent): boolean {
  const types = e.dataTransfer?.types
  return Boolean(types && Array.from(types).includes('Files'))
}

function onDragEnter(e: DragEvent): void {
  if (!isFileDrag(e)) return
  e.preventDefault()
  dragDepth++
  dragOver.value = true
}

function onDragOver(e: DragEvent): void {
  if (!isFileDrag(e)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  dragOver.value = true
}

function onDragLeave(e: DragEvent): void {
  if (!dragOver.value) return
  e.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dragOver.value = false
}

async function onDropFiles(e: DragEvent): Promise<void> {
  if (!isFileDrag(e)) return
  e.preventDefault()
  dragDepth = 0
  dragOver.value = false
  if (importingFonts.value) return

  const files = Array.from(e.dataTransfer?.files ?? [])
  const paths = files
    .map((file) => {
      try {
        return window.electronAPI.getPathForFile(file)
      } catch {
        return ''
      }
    })
    .filter((p): p is string => Boolean(p))

  if (paths.length === 0) {
    toast('未能读取拖入的字体文件，请点击「导入字体」按钮选择')
    return
  }

  importErrors.value = []
  try {
    const outcome = await importCustomFontPaths(paths)
    handleImportOutcome(outcome)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '导入字体失败，请重试'
    importErrors.value = [msg]
    toast(msg)
  }
}

async function onDeleteCustom(font: CustomFontMeta): Promise<void> {
  if (deletingId.value) return
  deletingId.value = font.id
  try {
    const { removedName, wasActive } = await deleteCustomFont(font.id)
    toast(
      wasActive
        ? `已移除「${removedName}」，并恢复系统默认字体`
        : `已移除自定义字体「${removedName}」`
    )
  } catch (err) {
    toast(err instanceof Error ? err.message : '移除自定义字体失败')
  } finally {
    deletingId.value = null
  }
}
</script>

<template>
  <section class="pref-card">
    <div class="pref-card-head">
      <div class="pref-head-title">
        <AppIcon name="type" :size="15" class="pref-icon" />
        <span>全局字体</span>
      </div>
      <span class="head-pill">{{ currentFontName }}</span>
    </div>

    <div class="pref-card-body">
      <p class="desc">
        应用后将对书架、双语正文、单词本、AI 助手与系统界面全局生效（音标与等宽代码保留专用字体）。
      </p>
      <p v-if="isWindows" class="win-font-tip">
        Windows 未内置思源宋体，系统默认中文已优先回落至清晰微软雅黑以防点阵宋体发虚；如需书卷宋体观感，可在下方导入思源宋体或霞鹜文楷等本地字体。
      </p>

      <div class="font-grid" role="group" aria-label="常用预设字体">
        <button
          v-for="preset in PRESET_FONTS"
          :key="preset.id"
          type="button"
          class="font-card"
          :class="{ active: prefs.fontId === preset.id }"
          :aria-pressed="prefs.fontId === preset.id"
          @click="onSelectPreset(preset)"
        >
          <div
            class="font-specimen"
            :style="{ fontFamily: getPresetPreviewFontFamily(preset) }"
          >
            {{ preset.sample }}
          </div>
          <div class="font-meta">
            <div class="font-name-row">
              <span class="font-name">{{ preset.name }}</span>
              <Transition name="chip-pop">
                <span v-if="prefs.fontId === preset.id" class="font-check">
                  <AppIcon name="check" :size="11" />
                </span>
              </Transition>
            </div>
            <span class="font-sub">{{ preset.subtitle }}</span>
          </div>
        </button>
      </div>

      <div
        class="custom-fonts-section"
        :class="{ 'is-drag-over': dragOver }"
        @dragenter="onDragEnter"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDropFiles"
      >
        <div class="custom-fonts-head">
          <div class="custom-fonts-title-wrap">
            <span class="custom-fonts-title">自定义字体</span>
            <span class="custom-fonts-hint">支持 TTF · OTF · WOFF2 · WOFF</span>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-subtle"
            :disabled="importingFonts"
            @click="onPickImport"
          >
            <AppIcon name="upload" :size="13" />
            <span>{{ importingFonts ? '导入中…' : '导入字体' }}</span>
          </button>
        </div>

        <button
          v-if="customFonts.length === 0"
          type="button"
          class="font-dropzone"
          :disabled="importingFonts"
          @click="onPickImport"
        >
          <span class="dropzone-icon">
            <AppIcon name="upload" :size="18" />
          </span>
          <span class="dropzone-main">点击选择或拖拽本地字体文件到此处</span>
          <span class="dropzone-sub">
            将自动保存到本地字体库并立即全局生效，支持一次导入多款字体
          </span>
        </button>

        <template v-else>
          <div class="custom-font-grid" role="group" aria-label="已导入的自定义字体">
            <div
              v-for="font in customFonts"
              :key="font.id"
              class="custom-font-card"
              :class="{ active: isCustomFontActive(font) }"
              role="button"
              tabindex="0"
              :aria-pressed="isCustomFontActive(font)"
              @click="onSelectCustom(font)"
              @keydown.enter.self.prevent="onSelectCustom(font)"
              @keydown.space.self.prevent="onSelectCustom(font)"
            >
              <div class="custom-card-top">
                <span
                  class="custom-specimen"
                  :style="{ fontFamily: buildCustomFontPreviewFamily(font.id) }"
                >
                  Aa 文韵
                </span>
                <div class="custom-card-actions">
                  <Transition name="chip-pop">
                    <span v-if="isCustomFontActive(font)" class="font-check">
                      <AppIcon name="check" :size="11" />
                    </span>
                  </Transition>
                  <button
                    type="button"
                    class="custom-del-btn"
                    title="移除该自定义字体"
                    :aria-label="`移除字体 ${font.name}`"
                    :disabled="deletingId === font.id"
                    @click.stop="onDeleteCustom(font)"
                  >
                    <AppIcon name="trash" :size="13" />
                  </button>
                </div>
              </div>
              <div class="custom-card-meta">
                <span class="font-name" :title="font.name">{{ font.name }}</span>
                <span class="custom-file-meta">
                  {{ font.format.toUpperCase() }} · {{ formatFontSizeBytes(font.sizeBytes)
                  }}{{ font.isVariable ? ' · 可变' : '' }}
                </span>
              </div>
            </div>
          </div>

          <p class="custom-drop-tip">
            {{ dragOver ? '松开鼠标即可导入并应用拖入的字体文件' : '也可直接将本地字体文件拖入此区域快速导入' }}
          </p>
        </template>

        <div v-if="importErrors.length > 0" class="result import-error-box">
          <div class="import-error-list">
            <div v-for="(err, idx) in importErrors" :key="idx">{{ err }}</div>
          </div>
          <button
            type="button"
            class="import-error-close"
            title="关闭提示"
            aria-label="关闭错误提示"
            @click="importErrors = []"
          >
            <AppIcon name="close" :size="13" />
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.font-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 11px;
}

.win-font-tip {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 8px 11px;
}

.font-card {
  text-align: left;
  border: 1.5px solid var(--border-default);
  background: var(--bg-surface);
  border-radius: var(--radius-md);
  padding: 10px 11px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  transition:
    border-color 0.2s var(--ease-decel),
    box-shadow 0.24s var(--ease-decel),
    background-color 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.font-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-2px);
  box-shadow: var(--shadow-sm);
}

.font-card:active {
  transform: scale(0.975);
  transition-duration: var(--dur-press);
}

.font-card.active {
  border-color: var(--accent);
  background: var(--bg-elevated);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.font-specimen {
  height: 44px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 19px;
  font-weight: var(--weight-regular);
  letter-spacing: 0.02em;
  color: var(--ink-primary);
  overflow: hidden;
  white-space: nowrap;
  padding: 0 8px;
}

.font-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 1px;
  min-width: 0;
}

.font-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.font-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.font-check {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--ink-inverse);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.font-sub {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.custom-fonts-section {
  border-top: 1px solid var(--border-subtle);
  padding-top: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-radius: var(--radius-md);
  transition: background 0.16s, border-color 0.16s, box-shadow 0.16s;
}

.custom-fonts-section.is-drag-over {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--accent);
  padding: 14px;
  border-top-color: transparent;
}

.custom-fonts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.custom-fonts-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.custom-fonts-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.custom-fonts-hint {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.font-dropzone {
  width: 100%;
  border: 1.5px dashed var(--border-default);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  padding: 20px 16px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  text-align: center;
  transition: border-color 0.16s, background 0.16s;
}

.font-dropzone:hover:not(:disabled),
.custom-fonts-section.is-drag-over .font-dropzone {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.font-dropzone:disabled {
  opacity: 0.6;
  cursor: wait;
}

.dropzone-icon {
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 2px;
}

.dropzone-main {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--ink-primary);
}

.dropzone-sub {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.custom-font-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}

.custom-font-card {
  border: 1.5px solid var(--border-default);
  background: var(--bg-surface);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  outline: none;
  transition:
    border-color 0.2s var(--ease-decel),
    box-shadow 0.24s var(--ease-decel),
    background-color 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.custom-font-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-1.5px);
}

.custom-font-card:active {
  transform: scale(0.98);
  transition-duration: var(--dur-press);
}

.custom-font-card:focus-visible {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.custom-font-card.active {
  border-color: var(--accent);
  background: var(--bg-elevated);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.custom-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.custom-specimen {
  font-size: 18px;
  line-height: 1.3;
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.custom-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.custom-del-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.custom-del-btn:hover:not(:disabled) {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.custom-del-btn:disabled {
  opacity: 0.45;
  cursor: wait;
}

.custom-card-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.custom-file-meta {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.custom-drop-tip {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.import-error-box {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.import-error-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.import-error-close {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.72;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.import-error-close:hover {
  opacity: 1;
  background: rgba(181, 56, 42, 0.12);
}

@media (max-width: 640px) {
  .font-grid {
    grid-template-columns: repeat(2, 1fr);
  }

  .custom-font-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 440px) {
  .font-grid {
    grid-template-columns: 1fr;
  }
}
</style>
