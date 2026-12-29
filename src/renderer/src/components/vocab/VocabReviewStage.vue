<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { previewFsrsIntervals, scheduleFsrs, type FsrsRating, type FsrsUpdate } from '@shared/fsrs'
import type { WordItem } from '@shared/types'
import { isTtsSupported, speakPreferredEnglish, stopSpeaking } from '@renderer/utils/tts'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'

const canSpeak = isTtsSupported()
const ratings = [
  { value: 1, label: '忘记', theme: 'unknown', keys: '1 / ←' },
  { value: 2, label: '困难', theme: 'hard', keys: '2' },
  { value: 3, label: '记得', theme: 'known', keys: '3 / →' },
  { value: 4, label: '简单', theme: 'easy', keys: '4' }
] as const

const props = defineProps<{
  sessionKey: number
  words: WordItem[]
  scopeLabel: string
  wordFolderPath: (word: WordItem) => string
  saveReview: (id: string, update: FsrsUpdate) => Promise<void>
}>()

const emit = defineEmits<{
  back: []
  restart: [reviewAll: boolean]
}>()

const queue = ref<WordItem[]>([])
const cardIdx = ref(0)
const flipped = ref(false)
const total = ref(0)
const rememberedIds = ref<Set<string>>(new Set())
const repeatedIds = new Set<string>()
const saving = ref(false)
const finished = ref(false)
const cardSlideDir = ref<'init' | 'known' | 'unknown'>('init')

const card = computed(() => queue.value[cardIdx.value] ?? null)
const intervals = computed(() => card.value ? previewFsrsIntervals(card.value) : null)
const cardTransitionName = computed(() => {
  if (cardSlideDir.value === 'known') return 'card-swipe-known'
  if (cardSlideDir.value === 'unknown') return 'card-swipe-unknown'
  return 'stage-morph'
})
const remaining = computed(() => Math.max(0, queue.value.length - cardIdx.value))
const reviewPct = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((rememberedIds.value.size / total.value) * 100)) : 0
)

function initSession(): void {
  queue.value = [...props.words]
  total.value = props.words.length
  cardIdx.value = 0
  rememberedIds.value = new Set()
  repeatedIds.clear()
  flipped.value = false
  cardSlideDir.value = 'init'
  finished.value = queue.value.length === 0
}

watch(() => props.sessionKey, initSession, { immediate: true })
onBeforeUnmount(stopSpeaking)

function flip(): void {
  if (saving.value) return
  stopSpeaking()
  flipped.value = !flipped.value
}

async function mark(rating: FsrsRating): Promise<void> {
  const current = card.value
  if (!current || finished.value || saving.value) return
  const sessionKey = props.sessionKey
  const update = scheduleFsrs(current, rating)
  saving.value = true
  stopSpeaking()

  try {
    await props.saveReview(current.id, update)
    if (props.sessionKey !== sessionKey) return
    cardSlideDir.value = rating >= 3 ? 'known' : 'unknown'
    if (rating >= 3) rememberedIds.value.add(current.id)
    if (rating === 1 && !repeatedIds.has(current.id)) {
      repeatedIds.add(current.id)
      const insertAt = Math.min(queue.value.length, cardIdx.value + 3)
      queue.value.splice(insertAt, 0, { ...current, ...update })
    }
    cardIdx.value++
    flipped.value = false
    finished.value = cardIdx.value >= queue.value.length
  } catch {
    toast('保存复习结果失败，请重试')
  } finally {
    saving.value = false
  }
}

function handleKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.metaKey || e.ctrlKey) return
  const target = e.target as HTMLElement | null
  if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return

  if (e.key === 'Escape') {
    emit('back')
    return
  }
  if (finished.value || !card.value || saving.value) return
  if (e.code === 'Space' || e.key === 'Enter') {
    if (target?.closest('button')) return
    e.preventDefault()
    flip()
  } else if (e.key.toLowerCase() === 'p' && canSpeak) {
    e.preventDefault()
    void speakPreferredEnglish((flipped.value && card.value.eg) || card.value.word)
  } else {
    const rating = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? 3 :
      flipped.value ? ratings.find((item) => String(item.value) === e.key)?.value : undefined
    if (rating) {
      e.preventDefault()
      void mark(rating)
    }
  }
}

