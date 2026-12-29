<script setup lang="ts">
import { computed } from 'vue'
import { formatReaderZoomHint } from '@shared/platform'
import AppIcon from '@renderer/components/AppIcon.vue'
import {
  DEFAULT_READER_ZOOM,
  formatZoomPercent,
  MAX_READER_ZOOM,
  MIN_READER_ZOOM,
  READER_ZOOM_PRESETS,
  type ZoomPaneSide,
  type ZoomTarget
} from '@renderer/core/readerZoom'
import { prefs } from '@renderer/stores/preferences'
import { platform } from '@renderer/utils/platform'

const props = defineProps<{
  open: boolean
  isDualView: boolean
  singleSide: ZoomPaneSide
  leftZoom: number
  rightZoom: number
  activeSide: ZoomPaneSide
  toolbarLabel: string
  canZoomIn: boolean
  canZoomOut: boolean
}>()

const emit = defineEmits<{
  toggle: []
  zoomIn: [target?: ZoomTarget]
  zoomOut: [target?: ZoomTarget]
  setZoom: [payload: { target: ZoomTarget; zoom: number }]
  reset: [target?: ZoomTarget]
  resetAll: []
}>()

const zoomHintText = formatReaderZoomHint(platform.os)

const isIndependentDual = computed(() => props.isDualView && !prefs.dualSyncZoom)
const singleOrSyncedTarget = computed<ZoomTarget>(() => (props.isDualView ? 'both' : props.singleSide))
const singleOrSyncedZoom = computed(() =>
  !props.isDualView && props.singleSide === 'right' ? props.rightZoom : props.leftZoom
)
const activeSideZoom = computed(() => (props.activeSide === 'right' ? props.rightZoom : props.leftZoom))

const isLeftDefault = computed(() => Math.abs(props.leftZoom - DEFAULT_READER_ZOOM) < 0.005)
const isRightDefault = computed(() => Math.abs(props.rightZoom - DEFAULT_READER_ZOOM) < 0.005)
const isSingleOrSyncedDefault = computed(() => Math.abs(singleOrSyncedZoom.value - DEFAULT_READER_ZOOM) < 0.005)
const isAnyModified = computed(() =>
  props.isDualView ? !isLeftDefault.value || !isRightDefault.value : !isSingleOrSyncedDefault.value
)

function onSliderInput(target: ZoomTarget, event: Event): void {
  const input = event.target as HTMLInputElement | null
  if (!input) return
  const pct = Number(input.value)
  if (!Number.isFinite(pct)) return
  emit('setZoom', { target, zoom: pct / 100 })
}

function isPresetActive(preset: number, current: number): boolean {
  return Math.abs(current - preset) < 0.005
}
</script>

