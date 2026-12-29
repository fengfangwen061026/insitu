import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MAX_ENTRIES = 20_000
const FLUSH_DEBOUNCE_MS = 200
const cachePath = (): string => join(app.getPath('userData'), 'data', 'translation-cache.json')

interface CacheEntry {
  value: string
  lastUsedAt: number
}

const memoryCaches = new Map<string, Map<string, CacheEntry>>()
const pendingFlushes = new Map<string, ReturnType<typeof setTimeout>>()
let quitHooked = false

function readCache(path: string): Map<string, CacheEntry> {
  const map = new Map<string, CacheEntry>()
  try {
    if (!existsSync(path)) return map
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, CacheEntry>
    Object.entries(parsed)
      .filter(([, entry]) => entry && typeof entry.value === 'string')
      .sort(([, a], [, b]) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0))
      .forEach(([key, entry]) => map.set(key, entry))
  } catch (err) {
    console.warn('[translation-cache] 读取缓存失败:', err)
  }
  return map
}

function getCache(path = cachePath()): Map<string, CacheEntry> {
  let cache = memoryCaches.get(path)
  if (!cache) {
    cache = readCache(path)
    memoryCaches.set(path, cache)
  }
  return cache
}

function writeCache(path: string, cache: Map<string, CacheEntry>): void {
  const tmp = `${path}.tmp.${process.pid}`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(cache)), 'utf8')
    renameSync(tmp, path)
  } finally {
    try { unlinkSync(tmp) } catch { /* 临时文件可能已被 rename */ }
  }
}

function flushCache(path: string): void {
  const timer = pendingFlushes.get(path)
  if (timer) {
    clearTimeout(timer)
    pendingFlushes.delete(path)
  }
  const cache = memoryCaches.get(path)
  if (!cache) return
  try {
    writeCache(path, cache)
  } catch (err) {
    console.warn('[translation-cache] 写入缓存失败:', err)
  }
}

function scheduleFlush(path: string): void {
  if (!quitHooked && typeof (app as { on?: unknown })?.on === 'function') {
    quitHooked = true
    app.on('will-quit', () => {
      for (const pendingPath of [...pendingFlushes.keys()]) {
        flushCache(pendingPath)
      }
    })
  }
  if (pendingFlushes.has(path)) return
  const timer = setTimeout(() => {
    pendingFlushes.delete(path)
    flushCache(path)
  }, FLUSH_DEBOUNCE_MS)
  timer.unref?.()
  pendingFlushes.set(path, timer)
}

export function normalizeCacheText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim()
}

/** 计算与指定原文相关的术语表指纹（忽略未传入翻译 prompt 的 note 字段，且按原文过滤无关术语以支持跨文档复用） */
export function glossaryHash(
  keyTerms: readonly { en: string; zh: string; note?: string }[],
  sourceText?: string
): string {
  const normalizedSource = sourceText === undefined ? undefined : normalizeCacheText(sourceText).toLocaleLowerCase()
  const canonical = [...new Set(
    keyTerms
      .map((term) => ({ en: term.en.trim().toLocaleLowerCase(), zh: term.zh.trim() }))
      .filter((term) => term.en && term.zh && (normalizedSource === undefined || normalizedSource.includes(term.en)))
      .map((term) => `${term.en}=${term.zh}`)
  )]
    .sort()
    .join('\n')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export function translationCacheKey(en: string, style: string, termsHash: string, customPrompt = ''): string {
  const normalizedEn = normalizeCacheText(en)
  const normalizedCustom = customPrompt.trim()
  const keyMaterial = normalizedCustom
    ? `${normalizedEn}\n${style}\n${termsHash}\n${normalizedCustom}`
    : `${normalizedEn}\n${style}\n${termsHash}`
  return createHash('sha256').update(keyMaterial, 'utf8').digest('hex')
}

export function getCachedTranslation(
  en: string,
  style: string,
  termsHash: string,
  customPrompt = ''
): string | undefined {
  const cache = getCache()
  const key = translationCacheKey(en, style, termsHash, customPrompt)
  const entry = cache.get(key)
  if (!entry || typeof entry.value !== 'string') return undefined
  entry.lastUsedAt = Date.now()
  cache.delete(key)
  cache.set(key, entry)
  return entry.value
}

export function setCachedTranslation(
  en: string,
  style: string,
  termsHash: string,
  value: string,
  customPrompt = ''
): void {
  const path = cachePath()
  const cache = getCache(path)
  const key = translationCacheKey(en, style, termsHash, customPrompt)
  cache.delete(key)
  cache.set(key, { value, lastUsedAt: Date.now() })
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  scheduleFlush(path)
}
