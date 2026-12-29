import { app } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  isValidCustomFontRawId,
  MAX_CUSTOM_FONT_BYTES,
  SUPPORTED_FONT_EXTENSIONS,
  type CustomFontImportResult,
  type CustomFontMeta,
  type SupportedFontFormat
} from '@shared/fonts'

interface StoredFontRecord extends CustomFontMeta {
  fileName: string
  sha256: string
}

interface StoredFontManifest {
  version: 1
  fonts: StoredFontRecord[]
}

export interface ParsedOpenTypeMetadata {
  familyName?: string
  subfamilyName?: string
  isVariable: boolean
}

const SUPPORTED_EXT_SET = new Set<string>(SUPPORTED_FONT_EXTENSIONS)

function fontsDir(): string {
  return join(app.getPath('userData'), 'fonts')
}

function manifestPath(): string {
  return join(fontsDir(), 'manifest.json')
}

function toPublicMeta(record: StoredFontRecord): CustomFontMeta {
  return {
    id: record.id,
    name: record.name,
    format: record.format,
    sizeBytes: record.sizeBytes,
    isVariable: Boolean(record.isVariable),
    createdAt: record.createdAt
  }
}

function normalizeExt(filePath: string): SupportedFontFormat | null {
  const ext = extname(filePath).replace(/^\./, '').toLowerCase()
  return SUPPORTED_EXT_SET.has(ext) ? (ext as SupportedFontFormat) : null
}

/** 校验字体文件头部魔数并识别真实字体格式 */
export function detectFontFormatFromBuffer(buf: Buffer): SupportedFontFormat | null {
  if (buf.length < 12) return null
  const magic = buf.readUInt32BE(0)
  // TrueType: 0x00010000 或 'true' (0x74727565)
  if (magic === 0x00010000 || magic === 0x74727565) return 'ttf'
  // OpenType CFF: 'OTTO' (0x4F54544F)
  if (magic === 0x4f54544f) return 'otf'
  // WOFF: 'wOFF' (0x774F4646)
  if (magic === 0x774f4646) return 'woff'
  // WOFF2: 'wOF2' (0x774F4632)
  if (magic === 0x774f4632) return 'woff2'
  return null
}

function decodeUtf16Be(slice: Buffer): string {
  const len = slice.length - (slice.length % 2)
  let out = ''
  for (let i = 0; i < len; i += 2) {
    out += String.fromCharCode(slice.readUInt16BE(i))
  }
  return out
}

function sanitizeFontName(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    out += code <= 0x1f || code === 0x7f ? ' ' : raw[i]
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 80)
}

/**
 * 轻量零依赖解析 TTF / OTF (sfnt) 的 name 表与 fvar 表。
 * 提取优先中文/英文的字体族名、子字重名及可变字体标记，对畸形文件保持安全不抛错。
 */
export function parseOpenTypeMetadata(buf: Buffer): ParsedOpenTypeMetadata {
  const empty: ParsedOpenTypeMetadata = { isVariable: false }
  if (buf.length < 12) return empty

  const sfntVersion = buf.readUInt32BE(0)
  const isSfnt = sfntVersion === 0x00010000 || sfntVersion === 0x74727565 || sfntVersion === 0x4f54544f
  if (!isSfnt) return empty

  const numTables = Math.min(buf.readUInt16BE(4), 256)
  if (12 + numTables * 16 > buf.length) return empty

  let nameOffset = 0
  let nameLength = 0
  let isVariable = false

  for (let i = 0; i < numTables; i++) {
    const recOffset = 12 + i * 16
    const tag = buf.toString('ascii', recOffset, recOffset + 4)
    if (tag === 'fvar') {
      isVariable = true
    } else if (tag === 'name') {
      nameOffset = buf.readUInt32BE(recOffset + 8)
      nameLength = buf.readUInt32BE(recOffset + 12)
    }
  }

  if (!nameOffset || nameLength < 6 || nameOffset + nameLength > buf.length) {
    return { isVariable }
  }

  const count = buf.readUInt16BE(nameOffset + 2)
  const stringStorageOffset = nameOffset + buf.readUInt16BE(nameOffset + 4)
  if (stringStorageOffset > nameOffset + nameLength) {
    return { isVariable }
  }

  const maxRecords = Math.min(count, Math.floor((nameLength - 6) / 12), 512)

  let bestFamily: { score: number; text: string } | null = null
  let bestSubfamily: { score: number; text: string } | null = null

  for (let i = 0; i < maxRecords; i++) {
    const rec = nameOffset + 6 + i * 12
    const platformId = buf.readUInt16BE(rec)
    const encodingId = buf.readUInt16BE(rec + 2)
    const languageId = buf.readUInt16BE(rec + 4)
    const nameId = buf.readUInt16BE(rec + 6)
    const length = buf.readUInt16BE(rec + 8)
    const strOffset = buf.readUInt16BE(rec + 10)

    const isFamilyField = nameId === 16 || nameId === 1 || nameId === 4
    const isSubfamilyField = nameId === 17 || nameId === 2
    if (!isFamilyField && !isSubfamilyField) continue

    const absStart = stringStorageOffset + strOffset
    const absEnd = absStart + length
    if (length === 0 || absEnd > nameOffset + nameLength || absEnd > buf.length) continue

    const slice = buf.subarray(absStart, absEnd)
    let decoded = ''
    let langScore = 0

    if (platformId === 3 && (encodingId === 1 || encodingId === 10)) {
      decoded = decodeUtf16Be(slice)
      if (languageId === 0x0804) langScore = 40 // zh-CN
      else if (languageId === 0x0404 || languageId === 0x0c04 || languageId === 0x1004) langScore = 32 // zh-TW/HK/SG
      else if (languageId === 0x0409) langScore = 24 // en-US
      else langScore = 12
    } else if (platformId === 0) {
      decoded = decodeUtf16Be(slice)
      langScore = 18
    } else if (platformId === 1 && encodingId === 0) {
      decoded = slice.toString('latin1')
      langScore = languageId === 0 ? 20 : 8
    } else {
      continue
    }

    const clean = sanitizeFontName(decoded)
    if (!clean) continue

    if (isFamilyField) {
      const idBonus = nameId === 16 ? 6 : nameId === 1 ? 4 : 1
      const score = langScore + idBonus
      if (!bestFamily || score > bestFamily.score) {
        bestFamily = { score, text: clean }
      }
    } else {
      const idBonus = nameId === 17 ? 4 : 2
      const score = langScore + idBonus
      if (!bestSubfamily || score > bestSubfamily.score) {
        bestSubfamily = { score, text: clean }
      }
    }
  }

  return {
    familyName: bestFamily?.text,
    subfamilyName: bestSubfamily?.text,
    isVariable
  }
}