<template>
  <div class="popover-anchor popover-anchor-zoom">
    <div class="zoom-control" role="group" aria-label="阅读器缩放">
      <button
        type="button"
        class="zoom-step-btn"
        :disabled="!canZoomOut"
        title="缩小"
        aria-label="缩小"
        @click="emit('zoomOut')"
      >
        <AppIcon name="minus" :size="12" />
      </button>

      <button
        type="button"
        class="zoom-pct-btn"
        :class="{ open, modified: isAnyModified }"
        :title="isIndependentDual ? '双栏独立缩放（点击展开调节）' : '页面缩放（点击展开调节）'"
        :aria-expanded="open"
        @click="emit('toggle')"
      >
        <span>{{ toolbarLabel }}</span>
      </button>

      <button
        type="button"
        class="zoom-step-btn"
        :disabled="!canZoomIn"
        title="放大"
        aria-label="放大"
        @click="emit('zoomIn')"
      >
        <AppIcon name="plus" :size="12" />
      </button>
    </div>

    <Transition name="popover-spring">
      <div v-if="open" class="reader-popover zoom-popover" @click.stop>
        <template v-if="!isIndependentDual">
          <div class="pop-section">
            <div class="pop-label-row">
              <span class="pop-label">{{ isDualView ? '双栏同步缩放' : '页面缩放' }}</span>
              <div class="pop-val-group">
                <span class="pop-val">{{ formatZoomPercent(singleOrSyncedZoom) }}</span>
                <button
                  v-if="!isSingleOrSyncedDefault"
                  type="button"
                  class="mini-btn"
                  @click="emit('reset', singleOrSyncedTarget)"
                >
                  重置
                </button>
              </div>
            </div>
            <div class="zoom-stepper">
              <button
                type="button"
                :disabled="singleOrSyncedZoom <= MIN_READER_ZOOM"
                aria-label="缩小"
                @click="emit('zoomOut', singleOrSyncedTarget)"
              >
                <AppIcon name="minus" :size="12" />
              </button>
              <input
                type="range"
                min="50"
                max="250"
                step="5"
                aria-label="缩放比例"
                :value="Math.round(singleOrSyncedZoom * 100)"
                @input="onSliderInput(singleOrSyncedTarget, $event)"
              />
              <button
                type="button"
                :disabled="singleOrSyncedZoom >= MAX_READER_ZOOM"
                aria-label="放大"
                @click="emit('zoomIn', singleOrSyncedTarget)"
              >
                <AppIcon name="plus" :size="12" />
              </button>
            </div>
          </div>

          <div class="pop-section">
            <div class="pop-label">快捷比例</div>
            <div class="preset-row">
              <button
                v-for="preset in READER_ZOOM_PRESETS"
                :key="preset"
                type="button"
                :class="{ active: isPresetActive(preset, singleOrSyncedZoom) }"
                @click="emit('setZoom', { target: singleOrSyncedTarget, zoom: preset })"
              >
                {{ formatZoomPercent(preset) }}
              </button>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="pop-section">
            <div class="pop-label-row">
              <span class="pop-label">双栏独立缩放</span>
              <button
                type="button"
                class="mini-btn"
                :disabled="!isAnyModified"
                @click="emit('resetAll')"
              >
                全部重置
              </button>
            </div>

            <div class="pane-zoom-block">
              <div class="pop-label-row">
                <span class="pane-sub-label">原文（左栏）</span>
                <div class="pop-val-group">
                  <span class="pop-val">{{ formatZoomPercent(leftZoom) }}</span>
                  <button
                    v-if="!isLeftDefault"
                    type="button"
                    class="mini-btn"
                    @click="emit('reset', 'left')"
                  >
                    重置
                  </button>
                </div>
              </div>
              <div class="zoom-stepper">
                <button
                  type="button"
                  :disabled="leftZoom <= MIN_READER_ZOOM"
                  aria-label="缩小原文"
                  @click="emit('zoomOut', 'left')"
                >
                  <AppIcon name="minus" :size="12" />
                </button>
                <input
                  type="range"
                  min="50"
                  max="250"
                  step="5"
                  aria-label="原文缩放比例"
                  :value="Math.round(leftZoom * 100)"
                  @input="onSliderInput('left', $event)"
                />
                <button
                  type="button"
                  :disabled="leftZoom >= MAX_READER_ZOOM"
                  aria-label="放大原文"
                  @click="emit('zoomIn', 'left')"
                >
                  <AppIcon name="plus" :size="12" />
                </button>
              </div>
            </div>

            <div class="pane-zoom-block">
              <div class="pop-label-row">
                <span class="pane-sub-label">译文（右栏）</span>
                <div class="pop-val-group">
                  <span class="pop-val">{{ formatZoomPercent(rightZoom) }}</span>
                  <button
                    v-if="!isRightDefault"
                    type="button"
                    class="mini-btn"
                    @click="emit('reset', 'right')"
                  >
                    重置
                  </button>
                </div>
              </div>
              <div class="zoom-stepper">
                <button
                  type="button"
                  :disabled="rightZoom <= MIN_READER_ZOOM"
                  aria-label="缩小译文"
                  @click="emit('zoomOut', 'right')"
                >
                  <AppIcon name="minus" :size="12" />
                </button>
                <input
                  type="range"
                  min="50"
                  max="250"
                  step="5"
                  aria-label="译文缩放比例"
                  :value="Math.round(rightZoom * 100)"
                  @input="onSliderInput('right', $event)"
                />
                <button
                  type="button"
                  :disabled="rightZoom >= MAX_READER_ZOOM"
                  aria-label="放大译文"
                  @click="emit('zoomIn', 'right')"
                >
                  <AppIcon name="plus" :size="12" />
                </button>
              </div>
            </div>
          </div>

          <div class="pop-section">
            <div class="pop-label">
              快捷比例（当前：{{ activeSide === 'right' ? '译文' : '原文' }}）
            </div>
            <div class="preset-row">
              <button
                v-for="preset in READER_ZOOM_PRESETS"
                :key="preset"
                type="button"
                :class="{ active: isPresetActive(preset, activeSideZoom) }"
                @click="emit('setZoom', { target: activeSide, zoom: preset })"
              >
                {{ formatZoomPercent(preset) }}
              </button>
            </div>
          </div>
        </template>

        <div v-if="isDualView" class="sync-toggle-row">
          <div class="sync-copy">
            <span class="sync-title">
              <AppIcon :name="prefs.dualSyncZoom ? 'link' : 'unlink'" :size="12" />
              <span>双栏同步放大缩小</span>
            </span>
            <span class="sync-hint">
              {{ prefs.dualSyncZoom ? '缩放任一栏时同步缩放另一栏' : '原文与译文可分别独立缩放' }}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            class="mini-switch"
            :aria-checked="prefs.dualSyncZoom"
            aria-label="双栏同步放大缩小"
            @click="prefs.dualSyncZoom = !prefs.dualSyncZoom"
          />
        </div>

        <div class="zoom-shortcut-hint">{{ zoomHintText }}</div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.popover-anchor {
  position: relative;
}

