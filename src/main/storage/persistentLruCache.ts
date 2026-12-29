import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const FLUSH_DEBOUNCE_MS = 200

type StoredEntry<T extends object> = T & { lastUsedAt: number }

export interface PersistentLruCacheOptions<T extends object> {
  fileName: string
  maxEntries: number
  logTag: string
  isValid: (entry: Partial<T>) => boolean
}

export interface PersistentLruCache<T extends object> {
  get: (key: string) => T | undefined
  set: (key: string, entry: T) => void
}

interface FlushSlot {
  timer: ReturnType<typeof setTimeout> | null
  writing: boolean
  version: number
  committedVersion: number
  cache: ReadonlyMap<string, unknown>
  logTag: string
}

const flushSlots = new Map<string, FlushSlot>()
let quitHooked = false
let tmpSeq = 0

function nextTmpPath(path: string): string {
  return `${path}.tmp.${process.pid}.${++tmpSeq}`
}

function writeCacheSync(path: string, cache: ReadonlyMap<string, unknown>): void {
  const tmp = nextTmpPath(path)
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(cache)), 'utf8')
    renameSync(tmp, path)
  } finally {
    try { unlinkSync(tmp) } catch { /* 临时文件可能已被 rename */ }
  }
}

async function flushAsync(path: string): Promise<void> {
  const slot = flushSlots.get(path)
  if (!slot || slot.writing || slot.committedVersion >= slot.version) return
  slot.writing = true
  try {
    while (slot.committedVersion < slot.version) {
      const targetVersion = slot.version
      const payload = JSON.stringify(Object.fromEntries(slot.cache))
      const tmp = nextTmpPath(path)
      try {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(tmp, payload, 'utf8')
        // 在主线程同步校验版本并原子 rename，防止退出同步兜底后被滞后异步旧快照覆盖
        if (targetVersion > slot.committedVersion) {
          renameSync(tmp, path)
          slot.committedVersion = targetVersion
        }
      } finally {
        await unlink(tmp).catch(() => {})
      }
    }
  } catch (err) {
    console.warn(`[${slot.logTag}] 写入缓存失败:`, err)
  } finally {
    slot.writing = false
    if (slot.committedVersion >= slot.version) {
      flushSlots.delete(path)
    }
  }
}

function flushSync(path: string): void {
  const slot = flushSlots.get(path)
  if (!slot) return
  if (slot.timer) {
    clearTimeout(slot.timer)
    slot.timer = null
  }
  if (slot.committedVersion >= slot.version) {
    if (!slot.writing) flushSlots.delete(path)
    return
  }
  const targetVersion = slot.version
  try {
    writeCacheSync(path, slot.cache)
    slot.committedVersion = targetVersion
  } catch (err) {
    console.warn(`[${slot.logTag}] 写入缓存失败:`, err)
  }
  if (!slot.writing && slot.committedVersion >= slot.version) {
    flushSlots.delete(path)
  }
}

function scheduleFlush(path: string, cache: ReadonlyMap<string, unknown>, logTag: string): void {
  if (!quitHooked && typeof (app as { on?: unknown })?.on === 'function') {
    quitHooked = true
    app.on('will-quit', () => {
      for (const pendingPath of [...flushSlots.keys()]) {
        flushSync(pendingPath)
      }
    })
  }
  let slot = flushSlots.get(path)
  if (!slot) {
    slot = { timer: null, writing: false, version: 1, committedVersion: 0, cache, logTag }
    flushSlots.set(path, slot)
  } else {
    slot.cache = cache
    slot.version++
  }
  if (slot.writing || slot.timer) return
  const timer = setTimeout(() => {
    slot.timer = null
    void flushAsync(path)
  }, FLUSH_DEBOUNCE_MS)
  timer.unref?.()
  slot.timer = timer
}

/** 创建带防抖落盘与退出刷新的本地持久化 LRU JSON 缓存 */
export function createPersistentLruCache<T extends object>(
  options: PersistentLruCacheOptions<T>
): PersistentLruCache<T> {
  const { fileName, maxEntries, logTag, isValid } = options
  const memoryCaches = new Map<string, Map<string, StoredEntry<T>>>()
  const cachePath = (): string => join(app.getPath('userData'), 'data', fileName)

  function readCache(path: string): Map<string, StoredEntry<T>> {
    const map = new Map<string, StoredEntry<T>>()
    try {
      if (!existsSync(path)) return map
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      Object.entries(parsed)
        .filter((pair): pair is [string, StoredEntry<T>] => {
          const entry = pair[1]
          return Boolean(entry) && typeof entry === 'object' && isValid(entry as Partial<T>)
        })
        .sort(([, a], [, b]) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0))
        .forEach(([key, entry]) => map.set(key, entry))
    } catch (err) {
      console.warn(`[${logTag}] 读取缓存失败:`, err)
    }
    return map
  }

  function getCache(path: string): Map<string, StoredEntry<T>> {
    let cache = memoryCaches.get(path)
    if (!cache) {
      cache = readCache(path)
      memoryCaches.set(path, cache)
    }
    return cache
  }

  return {
    get(key: string): T | undefined {
      const cache = getCache(cachePath())
      const entry = cache.get(key)
      if (!entry) return undefined
      entry.lastUsedAt = Date.now()
      cache.delete(key)
      cache.set(key, entry)
      return entry
    },
    set(key: string, entry: T): void {
      const path = cachePath()
      const cache = getCache(path)
      cache.delete(key)
      cache.set(key, { ...entry, lastUsedAt: Date.now() })
      while (cache.size > maxEntries) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      scheduleFlush(path, cache, logTag)
    }
  }
}