defineExpose({ handleKeyDown })
</script>

<template>
  <div class="review-stage">
    <div class="review-header">
      <div class="review-meta-row">
        <span class="review-scope">{{ scopeLabel }}</span>
        <span class="review-nums">
          第 <b>{{ Math.min(cardIdx + 1, queue.length) }}</b> / {{ queue.length }} ·
          已记住 <b>{{ rememberedIds.size }}</b>/{{ total }} ·
          余 <b>{{ remaining }}</b>
        </span>
      </div>
      <div class="review-bar">
        <div class="review-bar-fill" :style="{ width: reviewPct + '%' }" />
      </div>
    </div>

    <Transition name="stage-morph" mode="out-in">
      <div v-if="finished" key="done" class="review-done">
        <div class="done-badge">
          <AppIcon name="award" :size="32" :stroke-width="1.5" />
        </div>
        <h2 class="done-title">本轮复习完成</h2>
        <p class="done-stat">本轮掌握 {{ rememberedIds.size }} / {{ total }} 词，掌握记录已自动保存。</p>
        <div class="done-actions">
          <button class="btn" @click="emit('back')">返回词表</button>
          <button class="btn btn-primary" @click="emit('restart', false)">继续复习待复习单词</button>
          <button class="btn" @click="emit('restart', true)">复习全部单词</button>
        </div>
      </div>

      <div v-else-if="card" key="stage" class="review-active-wrap">
        <div class="card-deck-wrap">
          <Transition :name="cardTransitionName" mode="out-in">
            <div :key="cardIdx + '-' + card.id" class="word-card" :class="{ flipped }" @click="flip">
              <div class="card-top-bar">
                <span v-if="wordFolderPath(card)" class="card-folder">
                  <AppIcon name="folder" :size="11" />
                  <span>{{ wordFolderPath(card) }}</span>
                </span>
                <span class="card-face-tag">{{ flipped ? '释义面' : '单词面' }}</span>
              </div>

              <Transition name="card-flip" mode="out-in">
                <div :key="flipped ? 'back' : 'front'" class="card-center">
                  <template v-if="!flipped">
                    <div class="card-word" lang="en">{{ card.word }}</div>
                    <div class="card-subline">
                      <span v-if="card.pos" class="pos-tag">{{ card.pos }}</span>
                      <span v-if="card.phon" class="card-phon">{{ card.phon }}</span>
                      <button v-if="canSpeak" type="button" class="btn btn-ghost btn-sm" title="播放单词发音（P）" @click.stop="speakPreferredEnglish(card.word)">发音</button>
                    </div>
                  </template>
                  <template v-else>
                    <div class="card-back-word">
                      <b lang="en">{{ card.word }}</b>
                      <span v-if="card.pos" class="pos-tag">{{ card.pos }}</span>
                      <span v-if="card.phon" class="card-phon">{{ card.phon }}</span>
                    </div>
                    <div class="card-def" :class="{ compact: (card.def?.length ?? 0) > 36 }">
                      {{ card.def || '（暂无释义，可返回词表补全）' }}
                    </div>
                    <blockquote v-if="card.eg" class="card-eg" lang="en">“{{ card.eg }}”</blockquote>
                    <button v-if="canSpeak" type="button" class="btn btn-ghost btn-sm" title="播放英文发音（P）" @click.stop="speakPreferredEnglish(card.eg || card.word)">
                      {{ card.eg ? '朗读例句' : '发音' }}
                    </button>
                    <div class="card-src">{{ card.src }}</div>
                  </template>
                </div>
              </Transition>

              <div class="card-footer-hint">
                点击卡片或按 <kbd>空格</kbd> 翻面
              </div>
            </div>
          </Transition>
        </div>

        <div class="review-actions">
          <template v-if="flipped && intervals">
            <button
              v-for="rating in ratings"
              :key="rating.value"
              type="button"
              class="rv-btn"
              :class="rating.theme"
              :disabled="saving"
              @click="mark(rating.value)"
            >
              <span><kbd>{{ rating.keys }}</kbd> {{ rating.label }}</span>
              <small>{{ intervals[rating.value] }}</small>
            </button>
          </template>
          <button v-else type="button" class="rv-btn flip" :disabled="saving" @click="flip">
            <AppIcon name="rotate" :size="14" />
            <span>看释义</span>
            <kbd>空格</kbd>
          </button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.review-stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 32px 24px 40px;
  gap: 26px;
  overflow-y: auto;
  background: var(--bg-subtle);
}

