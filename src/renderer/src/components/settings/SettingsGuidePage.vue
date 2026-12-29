<script setup lang="ts">
import {
  openReaderTourFromGuide,
  openSamplePreview,
  platformOnboardingSteps,
  platformReaderTourSteps,
  platformShortcutGroups,
  setWhatsNewOpen,
  startOnboarding
} from '@renderer/stores/onboarding'
import AppIcon from '@renderer/components/AppIcon.vue'
</script>

<template>
  <div class="settings-subpage">
    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="compass" :size="15" class="pref-icon" />
          <span>交互式功能导览</span>
        </div>
        <span class="head-pill">
          基础 {{ platformOnboardingSteps.length }} 步 · 阅读器 {{ platformReaderTourSteps.length }} 步
        </span>
      </div>

      <div class="pref-card-body">
        <p class="desc">
          随时重新打开基础导览、阅读器引导或近期新功能介绍；也可以免登录直接在阅读器打开内置《3D 高斯泼溅》样例，体验双栏对照、荧光笔笔记与离线查词。
        </p>
        <div class="actions">
          <button type="button" class="btn btn-primary" @click="startOnboarding()">
            <AppIcon name="compass" :size="13" />
            <span>打开基础导览</span>
          </button>
          <button type="button" class="btn" @click="openReaderTourFromGuide()">
            <AppIcon name="book-open" :size="13" />
            <span>阅读器现场导览</span>
          </button>
          <button type="button" class="btn" @click="setWhatsNewOpen(true)">
            <AppIcon name="sparkle" :size="13" />
            <span>近期新功能速览</span>
          </button>
          <button type="button" class="btn btn-subtle" @click="openSamplePreview()">
            <AppIcon name="layers" :size="13" />
            <span>体验内置双语样例</span>
          </button>
        </div>
      </div>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="book-open" :size="15" class="pref-icon" />
          <span>导览章节目录</span>
        </div>
        <span class="head-pill">点击任一章节直达</span>
      </div>

      <div class="pref-card-body">
        <ol class="step-list">
          <li v-for="(step, index) in platformOnboardingSteps" :key="step.id" class="step-item">
            <button
              type="button"
              class="step-btn"
              @click="startOnboarding({ stepIndex: index })"
            >
              <span class="step-index">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="step-copy">
                <span class="step-title-row">
                  <span class="step-title">{{ step.title }}</span>
                  <span v-if="step.tags && step.tags.length > 0" class="step-tags">
                    <span v-for="tag in step.tags" :key="tag" class="step-tag">{{ tag }}</span>
                  </span>
                </span>
                <span class="step-summary">{{ step.summary }}</span>
              </span>
              <span class="step-go" aria-hidden="true">
                <AppIcon name="arrow-right" :size="13" />
              </span>
            </button>
          </li>
        </ol>
      </div>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sliders" :size="15" class="pref-icon" />
          <span>快捷键与手势速查</span>
        </div>
        <span class="head-pill">已按当前系统适配</span>
      </div>

      <div class="pref-card-body">
        <div class="shortcut-grid">
          <div v-for="group in platformShortcutGroups" :key="group.id" class="shortcut-group">
            <div class="sg-head">
              <AppIcon :name="group.icon" :size="13" class="sg-icon" />
              <span>{{ group.title }}</span>
            </div>
            <ul class="sg-list">
              <li v-for="item in group.items" :key="item.label" class="sg-row">
                <div class="sg-copy">
                  <span class="sg-label">{{ item.label }}</span>
                  <span class="sg-detail">{{ item.detail }}</span>
                </div>
                <div class="sg-keys">
                  <kbd v-for="k in item.keys" :key="k">{{ k }}</kbd>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.step-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step-btn {
  width: 100%;
  text-align: left;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  cursor: pointer;
  transition:
    background-color 0.2s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    box-shadow 0.22s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.step-btn:hover {
  background: var(--bg-surface);
  border-color: var(--border-default);
  box-shadow: var(--shadow-xs);
  transform: translateY(-1px);
}

.step-btn:active {
  transform: scale(0.988);
  transition-duration: var(--dur-press);
}

.step-btn:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.step-index {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
}

.step-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.step-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.step-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.step-tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
}

.step-tag {
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 0 6px;
  line-height: 1.5;
}

.step-summary {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.step-go {
  flex-shrink: 0;
  color: var(--ink-faint);
  margin-top: 5px;
  transition:
    color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.step-btn:hover .step-go {
  color: var(--accent);
  transform: translateX(3.5px);
}

.shortcut-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.shortcut-group {
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-subtle);
}

.sg-icon {
  color: var(--accent);
}

.sg-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sg-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.sg-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sg-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  line-height: var(--leading-snug);
}

.sg-detail {
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.sg-keys {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.sg-keys kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  color: var(--ink-primary);
  box-shadow: 0 1px 0 var(--border-subtle);
  white-space: nowrap;
}

@media (max-width: 720px) {
  .shortcut-grid {
    grid-template-columns: 1fr;
  }
}
</style>
