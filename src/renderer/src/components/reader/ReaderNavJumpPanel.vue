<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { formatReaderPageJumpHint } from '@shared/platform'
import AppIcon from '@renderer/components/AppIcon.vue'
import { clampPdfPage, parsePageJumpInput } from '@renderer/core/pdfInplaceHelpers'
import { platform } from '@renderer/utils/platform'
import { toast } from '@renderer/utils/toast'

const props = defineProps<{
  isPdf: boolean
  current: number
  total: number
  isBookmarked: boolean
  canBookmark: boolean
}>()

const emit = defineEmits<{
  jump: [position: number]
  bookmarkCurrent: []
}>()

const inputRef = ref<HTMLInputElement | null>(null)
const draft = ref('')
const editing = ref(false)
const invalid = ref(false)
const sliderDraft = ref<number | null>(null)
let justFocused = false

const unit = computed(() => (props.isPdf ? '页' : '段'))
const hintText = formatReaderPageJumpHint(platform.os)
const effectiveSlider = computed(() => sliderDraft.value ?? Math.max(1, props.current))
const inputStyle = computed(() => ({
  width: `${Math.max(2, String(Math.max(1, props.total)).length) + 1.4}ch`
}))

watch(
  () => props.current,
  (val) => {
    if (!editing.value && sliderDraft.value === null) {
      draft.value = val > 0 ? String(val) : ''
    }
  },
  { immediate: true }
)

function resetTransient(): void {
  editing.value = false
  invalid.value = false
  justFocused = false
  sliderDraft.value = null
  draft.value = props.current > 0 ? String(props.current) : ''
}

function onFocus(): void {
  editing.value = true
  invalid.value = false
  justFocused = true
  draft.value = props.current > 0 ? String(props.current) : ''
  void nextTick(() => inputRef.value?.select())
}

function onMouseUp(event: MouseEvent): void {
  if (!justFocused) return
  event.preventDefault()
  justFocused = false
}

function onInput(): void {
  justFocused = false
  if (invalid.value) invalid.value = false
}

function onBlur(): void {
  const wasEditing = editing.value
  editing.value = false
  justFocused = false
  invalid.value = false
  if (wasEditing) draft.value = props.current > 0 ? String(props.current) : ''
}

function cancelEdit(): void {
  resetTransient()
  inputRef.value?.blur()
}

function submitJump(): void {
  const parsed = parsePageJumpInput(draft.value, props.total)
  if (!parsed.ok) {
    if (parsed.reason === 'empty') {
      cancelEdit()
      return
    }
    invalid.value = true
    const label = props.isPdf ? '页码' : '段落号'
    toast(
      parsed.reason === 'out-of-range'
        ? `${label}超出范围，请输入 1–${parsed.max} 之间的整数`
        : `请输入有效${label}（1–${parsed.max}）`,
      { tone: 'error' }
    )
    void nextTick(() => {
      inputRef.value?.focus()
      inputRef.value?.select()
    })
    return
  }
  invalid.value = false
  editing.value = false
  justFocused = false
  draft.value = String(parsed.page)
  emit('jump', parsed.page)
  inputRef.value?.blur()
}

function step(delta: number): void {
  const next = clampPdfPage(props.current + delta, props.total)
  if (next === props.current) return
  invalid.value = false
  draft.value = String(next)
  emit('jump', next)
}

function onSliderInput(event: Event): void {
  const clamped = clampPdfPage(Number((event.target as HTMLInputElement).value), props.total)
  sliderDraft.value = clamped
  draft.value = String(clamped)
}

function onSliderCommit(event: Event): void {
  sliderDraft.value = null
  const clamped = clampPdfPage(Number((event.target as HTMLInputElement).value), props.total)
  draft.value = String(clamped)
  emit('jump', clamped)
}

function focusInput(): void {
  void nextTick(() => {
    inputRef.value?.focus()
    inputRef.value?.select()
  })
}

defineExpose({ focusInput, resetTransient })
</script>

