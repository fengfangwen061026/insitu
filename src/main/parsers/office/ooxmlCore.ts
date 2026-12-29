import JSZip from 'jszip'
import { readFileSync, statSync } from 'node:fs'
import { extname, posix } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { decodeHtmlEntities, mimeForImageExt } from '../rich/htmlTemplate'

export const MAX_EMBEDDED_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_TOTAL_EMBEDDED_BYTES = 40 * 1024 * 1024
const MAX_ZIP_INPUT_BYTES = 150 * 1024 * 1024
const MAX_ZIP_UNPACKED_BYTES = 200 * 1024 * 1024
const MAX_ZIP_ENTRY_BYTES = 30 * 1024 * 1024
const MAX_ZIP_DIRECTORY_BYTES = 16 * 1024 * 1024
const ZIP_END = Buffer.from([0x50, 0x4b, 0x05, 0x06])

function checkZipEntries(data: Buffer): void {
  const invalid = (): never => { throw new Error('压缩文档目录或条目结构异常，无法解析') }
  const end = data.lastIndexOf(ZIP_END)
  if (end < 0 || end + 22 > data.length || end + 22 + data.readUInt16LE(end + 20) !== data.length) invalid()
  const count = data.readUInt16LE(end + 10)
  const centralSize = data.readUInt32LE(end + 12)
  const centralOffset = data.readUInt32LE(end + 16)
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6) || data.readUInt16LE(end + 8) !== count) {
    throw new Error('不支持分卷压缩文档')
  }
  if (count > 20_000 || centralSize > MAX_ZIP_DIRECTORY_BYTES) {
    throw new Error('压缩文档目录过大或条目过多，无法安全解析')
  }
  // 允许带前缀的普通 ZIP；ZIP64 及其偏移扩展不在此安全读取器支持范围内。
  const centralStart = end - centralSize
  const base = centralStart - centralOffset
  if (base < 0 || (end >= 20 && data.readUInt32LE(end - 20) === 0x07064b50)) invalid()

  let total = 0
  let offset = centralStart
  const entries: { method: number; size: number; local: number; start: number; end: number }[] = []
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) invalid()
    const flags = data.readUInt16LE(offset + 8)
    const method = data.readUInt16LE(offset + 10)
    const packed = data.readUInt32LE(offset + 20)
    const size = data.readUInt32LE(offset + 24)
    const local = base + data.readUInt32LE(offset + 42)
    if (flags & 1 || (method !== 0 && method !== 8) || data.readUInt16LE(offset + 34) !== 0) invalid()
    offset += 46 + data.readUInt16LE(offset + 28) + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32)
    if (offset > end || local + 30 > centralStart || data.readUInt32LE(local) !== 0x04034b50) invalid()
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    if (start + packed > centralStart || (method === 0 && packed !== size)) invalid()
    if (size > MAX_ZIP_ENTRY_BYTES) throw new Error('压缩文档中的单个文件超过 30 MB')
    total += size
    if (total > MAX_ZIP_UNPACKED_BYTES) throw new Error('压缩文档解压总量超过 200 MB')
    if (size >= 1024 * 1024 && size / Math.max(1, packed) > 200) {
      throw new Error('压缩文档膨胀率过高，已拒绝解析')
    }
    entries.push({ method, size, local, start, end: start + packed })
  }
  if (offset !== end) invalid()
  entries.sort((a, b) => a.local - b.local)
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].local < entries[i - 1].end) invalid()
  }

  // 目录中的解压尺寸不可信。核对真实流长度时限制每次解压输出，
  // 防止后续交给 JSZip 解压的条目用更小的声明值绕过上限。
  for (const entry of entries) {
    if (entry.method === 0) continue
    try {
      const inflated = inflateRawSync(data.subarray(entry.start, entry.end), { maxOutputLength: Math.max(1, entry.size) })
      if (inflated.length === entry.size) continue
    } catch {
      // 解压超限或内容损坏。
    }
    throw new Error('压缩文档实际解压长度与目录不符或超限')
  }
}

export async function loadSafeZip(input: string | Buffer): Promise<JSZip> {
  if (typeof input === 'string') {
    const stat = statSync(input)
    if (!stat.isFile()) throw new Error('压缩文档必须是普通文件')
    if (stat.size > MAX_ZIP_INPUT_BYTES) throw new Error('压缩文档超过 150 MB，无法安全解析')
  }
  const data = typeof input === 'string' ? readFileSync(input) : input
  if (data.length > MAX_ZIP_INPUT_BYTES) throw new Error('压缩文档超过 150 MB，无法安全解析')
  checkZipEntries(data)
  return JSZip.loadAsync(data).catch(() => { throw new Error('压缩文档结构异常，无法解析') })
}

