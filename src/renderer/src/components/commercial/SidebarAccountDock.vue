<script setup lang="ts">
import { computed, ref } from 'vue'
import { resolveDisplayName } from '@shared/commercial'
import { formatCredits, isLowCreditsBalance } from '@renderer/core/commercial'
import {
  commercialState,
  openAuthModal,
  openSettingsPage,
  ui
} from '@renderer/stores/app'
import {
  effectiveTheme,
  prefs,
  selectManualTheme,
  THEME_META,
  type AppTheme
} from '@renderer/stores/preferences'
import { updaterState } from '@renderer/stores/updater'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import UpdaterHeaderButton from '@renderer/components/UpdaterHeaderButton.vue'
import AccountAvatar from '@renderer/components/commercial/AccountAvatar.vue'
import AccountCreditsCard from '@renderer/components/commercial/AccountCreditsCard.vue'

const THEME_OPTIONS: readonly AppTheme[] = ['paper', 'sepia', 'ink']

const accountBtnRef = ref<HTMLElement | null>(null)
const popoverOpen = ref(false)

const isGuestHosted = computed(() => !commercialState.loggedIn && commercialState.aiMode === 'hosted')
const isLowBalance = computed(() =>
  isLowCreditsBalance(commercialState.aiMode, commercialState.loggedIn, commercialState.availableCredits)
)
const displayName = computed(() =>
  resolveDisplayName(
    commercialState.nickname,
    commercialState.loggedIn ? commercialState.email : '',
    commercialState.loggedIn ? '原页读者' : '本地阅读者'
  )
)
const creditLabel = computed(() => `${formatCredits(commercialState.availableCredits)} 积分`)
const hasUpdaterAlert = computed(
  () => updaterState.status === 'available' || updaterState.status === 'failed'
)

function onAccountCardClick(): void {
  if (isGuestHosted.value) {
    popoverOpen.value = false
    openAuthModal('login')
    return
  }
  popoverOpen.value = !popoverOpen.value
}

function onSelectTheme(theme: AppTheme): void {
  const wasFollowing = prefs.followSystemTheme
  if (!wasFollowing && effectiveTheme.value === theme) return
  selectManualTheme(theme)
  const meta = THEME_META[effectiveTheme.value]
  toast(wasFollowing ? `已切换至「${meta.name}」主题（已关闭跟随系统）` : `已切换至「${meta.name}」主题`)
}
</script>