<template>
  <section class="jump-panel" aria-label="快速跳转">
    <div class="jump-row" :class="{ editing, invalid }">
      <button
        type="button"
        class="step-btn"
        :disabled="current <= 1"
        :title="isPdf ? '上一页' : '上一段'"
        :aria-label="isPdf ? '上一页' : '上一段'"
        @click="step(-1)"
      >
        <AppIcon name="chevron-left" :size="14" />
      </button>

      <form class="jump-form" @submit.prevent="submitJump">
        <span class="jump-label">第</span>
        <input
          ref="inputRef"
          v-model="draft"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          spellcheck="false"
          class="jump-input"
          :style="inputStyle"
          :title="`输入${isPdf ? '页码' : '段落号'}按回车跳转（${hintText}）`"
          :aria-label="`当前${isPdf ? '页码' : '段落'}，输入后按回车跳转`"
          @focus="onFocus"
          @mouseup="onMouseUp"
          @input="onInput"
          @blur="onBlur"
          @keydown.esc.stop.prevent="cancelEdit"
        />
        <span class="jump-total">/ {{ total }} {{ unit }}</span>
        <button v-if="editing" type="submit" class="jump-go-btn" title="立即跳转" @mousedown.prevent>
          跳转
        </button>
      </form>

      <button
        type="button"
        class="step-btn"
        :disabled="current >= total"
        :title="isPdf ? '下一页' : '下一段'"
        :aria-label="isPdf ? '下一页' : '下一段'"
        @click="step(1)"
      >
        <AppIcon name="chevron-right" :size="14" />
      </button>

      <span class="jump-divider" aria-hidden="true" />

      <button
        type="button"
        class="quick-bm-btn"
        :class="{ saved: isBookmarked }"
        :disabled="!canBookmark"
        :title="isBookmarked ? '当前位置已收藏（点击查看书签）' : `一键收藏当前${unit}`"
        @click="emit('bookmarkCurrent')"
      >
        <AppIcon name="bookmark" :size="14" />
      </button>
    </div>

    <div class="slider-row">
      <span class="slider-edge">1</span>
      <input
        type="range"
        class="jump-slider"
        :min="1"
        :max="total"
        :value="effectiveSlider"
        :aria-label="isPdf ? '拖动选择页码' : '拖动选择段落'"
        @input="onSliderInput"
        @change="onSliderCommit"
      />
      <span class="slider-edge">{{ total }}</span>
      <kbd class="shortcut-tag" :title="`快捷键 ${hintText} 快速跳转`">{{ hintText }}</kbd>
    </div>
  </section>
</template>

<style scoped>
.jump-panel {
  padding: 10px 12px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.jump-row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 4px;
  border-radius: 9px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  transition: border-color 0.16s var(--ease-decel), box-shadow 0.16s var(--ease-decel);
}

.jump-row.editing {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.jump-row.invalid {
  border-color: var(--danger);
  box-shadow: 0 0 0 3px var(--danger-soft);
}

.step-btn,
.quick-bm-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.14s, color 0.14s, transform var(--dur-spring) var(--ease-spring-snappy);
}

.step-btn:hover:not(:disabled),
.quick-bm-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.step-btn:active:not(:disabled),
.quick-bm-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.step-btn:disabled,
.quick-bm-btn:disabled {
  opacity: 0.34;
  cursor: default;
}

.quick-bm-btn.saved {
  color: var(--accent);
  background: var(--accent-soft);
}

.quick-bm-btn.saved :deep(svg path) {
  fill: currentColor;
}

.jump-divider {
  width: 1px;
  height: 16px;
  background: var(--border-subtle);
  margin: 0 2px;
  flex-shrink: 0;
}

.jump-form {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.jump-label,
.jump-total {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.jump-total {
  font-family: var(--font-mono);
}

.jump-input {
  min-width: 34px;
  max-width: 72px;
  height: 24px;
  padding: 0 5px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--ink-primary);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  text-align: center;
  outline: none;
}

.jump-input:focus {
  border-color: var(--accent);
  background: var(--bg-elevated);
}

.jump-go-btn {
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 999px;
  background: var(--accent);
  color: var(--ink-inverse);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  flex-shrink: 0;
}

.jump-go-btn:hover {
  background: var(--accent-hover);
}

.slider-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 2px;
}

.slider-edge {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-faint);
  font-variant-numeric: tabular-nums;
  min-width: 14px;
  text-align: center;
}

.jump-slider {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: var(--accent);
  cursor: pointer;
}

.shortcut-tag {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  padding: 1px 5px;
  flex-shrink: 0;
}
</style>
