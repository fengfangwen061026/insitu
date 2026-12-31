<script setup lang="ts">
import { ref } from 'vue'
import { ANNOTATION_COLORS, ANNOTATION_COLOR_META } from '@shared/annotations'
import type { TourVisualKind } from '@renderer/core/onboarding'
import { LLM_PROVIDER_PRESETS } from '@renderer/core/settings'
import { assistantState, commercialState } from '@renderer/stores/app'
import { effectiveTheme, selectManualTheme, THEME_META, type AppTheme } from '@renderer/stores/preferences'
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  kind: TourVisualKind
}>()

const demoCardFlipped = ref(false)
const THEME_OPTIONS: AppTheme[] = ['paper', 'sepia', 'ink']

const FSRS_PREVIEW_RATINGS = [
  { key: '1 / ←', label: '忘记', interval: '10 分', tone: 'again' },
  { key: '2', label: '困难', interval: '1 天', tone: 'hard' },
  { key: '3 / →', label: '记得', interval: '4 天', tone: 'good' },
  { key: '4', label: '简单', interval: '7 天', tone: 'easy' }
] as const
</script>

<template>
  <!-- 欢迎页：四大核心闭环全览 -->
  <div v-if="kind === 'overview'" class="visual-box">
    <div class="flow-grid">
      <div class="flow-node">
        <span class="flow-icon"><AppIcon name="shelf" :size="15" /></span>
        <span class="flow-label">多源导入</span>
        <span class="flow-sub">本地 · arXiv</span>
      </div>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <div class="flow-node">
        <span class="flow-icon"><AppIcon name="edit" :size="15" /></span>
        <span class="flow-label">双语精读</span>
        <span class="flow-sub">3DGS 实景演示</span>
      </div>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <div class="flow-node">
        <span class="flow-icon"><AppIcon name="sparkle" :size="15" /></span>
        <span class="flow-label">AI 伴读</span>
        <span class="flow-sub">深度思考 · 存笔记</span>
      </div>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <div class="flow-node">
        <span class="flow-icon"><AppIcon name="vocab" :size="15" /></span>
        <span class="flow-label">科学复习</span>
        <span class="flow-sub">发音 · 导出</span>
      </div>
    </div>
  </div>

  <!-- 书架与多源导入流水线 -->
  <div v-else-if="kind === 'import-pipeline'" class="visual-box">
    <div class="format-strip">
      <span class="fmt-chip fmt-pdf">PDF</span>
      <span class="fmt-chip fmt-epub">EPUB</span>
      <span class="fmt-chip fmt-md">MD</span>
      <span class="fmt-chip fmt-url">arXiv / URL</span>
      <span class="fmt-note">本地 20 类 + 链接导入</span>
    </div>
    <div class="pipe-steps">
      <div class="pipe-step">
        <span class="pipe-num">1</span>
        <div>
          <div class="pipe-title">解析识别</div>
          <div class="pipe-desc">提取段落与原始版面</div>
        </div>
      </div>
      <span class="pipe-sep" aria-hidden="true">›</span>
      <div class="pipe-step">
        <span class="pipe-num">2</span>
        <div>
          <div class="pipe-title">全篇概览</div>
          <div class="pipe-desc">领域 · 摘要 · 术语表</div>
        </div>
      </div>
      <span class="pipe-sep" aria-hidden="true">›</span>
      <div class="pipe-step">
        <span class="pipe-num">3</span>
        <div>
          <div class="pipe-title">按需边翻边看</div>
          <div class="pipe-desc">范围译读 · 积分预估</div>
        </div>
      </div>
    </div>
  </div>

  <!-- AI 知识库与单词本闪卡组合预览 -->
  <div v-else-if="kind === 'assistant-and-vocab'" class="visual-box">
    <div class="scope-chips">
      <span class="scope-chip">全部知识库</span>
      <span class="scope-chip">指定文件夹</span>
      <span class="scope-chip active">单文档 · 逐节导读</span>
      <span class="scope-chip thinking">
        <AppIcon name="bulb" :size="10" />
        <span>深度思考</span>
      </span>
    </div>

    <button
      type="button"
      class="mini-flashcard"
      :class="{ flipped: demoCardFlipped }"
      @click="demoCardFlipped = !demoCardFlipped"
    >
      <div class="fc-word-row">
        <span class="fc-word">anisotropic</span>
        <span class="fc-phon">/ˌænaɪsəˈtrɑːpɪk/</span>
        <span class="fc-speak-pill">发音 P</span>
        <span class="fc-tag">{{ demoCardFlipped ? '释义面' : '点我试翻面' }}</span>
      </div>
      <div v-if="!demoCardFlipped" class="fc-def">
        点击卡片或按 <kbd>空格</kbd> 查看 3D 高斯泼溅原句释义与四档记忆间隔
      </div>
      <template v-else>
        <div class="fc-def strong">adj. 各向异性的 · 自动保留论文出处原句</div>
        <div class="fsrs-mini-row">
          <span
            v-for="item in FSRS_PREVIEW_RATINGS"
            :key="item.label"
            class="fsrs-mini-chip"
            :class="item.tone"
          >
            <b>{{ item.label }}</b>
            <small>{{ item.interval }}</small>
          </span>
        </div>
      </template>
    </button>
    <div class="shortcut-row">
      <span class="kbd-item"><kbd>空格</kbd> 翻面</span>
      <span class="kbd-item"><kbd>1–4</kbd> 四档评分</span>
      <span class="kbd-item"><kbd>P</kbd> 发音</span>
      <span class="kbd-item muted">Anki · Obsidian 导出</span>
    </div>
  </div>

  <!-- 外观试切与 AI 模式状态 -->
  <div v-else-if="kind === 'theme-and-llm'" class="visual-box">
    <div class="theme-try-row">
      <button
        v-for="t in THEME_OPTIONS"
        :key="t"
        type="button"
        class="theme-try-btn"
        :class="{ active: effectiveTheme === t }"
        @click="selectManualTheme(t)"
      >
        <span
          class="theme-swatch"
          :style="{ background: THEME_META[t].surface, borderColor: THEME_META[t].accent }"
        />
        <span class="theme-try-name">{{ THEME_META[t].name }}</span>
        <AppIcon v-if="effectiveTheme === t" name="check" :size="11" class="theme-try-check" />
      </button>
    </div>

    <div class="llm-status-banner" :class="assistantState.llmReady ? 'ready' : 'pending'">
      <AppIcon :name="assistantState.llmReady ? 'check-circle' : 'sparkle'" :size="14" />
      <span v-if="assistantState.llmReady">
        AI 服务已就绪，导入文档或粘贴链接即可自动分析、翻译与伴读。
      </span>
      <span v-else-if="commercialState.aiMode === 'hosted'">
        邮箱一键登录即赠 <b>300 体验积分</b>（3 天有效），首充还可解锁多格式导出；也支持随时使用自定义 API。
      </span>
      <span v-else>
        尚未完成自定义接口配置，建议先填写 <b>接口地址、模型与 API Key</b>（内置 {{ LLM_PROVIDER_PRESETS.length }} 家预设，含本地 Ollama / LM Studio）。
      </span>
    </div>
  </div>

  <!-- 阅读器现场引导 1：导航与检索 -->
  <div v-else-if="kind === 'reader-nav'" class="visual-box compact-visual">
    <div class="inline-chip-row">
      <span class="demo-chip on">双栏对照</span>
      <span class="demo-chip">原位译文</span>
      <span class="demo-chip">目录 · 页面 · 书签</span>
      <span class="demo-chip">全文检索</span>
    </div>
  </div>

  <!-- 阅读器现场引导 2：4 色荧光笔笔记 -->
  <div v-else-if="kind === 'reader-notes'" class="visual-box compact-visual">
    <div class="mini-pen-row">
      <span class="mini-pen-label">4 色语义标色</span>
      <div class="mini-swatches">
        <span
          v-for="color in ANNOTATION_COLORS"
          :key="color"
          class="mini-swatch"
          :class="color"
          :title="`${ANNOTATION_COLOR_META[color].label} · ${ANNOTATION_COLOR_META[color].meaning}`"
        />
      </div>
      <span class="mini-pen-meaning">划选即标 · 敲字即记</span>
    </div>
  </div>

  <!-- 阅读器现场引导 3：问 AI 与更多工具 -->
  <div v-else-if="kind === 'reader-ai-tools'" class="visual-box compact-visual">
    <div class="inline-chip-row">
      <span class="demo-chip on">划词问 AI</span>
      <span class="demo-chip">一键存笔记</span>
      <span class="demo-chip">术语表局部重译</span>
      <span class="demo-chip">PDF / Word / MD 导出</span>
    </div>
  </div>
