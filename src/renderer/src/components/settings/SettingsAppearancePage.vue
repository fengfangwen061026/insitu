<script setup lang="ts">
import { computed } from 'vue'
import { DEFAULT_FONT_ID } from '@shared/fonts'
import { currentFontName, selectGlobalFont } from '@renderer/stores/fonts'
import {
  effectiveTheme,
  prefs,
  selectManualTheme,
  setFollowSystemTheme,
  THEME_META,
  type AppTheme,
  type LightPaperTheme,
  type PdfDarkMode,
  type ReaderLeading,
  type ReaderWidth
} from '@renderer/stores/preferences'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'
import SettingsFontCard from '@renderer/components/settings/SettingsFontCard.vue'

const THEME_LIST: AppTheme[] = ['paper', 'sepia', 'ink']
const LIGHT_PAPER_OPTIONS: { value: LightPaperTheme; label: string }[] = [
  { value: 'paper', label: '宣纸' },
  { value: 'sepia', label: '羊皮' }
]
const PDF_DARK_OPTIONS: { value: PdfDarkMode; label: string }[] = [
  { value: 'off', label: '保持原色' },
  { value: 'dim', label: '柔光降亮' },
  { value: 'invert', label: '深色反色' }
]
const LEADING_OPTIONS: { value: ReaderLeading; label: string }[] = [
  { value: 'compact', label: '紧凑' },
  { value: 'normal', label: '舒适' },
  { value: 'relaxed', label: '宽松' }
]
const WIDTH_OPTIONS: { value: ReaderWidth; label: string }[] = [
  { value: 'narrow', label: '窄' },
  { value: 'normal', label: '标准' },
  { value: 'wide', label: '宽' }
]

const themePillText = computed(() =>
  prefs.followSystemTheme
    ? `跟随系统 · ${THEME_META[effectiveTheme.value].name}`
    : THEME_META[effectiveTheme.value].name
)

async function resetGlobalFont(): Promise<void> {
  await selectGlobalFont(DEFAULT_FONT_ID)
  toast('已恢复系统默认字体')
}
</script>

<template>
  <div class="settings-subpage">
    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sun" :size="15" class="pref-icon" />
          <span>阅读纸色主题</span>
        </div>
        <span class="head-pill">{{ themePillText }}</span>
      </div>

      <div class="pref-card-body">
        <div class="theme-grid">
          <button
            v-for="t in THEME_LIST"
            :key="t"
            type="button"
            class="theme-card"
            :class="{ active: effectiveTheme === t }"
            :aria-pressed="effectiveTheme === t"
            @click="selectManualTheme(t)"
          >
            <div class="theme-preview" :style="{ background: THEME_META[t].shell }">
              <div class="tp-sidebar" :style="{ background: THEME_META[t].sidebar }">
                <span class="tp-line short" :style="{ background: THEME_META[t].ink }" />
                <span class="tp-line" :style="{ background: THEME_META[t].accent, opacity: 0.7 }" />
                <span class="tp-line short" :style="{ background: THEME_META[t].ink }" />
              </div>
              <div class="tp-page" :style="{ background: THEME_META[t].surface }">
                <span class="tp-accent" :style="{ background: THEME_META[t].accent }" />
                <span class="tp-line" :style="{ background: THEME_META[t].ink }" />
                <span class="tp-line med" :style="{ background: THEME_META[t].ink }" />
                <span class="tp-line short" :style="{ background: THEME_META[t].ink }" />
              </div>
            </div>
            <div class="theme-meta">
              <div class="theme-name-row">
                <span class="theme-name">{{ THEME_META[t].name }}</span>
                <Transition name="chip-pop">
                  <span v-if="effectiveTheme === t" class="theme-check">
                    <AppIcon name="check" :size="11" />
                  </span>
                </Transition>
              </div>
              <span class="theme-sub">{{ THEME_META[t].subtitle }}</span>
            </div>
          </button>
        </div>

        <div class="theme-extra-list setting-list">
          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">跟随系统深浅色</span>
              <span class="setting-hint">系统浅色时使用偏好的浅色纸张，深色时自动切换至「墨夜」</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="prefs.followSystemTheme"
              aria-label="跟随系统深浅色"
              @click="setFollowSystemTheme(!prefs.followSystemTheme)"
            />
          </div>

          <MotionCollapse :open="prefs.followSystemTheme" unmount-on-close>
            <div class="setting-row sub-setting-row">
              <div class="setting-copy">
                <span class="setting-label">系统浅色时使用的纸张</span>
                <span class="setting-hint">选择日间浅色模式对应的背景纸色</span>
              </div>
              <div class="seg-control inline">
                <button
                  v-for="opt in LIGHT_PAPER_OPTIONS"
                  :key="opt.value"
                  type="button"
                  :class="{ active: prefs.systemLightTheme === opt.value }"
                  @click="prefs.systemLightTheme = opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </MotionCollapse>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">墨夜模式 PDF 护眼</span>
              <span class="setting-hint">仅在「墨夜」主题下生效，避免深色界面中白色 PDF 页面刺眼</span>
            </div>
            <div class="seg-control inline">
              <button
                v-for="opt in PDF_DARK_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.pdfDarkMode === opt.value }"
                @click="prefs.pdfDarkMode = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <SettingsFontCard />

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sliders" :size="15" class="pref-icon" />
          <span>双语排版与实时预览</span>
        </div>
        <span class="head-pill">{{ prefs.readerFontSize }} px</span>
      </div>

      <div class="pref-card-body">
        <div class="typo-controls-grid">
          <div class="control-block">
            <span class="control-label">双语正文字体</span>
            <div v-if="prefs.fontId === 'system'" class="seg-control">
              <button
                type="button"
                class="font-opt-editorial"
                :class="{ active: prefs.readerFontStyle === 'editorial' }"
                @click="prefs.readerFontStyle = 'editorial'"
              >
                典雅衬线
              </button>
              <button
                type="button"
                class="font-opt-sans"
                :class="{ active: prefs.readerFontStyle === 'sans' }"
                @click="prefs.readerFontStyle = 'sans'"
              >
                现代无衬线
              </button>
            </div>
            <div v-else class="global-font-follow">
              <span class="follow-text" :title="currentFontName">跟随全局 · {{ currentFontName }}</span>
              <button type="button" class="mini-btn" @click="resetGlobalFont">恢复默认</button>
            </div>
          </div>

          <div class="control-block">
            <span class="control-label">行距呼吸感</span>
            <div class="seg-control">
              <button
                v-for="opt in LEADING_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.readerLeading === opt.value }"
                @click="prefs.readerLeading = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="control-block">
            <span class="control-label">双栏正文栏宽</span>
            <div class="seg-control">
              <button
                v-for="opt in WIDTH_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.readerWidth === opt.value }"
                @click="prefs.readerWidth = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="control-block">
            <div class="control-label-row">
              <span class="control-label">阅读字号</span>
              <span class="size-val">{{ prefs.readerFontSize }} px</span>
            </div>
            <div class="size-row compact-range">
              <input v-model.number="prefs.readerFontSize" type="range" min="14" max="22" step="1" aria-label="阅读字号" />
            </div>
          </div>
        </div>

        <div class="live-specimen">
          <p class="specimen-en" lang="en">
            Good typography is invisible until it invites you to linger on a sentence.
          </p>
          <p class="specimen-zh" lang="zh-CN">
            好的排版从不喧宾夺主，它只是安静地邀你在字句之间多驻足片刻。
          </p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.theme-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}

