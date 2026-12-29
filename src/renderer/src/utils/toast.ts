import { reactive } from 'vue'

export type ToastTone = 'default' | 'error'

export interface ToastOptions {
  tone?: ToastTone
  durationMs?: number
}

export const DEFAULT_TOAST_DURATION_MS = 2400
export const ERROR_TOAST_DURATION_MS = 6500
const MIN_TOAST_DURATION_MS = 1200
const MAX_DEFAULT_TOAST_DURATION_MS = 4500
export const MAX_TOAST_DURATION_MS = 12000
const HOVER_RESUME_MIN_MS = 1200

interface ToastState {
  show: boolean
  text: string
  tone: ToastTone
  seq: number
  timer: ReturnType<typeof setTimeout> | null
}

export const toastState = reactive<ToastState>({
  show: false,
  text: '',
  tone: 'default',
  seq: 0,
  timer: null
})

let timerStartedAt = 0
let remainingMs = 0
let timerPaused = false

/** 按提示类型与文案长度计算停留时长：错误提示默认 6.5s 起，长报错最高延长至 12s */
export function resolveToastDuration(text: string, options?: ToastOptions): number {
  const custom = options?.durationMs
  if (typeof custom === 'number' && Number.isFinite(custom) && custom > 0) {
    return Math.min(MAX_TOAST_DURATION_MS, Math.max(MIN_TOAST_DURATION_MS, Math.round(custom)))
  }

  const len = text.trim().length
  if (options?.tone === 'error') {
    const extra = Math.max(0, len - 40) * 60
    return Math.min(MAX_TOAST_DURATION_MS, ERROR_TOAST_DURATION_MS + extra)
  }

  const extra = Math.max(0, len - 28) * 45
  return Math.min(MAX_DEFAULT_TOAST_DURATION_MS, DEFAULT_TOAST_DURATION_MS + extra)
}

function clearToastTimer(): void {
  if (toastState.timer) {
    clearTimeout(toastState.timer)
    toastState.timer = null
  }
}

function scheduleDismiss(delayMs: number): void {
  clearToastTimer()
  remainingMs = delayMs
  timerStartedAt = Date.now()
  toastState.timer = setTimeout(() => {
    toastState.timer = null
    timerPaused = false
    remainingMs = 0
    toastState.show = false
  }, delayMs)
}

export function toast(text: string, options?: ToastOptions): void {
  const tone: ToastTone = options?.tone === 'error' ? 'error' : 'default'
  toastState.text = text
  toastState.tone = tone
  toastState.seq += 1
  toastState.show = true
  timerPaused = false
  scheduleDismiss(resolveToastDuration(text, { ...options, tone }))
}

export function dismissToast(): void {
  clearToastTimer()
  timerPaused = false
  remainingMs = 0
  toastState.show = false
}

export function pauseToastTimer(): void {
  if (!toastState.show || timerPaused || !toastState.timer) return
  timerPaused = true
  const elapsed = Date.now() - timerStartedAt
  remainingMs = Math.max(HOVER_RESUME_MIN_MS, remainingMs - elapsed)
  clearToastTimer()
}

export function resumeToastTimer(): void {
  if (!toastState.show || !timerPaused) return
  timerPaused = false
  scheduleDismiss(Math.max(HOVER_RESUME_MIN_MS, remainingMs))
}