</template>

<style scoped>
.visual-box {
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.compact-visual {
  padding: 10px 12px;
}

.inline-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.demo-chip {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}

.demo-chip.on {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

/* Overview Flow */
.flow-grid {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto 1fr auto 1fr;
  align-items: center;
  gap: 6px;
}

.flow-node {
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 9px 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 3px;
}

.flow-icon {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 2px;
}

.flow-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  line-height: var(--leading-tight);
}

.flow-sub {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  line-height: var(--leading-tight);
}

.flow-arrow {
  font-size: var(--text-xs);
  color: var(--ink-faint);
  font-weight: var(--weight-medium);
}

/* Import Pipeline */
.format-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.fmt-chip {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-wide);
  padding: 2px 7px;
  border-radius: 5px;
  line-height: var(--leading-snug);
}

.fmt-pdf {
  background: var(--fmt-pdf-bg);
  color: var(--fmt-pdf-fg);
}

.fmt-epub {
  background: var(--fmt-epub-bg);
  color: var(--fmt-epub-fg);
}

.fmt-md {
  background: var(--fmt-md-bg);
  color: var(--fmt-md-fg);
}

.fmt-url {
  background: var(--accent-soft);
  color: var(--accent-ink);
}

.fmt-note {
  margin-left: auto;
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.pipe-steps {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto 1fr;
  align-items: center;
  gap: 6px;
}

.pipe-step {
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 7px 8px;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
}

.pipe-num {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.pipe-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  line-height: var(--leading-tight);
}

.pipe-desc {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  margin-top: 2px;
  line-height: var(--leading-snug);
}

.pipe-sep {
  color: var(--ink-faint);
  font-size: var(--text-md);
}

/* Reader Notes Compact Visual */
.mini-pen-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.mini-pen-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-muted);
}