/** 当字体元数据缺失或为 WOFF/WOFF2 时，从文件名推导友好显示名 */
export function deriveFallbackFontName(filePath: string): string {
  const base = basename(filePath, extname(filePath))
  const cleaned = sanitizeFontName(base.replace(/[_]+/g, ' ').replace(/\s*-\s*/g, ' '))
  return cleaned || '自定义字体'
}

function dedupeFontName(
  preferred: string,
  subfamily: string | undefined,
  fallbackFileName: string,
  existingNames: Set<string>
): string {
  const taken = (candidate: string): boolean => existingNames.has(candidate.toLowerCase())

  if (!taken(preferred)) return preferred

  const cleanSub = subfamily?.trim()
  if (cleanSub && cleanSub.toLowerCase() !== 'regular') {
    const withSub = sanitizeFontName(`${preferred} ${cleanSub}`)
    if (withSub && !taken(withSub)) return withSub
  }

  if (fallbackFileName && !taken(fallbackFileName)) {
    return fallbackFileName
  }

  let seq = 2
  while (taken(`${preferred} (${seq})`)) seq++
  return `${preferred} (${seq})`
}

function readManifestRecords(): StoredFontRecord[] {
  const path = manifestPath()
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<StoredFontManifest>
    if (!Array.isArray(parsed.fonts)) return []
    const dir = fontsDir()
    const valid: StoredFontRecord[] = []
    let dirty = false
    for (const item of parsed.fonts) {
      if (
        !item ||
        !isValidCustomFontRawId(item.id) ||
        typeof item.name !== 'string' ||
        typeof item.fileName !== 'string' ||
        !SUPPORTED_EXT_SET.has(item.format)
      ) {
        dirty = true
        continue
      }
      const safeFile = basename(item.fileName)
      const fullPath = join(dir, safeFile)
      if (!existsSync(fullPath)) {
        dirty = true
        continue
      }
      valid.push({
        id: item.id,
        name: sanitizeFontName(item.name) || '自定义字体',
        format: item.format,
        sizeBytes: typeof item.sizeBytes === 'number' && item.sizeBytes > 0 ? item.sizeBytes : 0,
        isVariable: Boolean(item.isVariable),
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        fileName: safeFile,
        sha256: typeof item.sha256 === 'string' ? item.sha256 : ''
      })
    }
    if (dirty) {
      writeManifestRecords(valid)
    }
    return valid
  } catch (err) {
    console.error('[fonts] 读取自定义字体清单失败:', err)
    return []
  }
}

function writeManifestRecords(records: StoredFontRecord[]): void {
  const dir = fontsDir()
  mkdirSync(dir, { recursive: true })
  const target = manifestPath()
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
  const payload = JSON.stringify({ version: 1, fonts: records } satisfies StoredFontManifest, null, 2)
  writeFileSync(tmp, payload, 'utf-8')
  try {
    renameSync(tmp, target)
  } catch {
    writeFileSync(target, payload, 'utf-8')
    rmSync(tmp, { force: true })
  }
}

