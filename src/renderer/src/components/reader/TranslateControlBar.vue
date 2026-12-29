<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { cleanIpcError, commercialState } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'

type Range = { startPage?: number; endPage?: number; paraStart?: number; paraEnd?: number }
const STATUS_LABELS: Record<'pending' | 'running' | 'paused' | 'done' | 'error', string> = {
  pending: '待翻译',
  running: '翻译中',
  paused: '已暂停',
  done: '已完成',
  error: '翻译异常'
}

const props = defineProps<{
  docId: string
  translatedCount: number
  totalCount: number
  status: 'pending' | 'running' | 'paused' | 'done' | 'error'
}>()
const emit = defineEmits<{ refreshed: []; translated: [] }>()
const startPage = ref<number | string | undefined>()
const endPage = ref<number | string | undefined>()
const estimate = ref<{ pendingParagraphs: number; sourceCharacters: number; estimatedTokens: number; estimatedCredits: { min: number; max: number } } | null>(null)
const busy = ref(false)
const pct = computed(() => Math.round((props.translatedCount / Math.max(1, props.totalCount)) * 100))
const costLabel = computed(() => {
  if (!estimate.value) return ''
  const { pendingParagraphs, estimatedCredits } = estimate.value
  if (pendingParagraphs === 0) return '当前范围暂无待翻译段落'
  if (commercialState.aiMode !== 'hosted') return `待翻译 ${pendingParagraphs} 段（自定义 API 不消耗积分）`
  const creditText = estimatedCredits.min === estimatedCredits.max
    ? `${estimatedCredits.min}`
    : `${estimatedCredits.min}–${estimatedCredits.max}`
  return `待翻译 ${pendingParagraphs} 段，预计约 ${creditText} 积分`
})

function normalizePage(value: number | string | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined
}

const range = computed<Range | undefined>(() => {
  const start = normalizePage(startPage.value)
  const end = normalizePage(endPage.value)
  if (start === undefined && end === undefined) return undefined
  return {
    ...(start !== undefined ? { startPage: start } : {}),
    ...(end !== undefined ? { endPage: end } : {})
  }
})
let timer: number | undefined

async function refreshEstimate(): Promise<void> {
  try {
    estimate.value = await window.electronAPI.docsEstimateCost({ id: props.docId, range: range.value }) as typeof estimate.value
  } catch {
    estimate.value = null
  }
}
async function pause(): Promise<void> {
  await window.electronAPI.docsPause(props.docId)
  emit('refreshed')
}
async function translate(): Promise<void> {
  busy.value = true
  try {
    await window.electronAPI.docsTranslateRange({ id: props.docId, range: range.value })
    emit('translated')
  } catch (err) {
    toast(cleanIpcError(err), { tone: 'error' })
  } finally {
    busy.value = false
    void refreshEstimate()
  }
}
onMounted(() => { void refreshEstimate(); timer = window.setInterval(() => { void refreshEstimate() }, 5000) })
onBeforeUnmount(() => { if (timer !== undefined) window.clearInterval(timer) })
</script>

<template>
  <section class="translate-bar" aria-label="翻译控制">
    <div class="translate-summary"><strong>{{ pct }}%</strong><span>{{ translatedCount }} / {{ totalCount }} 段</span><span class="status">{{ STATUS_LABELS[status] }}</span></div>
    <div class="translate-progress"><span :style="{ width: `${pct}%` }" /></div>
    <div class="translate-range">
      <label>页 <input v-model.number="startPage" min="1" type="number" placeholder="起" @change="refreshEstimate" /></label>
      <span>至</span>
      <label><input v-model.number="endPage" min="1" type="number" placeholder="止" @change="refreshEstimate" /></label>
    </div>
    <span v-if="costLabel" class="cost">{{ costLabel }}</span>
    <div class="translate-actions">
      <button v-if="status === 'running'" class="icon-action" type="button" title="暂停翻译" @click="pause"><AppIcon name="stop" :size="14" /></button>
      <button v-else class="icon-action primary" type="button" title="开始翻译" :disabled="busy" @click="translate"><AppIcon name="arrow-right" :size="14" /></button>
    </div>
  </section>
</template>

<style scoped>
.translate-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 9px 12px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-surface); color: var(--ink-secondary); font-size: var(--text-xs); }
.translate-summary { display: inline-flex; align-items: baseline; gap: 7px; white-space: nowrap; }.translate-summary strong { color: var(--ink-primary); font-size: var(--text-sm); }.status { color: var(--ink-muted); }.translate-progress { width: 120px; height: 5px; overflow: hidden; border-radius: 3px; background: var(--bg-hover); }.translate-progress span { display: block; height: 100%; background: var(--accent); transition: width .2s ease; }.translate-range { display: inline-flex; align-items: center; gap: 5px; }.translate-range label { display: inline-flex; align-items: center; gap: 4px; }.translate-range input { width: 48px; padding: 4px 5px; border: 1px solid var(--border-default); border-radius: 4px; background: var(--bg-surface); color: var(--ink-primary); }.cost { color: var(--ink-muted); }.translate-actions { display: inline-flex; gap: 4px; margin-left: auto; }.icon-action { width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid var(--border-default); border-radius: 5px; background: transparent; color: var(--ink-secondary); cursor: pointer; }.icon-action.primary { color: var(--accent-ink); border-color: var(--accent-ring); }
</style>
