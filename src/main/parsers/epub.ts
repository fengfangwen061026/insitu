import { basename, posix } from 'node:path'
import { loadSafeZip } from './office/ooxmlCore'

/**
 * EPUB 解析：解压 → OPF/spine → 按阅读顺序提取 XHTML 文本层
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  divide: '÷',
  plusmn: '±',
  sect: '§',
  para: '¶',
  shy: ''
}

function normalizeZipPath(baseDir: string, target: string): string {
  if (!target) return ''
  const joined = target.startsWith('/') ? target : baseDir ? posix.join(baseDir, target) : target
  return posix.normalize(joined).replace(/^\/+/, '')
}

function resolveEpubHrefCandidates(baseDir: string, rawHref: string): { decoded: string; raw: string } {
  const withoutFragment = rawHref.split('#')[0].trim()
  if (!withoutFragment) return { decoded: '', raw: '' }
  let decodedHref = withoutFragment
  try {
    decodedHref = decodeURIComponent(withoutFragment)
  } catch {
    // 保留含非法百分号转义的原始路径，避免整个章节被跳过
  }
  return {
    decoded: normalizeZipPath(baseDir, decodedHref),
    raw: normalizeZipPath(baseDir, withoutFragment)
  }
}

export async function extractEpubText(path: string, zipInput?: Awaited<ReturnType<typeof loadSafeZip>>): Promise<{ title: string; paragraphs: string[] }> {
  const zip = zipInput ?? await loadSafeZip(path)

  // 1. container.xml → OPF 路径
  const container = await zip.file('META-INF/container.xml')?.async('string')
  const opfMatch = container?.match(/full-path\s*=\s*(?:"([^"]+)"|'([^']+)')/)
  const rawOpfPath = opfMatch ? decodeEntities(opfMatch[1] ?? opfMatch[2] ?? '') : ''
  if (!rawOpfPath) throw new Error('EPUB 文件结构异常或已损坏，无法导入')
  const opfCandidates = resolveEpubHrefCandidates('', rawOpfPath)
  const opfFile =
    zip.file(opfCandidates.decoded) ??
    (opfCandidates.raw !== opfCandidates.decoded ? zip.file(opfCandidates.raw) : null)
  const opf = await opfFile?.async('string')
  if (!opf || !opfFile) throw new Error('EPUB 文件内容不完整，无法导入')

  // 2. manifest：id → href
  const manifest = new Map<string, string>()
  const itemRe = /<item\b[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = itemRe.exec(opf))) {
    const idMatch = m[0].match(/\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/)
    const hrefMatch = m[0].match(/\shref\s*=\s*(?:"([^"]+)"|'([^']+)')/)
    const id = idMatch?.[1] ?? idMatch?.[2]
    const href = hrefMatch?.[1] ?? hrefMatch?.[2]
    if (id && href) manifest.set(id, decodeEntities(href))
  }

  // 3. spine：阅读顺序
  const spineIds = [...opf.matchAll(/<itemref\b[^>]*\sidref\s*=\s*(?:"([^"]+)"|'([^']+)')/g)].map(
    (x) => x[1] ?? x[2]
  )

  // 4. 标题（兼容带 XML 属性的 <dc:title id="...">）
  const rawTitle = opf.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1]
  const cleanTitle = rawTitle
    ? decodeEntities(rawTitle.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    : ''
  const title = cleanTitle || basename(path)

  // 5. 逐章提取
  const opfDir = posix.dirname(opfFile.name)
  const baseDir = opfDir === '.' ? '' : opfDir
  const paragraphs: string[] = []
  const seenEntries = new Set<string>()
  for (const id of spineIds) {
    const href = manifest.get(id)
    if (!href) continue
    const candidates = resolveEpubHrefCandidates(baseDir, href)
    if (!candidates.decoded && !candidates.raw) continue
    const entry =
      zip.file(candidates.decoded) ??
      (candidates.raw !== candidates.decoded ? zip.file(candidates.raw) : null)
    if (!entry || seenEntries.has(entry.name)) continue
    seenEntries.add(entry.name)
    const html = await entry.async('string')
    for (const paragraph of htmlToParagraphs(html)) paragraphs.push(paragraph)
  }
  if (paragraphs.length === 0) throw new Error('EPUB 未提取到文本')
  return { title, paragraphs }
}

function decodeEntities(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]+));/g, (match, hex?: string, dec?: string, named?: string) => {
    if (hex !== undefined || dec !== undefined) {
      const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        return ''
      }
      return String.fromCodePoint(cp)
    }
    if (named !== undefined) {
      const key = named.toLowerCase()
      if (Object.hasOwn(NAMED_ENTITIES, key)) return NAMED_ENTITIES[key]
    }
    return match
  })
}

function htmlToParagraphs(html: string): string[] {
  const withoutNoise = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const body = withoutNoise.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? withoutNoise
  const blocks = body.split(/<\/?(?:p|div|h[1-6]|li|blockquote|section|article|br|tr)\b[^>]*>/i)
  return blocks
    .map((b) => decodeEntities(b.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())
    .filter((b) => b.length > 0)
}