.theme-card {
  text-align: left;
  border: 1.5px solid var(--border-default);
  background: var(--bg-surface);
  border-radius: var(--radius-md);
  padding: 9px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition:
    border-color 0.2s var(--ease-decel),
    box-shadow 0.24s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.theme-card:hover {
  border-color: var(--border-strong);
  transform: translateY(-2px);
  box-shadow: var(--shadow-sm);
}

.theme-card:active {
  transform: scale(0.975);
  transition-duration: var(--dur-press);
}

.theme-card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.sub-setting-row {
  border-top: 1px solid var(--border-subtle);
  padding: 13px 0;
}

.theme-preview {
  height: 66px;
  border-radius: 7px;
  padding: 6px;
  display: grid;
  grid-template-columns: 32% 1fr;
  gap: 5px;
  border: 1px solid rgba(128, 128, 128, 0.15);
}

.tp-sidebar,
.tp-page {
  border-radius: 4px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.tp-accent {
  width: 22px;
  height: 4px;
  border-radius: 2px;
  margin-bottom: 2px;
}

.tp-line {
  height: 3px;
  border-radius: 2px;
  opacity: 0.28;
  width: 100%;
}

.tp-line.med {
  width: 78%;
}

.tp-line.short {
  width: 56%;
}

.theme-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 2px;
}

.theme-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.theme-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.theme-check {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--ink-inverse);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.theme-sub {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-muted);
}

.theme-extra-list {
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.typo-controls-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.control-block {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.control-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.control-label {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.compact-range {
  min-height: 36px;
}

.seg-control button.font-opt-editorial {
  font-family: var(--font-display);
}

.seg-control button.font-opt-sans {
  font-family: var(--font-ui);
}

.global-font-follow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  padding: 4px 6px 4px 11px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.follow-text {
  font-size: var(--text-xs);
  color: var(--ink-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.live-specimen {
  padding: 16px 20px;
  border-radius: var(--radius-md);
  background: var(--bg-reader);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.specimen-en {
  font-family: var(--reader-en-font);
  font-size: var(--reader-en-size);
  line-height: var(--reader-en-leading);
  text-wrap: pretty;
  color: var(--ink-primary);
  transition: font-size 0.24s var(--ease-spring-gentle), line-height 0.24s var(--ease-spring-gentle);
}

.specimen-zh {
  font-family: var(--reader-zh-font);
  font-size: var(--reader-zh-size);
  line-height: var(--reader-zh-leading);
  letter-spacing: var(--reader-zh-tracking);
  color: var(--ink-secondary);
  transition:
    font-size 0.24s var(--ease-spring-gentle),
    line-height 0.24s var(--ease-spring-gentle),
    letter-spacing 0.24s var(--ease-decel);
}

@media (max-width: 600px) {
  .theme-grid,
  .typo-controls-grid {
    grid-template-columns: 1fr;
  }
}
</style>