export interface ImageBudget {
  remaining: number
}

export interface XmlBlock {
  tag: string
  openTag: string
  raw: string
  inner: string
}

/* ============ 基础 XML 解析与 mc:AlternateContent 去重 ============ */

export function xmlAttr(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = tag.match(new RegExp(`(?:^|[\\s<])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? '') : undefined
}

/**
 * 展开 <mc:AlternateContent>，优先保留 <mc:Fallback>（兼容基础形状/文本框）或 <mc:Choice>，
 * 避免 Word/PowerPoint 双份存储同一图形或公式导致重复渲染。
 */
export function resolveAlternateContent(xml: string, prefer: 'choice' | 'fallback' = 'choice'): string {
  if (!xml.includes('AlternateContent')) return xml
  let result = xml
  // 从内向外迭代处理可能存在的嵌套 AlternateContent
  for (let guard = 0; guard < 12 && result.includes('<mc:AlternateContent'); guard++) {
    const blocks = extractTopLevelBlocks(result, ['mc:AlternateContent'])
    if (blocks.length === 0) break
    for (const blk of blocks) {
      const choice = extractTopLevelBlocks(blk.inner, ['mc:Choice'])[0]
      const fallback = extractTopLevelBlocks(blk.inner, ['mc:Fallback'])[0]
      const chosen =
        prefer === 'fallback'
          ? (fallback?.inner ?? choice?.inner ?? '')
          : (choice?.inner ?? fallback?.inner ?? '')
      result = result.replace(blk.raw, () => chosen)
    }
  }
  return result
}

/** 按起止标签顺序提取顶层块（支持同名嵌套标签，如嵌套表格、分组图形、嵌套列表） */
export function extractTopLevelBlocks(xml: string, tagNames: string[]): XmlBlock[] {
  const out: XmlBlock[] = []
  const union = tagNames.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const tokenRe = new RegExp(`<(\\/)?(${union})(?=\\s|\\/|>)([^>]*)>`, 'g')
  let depth = 0
  let currentTag = ''
  let currentOpenTag = ''
  let openStart = -1
  let innerStart = -1

  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(xml)) !== null) {
    const isClose = Boolean(m[1])
    const tag = m[2]
    const attrs = m[3]
    const isSelfClose = !isClose && /\/\s*$/.test(attrs)

    if (depth === 0) {
      if (isClose) continue
      if (isSelfClose) {
        out.push({ tag, openTag: m[0], raw: m[0], inner: '' })
        continue
      }
      depth = 1
      currentTag = tag
      currentOpenTag = m[0]
      openStart = m.index
      innerStart = tokenRe.lastIndex
    } else if (tag === currentTag) {
      if (isClose) {
        depth--
        if (depth === 0) {
          out.push({
            tag: currentTag,
            openTag: currentOpenTag,
            raw: xml.slice(openStart, tokenRe.lastIndex),
            inner: xml.slice(innerStart, m.index)
          })
          currentTag = ''
          currentOpenTag = ''
          openStart = -1
          innerStart = -1
        }
      } else if (!isSelfClose) {
        depth++
      }
    }
  }
  return out
}

export interface RelEntry {
  id: string
  target: string
  type: string
  external: boolean
}

export function parseRelsDetailed(relsXml: string | undefined, baseDir: string): Map<string, RelEntry> {
  const map = new Map<string, RelEntry>()
  if (!relsXml) return map
  const re = /<Relationship\b[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(relsXml))) {
    const id = xmlAttr(m[0], 'Id')
    const rawTarget = xmlAttr(m[0], 'Target')
    const type = xmlAttr(m[0], 'Type') ?? ''
    const external = xmlAttr(m[0], 'TargetMode') === 'External'
    if (!id || !rawTarget) continue
    const target = external
      ? rawTarget
      : rawTarget.startsWith('/')
        ? rawTarget.slice(1)
        : posix.normalize(posix.join(baseDir, rawTarget))
    map.set(id, { id, target, type, external })
  }
  return map
}

export function parseRelsMap(relsXml: string | undefined, baseDir: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const [id, entry] of parseRelsDetailed(relsXml, baseDir)) {
    if (!entry.external) map.set(id, entry.target)
  }
  return map
}

export async function readZipImageDataUri(
  zip: JSZip,
  entryPath: string,
  budget: ImageBudget
): Promise<string | null> {
  if (budget.remaining <= 0) return null
  const mime = mimeForImageExt(extname(entryPath))
  if (!mime) return null
  const file = zip.file(entryPath)
  if (!file) return null
  const buf = await file.async('nodebuffer')
  if (buf.length === 0 || buf.length > MAX_EMBEDDED_IMAGE_BYTES || buf.length > budget.remaining) {
    return null
  }
  budget.remaining -= buf.length
  return `data:${mime};base64,${buf.toString('base64')}`
}

export async function readCoreTitle(zip: JSZip): Promise<string> {
  const coreXml = await zip.file('docProps/core.xml')?.async('string')
  const raw = coreXml?.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1]
  return raw ? decodeHtmlEntities(raw.replace(/<[^>]+>/g, '')).trim() : ''
}

/* ============ OOXML 主题色 (theme1.xml + clrMap + lumMod/lumOff/tint/shade) ============ */

export interface ThemePalette {
  colors: Record<string, string>
  majorFont?: string
  minorFont?: string
}

const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: '#000000',
  lt1: '#ffffff',
  dk2: '#1f2937',
  lt2: '#f3f4f6',
  accent1: '#2563eb',
  accent2: '#dc2626',
  accent3: '#16a34a',
  accent4: '#9333ea',
  accent5: '#0891b2',
  accent6: '#ea580c',
  hlink: '#1d4ed8',
  folHlink: '#6d28d9'
}

const DEFAULT_CLR_MAP: Record<string, string> = {
  bg1: 'lt1',
  tx1: 'dk1',
  bg2: 'lt2',
  tx2: 'dk2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hlink: 'hlink',
  folHlink: 'folHlink'
}

export function parseThemeXml(themeXml: string | undefined): ThemePalette {
  const colors: Record<string, string> = { ...DEFAULT_THEME_COLORS }
  if (!themeXml) return { colors }

  const clrScheme = themeXml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/)?.[1]
  if (clrScheme) {
    const slots = [
      'dk1', 'lt1', 'dk2', 'lt2',
      'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6',
      'hlink', 'folHlink'
    ]
    for (const slot of slots) {
      const slotXml = clrScheme.match(new RegExp(`<a:${slot}\\b[^>]*>([\\s\\S]*?)<\\/a:${slot}>`))?.[1]
      if (!slotXml) continue
      const srgb = slotXml.match(/<a:srgbClr\b[^>]*val="([0-9A-Fa-f]{6})"/)?.[1]
      const sys = slotXml.match(/<a:sysClr\b[^>]*lastClr="([0-9A-Fa-f]{6})"/)?.[1]
      const hex = srgb ?? sys
      if (hex) colors[slot] = `#${hex.toLowerCase()}`
    }
  }

  const majorFont = themeXml.match(/<a:majorFont\b[^>]*>[\s\S]*?<a:latin\b[^>]*typeface="([^"]+)"/)?.[1]
  const minorFont = themeXml.match(/<a:minorFont\b[^>]*>[\s\S]*?<a:latin\b[^>]*typeface="([^"]+)"/)?.[1]
  return { colors, majorFont, minorFont }
}

