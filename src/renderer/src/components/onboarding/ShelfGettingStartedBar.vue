<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  buildGettingStartedItems,
  type GettingStartedActionId
} from '@renderer/core/onboarding'
import { assistantState, commercialState, openAuthModal, store, ui } from '@renderer/stores/app'
import {
  dismissGettingStartedChecklist,
  onboardingState,
  openSamplePreview
} from '@renderer/stores/onboarding'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'

const props = defineProps<{
  totalAnnotations: number
}>()

const emit = defineEmits<{
  importFiles: []
  openDocNotes: [docId: string]
}>()

const expanded = ref(true)

const progress = computed(() =>
  buildGettingStartedItems({
    hasDoc: store.docs.length > 0,
    sampleVisited: onboardingState.persisted.sampleVisited,
    sampleDismissed: onboardingState.persisted.sampleDismissed,
    aiReady: commercialState.loggedIn || assistantState.llmReady === true,
    hasAnnotation: props.totalAnnotations > 0,
    hasWord: store.words.length > 0
  })
)

const visible = computed(
  () => !onboardingState.persisted.checklistDismissed && !progress.value.allDone
)

const pct = computed(() =>
  Math.round((progress.value.completedCount / progress.value.totalCount) * 100)
)

function triggerAction(actionId: GettingStartedActionId): void {
  if (actionId === 'sample') {
    openSamplePreview()
    return
  }
  if (actionId === 'import') {
    emit('importFiles')
    return
  }
  if (actionId === 'auth') {
    openAuthModal('login')
    return
  }
  if (actionId === 'notes') {
    const targetDocId = ui.currentDocId ?? ui.lastDocId ?? store.docs[0]?.id
    if (targetDocId) emit('openDocNotes', targetDocId)
    return
  }
  if (actionId === 'vocab') {
    ui.activeView = 'vocab'
  }
}
</script>

<template>
  <MotionCollapse :open="visible" unmount-on-close>
    <section class="getting-started-bar" aria-label="新手快速上手清单">
      <div class="gs-head">
        <button
          type="button"
          class="gs-toggle"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          <span class="gs-emblem">
            <AppIcon name="compass" :size="13" />
          </span>
          <span class="gs-title">快速上手</span>
          <span class="gs-progress-text">
            已完成 <b>{{ progress.completedCount }}</b> / {{ progress.totalCount }}
          </span>
          <span class="gs-track" aria-hidden="true">
            <span class="gs-fill" :style="{ width: pct + '%' }" />
          </span>
          <AppIcon
            name="chevron-down"
            :size="13"
            class="gs-chevron"
            :class="{ open: expanded }"
          />
        </button>

        <button
          type="button"
          class="btn btn-ghost btn-sm gs-dismiss"
          title="隐藏快速上手清单"
          @click="dismissGettingStartedChecklist()"
        >
          <span>不再提示</span>
          <AppIcon name="close" :size="12" />
        </button>
      </div>

      <MotionCollapse :open="expanded">
        <ol class="gs-grid">
          <li
            v-for="item in progress.items"
            :key="item.id"
            class="gs-item"
            :class="{ done: item.done }"
          >
            <span class="gs-status" aria-hidden="true">
              <AppIcon v-if="item.done" name="check" :size="11" />
            </span>
            <div class="gs-item-copy">
              <div class="gs-item-title">{{ item.title }}</div>
              <div class="gs-item-detail">{{ item.detail }}</div>
              <div v-if="!item.done" class="gs-item-actions">
                <button
                  type="button"
                  class="mini-btn gs-act-btn primary"
                  @click="triggerAction(item.actionId)"
                >
                  {{ item.actionLabel }}
                </button>
                <button
                  v-if="item.secondaryLabel && item.secondaryActionId"
                  type="button"
                  class="mini-btn gs-act-btn"
                  @click="triggerAction(item.secondaryActionId)"
                >
                  {{ item.secondaryLabel }}
                </button>
              </div>
            </div>
          </li>
        </ol>
      </MotionCollapse>
    </section>
  </MotionCollapse>
</template>

<style scoped>
.getting-started-bar {
  margin: 12px 24px 0;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.gs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px 8px 12px;
}

.gs-toggle {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  border: none;
  background: transparent;
  padding: 2px 0;
  color: var(--ink-primary);
  cursor: pointer;
  text-align: left;
}

.gs-emblem {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.gs-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.gs-progress-text {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

.gs-progress-text b {
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.gs-track {
  width: 72px;
  height: 4px;
  border-radius: 999px;
  background: var(--bg-recessed);
  overflow: hidden;
}

.gs-fill {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: 999px;
  transition: width 0.34s var(--ease-spring-gentle);
}

.gs-chevron {
  color: var(--ink-muted);
  transition: transform 0.2s var(--ease-decel);
}

.gs-chevron.open {
  transform: rotate(180deg);
}

.gs-dismiss {
  color: var(--ink-muted);
  font-size: var(--text-xs);
  flex-shrink: 0;
}

.gs-grid {
  list-style: none;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 2px 12px 12px;
}

.gs-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  min-width: 0;
}

.gs-item.done {
  opacity: 0.72;
  background: var(--bg-surface);
}

.gs-status {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: 1.5px solid var(--border-strong);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
  color: transparent;
}

.gs-item.done .gs-status {
  border-color: var(--sage);
  background: var(--sage);
  color: #fff;
}

.gs-item-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.gs-item-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.gs-item.done .gs-item-title {
  text-decoration: line-through;
  color: var(--ink-muted);
}

.gs-item-detail {
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.gs-item-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}

.gs-act-btn {
  font-size: 11px;
  padding: 2px 8px;
}

.gs-act-btn.primary {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

@media (max-width: 1080px) {
  .gs-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .gs-grid {
    grid-template-columns: 1fr;
  }
}
</style>
