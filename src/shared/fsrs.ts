import type { WordItem } from './types'

export type FsrsRating = 1 | 2 | 3 | 4

type FsrsState = NonNullable<WordItem['fsrsState']>
export type FsrsUpdate = Required<Pick<WordItem,
  'fsrsStability' | 'fsrsDifficulty' | 'fsrsState' | 'fsrsLapses' | 'nextReviewAt' |
  'known' | 'reviewCount' | 'lastReviewedAt'
>>

const MINUTE = 60_000
const DAY = 86_400_000
const MAX_INTERVAL = 36_500
// FSRS-4.5 默认参数、遗忘曲线和 90% 目标记忆率。学习步骤不参与天级间隔计算。
const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755] as const
const DECAY = -0.5
const FACTOR = 19 / 81
const RETENTION = 0.9
const RATINGS = [1, 2, 3, 4] as const
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

function initialDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - W[5] * (rating - 3), 1, 10)
}

function intervalDays(stability: number): number {
  return clamp(Math.round(stability / FACTOR * (Math.pow(RETENTION, 1 / DECAY) - 1)), 1, MAX_INTERVAL)
}

function memory(card: WordItem, rating: FsrsRating, now: number): [stability: number, difficulty: number] {
  const s = card.fsrsStability
  const d = card.fsrsDifficulty
  if (card.fsrsState === 'new' || !s || s <= 0 || !Number.isFinite(s) || !d || !Number.isFinite(d)) {
    return [W[rating - 1], initialDifficulty(rating)]
  }

  const elapsedDays = Math.max(0, Math.floor((now - (card.lastReviewedAt ?? now)) / DAY))
  const recall = Math.pow(1 + FACTOR * elapsedDays / s, DECAY)
  const adjustedDifficulty = d - W[6] * (rating - 3)
  const difficulty = clamp(W[7] * initialDifficulty(3) + (1 - W[7]) * adjustedDifficulty, 1, 10)
  if (rating === 1) {
    const forgotten = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - recall))
    return [clamp(Math.min(s, forgotten), 0.01, MAX_INTERVAL), difficulty]
  }

  const hardPenalty = rating === 2 ? W[15] : 1
  const easyBonus = rating === 4 ? W[16] : 1
  const recalled = s * (1 + Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) *
    (Math.exp(W[10] * (1 - recall)) - 1) * hardPenalty * easyBonus)
  return [clamp(recalled, 0.01, MAX_INTERVAL), difficulty]
}

export function scheduleFsrs(card: WordItem, rating: FsrsRating, now = Date.now()): FsrsUpdate {
  const previousState = card.fsrsState ?? 'new'
  const [stability, difficulty] = memory(card, rating, now)
  const review = previousState === 'review'
  const relearning = previousState === 'relearning' || (review && rating === 1)
  let fsrsState: FsrsState = 'review'
  let delay: number

  if (rating === 1 || (rating === 2 && !review)) {
    fsrsState = relearning ? 'relearning' : 'learning'
    delay = (rating === 1 ? (relearning ? 10 : 1) : (relearning ? 15 : 5)) * MINUTE
  } else {
    let days = intervalDays(stability)
    // 四舍五入后仍保持困难、良好、简单的间隔顺序（封顶时允许相同）。
    if (rating >= 3 && review) days = Math.max(days, intervalDays(memory(card, 2, now)[0]) + 1)
    if (rating === 4) {
      const good = intervalDays(memory(card, 3, now)[0])
      const hard = review ? intervalDays(memory(card, 2, now)[0]) + 1 : 0
      days = Math.max(days, Math.max(good, hard) + 1)
    }
    delay = Math.min(days, MAX_INTERVAL) * DAY
  }

  return {
    fsrsStability: stability,
    fsrsDifficulty: difficulty,
    fsrsState,
    fsrsLapses: (card.fsrsLapses ?? 0) + (review && rating === 1 ? 1 : 0),
    nextReviewAt: now + delay,
    known: rating === 2 ? (card.known ?? false) : rating >= 3,
    reviewCount: (card.reviewCount ?? 0) + 1,
    lastReviewedAt: now
  }
}

export function previewFsrsIntervals(card: WordItem, now = Date.now()): Record<FsrsRating, string> {
  const preview = {} as Record<FsrsRating, string>
  for (const rating of RATINGS) {
    const delay = scheduleFsrs(card, rating, now).nextReviewAt - now
    preview[rating] = delay < DAY ? `${delay / MINUTE}分钟` : `${delay / DAY}天`
  }
  return preview
}

export function buildDueReviewQueue(words: readonly WordItem[], now = Date.now()): WordItem[] {
  const due: WordItem[] = []
  const fresh: WordItem[] = []
  for (const word of words) {
    if (word.nextReviewAt === undefined || !Number.isFinite(word.nextReviewAt)) fresh.push(word)
    else if (word.nextReviewAt <= now) due.push(word)
  }
  due.sort((a, b) => a.nextReviewAt! - b.nextReviewAt!)
  return [...due, ...fresh]
}