.zoom-control {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-recessed);
  border: 1px solid var(--border-subtle);
  gap: 1px;
}

.zoom-step-btn,
.zoom-pct-btn {
  border: none;
  background: transparent;
  color: var(--ink-secondary);
  border-radius: 6px;
  height: 22px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    box-shadow 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.zoom-step-btn {
  width: 22px;
}

.zoom-pct-btn {
  min-width: 44px;
  padding: 0 6px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.zoom-step-btn:hover:not(:disabled),
.zoom-pct-btn:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.zoom-step-btn:active:not(:disabled),
.zoom-pct-btn:active {
  transform: scale(0.94);
  transition-duration: var(--dur-press);
}

.zoom-step-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.zoom-pct-btn.open {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

.zoom-pct-btn.modified {
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.reader-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  z-index: 80;
}

.zoom-popover {
  width: 276px;
  padding: 15px 16px 13px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.pop-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pane-zoom-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.pop-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pop-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  letter-spacing: var(--tracking-wide);
}

.pane-sub-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.pop-val-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pop-val {
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--ink-secondary);
}

.zoom-stepper {
  display: flex;
  align-items: center;
  gap: 8px;
}

.zoom-stepper button {
  width: 28px;
  height: 26px;
  border-radius: 7px;
  border: 1px solid var(--border-default);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition:
    background-color 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.zoom-stepper button:hover:not(:disabled) {
  background: var(--bg-hover);
}

.zoom-stepper button:active:not(:disabled) {
  transform: scale(0.92);
  transition-duration: var(--dur-press);
}

.zoom-stepper button:disabled {
  opacity: 0.38;
  cursor: default;
}

.zoom-stepper input[type='range'] {
  flex: 1;
  min-width: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.preset-row {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-recessed);
}

.preset-row button {
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 5px 2px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--ink-secondary);
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease-decel),
    color 0.16s var(--ease-decel),
    box-shadow 0.16s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.preset-row button:hover:not(.active) {
  color: var(--ink-primary);
}

.preset-row button:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.preset-row button.active {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
  box-shadow: var(--shadow-xs);
}

.sync-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 11px;
  border-top: 1px solid var(--border-subtle);
}

.sync-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sync-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.sync-hint {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  line-height: var(--leading-snug);
}

.mini-switch {
  position: relative;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid var(--border-default);
  background: var(--bg-recessed);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.2s var(--ease-decel), border-color 0.2s var(--ease-decel);
}

.mini-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--bg-elevated);
  box-shadow: var(--shadow-xs);
  transition: transform 0.24s var(--ease-spring-snappy);
}

.mini-switch[aria-checked='true'] {
  background: var(--accent);
  border-color: transparent;
}

.mini-switch[aria-checked='true']::after {
  transform: translateX(14px);
}

.zoom-shortcut-hint {
  font-size: var(--text-2xs);
  color: var(--ink-faint);
  line-height: var(--leading-snug);
  text-align: center;
}
</style>