export function parseColorMap(xml: string | undefined): Record<string, string> {
  const map: Record<string, string> = { ...DEFAULT_CLR_MAP }
  if (!xml) return map
  const tag = xml.match(/<p:clrMap\b[^>]*>/)?.[0] ?? xml.match(/<a:overrideClrMapping\b[^>]*>/)?.[0]
  if (!tag) return map
  for (const key of Object.keys(DEFAULT_CLR_MAP)) {
    const v = xmlAttr(tag, key)
    if (v) map[key] = v
  }
  return map
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '')
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  )
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6
  else if (max === gn) h = ((bn - rn) / d + 2) / 6
  else h = ((rn - gn) / d + 4) / 6
  return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue2rgb = (t: number): number => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [clampByte(hue2rgb(h + 1 / 3) * 255), clampByte(hue2rgb(h) * 255), clampByte(hue2rgb(h - 1 / 3) * 255)]
}

/** 按 OOXML 规范应用 tint / shade / lumMod / lumOff / alpha 色彩变换 */
function applyColorTransforms(baseHex: string, colorInnerXml: string): string {
  let [r, g, b] = hexToRgb(baseHex)

  const tintRaw = colorInnerXml.match(/<a:tint\b[^>]*val="(\d+)"/)?.[1]
  if (tintRaw) {
    const t = Number(tintRaw) / 100000
    r = r * t + 255 * (1 - t)
    g = g * t + 255 * (1 - t)
    b = b * t + 255 * (1 - t)
  }

  const shadeRaw = colorInnerXml.match(/<a:shade\b[^>]*val="(\d+)"/)?.[1]
  if (shadeRaw) {
    const s = Number(shadeRaw) / 100000
    r *= s
    g *= s
    b *= s
  }

  const lumModRaw = colorInnerXml.match(/<a:lumMod\b[^>]*val="(\d+)"/)?.[1]
  const lumOffRaw = colorInnerXml.match(/<a:lumOff\b[^>]*val="(-?\d+)"/)?.[1]
  if (lumModRaw || lumOffRaw) {
    const [h, s, l0] = rgbToHsl(r, g, b)
    let l = l0
    if (lumModRaw) l *= Number(lumModRaw) / 100000
    if (lumOffRaw) l += Number(lumOffRaw) / 100000
    l = Math.max(0, Math.min(1, l))
    ;[r, g, b] = hslToRgb(h, s, l)
  }

  const alphaRaw = colorInnerXml.match(/<a:alpha\b[^>]*val="(\d+)"/)?.[1]
  if (alphaRaw) {
    const a = Math.max(0, Math.min(1, Number(alphaRaw) / 100000))
    if (a < 0.99) {
      return `rgba(${clampByte(r)},${clampByte(g)},${clampByte(b)},${a.toFixed(2)})`
    }
  }
  return rgbToHex(r, g, b)
}

