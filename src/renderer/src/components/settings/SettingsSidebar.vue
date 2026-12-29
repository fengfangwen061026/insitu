<script setup lang="ts">
import { nextTick, ref } from 'vue'
import {
  getGroupedSettingsPages,
  getNextSettingsPageId,
  SETTINGS_PAGES,
  type SettingsNavBadge,
  type SettingsPageId
} from '@renderer/core/settings'
import { useSlidingIndicator } from '@renderer/composables/useSlidingIndicator'
import AppIcon from '@renderer/components/AppIcon.vue'
import SidebarAccountDock from '@renderer/components/commercial/SidebarAccountDock.vue'

const props = defineProps<{
  activePage: SettingsPageId
  badges: Partial<Record<SettingsPageId, SettingsNavBadge>>
  versionText: string
}>()

const emit = defineEmits<{
  select: [page: SettingsPageId]
}>()

const groups = getGroupedSettingsPages()
const navButtonRefs = ref<Partial<Record<SettingsPageId, HTMLButtonElement | null>>>({})
const navListRef = ref<HTMLElement | null>(null)

const {
  indicatorStyle: railStyle,
  indicatorAnimated: railAnimated
} = useSlidingIndicator({
  containerRef: navListRef,
  activeSelector: '.nav-item.active',
  mode: 'rail',
  railRatio: 0.48,
  deps: () => [props.activePage]
})

function setButtonRef(id: SettingsPageId, el: unknown): void {
  navButtonRefs.value[id] = el instanceof HTMLButtonElement ? el : null
}

function selectAndFocus(id: SettingsPageId): void {
  emit('select', id)
  void nextTick(() => {
    navButtonRefs.value[id]?.focus()
  })
}

function onItemKeydown(e: KeyboardEvent, currentId: SettingsPageId): void {
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
    e.preventDefault()
    selectAndFocus(getNextSettingsPageId(currentId, 1))
    return
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
    e.preventDefault()
    selectAndFocus(getNextSettingsPageId(currentId, -1))
    return
  }
  if (e.key === 'Home') {
    e.preventDefault()
    selectAndFocus(SETTINGS_PAGES[0].id)
    return
  }
  if (e.key === 'End') {
    e.preventDefault()
    selectAndFocus(SETTINGS_PAGES[SETTINGS_PAGES.length - 1].id)
  }
}
</script>

<template>
  <aside class="settings-sidebar">
    <div class="sidebar-head">
      <span class="sidebar-label">偏好设置</span>
    </div>

    <nav ref="navListRef" class="settings-nav motion-rail-list" aria-label="设置子页面">
      <span
        class="motion-rail-indicator"
        :class="{ 'no-animate': !railAnimated }"
        :style="railStyle"
        aria-hidden="true"
      />
      <div v-for="section in groups" :key="section.group.id" class="nav-group">
        <div class="nav-group-label">{{ section.group.label }}</div>
        <button
          v-for="page in section.pages"
          :key="page.id"
          :ref="(el) => setButtonRef(page.id, el)"
          type="button"
          class="nav-item"
          :class="{ active: props.activePage === page.id }"
          :aria-current="props.activePage === page.id ? 'page' : undefined"
          @click="emit('select', page.id)"
          @keydown="onItemKeydown($event, page.id)"
        >
          <span class="nav-row">
            <span class="nav-icon">
              <AppIcon :name="page.icon" :size="15" />
            </span>
            <span class="nav-title">{{ page.navLabel }}</span>
            <span
              v-if="props.badges[page.id]"
              class="nav-badge"
              :class="props.badges[page.id]!.tone"
            >
              {{ props.badges[page.id]!.text }}
            </span>
          </span>
          <span class="nav-sub">{{ page.subtitle }}</span>
        </button>
      </div>
    </nav>

    <div v-if="versionText" class="sidebar-foot">
      <a class="foot-brand" href="https://fengfuwan.com/products/insitu/" target="_blank" rel="noreferrer">原页 · Insitu</a>
      <span class="foot-ver">{{ versionText }}</span>
    </div>
    <SidebarAccountDock class="settings-dock" />
  </aside>
</template>

<style scoped>
.settings-sidebar {
  width: 236px;
  flex-shrink: 0;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.sidebar-head {
  height: 62px;
  padding: 0 14px 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.sidebar-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wider);
  text-transform: uppercase;
  color: var(--ink-muted);
}

.settings-nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.nav-group-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wide);
  color: var(--ink-faint);
  padding: 6px 10px 4px;
}

.nav-group:first-child .nav-group-label {
  padding-top: 2px;
}

.nav-item {
  width: 100%;
  text-align: left;
  padding: 10px 11px 10px 13px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  color: var(--ink-secondary);
  background: transparent;
  border: 1px solid transparent;
  display: flex;
  flex-direction: column;
  gap: 4px;
  user-select: none;
  transition:
    background-color 0.2s var(--ease-decel),
    border-color 0.2s var(--ease-decel),
    color 0.18s var(--ease-decel),
    box-shadow 0.22s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.nav-item:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.nav-item:active {
  transform: scale(0.982);
  transition-duration: var(--dur-press);
}

.nav-item:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.nav-item.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border-color: var(--border-subtle);
  box-shadow: var(--shadow-xs);
}

.nav-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.nav-icon {
  display: inline-flex;
  color: var(--ink-muted);
  flex-shrink: 0;
}

.nav-item.active .nav-icon {
  color: var(--accent);
}

.nav-title {
  flex: 1;
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-snug);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-item.active .nav-title {
  font-weight: var(--weight-semibold);
}

.nav-badge {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: var(--leading-snug);
  padding: 1px 6px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
  border: 1px solid transparent;
}

.nav-badge.neutral {
  color: var(--ink-muted);
  background: var(--bg-subtle);
  border-color: var(--border-subtle);
}

.nav-badge.ok {
  color: var(--sage);
  background: var(--sage-soft);
  border-color: var(--sage-border);
}

.nav-badge.warn {
  color: var(--amber);
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.nav-badge.accent {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-ring);
}

.nav-badge.danger {
  color: var(--danger);
  background: var(--danger-soft);
  border-color: var(--danger-border);
}

.nav-sub {
  padding-left: 23px;
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-foot {
  padding: 12px 18px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-2xs);
  color: var(--ink-faint);
  flex-shrink: 0;
}

.foot-brand {
  letter-spacing: var(--tracking-wider);
  font-weight: var(--weight-medium);
  color: inherit;
  text-decoration: none;
}

.foot-brand:hover {
  color: var(--ink-secondary);
}

.foot-ver {
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 760px) {
  .motion-rail-indicator {
    display: none;
  }

  .settings-sidebar {
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }

  .sidebar-head,
  .sidebar-foot,
  .settings-dock,
  .nav-group-label,
  .nav-sub {
    display: none;
  }

  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 8px 12px;
    gap: 6px;
  }

  .nav-group {
    flex-direction: row;
    gap: 6px;
  }

  .nav-item {
    width: auto;
    flex-shrink: 0;
    padding: 7px 11px;
  }
}
</style>