.review-header {
  width: min(560px, 92%);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.review-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--text-sm);
  color: var(--ink-muted);
  flex-wrap: wrap;
}

.review-scope {
  font-weight: var(--weight-semibold);
  color: var(--ink-secondary);
}

.review-nums {
  font-variant-numeric: tabular-nums;
}

.review-nums b {
  color: var(--ink-primary);
}

.review-bar {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-recessed);
  overflow: hidden;
}

.review-bar-fill {
  height: 100%;
  background: var(--sage);
  border-radius: 999px;
  transition: width 0.42s var(--ease-spring-gentle);
}

.review-active-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 26px;
}

.card-deck-wrap {
  position: relative;
  width: min(560px, 92%);
  padding-bottom: 10px;
  perspective: 1100px;
}

.card-deck-wrap::before,
.card-deck-wrap::after {
  content: '';
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 2px;
  height: 24px;
  border-radius: var(--radius-xl);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  z-index: 0;
  transition: transform 0.36s var(--ease-spring-gentle);
}

.card-deck-wrap::after {
  left: 28px;
  right: 28px;
  bottom: -4px;
  opacity: 0.65;
}

.card-deck-wrap:hover::before {
  transform: translateY(1px);
}

.word-card {
  position: relative;
  z-index: 1;
  width: 100%;
  min-height: 310px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 22px 32px 20px;
  cursor: pointer;
  user-select: none;
  transform-style: preserve-3d;
  transition:
    transform var(--dur-spring) var(--ease-spring-snappy),
    box-shadow 0.24s var(--ease-decel),
    border-color 0.24s var(--ease-decel);
}

.word-card:hover {
  transform: translateY(-2.5px);
  box-shadow: var(--shadow-lg);
}

.word-card:active {
  transform: scale(0.986) translateY(0);
  transition-duration: var(--dur-press);
}

.word-card.flipped {
  border-color: var(--accent-ring);
  box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow-md);
}

/* 3D 物理阻尼翻面过渡 */
.card-flip-enter-active {
  transition:
    opacity 0.22s var(--ease-decel),
    transform 0.34s var(--ease-spring-snappy);
}

.card-flip-leave-active {
  transition:
    opacity 0.12s var(--ease-accel),
    transform 0.14s var(--ease-accel);
}

.card-flip-enter-from {
  opacity: 0;
  transform: rotateY(-14deg) scale(0.96);
}

.card-flip-leave-to {
  opacity: 0;
  transform: rotateY(14deg) scale(0.96);
}

/* 认识 / 不认识切牌物理滑出与牌堆浮升 */
.card-swipe-known-enter-active,
.card-swipe-unknown-enter-active {
  transition:
    opacity 0.24s var(--ease-decel),
    transform 0.38s var(--ease-spring-gentle);
}

.card-swipe-known-leave-active,
.card-swipe-unknown-leave-active {
  transition:
    opacity 0.16s var(--ease-accel),
    transform 0.18s var(--ease-accel);
}

.card-swipe-known-leave-to {
  opacity: 0;
  transform: translateX(46px) rotate(2.5deg) scale(0.97);
}

.card-swipe-unknown-leave-to {
  opacity: 0;
  transform: translateX(-46px) rotate(-2.5deg) scale(0.97);
}