.mini-swatches {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.mini-swatch {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: 1.5px solid rgba(0, 0, 0, 0.14);
  background: var(--hl-amber-solid);
}

.mini-swatch.green { background: var(--hl-green-solid); }
.mini-swatch.blue { background: var(--hl-blue-solid); }
.mini-swatch.rose { background: var(--hl-rose-solid); }

.mini-pen-meaning {
  margin-left: auto;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

/* Assistant + Vocab Combined Preview */
.scope-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scope-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
}

.scope-chip.active,
.scope-chip.thinking {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.mini-flashcard {
  width: 100%;
  text-align: left;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  transition: border-color 0.16s var(--ease-out), box-shadow 0.16s var(--ease-out);
}

.mini-flashcard:hover {
  border-color: var(--border-strong);
}

.mini-flashcard.flipped {
  border-color: var(--accent-ring);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.fc-word-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.fc-word {
  font-family: var(--font-en-serif);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.fc-phon {
  font-family: var(--font-phonetic);
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.fc-speak-pill {
  font-size: 10px;
  color: var(--ink-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 1px 6px;
}

.fc-tag {
  margin-left: auto;
  font-size: var(--text-2xs);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  border-radius: 999px;
  padding: 1px 7px;
}

.fc-def {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.fc-def.strong {
  color: var(--ink-primary);
}

.fsrs-mini-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
  margin-top: 2px;
}

.fsrs-mini-chip {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  padding: 4px;
  border-radius: 6px;
  font-size: 10px;
  border: 1px solid var(--border-subtle);
}

.fsrs-mini-chip b {
  font-weight: var(--weight-semibold);
}

.fsrs-mini-chip small {
  font-size: 9.5px;
  opacity: 0.82;
}

.fsrs-mini-chip.again {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.fsrs-mini-chip.hard {
  background: var(--amber-soft);
  border-color: var(--amber-border);
  color: var(--amber);
}

.fsrs-mini-chip.good {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

.fsrs-mini-chip.easy {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.shortcut-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.kbd-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-2xs);
  color: var(--ink-secondary);
}

.kbd-item.muted {
  margin-left: auto;
  color: var(--ink-muted);
}

.kbd-item kbd,
.fc-def kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  color: var(--ink-primary);
  box-shadow: 0 1px 0 var(--border-subtle);
}

/* Theme Try & LLM Status */
.theme-try-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.theme-try-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, color 0.15s, box-shadow 0.15s;
}

.theme-try-btn:hover {
  border-color: var(--border-strong);
  color: var(--ink-primary);
}

.theme-try-btn.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
  box-shadow: 0 0 0 2px var(--accent-ring);
}

.theme-swatch {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 1.5px solid;
  flex-shrink: 0;
}

.theme-try-check {
  color: var(--accent);
}

.llm-status-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.llm-status-banner.ready {
  background: var(--sage-soft);
  border: 1px solid var(--sage-border);
  color: var(--sage);
}

.llm-status-banner.pending {
  background: var(--amber-soft);
  border: 1px solid var(--amber-border);
  color: var(--amber);
}

.llm-status-banner b {
  font-weight: var(--weight-semibold);
}
</style>
