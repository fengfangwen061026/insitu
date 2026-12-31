import { app } from 'electron'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

const CURRENT_USER_DATA_NAME = 'insitu'
const LEGACY_USER_DATA_NAME = 'bilingual-reader'

const USER_DATA_SENTINELS = ['data', 'settings.json', 'commercial.json', 'fonts', 'Local Storage'] as const
const DOC_PATH_FIELDS = ['convertedPdfPath', 'sourcePath'] as const
const SKIPPED_LOCK_ENTRIES = new Set([
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile'
])

export type UserDataMigrationStatus = 'migrated' | 'skipped' | 'none'

function hasAppUserData(dir: string): boolean {
  if (!existsSync(dir)) return false
  return USER_DATA_SENTINELS.some((entry) => existsSync(join(dir, entry)))
}

function remapLegacyPath(value: unknown, legacyDir: string, currentDir: string): string | null {
  if (typeof value !== 'string' || !isAbsolute(value)) return null
  const rel = relative(legacyDir, value)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return join(currentDir, rel)
}

function rewriteMigratedDocPaths(legacyDir: string, currentDir: string): void {
  const dataDir = join(currentDir, 'data')
  const docsDir = join(dataDir, 'docs')
  if (existsSync(docsDir)) {
    for (const file of readdirSync(docsDir)) {
      if (!file.endsWith('.json')) continue
      const filePath = join(docsDir, file)
      try {
        const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const doc = parsed as Record<string, unknown>
        let changed = false
        for (const field of DOC_PATH_FIELDS) {
          const remapped = remapLegacyPath(doc[field], legacyDir, currentDir)
          if (remapped) {
            doc[field] = remapped
            changed = true
          }
        }
        if (changed) {
          writeFileSync(filePath, JSON.stringify(doc, null, 2), 'utf-8')
        }
      } catch (err) {
        console.warn('[migration] failed to rewrite migrated doc paths:', filePath, err)
      }
    }
  }
  rmSync(join(dataDir, 'docs-index.json'), { force: true })
}

/**
 * 将旧版 Electron `userData` 目录（`bilingual-reader`）无缝迁移到新版 `insitu` 目录：
 * - 须在获得单实例锁之后、`app.whenReady()` 之前同步执行，避免多实例竞争与 Chromium 提前打开存储句柄；
 * - 若新目录已存在真实业务数据则跳过，绝不覆盖；
 * - 同文件系统优先 `renameSync` 原子移动，跨设备自动回退 `cpSync`；
 * - 迁移后重写 `data/docs/*.json` 中指向旧目录的 `convertedPdfPath`/`sourcePath`，并清理 `data/docs-index.json` 供启动时重建。
 */
export function migrateLegacyUserData(
  currentUserDataDir: string = app.getPath('userData')
): UserDataMigrationStatus {
  if (basename(currentUserDataDir).toLowerCase() !== CURRENT_USER_DATA_NAME) {
    return 'none'
  }

  const legacyDir = join(dirname(currentUserDataDir), LEGACY_USER_DATA_NAME)
  if (!hasAppUserData(legacyDir)) {
    return 'none'
  }
  if (hasAppUserData(currentUserDataDir)) {
    return 'skipped'
  }

  try {
    let migrated = false
    if (!existsSync(currentUserDataDir)) {
      try {
        renameSync(legacyDir, currentUserDataDir)
        migrated = true
      } catch {
        // 跨分区或目录被并发创建时回退逐项迁移
      }
    }

    if (!migrated) {
      mkdirSync(currentUserDataDir, { recursive: true })
      for (const entry of readdirSync(legacyDir)) {
        if (SKIPPED_LOCK_ENTRIES.has(entry)) continue
        const src = join(legacyDir, entry)
        const dest = join(currentUserDataDir, entry)
        if (existsSync(dest)) continue
        try {
          renameSync(src, dest)
          migrated = true
        } catch {
          cpSync(src, dest, { recursive: true, force: false })
          migrated = true
        }
      }

      try {
        rmdirSync(legacyDir)
      } catch {
        // 旧目录若仍含残留锁文件或跨分区副本，保持静默不中断启动
      }
    }

    if (!migrated) return 'skipped'
    rewriteMigratedDocPaths(legacyDir, currentUserDataDir)
    return 'migrated'
  } catch (err) {
    console.error('[migration] failed to migrate legacy userData:', err)
    return 'skipped'
  }
}
