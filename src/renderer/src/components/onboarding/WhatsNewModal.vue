<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import appIconUrl from '@renderer/assets/app-icon.png'
import AppIcon from '@renderer/components/AppIcon.vue'
import {
  onboardingState,
  openSamplePreview,
  platformOnboardingSteps,
  platformWhatsNewItems,
  setWhatsNewOpen,
  startOnboarding,
  startOnboardingByStepId
} from '@renderer/stores/onboarding'

function onKeydown(e: KeyboardEvent): void {
  if (!onboardingState.whatsNewOpen) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    setWhatsNewOpen(false)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay-fade">
      <div
        v-if="onboardingState.whatsNewOpen"
        class="whats-new-backdrop"
        @click.self="setWhatsNewOpen(false)"
      >
        <section
          class="whats-new-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="whats-new-title"
        >
          <header class="wn-head">
            <div class="wn-head-left">
              <span class="wn-mark">
                <img :src="appIconUrl" alt="" width="28" height="28" draggable="false" />
              </span>
              <div>
                <div class="wn-kicker">原页 · Insitu 功能焕新</div>
                <h2 id="whats-new-title" class="wn-title">近期新增与升级速览</h2>
                <p class="wn-sub">
                  欢迎回来！为你精选了近期上线的 5 项核心能力，无需重走基础导览即可快速上手。
                </p>
              </div>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-icon wn-close"
              title="关闭 (Esc)"
              aria-label="关闭速览"
              @click="setWhatsNewOpen(false)"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <ul class="wn-list">
            <li v-for="item in platformWhatsNewItems" :key="item.id" class="wn-item">
              <span class="wn-icon">
                <AppIcon :name="item.icon" :size="15" />
              </span>
              <div class="wn-copy">
                <div class="wn-item-head">
                  <span class="wn-badge">{{ item.badge }}</span>
                  <strong class="wn-item-title">{{ item.title }}</strong>
                </div>
                <p class="wn-item-detail">{{ item.detail }}</p>
              </div>
              <button
                v-if="item.tourStepId"
                type="button"
                class="btn btn-ghost btn-sm wn-jump"
                @click="startOnboardingByStepId(item.tourStepId)"
              >
                <span>查看</span>
                <AppIcon name="arrow-right" :size="12" />
              </button>
            </li>
          </ul>

          <footer class="wn-foot">
            <div class="wn-foot-left">
              <button type="button" class="btn btn-ghost btn-sm" @click="startOnboarding()">
                <AppIcon name="compass" :size="13" />
                <span>重温 {{ platformOnboardingSteps.length }} 步导览</span>
              </button>
              <button type="button" class="btn btn-ghost btn-sm" @click="openSamplePreview()">
                <AppIcon name="book-open" :size="13" />
                <span>试读内置样例</span>
              </button>
            </div>
            <button type="button" class="btn btn-primary btn-sm" @click="setWhatsNewOpen(false)">
              <AppIcon name="check" :size="13" />
              <span>知道了，开始使用</span>
            </button>
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.whats-new-backdrop {
  position: fixed;
  inset: 0;
  z-index: 345;
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--bg-backdrop);
  backdrop-filter: blur(5px);
  -webkit-app-region: no-drag;
}

.whats-new-modal {
  width: min(600px, 100%);
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  color: var(--ink-primary);
  overflow: hidden;
}

.wn-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 20px 14px 22px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.wn-head-left {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.wn-mark {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 2px;
}

.wn-mark img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}

.wn-kicker {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  color: var(--accent-ink);
  letter-spacing: var(--tracking-wide);
}

.wn-title {
  margin-top: 2px;
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  color: var(--ink-primary);
}

.wn-sub {
  margin-top: 4px;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.wn-close {
  color: var(--ink-muted);
  flex-shrink: 0;
}

.wn-list {
  list-style: none;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wn-item {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 11px 13px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
}

.wn-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.wn-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wn-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.wn-badge {
  font-size: 10px;
  font-weight: var(--weight-semibold);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--accent-ring);
  color: var(--accent-ink);
}

.wn-item-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  line-height: var(--leading-snug);
}

.wn-item-detail {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
}

.wn-jump {
  flex-shrink: 0;
  color: var(--ink-muted);
  align-self: center;
}

.wn-jump:hover {
  color: var(--accent-ink);
}

.wn-foot {
  padding: 12px 20px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.wn-foot-left {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