function generateFontId(): string {
  return `f${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
}

export function listCustomFonts(): CustomFontMeta[] {
  return readManifestRecords().map(toPublicMeta)
}

export function importCustomFonts(filePaths: string[]): CustomFontImportResult {
  const result: CustomFontImportResult = {
    imported: [],
    duplicateIds: [],
    errors: []
  }
  if (!Array.isArray(filePaths) || filePaths.length === 0) return result

  const records = readManifestRecords()
  const existingByHash = new Map<string, StoredFontRecord>()
  const existingNames = new Set<string>()
  for (const r of records) {
    if (r.sha256) existingByHash.set(r.sha256, r)
    existingNames.add(r.name.toLowerCase())
  }

  const dir = fontsDir()
  mkdirSync(dir, { recursive: true })
  let changed = false

  for (const rawPath of filePaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    const fileLabel = basename(rawPath) || rawPath

    const extFormat = normalizeExt(rawPath)
    if (!extFormat) {
      result.errors.push(`${fileLabel}：仅支持 .ttf / .otf / .woff2 / .woff 字体文件`)
      continue
    }

    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(rawPath)
    } catch {
      result.errors.push(`${fileLabel}：无法读取文件，请确认文件存在且有访问权限`)
      continue
    }

    if (!stat.isFile()) {
      result.errors.push(`${fileLabel}：不是有效的字体文件`)
      continue
    }
    if (stat.size <= 0) {
      result.errors.push(`${fileLabel}：文件内容为空`)
      continue
    }
    if (stat.size > MAX_CUSTOM_FONT_BYTES) {
      result.errors.push(`${fileLabel}：文件超过 64 MB 限制`)
      continue
    }

    let buf: Buffer
    try {
      buf = readFileSync(rawPath)
    } catch {
      result.errors.push(`${fileLabel}：读取文件内容失败`)
      continue
    }

    const detectedFormat = detectFontFormatFromBuffer(buf)
    if (!detectedFormat) {
      result.errors.push(`${fileLabel}：文件已损坏或不是有效的 TTF / OTF / WOFF / WOFF2 字体`)
      continue
    }

    // 防止把 WOFF 改名为 TTF 或反之（允许 TTF 与 OTF 互用 sfnt 容器）
    const isSfntExt = extFormat === 'ttf' || extFormat === 'otf'
    const isSfntMagic = detectedFormat === 'ttf' || detectedFormat === 'otf'
    if (isSfntExt !== isSfntMagic || (!isSfntExt && extFormat !== detectedFormat)) {
      result.errors.push(`${fileLabel}：文件扩展名与实际字体格式（${detectedFormat.toUpperCase()}）不匹配`)
      continue
    }

    const sha256 = createHash('sha256').update(buf).digest('hex')
    const duplicate = existingByHash.get(sha256)
    if (duplicate) {
      if (!result.duplicateIds.includes(duplicate.id)) {
        result.duplicateIds.push(duplicate.id)
      }
      continue
    }

    const meta = parseOpenTypeMetadata(buf)
    const fallbackName = deriveFallbackFontName(rawPath)
    const displayName = dedupeFontName(
      meta.familyName || fallbackName,
      meta.subfamilyName,
      fallbackName,
      existingNames
    )

    const id = generateFontId()
    const fileName = `${id}.${detectedFormat}`
    const destPath = join(dir, fileName)

    try {
      writeFileSync(destPath, buf)
    } catch {
      result.errors.push(`${fileLabel}：保存字体文件失败，请稍后重试`)
      continue
    }

    const record: StoredFontRecord = {
      id,
      name: displayName,
      format: detectedFormat,
      sizeBytes: buf.length,
      isVariable: meta.isVariable,
      createdAt: Date.now(),
      fileName,
      sha256
    }

    records.push(record)
    existingByHash.set(sha256, record)
    existingNames.add(displayName.toLowerCase())
    result.imported.push(toPublicMeta(record))
    changed = true
  }

  if (changed) {
    writeManifestRecords(records)
  }

  return result
}

export function readCustomFontData(id: string): Uint8Array | null {
  if (!isValidCustomFontRawId(id)) return null
  const records = readManifestRecords()
  const matched = records.find((item) => item.id === id)
  if (!matched) return null

  const fullPath = join(fontsDir(), basename(matched.fileName))
  try {
    const buf = readFileSync(fullPath)
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } catch {
    return null
  }
}

export function removeCustomFont(id: string): CustomFontMeta[] {
  if (!isValidCustomFontRawId(id)) return listCustomFonts()
  const records = readManifestRecords()
  const index = records.findIndex((item) => item.id === id)
  if (index < 0) return records.map(toPublicMeta)

  const [removed] = records.splice(index, 1)
  const fullPath = join(fontsDir(), basename(removed.fileName))
  try {
    rmSync(fullPath, { force: true })
  } catch (err) {
    console.warn('[fonts] 删除字体文件失败:', fullPath, err)
  }
  writeManifestRecords(records)
  return records.map(toPublicMeta)
}