<template>
  <div class="sidebar-dock" data-tour="sidebar-dock">
    <AccountCreditsCard
      :open="popoverOpen"
      :anchor-el="accountBtnRef"
      @close="popoverOpen = false"
    />

    <UpdaterHeaderButton class="dock-update-pill" />

    <div
      ref="accountBtnRef"
      class="dock-account"
      :class="{ 'is-cta': isGuestHosted, open: popoverOpen }"
      role="button"
      tabindex="0"
      :aria-expanded="isGuestHosted ? undefined : popoverOpen"
      aria-haspopup="dialog"
      :title="
        isGuestHosted
          ? '点击登录原页账号，首次登录即赠 300 体验积分'
          : `${displayName} · 点击展开账号、积分与充值卡片`
      "
      @click="onAccountCardClick"
      @keydown.enter.prevent="onAccountCardClick"
      @keydown.space.prevent="onAccountCardClick"
    >
      <AccountAvatar
        :guest="isGuestHosted"
        :avatar="commercialState.avatar"
        :display-name="displayName"
        :size="32"
      />

      <div class="dock-acc-info">
        <div class="dock-acc-name">
          {{ isGuestHosted ? '登录原页账号' : displayName }}
        </div>
        <div class="dock-acc-meta">
          <span v-if="isGuestHosted" class="meta-cta">首赠 300 体验积分</span>
          <span v-else-if="commercialState.loggedIn" class="meta-credits" :class="{ low: isLowBalance }">
            ✦ {{ creditLabel }}
          </span>
          <span v-else class="meta-byok">自定义 API</span>
        </div>
      </div>

      <span v-if="isGuestHosted" class="dock-arrow" aria-hidden="true">
        <AppIcon name="arrow-right" :size="13" />
      </span>
      <span v-else-if="isLowBalance" class="dock-chip low">余额低</span>
      <span v-else class="dock-chevron" :class="{ open: popoverOpen }" aria-hidden="true">
        <AppIcon name="chevron-down" :size="13" />
      </span>
    </div>

    <div class="dock-controls">
      <div class="dock-theme-seg" role="group" aria-label="阅读纸色切换">
        <button
          v-for="theme in THEME_OPTIONS"
          :key="theme"
          type="button"
          class="dock-theme-opt"
          :class="{ active: effectiveTheme === theme }"
          :aria-pressed="effectiveTheme === theme"
          :title="`切换至「${THEME_META[theme].name}」主题`"
          @click="onSelectTheme(theme)"
        >
          <span class="theme-dot" :class="`dot-${theme}`" aria-hidden="true" />
          <span>{{ THEME_META[theme].name }}</span>
        </button>
      </div>

      <button
        type="button"
        class="dock-settings-btn"
        :class="{ active: ui.activeView === 'settings' }"
        title="偏好设置"
        aria-label="偏好设置"
        @click="openSettingsPage()"
      >
        <AppIcon name="settings" :size="15" />
        <span v-if="hasUpdaterAlert" class="dock-settings-dot" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.sidebar-dock {
  position: relative;
  padding: 10px;
  border-top: 1px solid var(--border-subtle);
  background: color-mix(in srgb, var(--bg-sidebar) 84%, var(--bg-shell));
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.dock-update-pill {
  width: 100%;
  justify-content: center;
  height: 28px;
  border-radius: var(--radius-sm);
}

.dock-account {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  cursor: pointer;
  user-select: none;
  box-shadow: var(--shadow-xs);
  transition:
    background-color 0.16s var(--ease-out),
    border-color 0.16s var(--ease-out),
    box-shadow 0.18s var(--ease-out),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.dock-account:hover,
.dock-account.open {
  border-color: var(--accent-ring);
  box-shadow: var(--shadow-sm);
}

.dock-account:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.dock-account.is-cta {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  box-shadow: none;
}

.dock-account.is-cta:hover {
  background: var(--accent-soft-strong);
}

.dock-acc-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dock-acc-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  line-height: 1.25;
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dock-acc-meta {
  font-size: var(--text-2xs);
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.meta-cta,
.meta-credits {
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

.meta-credits {
  font-weight: var(--weight-semibold);
}

.meta-credits.low {
  color: var(--amber);
}

.meta-byok {
  color: var(--ink-muted);
}

.dock-arrow {
  color: var(--accent-ink);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.dock-chevron {
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  transform: rotate(180deg);
  transition: transform 0.2s var(--ease-decel), color 0.16s var(--ease-decel);
}

.dock-account:hover .dock-chevron,
.dock-chevron.open {
  color: var(--accent-ink);
}

.dock-chevron.open {
  transform: rotate(0deg);
}

.dock-chip {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: var(--weight-semibold);
  line-height: 1.3;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--accent-ring);
  background: var(--accent-soft);
  color: var(--accent-ink);
}

.dock-chip.low {
  background: var(--amber-soft);
  border-color: var(--amber-border);
  color: var(--amber);
}

.dock-chip.muted {
  background: var(--bg-subtle);
  border-color: var(--border-subtle);
  color: var(--ink-muted);
}

.dock-controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dock-theme-seg {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: var(--bg-recessed);
  border: 1px solid var(--border-subtle);
}

.dock-theme-opt {
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-secondary);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 3px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s var(--ease-out), color 0.15s var(--ease-out), box-shadow 0.15s var(--ease-out);
}

.dock-theme-opt:hover {
  color: var(--ink-primary);
}

.dock-theme-opt.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

.theme-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(0, 0, 0, 0.22);
}

.theme-dot.dot-paper {
  background: #fcfbf8;
  border-color: #b7afa3;
}

.theme-dot.dot-sepia {
  background: #ede0c6;
  border-color: #8b4a2b;
}

.theme-dot.dot-ink {
  background: #23211e;
  border-color: #cf9168;
}

.dock-settings-btn {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: var(--shadow-xs);
  transition: background 0.16s var(--ease-out), color 0.16s var(--ease-out), border-color 0.16s var(--ease-out);
}

.dock-settings-btn:hover {
  color: var(--ink-primary);
  border-color: var(--border-default);
}

.dock-settings-btn.active {
  color: var(--accent-ink);
  border-color: var(--accent-ring);
  background: var(--accent-soft);
}

.dock-settings-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--danger);
}
</style>