/** 从一段包含 <a:srgbClr> / <a:schemeClr> / <a:sysClr> 的 XML 中解析出 CSS 颜色 */
export function resolveDrawingColor(
  xml: string | undefined,
  theme: ThemePalette,
  clrMap: Record<string, string> = DEFAULT_CLR_MAP
): string | null {
  if (!xml) return null
  const blocks = extractTopLevelBlocks(xml, ['a:srgbClr', 'a:schemeClr', 'a:sysClr'])
  const blk = blocks[0]
  if (!blk) return null

  let baseHex: string | null = null
  if (blk.tag === 'a:srgbClr') {
    const val = xmlAttr(blk.openTag, 'val')
    if (val && /^[0-9A-Fa-f]{6}$/.test(val)) baseHex = `#${val.toLowerCase()}`
  } else if (blk.tag === 'a:sysClr') {
    const last = xmlAttr(blk.openTag, 'lastClr')
    if (last && /^[0-9A-Fa-f]{6}$/.test(last)) baseHex = `#${last.toLowerCase()}`
  } else if (blk.tag === 'a:schemeClr') {
    const val = xmlAttr(blk.openTag, 'val')
    if (val) {
      const mapped = clrMap[val] ?? val
      baseHex = theme.colors[mapped] ?? theme.colors[val] ?? null
    }
  }

  if (!baseHex) return null
  return blk.inner ? applyColorTransforms(baseHex, blk.inner) : baseHex
}

/** 判断颜色偏暗（用于在深色背景上自动保障前景对比度） */
export function isDarkHexColor(cssColor: string | null | undefined): boolean {
  if (!cssColor || !cssColor.startsWith('#') || cssColor.length < 7) return false
  const [r, g, b] = hexToRgb(cssColor)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance < 0.45
}

/** 将 Word themeColor 名称（如 accent1 / dark1 / light1）解析为 hex 颜色 */
export function resolveWordThemeColor(
  themeColor: string | undefined,
  theme: ThemePalette,
  themeTint?: string,
  themeShade?: string
): string | null {
  if (!themeColor) return null
  const alias: Record<string, string> = {
    dark1: 'dk1',
    light1: 'lt1',
    dark2: 'dk2',
    light2: 'lt2',
    text1: 'dk1',
    background1: 'lt1',
    text2: 'dk2',
    background2: 'lt2',
    hyperlink: 'hlink',
    followedHyperlink: 'folHlink'
  }
  const slot = alias[themeColor] ?? themeColor
  const base = theme.colors[slot]
  if (!base) return null
  let [r, g, b] = hexToRgb(base)
  if (themeTint && /^[0-9A-Fa-f]{2}$/.test(themeTint)) {
    const t = parseInt(themeTint, 16) / 255
    r = r * t + 255 * (1 - t)
    g = g * t + 255 * (1 - t)
    b = b * t + 255 * (1 - t)
  }
  if (themeShade && /^[0-9A-Fa-f]{2}$/.test(themeShade)) {
    const s = parseInt(themeShade, 16) / 255
    r *= s
    g *= s
    b *= s
  }
  return rgbToHex(r, g, b)
}