.card-swipe-known-enter-from,
.card-swipe-unknown-enter-from {
  opacity: 0;
  transform: translateY(14px) scale(0.955);
}

.card-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.card-folder {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 999px;
  padding: 3px 10px;
}

.card-face-tag {
  margin-left: auto;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wide);
  color: var(--ink-faint);
}

.card-center {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px 0;
  text-align: center;
}

.card-word {
  font-family: var(--font-en-serif);
  font-size: var(--text-display);
  font-weight: var(--weight-bold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-tight);
  color: var(--ink-primary);
}

.card-subline {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pos-tag {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-wide);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 1px 6px;
}

.card-phon {
  font-family: var(--font-phonetic);
  color: var(--ink-muted);
  font-size: var(--text-base);
}

.card-back-word {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--text-lg);
  color: var(--ink-secondary);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.card-back-word b {
  font-family: var(--font-en-serif);
  color: var(--ink-primary);
  font-size: var(--text-xl);
  font-weight: var(--weight-bold);
}

.card-def {
  font-size: var(--text-xl);
  font-weight: var(--weight-medium);
  line-height: var(--leading-normal);
  color: var(--ink-primary);
  max-width: 460px;
  word-break: break-word;
}

.card-def.compact {
  font-size: var(--text-md);
  line-height: var(--leading-relaxed);
  text-align: left;
  max-height: 144px;
  overflow-y: auto;
  padding: 0 4px;
}

.card-eg {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-secondary);
  padding: 8px 14px;
  border-left: 2px solid var(--border-strong);
  background: var(--bg-subtle);
  border-radius: 0 8px 8px 0;
  max-width: 460px;
  text-align: left;
  word-break: break-word;
}

.card-src {
  font-size: var(--text-xs);
  color: var(--ink-faint);
}

.card-footer-hint {
  text-align: center;
  font-size: var(--text-xs);
  color: var(--ink-faint);
}

kbd {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-default);
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  margin: 0 2px;
}

.review-actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
}

.rv-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border-default);
  border-radius: 11px;
  padding: 10px 20px;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  cursor: pointer;
  transition:
    transform var(--dur-spring) var(--ease-spring-snappy),
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    color 0.18s var(--ease-decel),
    box-shadow 0.22s var(--ease-decel);
}

.rv-btn:hover {
  transform: translateY(-1px);
}

.rv-btn:active {
  transform: scale(0.95);
  transition-duration: var(--dur-press);
}

.rv-btn:not(.flip) {
  flex-direction: column;
  gap: 3px;
  padding: 8px 12px;
}

.rv-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

.rv-btn.hard {
  background: var(--amber-soft);
  border-color: var(--amber-border);
  color: var(--amber);
}

.rv-btn.easy {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.rv-btn.unknown {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.rv-btn.unknown:hover {
  background: var(--danger);
  border-color: transparent;
  color: #fff;
}

.rv-btn.unknown:hover kbd {
  background: rgba(255, 255, 255, 0.2);
  border-color: transparent;
  color: #fff;
}

.rv-btn.known {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

.rv-btn.known:hover {
  background: var(--sage);
  border-color: transparent;
  color: #fff;
}

.rv-btn.known:hover kbd {
  background: rgba(255, 255, 255, 0.2);
  border-color: transparent;
  color: #fff;
}

.rv-btn.flip {
  background: var(--bg-elevated);
  color: var(--ink-primary);
  box-shadow: var(--shadow-xs);
}

.rv-btn.flip:hover {
  border-color: var(--border-strong);
}

.review-done {
  margin-top: 16px;
  padding: 40px 36px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}

.done-badge {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: var(--sage-soft);
  color: var(--sage);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  animation:
    motion-badge-pop var(--dur-spring-bouncy) var(--ease-spring-bouncy),
    motion-breath-float var(--dur-breath-slow) var(--ease-breath) 0.5s infinite;
}

.done-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  color: var(--ink-primary);
}

.done-stat {
  color: var(--ink-muted);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  margin-bottom: 6px;
}

.done-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
