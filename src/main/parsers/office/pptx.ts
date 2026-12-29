import type JSZip from 'jszip'
import { basename, posix } from 'node:path'
import {
  decodeHtmlEntities,
  escapeHtml,
  wrapPrintHtml,
  type ParsedRichDocument
} from '../rich/htmlTemplate'
import {
  extractTopLevelBlocks,
  isDarkHexColor,
  loadSafeZip,
  MAX_TOTAL_EMBEDDED_BYTES,
  parseColorMap,
  parseRelsDetailed,
  parseThemeXml,
  readCoreTitle,
  readZipImageDataUri,
  resolveAlternateContent,
  resolveDrawingColor,
  xmlAttr,
  type ImageBudget,
  type RelEntry,
  type ThemePalette
} from './ooxmlCore'

/* ============ 坐标与变换结构（EMU） ============ */

interface EmuBox {
  x: number
  y: number
  cx: number
  cy: number
  rotDeg?: number
}

interface GroupTransform {
  offX: number
  offY: number
  extX: number
  extY: number
  chOffX: number
  chOffY: number
  chExtX: number
  chExtY: number
}

interface TextLevelStyle {
  fontSizePt?: number
  bold?: boolean
  color?: string
  align?: string
}

interface PlaceholderTemplate {
  type?: string
  idx?: string
  box?: EmuBox
  levelStyles: Map<number, TextLevelStyle>
}

interface MasterData {
  theme: ThemePalette
  clrMap: Record<string, string>
  bgCss?: string
  bgDark: boolean
  placeholders: PlaceholderTemplate[]
  titleStyles: Map<number, TextLevelStyle>
  bodyStyles: Map<number, TextLevelStyle>
  otherStyles: Map<number, TextLevelStyle>
}

interface LayoutData {
  master?: MasterData
  bgCss?: string
  bgDark?: boolean
  placeholders: PlaceholderTemplate[]
}

/* ============ 样式与填充解析 ============ */

function parseRawEmuBox(xml: string): EmuBox | undefined {
  // 只匹配当前元素自身的 xfrm，避免误抓子元素
  const xfrmMatch = xml.match(/<(?:a|p):xfrm([^>]*)>([\s\S]*?)<\/(?:a|p):xfrm>/)
  if (!xfrmMatch) return undefined
  const xfrmAttrs = xfrmMatch[1]
  const xfrmInner = xfrmMatch[2]
  const offTag = xfrmInner.match(/<a:off\b[^>]*>/)?.[0]
  const extTag = xfrmInner.match(/<a:ext\b[^>]*>/)?.[0]
  if (!offTag || !extTag) return undefined
  const x = Number(xmlAttr(offTag, 'x'))
  const y = Number(xmlAttr(offTag, 'y'))
  const cx = Number(xmlAttr(extTag, 'cx'))
  const cy = Number(xmlAttr(extTag, 'cy'))
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cx) || !Number.isFinite(cy)) return undefined
  if (cx <= 0 || cy <= 0) return undefined
  const rotRaw = Number(xmlAttr(`<x ${xfrmAttrs}>`, 'rot'))
  const rotDeg = Number.isFinite(rotRaw) && rotRaw !== 0 ? rotRaw / 60000 : undefined
  return { x, y, cx, cy, rotDeg }
}

function parseGroupTransform(grpSpPrXml: string): GroupTransform | null {
  const xfrm = grpSpPrXml.match(/<a:xfrm\b[^>]*>([\s\S]*?)<\/a:xfrm>/)?.[1]
  if (!xfrm) return null
  const offTag = xfrm.match(/<a:off\b[^>]*>/)?.[0]
  const extTag = xfrm.match(/<a:ext\b[^>]*>/)?.[0]
  const chOffTag = xfrm.match(/<a:chOff\b[^>]*>/)?.[0]
  const chExtTag = xfrm.match(/<a:chExt\b[^>]*>/)?.[0]
  if (!offTag || !extTag || !chOffTag || !chExtTag) return null
  const offX = Number(xmlAttr(offTag, 'x'))
  const offY = Number(xmlAttr(offTag, 'y'))
  const extX = Number(xmlAttr(extTag, 'cx'))
  const extY = Number(xmlAttr(extTag, 'cy'))
  const chOffX = Number(xmlAttr(chOffTag, 'x'))
  const chOffY = Number(xmlAttr(chOffTag, 'y'))
  const chExtX = Number(xmlAttr(chExtTag, 'cx'))
  const chExtY = Number(xmlAttr(chExtTag, 'cy'))
  if (
    ![offX, offY, extX, extY, chOffX, chOffY, chExtX, chExtY].every(Number.isFinite) ||
    chExtX <= 0 ||
    chExtY <= 0
  ) {
    return null
  }
  return { offX, offY, extX, extY, chOffX, chOffY, chExtX, chExtY }
}

function applyGroupTransforms(box: EmuBox, chain: GroupTransform[]): EmuBox {
  let { x, y, cx, cy } = box
  for (let i = chain.length - 1; i >= 0; i--) {
    const g = chain[i]
    const sx = g.extX / g.chExtX
    const sy = g.extY / g.chExtY
    x = g.offX + (x - g.chOffX) * sx
    y = g.offY + (y - g.chOffY) * sy
    cx *= sx
    cy *= sy
  }
  return { x, y, cx, cy, rotDeg: box.rotDeg }
}

function resolveFillCss(
  xml: string,
  theme: ThemePalette,
  clrMap: Record<string, string>
): { css?: string; primaryHex?: string } {
  const fillXml = xml
    .replace(/<a:ln(?:L|R|T|B)?\b[^>]*>[\s\S]*?<\/a:ln(?:L|R|T|B)?>/g, '')
    .replace(/<a:effectLst\b[^>]*>[\s\S]*?<\/a:effectLst>/g, '')
  if (extractTopLevelBlocks(fillXml, ['a:noFill']).length) return {}

  const solid = extractTopLevelBlocks(fillXml, ['a:solidFill'])[0]
  if (solid) {
    const c = resolveDrawingColor(solid.inner, theme, clrMap)
    if (c) return { css: c, primaryHex: c }
  }

  const grad = extractTopLevelBlocks(fillXml, ['a:gradFill'])[0]
  if (grad) {
    const stops = extractTopLevelBlocks(grad.inner, ['a:gs'])
      .map((gs) => {
        const pos = Number(xmlAttr(gs.openTag, 'pos') ?? '0') / 1000
        const color = resolveDrawingColor(gs.inner, theme, clrMap)
        return color ? { pos, color } : null
      })
      .filter((s): s is { pos: number; color: string } => s !== null)
      .sort((a, b) => a.pos - b.pos)
    if (stops.length >= 2) {
      const linTag = grad.inner.match(/<a:lin\b[^>]*>/)?.[0]
      const angRaw = linTag ? Number(xmlAttr(linTag, 'ang')) : 5400000 // 默认 90deg（上→下）
      const deg = Number.isFinite(angRaw) ? (angRaw / 60000 + 90) % 360 : 180
      return {
        css: `linear-gradient(${deg.toFixed(0)}deg, ${stops.map((s) => `${s.color} ${s.pos.toFixed(0)}%`).join(', ')})`,
        primaryHex: stops[0].color
      }
    }
  }

  return {}
}

async function resolveBackgroundCss(
  xml: string,
  rels: Map<string, RelEntry>,
  zip: JSZip,
  theme: ThemePalette,
  clrMap: Record<string, string>,
  imgBudget: ImageBudget
): Promise<{ css?: string; isDark?: boolean }> {
  const bg = extractTopLevelBlocks(xml, ['p:bg'])[0]
  if (!bg) return {}

  const bgPr = extractTopLevelBlocks(bg.inner, ['p:bgPr'])[0]
  if (bgPr) {
    const blip = bgPr.inner.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/)?.[1]
    if (blip) {
      const target = rels.get(blip)?.target
      if (target) {
        const uri = await readZipImageDataUri(zip, target, imgBudget)
        if (uri) return { css: `url('${uri}') center / cover no-repeat`, isDark: false }
      }
    }
    const fill = resolveFillCss(bgPr.inner, theme, clrMap)
    if (fill.css) return { css: fill.css, isDark: isDarkHexColor(fill.primaryHex) }
  }

  const bgRef = extractTopLevelBlocks(bg.inner, ['p:bgRef'])[0]
  if (bgRef) {
    const c = resolveDrawingColor(bgRef.inner, theme, clrMap)
    if (c) return { css: c, isDark: isDarkHexColor(c) }
  }
  return {}
}

function parseListStyles(
  xml: string | undefined,
  theme: ThemePalette,
  clrMap: Record<string, string>
): Map<number, TextLevelStyle> {
  const map = new Map<number, TextLevelStyle>()
  if (!xml) return map
  for (let lvl = 1; lvl <= 9; lvl++) {
    const pPr = extractTopLevelBlocks(xml, [`a:lvl${lvl}pPr`])[0]
    if (!pPr) continue
    const alignRaw = xmlAttr(pPr.openTag, 'algn')
    const defRPr = extractTopLevelBlocks(pPr.inner, ['a:defRPr'])[0]
    const szRaw = defRPr ? Number(xmlAttr(defRPr.openTag, 'sz')) : NaN
    const boldAttr = defRPr ? xmlAttr(defRPr.openTag, 'b') : undefined
    const solidFill = defRPr ? extractTopLevelBlocks(defRPr.inner, ['a:solidFill'])[0] : undefined
    const color = solidFill ? (resolveDrawingColor(solidFill.inner, theme, clrMap) ?? undefined) : undefined
    map.set(lvl - 1, {
      fontSizePt: Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 100 : undefined,
      bold: boldAttr === '1' ? true : boldAttr === '0' ? false : undefined,
      color,
      align: mapPptAlign(alignRaw)
    })
  }
  return map
}

function mapPptAlign(algn: string | undefined): string | undefined {
  if (algn === 'ctr') return 'center'
  if (algn === 'r') return 'right'
  if (algn === 'just') return 'justify'
  if (algn === 'l') return 'left'
  return undefined
}

function parsePlaceholders(
  xml: string,
  theme: ThemePalette,
  clrMap: Record<string, string>
): PlaceholderTemplate[] {
  const list: PlaceholderTemplate[] = []
  const spTree = xml.match(/<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/)?.[1] ?? ''
  for (const sp of extractTopLevelBlocks(spTree, ['p:sp'])) {
    const phTag = sp.inner.match(/<p:ph\b[^>]*>/)?.[0]
    if (!phTag) continue
    const type = xmlAttr(phTag, 'type')
    const idx = xmlAttr(phTag, 'idx')
    const spPr = extractTopLevelBlocks(sp.inner, ['p:spPr'])[0]?.inner ?? ''
    const lstStyle = extractTopLevelBlocks(sp.inner, ['a:lstStyle'])[0]?.inner
    list.push({
      type,
      idx,
      box: parseRawEmuBox(spPr),
      levelStyles: parseListStyles(lstStyle, theme, clrMap)
    })
  }
  return list
}

function findMatchingPlaceholder(
  templates: PlaceholderTemplate[],
  type?: string,
  idx?: string
): PlaceholderTemplate | undefined {
  if (idx !== undefined) {
    const byIdx = templates.find((t) => t.idx === idx && (!type || !t.type || t.type === type))
    if (byIdx) return byIdx
    const byIdxOnly = templates.find((t) => t.idx === idx)
    if (byIdxOnly) return byIdxOnly
  }
  if (type) {
    const byType = templates.find((t) => t.type === type)
    if (byType) return byType
    // 常见标题占位符互为回退
    if (type === 'ctrTitle') return templates.find((t) => t.type === 'title')
    if (type === 'subTitle') return templates.find((t) => t.type === 'body')
  }
  return undefined
}

/* ============ 嵌入图表（ppt/charts/chart*.xml）SVG 渲染 ============ */

async function renderPptxChart(
  zip: JSZip,
  chartPath: string,
  theme: ThemePalette
): Promise<{ html: string; texts: string[] } | null> {
  const xml = await zip.file(chartPath)?.async('string')
  if (!xml) return null

  const texts: string[] = []
  const titleBlock = extractTopLevelBlocks(xml, ['c:title'])[0]
  const chartTitle = titleBlock
    ? [...titleBlock.inner.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
        .map((m) => decodeHtmlEntities(m[1]))
        .join('')
        .trim()
    : ''
  if (chartTitle) texts.push(chartTitle)

  const seriesBlocks = extractTopLevelBlocks(xml, ['c:ser'])
  if (seriesBlocks.length === 0) return null

  const extractCacheValues = (xmlFragment: string): string[] => {
    const pts = extractTopLevelBlocks(xmlFragment, ['c:pt'])
    if (pts.length > 0) {
      const pairs = pts.map((pt) => ({
        idx: Number(xmlAttr(pt.openTag, 'idx') ?? '0'),
        val: decodeHtmlEntities(pt.inner.match(/<c:v\b[^>]*>([\s\S]*?)<\/c:v>/)?.[1] ?? '').trim()
      }))
      pairs.sort((a, b) => a.idx - b.idx)
      return pairs.map((p) => p.val)
    }
    return [...xmlFragment.matchAll(/<c:v\b[^>]*>([\s\S]*?)<\/c:v>/g)].map((m) => decodeHtmlEntities(m[1]).trim())
  }

  interface ChartSeries {
    name: string
    categories: string[]
    values: number[]
    rawValues: string[]
  }

  const parsedSeries: ChartSeries[] = []
  for (let sIdx = 0; sIdx < seriesBlocks.length; sIdx++) {
    const ser = seriesBlocks[sIdx].inner
    const txBlk = extractTopLevelBlocks(ser, ['c:tx'])[0]
    const name =
      (txBlk ? extractCacheValues(txBlk.inner)[0] : '') ||
      txBlk?.inner.match(/<c:v\b[^>]*>([\s\S]*?)<\/c:v>/)?.[1]?.trim() ||
      `Series ${sIdx + 1}`
    const catBlk = extractTopLevelBlocks(ser, ['c:cat', 'c:xVal'])[0]
    const valBlk = extractTopLevelBlocks(ser, ['c:val', 'c:yVal'])[0]
    const categories = catBlk ? extractCacheValues(catBlk.inner) : []
    const rawValues = valBlk ? extractCacheValues(valBlk.inner) : []
    const values = rawValues.map((v) => Number(v))
    if (rawValues.length > 0) {
      parsedSeries.push({ name, categories, values, rawValues })
    }
  }

  if (parsedSeries.length === 0) return null

  const categories = parsedSeries[0].categories.length
    ? parsedSeries[0].categories
    : parsedSeries[0].rawValues.map((_, i) => `#${i + 1}`)

  for (const s of parsedSeries) {
    const pairs = categories.map((cat, i) => `${cat}: ${s.rawValues[i] ?? ''}`).filter(Boolean)
    if (pairs.length) texts.push(`${s.name} — ${pairs.join(', ')}`)
  }

  const palette = [
    theme.colors.accent1 ?? '#2563eb',
    theme.colors.accent2 ?? '#dc2626',
    theme.colors.accent3 ?? '#16a34a',
    theme.colors.accent4 ?? '#9333ea',
    theme.colors.accent5 ?? '#0891b2',
    theme.colors.accent6 ?? '#ea580c'
  ]

  // 数值型且条目数适中（<= 12 类别）时生成矢量 SVG 柱状图，视觉清晰度远超纯表格
  const allNumeric = parsedSeries.every((s) => s.values.every((v) => Number.isFinite(v)))
  if (allNumeric && categories.length > 0 && categories.length <= 12 && parsedSeries.length <= 4) {
    const maxVal = Math.max(1, ...parsedSeries.flatMap((s) => s.values.map((v) => Math.abs(v))))
    const svgW = 520
    const svgH = 260
    const padL = 44
    const padR = 16
    const padT = chartTitle ? 32 : 16
    const padB = 46
    const plotW = svgW - padL - padR
    const plotH = svgH - padT - padB
    const groupW = plotW / categories.length
    const barW = Math.max(8, Math.min(34, (groupW * 0.72) / parsedSeries.length))

    const bars: string[] = []
    for (let ci = 0; ci < categories.length; ci++) {
      const gx = padL + ci * groupW + (groupW - barW * parsedSeries.length) / 2
      for (let si = 0; si < parsedSeries.length; si++) {
        const val = Math.max(0, parsedSeries[si].values[ci] ?? 0)
        const h = (val / maxVal) * plotH
        const x = gx + si * barW
        const y = padT + plotH - h
        bars.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(barW - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${palette[si % palette.length]}"/>`
        )
      }
      const lx = padL + (ci + 0.5) * groupW
      const label = categories[ci].length > 12 ? categories[ci].slice(0, 11) + '…' : categories[ci]
      bars.push(
        `<text x="${lx.toFixed(1)}" y="${(padT + plotH + 16).toFixed(1)}" text-anchor="middle" font-size="10" fill="#475569">${escapeHtml(label)}</text>`
      )
    }

    const legend =
      parsedSeries.length > 1
        ? parsedSeries
            .map((s, si) => {
              const lx = padL + si * 110
              return `<rect x="${lx}" y="${svgH - 14}" width="8" height="8" rx="1.5" fill="${palette[si % palette.length]}"/><text x="${lx + 12}" y="${svgH - 7}" font-size="9.5" fill="#334155">${escapeHtml(s.name.slice(0, 14))}</text>`
            })
            .join('')
        : ''

    const titleEl = chartTitle
      ? `<text x="${svgW / 2}" y="18" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a">${escapeHtml(chartTitle)}</text>`
      : ''

    const svg = `<svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;height:100%;background:#ffffff;border:0.6pt solid #e2e8f0;border-radius:4pt">
      ${titleEl}
      <line x1="${padL}" y1="${padT + plotH}" x2="${svgW - padR}" y2="${padT + plotH}" stroke="#94a3b8" stroke-width="1"/>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#cbd5e1" stroke-width="1"/>
      <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" font-size="9" fill="#64748b">${Number(maxVal.toFixed(2))}</text>
      <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" font-size="9" fill="#64748b">0</text>
      ${bars.join('')}
      ${legend}
    </svg>`
    return { html: svg, texts }
  }

  // 回退为紧凑图表数据表
  const head = `<tr><th>Category</th>${parsedSeries.map((s) => `<th>${escapeHtml(s.name)}</th>`).join('')}</tr>`
  const body = categories
    .slice(0, 20)
    .map((cat, i) => `<tr><td>${escapeHtml(cat)}</td>${parsedSeries.map((s) => `<td>${escapeHtml(s.rawValues[i] ?? '')}</td>`).join('')}</tr>`)
    .join('')
  const cap = chartTitle ? `<div style="font-weight:700;margin-bottom:4pt;font-size:12pt">${escapeHtml(chartTitle)}</div>` : ''
  return { html: `<div class="slide-chart-card">${cap}<table><thead>${head}</thead><tbody>${body}</tbody></table></div>`, texts }
}

/* ============ 文本框段落渲染（继承母版/版式字号、主题色与对齐） ============ */

function renderDrawingTextParagraphs(
  txBodyXml: string,
  theme: ThemePalette,
  clrMap: Record<string, string>,
  inheritedLevels: Map<number, TextLevelStyle>,
  fallbackDarkBg: boolean
): { html: string; texts: string[] } {
  const localLstStyle = extractTopLevelBlocks(txBodyXml, ['a:lstStyle'])[0]?.inner
  const localLevels = parseListStyles(localLstStyle, theme, clrMap)
  const paras = extractTopLevelBlocks(txBodyXml, ['a:p'])
  const htmlParts: string[] = []
  const texts: string[] = []

  for (const p of paras) {
    const pPr = p.inner.match(/<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/)?.[0] ?? ''
    const lvl = Number(xmlAttr(pPr, 'lvl') ?? '0') || 0
    const lvlStyle = localLevels.get(lvl) ?? inheritedLevels.get(lvl) ?? inheritedLevels.get(0) ?? {}
    const align = mapPptAlign(xmlAttr(pPr, 'algn')) ?? lvlStyle.align
    const hasBullet =
      /<a:buChar\b|<a:buAutoNum\b/.test(pPr) ||
      (xmlAttr(pPr, 'lvl') !== undefined && !/<a:buNone\b/.test(pPr))

    const runBlocks = extractTopLevelBlocks(p.inner, ['a:r', 'a:fld', 'a:br', 'm:oMath'])
    let lineHtml = ''
    let lineText = ''

    for (const rb of runBlocks) {
      if (rb.tag === 'a:br') {
        lineHtml += '<br>'
        lineText += '\n'
        continue
      }
      if (rb.tag === 'm:oMath') {
        const mathTxt = [...rb.inner.matchAll(/<m:t\b[^>]*>([\s\S]*?)<\/m:t>/g)]
          .map((m) => decodeHtmlEntities(m[1]))
          .join('')
          .trim()
        if (mathTxt) {
          lineHtml += `<code>${escapeHtml(mathTxt)}</code>`
          lineText += mathTxt
        }
        continue
      }

      const tMatch = rb.inner.match(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/)
      if (!tMatch) continue
      const text = decodeHtmlEntities(tMatch[1])
      if (!text) continue
      const rPr = rb.inner.match(/<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/)?.[0] ?? ''
      const boldAttr = xmlAttr(rPr, 'b')
      const bold = boldAttr === '1' ? true : boldAttr === '0' ? false : Boolean(lvlStyle.bold)
      const italic = xmlAttr(rPr, 'i') === '1'
      const szRaw = xmlAttr(rPr, 'sz')
      const pt = szRaw ? Number(szRaw) / 100 : (lvlStyle.fontSizePt ?? 0)
      const solidFill = extractTopLevelBlocks(rPr, ['a:solidFill'])[0]
      let color = (solidFill ? resolveDrawingColor(solidFill.inner, theme, clrMap) : null) ?? lvlStyle.color
      // 防止浅色背景上出现纯白字导致不可见
      if (!fallbackDarkBg && color && /^#(?:fff|ffffff)$/i.test(color)) {
        color = '#1e293b'
      }

      const styles: string[] = []
      if (pt >= 8 && pt <= 96) styles.push(`font-size:${pt.toFixed(1)}pt`)
      if (color) styles.push(`color:${color}`)
      let span = escapeHtml(text)
      if (bold) span = `<strong>${span}</strong>`
      if (italic) span = `<em>${span}</em>`
      if (styles.length > 0) span = `<span style="${styles.join(';')}">${span}</span>`
      lineHtml += span
      lineText += text
    }

    const cleaned = lineText.replace(/\s+/g, ' ').trim()
    if (!cleaned) continue
    texts.push(cleaned)
    const pStyle = align ? ` style="text-align:${align}"` : ''
    htmlParts.push(hasBullet ? `<li${pStyle}>${lineHtml}</li>` : `<p${pStyle}>${lineHtml}</p>`)
  }

  const wrapped: string[] = []
  let inUl = false
  for (const part of htmlParts) {
    if (part.startsWith('<li')) {
      if (!inUl) {
        wrapped.push('<ul>')
        inUl = true
      }
      wrapped.push(part)
    } else {
      if (inUl) {
        wrapped.push('</ul>')
        inUl = false
      }
      wrapped.push(part)
    }
  }
  if (inUl) wrapped.push('</ul>')

  return { html: wrapped.join(''), texts }
}

/* ============ PPTX 主入口（3 层继承 + 分组坐标变换 + 图表/SmartArt） ============ */

interface SlideRenderItem {
  kind: 'text' | 'table' | 'image' | 'chart'
  placeholderType?: string
  html: string
  texts: string[]
  box?: { x: number; y: number; w: number; h: number; rotDeg?: number }
  boxStyleCss?: string
}

function hasSevereOverlap(boxes: Array<{ x: number; y: number; w: number; h: number }>): boolean {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
      const inter = ix * iy
      const minArea = Math.min(a.w * a.h, b.w * b.h)
      if (minArea > 0 && inter / minArea > 0.45) return true
    }
  }
  return false
}

export async function parsePptx(
  filePath: string,
  zipInput?: Awaited<ReturnType<typeof loadSafeZip>>
): Promise<ParsedRichDocument & { slideWidthIn: number; slideHeightIn: number }> {
  const zip = zipInput ?? await loadSafeZip(filePath)
  const presXml = await zip.file('ppt/presentation.xml')?.async('string')
  if (!presXml) throw new Error('该演示文稿（.pptx）结构异常或已损坏，无法导入')

  const presRels = parseRelsDetailed(
    await zip.file('ppt/_rels/presentation.xml.rels')?.async('string'),
    'ppt'
  )
  const imgBudget: ImageBudget = { remaining: MAX_TOTAL_EMBEDDED_BYTES }

  // 幻灯片尺寸（EMU，914400 EMU = 1 英寸）
  const sldSzTag = presXml.match(/<p:sldSz\b[^>]*>/)?.[0]
  const cxEmu = Number(sldSzTag ? xmlAttr(sldSzTag, 'cx') : '') || 12192000 // 默认 13.333in (16:9)
  const cyEmu = Number(sldSzTag ? xmlAttr(sldSzTag, 'cy') : '') || 6858000 // 默认 7.5in
  const slideWidthIn = Math.max(4, Math.min(20, cxEmu / 914400))
  const slideHeightIn = Math.max(3, Math.min(15, cyEmu / 914400))

  // 兜底全局主题
  const defaultThemeXml = await zip.file('ppt/theme/theme1.xml')?.async('string')
  const defaultTheme = parseThemeXml(defaultThemeXml)

  // 缓存解析过的 slideMaster 与 slideLayout（避免重复解析）
  const masterCache = new Map<string, MasterData>()
  const layoutCache = new Map<string, LayoutData>()

  const loadMaster = async (masterPath: string): Promise<MasterData> => {
    const cached = masterCache.get(masterPath)
    if (cached) return cached
    const rawXml = (await zip.file(masterPath)?.async('string')) ?? ''
    const xml = resolveAlternateContent(rawXml, 'choice')
    const dir = posix.dirname(masterPath)
    const base = posix.basename(masterPath)
    const rels = parseRelsDetailed(
      await zip.file(posix.join(dir, '_rels', `${base}.rels`))?.async('string'),
      dir
    )
    const themeRel = [...rels.values()].find((r) => !r.external && r.type.endsWith('/theme'))
    const themeXml = themeRel ? await zip.file(themeRel.target)?.async('string') : defaultThemeXml
    const theme = parseThemeXml(themeXml)
    const clrMap = parseColorMap(xml)
    const bg = await resolveBackgroundCss(xml, rels, zip, theme, clrMap, imgBudget)
    const txStyles = xml.match(/<p:txStyles\b[^>]*>([\s\S]*?)<\/p:txStyles>/)?.[1] ?? ''
    const data: MasterData = {
      theme,
      clrMap,
      bgCss: bg.css,
      bgDark: Boolean(bg.isDark),
      placeholders: parsePlaceholders(xml, theme, clrMap),
      titleStyles: parseListStyles(extractTopLevelBlocks(txStyles, ['p:titleStyle'])[0]?.inner, theme, clrMap),
      bodyStyles: parseListStyles(extractTopLevelBlocks(txStyles, ['p:bodyStyle'])[0]?.inner, theme, clrMap),
      otherStyles: parseListStyles(extractTopLevelBlocks(txStyles, ['p:otherStyle'])[0]?.inner, theme, clrMap)
    }
    masterCache.set(masterPath, data)
    return data
  }

  const loadLayout = async (layoutPath: string): Promise<LayoutData> => {
    const cached = layoutCache.get(layoutPath)
    if (cached) return cached
    const rawXml = (await zip.file(layoutPath)?.async('string')) ?? ''
    const xml = resolveAlternateContent(rawXml, 'choice')
    const dir = posix.dirname(layoutPath)
    const base = posix.basename(layoutPath)
    const rels = parseRelsDetailed(
      await zip.file(posix.join(dir, '_rels', `${base}.rels`))?.async('string'),
      dir
    )
    const masterRel = [...rels.values()].find((r) => !r.external && r.type.endsWith('/slideMaster'))
    const master = masterRel ? await loadMaster(masterRel.target) : undefined
    const theme = master?.theme ?? defaultTheme
    const clrMap = master?.clrMap ?? parseColorMap(undefined)
    const bg = await resolveBackgroundCss(xml, rels, zip, theme, clrMap, imgBudget)
    const data: LayoutData = {
      master,
      bgCss: bg.css,
      bgDark: bg.isDark,
      placeholders: parsePlaceholders(xml, theme, clrMap)
    }
    layoutCache.set(layoutPath, data)
    return data
  }

  // 按 sldIdLst 顺序获取幻灯片路径
  const slidePaths: string[] = []
  for (const m of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const target = presRels.get(m[1])?.target
    if (target) slidePaths.push(target)
  }
  if (slidePaths.length === 0) {
    const fallbackSlides = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0))
    slidePaths.push(...fallbackSlides)
  }
  if (slidePaths.length === 0) throw new Error('PPTX 中未找到幻灯片内容')

  const slideHtmls: string[] = []
  const allParagraphs: string[] = []
  let firstSlideTitle = ''

  const emuToPct = (b: EmuBox): { x: number; y: number; w: number; h: number; rotDeg?: number } => ({
    x: (b.x / cxEmu) * 100,
    y: (b.y / cyEmu) * 100,
    w: (b.cx / cxEmu) * 100,
    h: (b.cy / cyEmu) * 100,
    rotDeg: b.rotDeg
  })

  for (let idx = 0; idx < slidePaths.length; idx++) {
    const slidePath = slidePaths[idx]
    const rawSlideXml = await zip.file(slidePath)?.async('string')
    if (!rawSlideXml) continue
    const slideXml = resolveAlternateContent(rawSlideXml, 'choice')
    const slideDir = posix.dirname(slidePath)
    const slideBase = posix.basename(slidePath)
    const slideRels = parseRelsDetailed(
      await zip.file(posix.join(slideDir, '_rels', `${slideBase}.rels`))?.async('string'),
      slideDir
    )

    const layoutRel = [...slideRels.values()].find((r) => !r.external && r.type.endsWith('/slideLayout'))
    const layout = layoutRel ? await loadLayout(layoutRel.target) : undefined
    const master = layout?.master
    const theme = master?.theme ?? defaultTheme
    const clrMap = master?.clrMap ?? parseColorMap(undefined)

    const slideBg = await resolveBackgroundCss(slideXml, slideRels, zip, theme, clrMap, imgBudget)
    const effectiveBgCss = slideBg.css ?? layout?.bgCss ?? master?.bgCss ?? '#ffffff'
    const isDarkSlide = slideBg.isDark ?? layout?.bgDark ?? master?.bgDark ?? false

    const spTree = slideXml.match(/<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/)?.[1] ?? slideXml
    const items: SlideRenderItem[] = []

    const collectShapes = async (xml: string, groupChain: GroupTransform[]): Promise<void> => {
      const blocks = extractTopLevelBlocks(xml, ['p:sp', 'p:pic', 'p:graphicFrame', 'p:grpSp'])
      for (const blk of blocks) {
        if (blk.tag === 'p:grpSp') {
          const grpSpPr = extractTopLevelBlocks(blk.inner, ['p:grpSpPr'])[0]?.inner ?? ''
          const tf = parseGroupTransform(grpSpPr)
          await collectShapes(blk.inner, tf ? [...groupChain, tf] : groupChain)
          continue
        }

        if (blk.tag === 'p:pic') {
          const rId = blk.inner.match(/\br:embed="([^"]+)"/)?.[1]
          const target = rId ? slideRels.get(rId)?.target : undefined
          if (!target) continue
          const uri = await readZipImageDataUri(zip, target, imgBudget)
          if (!uri) continue
          const spPr = extractTopLevelBlocks(blk.inner, ['p:spPr'])[0]?.inner ?? blk.inner
          const rawBox = parseRawEmuBox(spPr)
          const box = rawBox ? emuToPct(applyGroupTransforms(rawBox, groupChain)) : undefined
          items.push({ kind: 'image', html: `<img src="${uri}" alt="">`, texts: [], box })
          continue
        }

        if (blk.tag === 'p:graphicFrame') {
          const rawBox = parseRawEmuBox(blk.inner)
          const box = rawBox ? emuToPct(applyGroupTransforms(rawBox, groupChain)) : undefined

          // 1) 表格
          const tbls = extractTopLevelBlocks(blk.inner, ['a:tbl'])
          for (const tbl of tbls) {
            const rows = extractTopLevelBlocks(tbl.inner, ['a:tr'])
            const rowHtmls: string[] = []
            const tblTexts: string[] = []
            for (let r = 0; r < rows.length; r++) {
              const cells = extractTopLevelBlocks(rows[r].inner, ['a:tc'])
              const cellHtmls: string[] = []
              const rowTxt: string[] = []
              for (const c of cells) {
                if (xmlAttr(c.openTag, 'hMerge') === '1' || xmlAttr(c.openTag, 'vMerge') === '1') continue
                const colSpan = Number(xmlAttr(c.openTag, 'gridSpan') ?? '1') || 1
                const rowSpan = Number(xmlAttr(c.openTag, 'rowSpan') ?? '1') || 1
                const tcPr = extractTopLevelBlocks(c.inner, ['a:tcPr'])[0]?.inner ?? ''
                const cellFill = resolveFillCss(tcPr, theme, clrMap)
                const parsed = renderDrawingTextParagraphs(c.inner, theme, clrMap, new Map(), isDarkHexColor(cellFill.primaryHex))
                const tag = r === 0 ? 'th' : 'td'
                const attrs: string[] = []
                if (colSpan > 1) attrs.push(`colspan="${colSpan}"`)
                if (rowSpan > 1) attrs.push(`rowspan="${rowSpan}"`)
                if (cellFill.css) attrs.push(`style="background:${cellFill.css}${isDarkHexColor(cellFill.primaryHex) ? ';color:#ffffff' : ''}"`)
                cellHtmls.push(`<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${parsed.html}</${tag}>`)
                if (parsed.texts.length) rowTxt.push(parsed.texts.join(' '))
              }
              if (cellHtmls.length) rowHtmls.push(`<tr>${cellHtmls.join('')}</tr>`)
              if (rowTxt.length) tblTexts.push(rowTxt.join(' | '))
            }
            if (rowHtmls.length) {
              items.push({
                kind: 'table',
                html: `<table><tbody>${rowHtmls.join('')}</tbody></table>`,
                texts: tblTexts,
                box
              })
            }
          }

          // 2) 嵌入图表（c:chart r:id="..."）
          const chartId = blk.inner.match(/<c:chart\b[^>]*\br:id="([^"]+)"/)?.[1]
          const chartTarget = chartId ? slideRels.get(chartId)?.target : undefined
          if (chartTarget) {
            const chart = await renderPptxChart(zip, chartTarget, theme)
            if (chart) {
              items.push({ kind: 'chart', html: chart.html, texts: chart.texts, box })
            }
          }

          // 3) SmartArt / Diagram（dgm:relIds r:dm="..."）
          const dmId = blk.inner.match(/<dgm:relIds\b[^>]*\br:dm="([^"]+)"/)?.[1]
          const dmTarget = dmId ? slideRels.get(dmId)?.target : undefined
          if (dmTarget) {
            const dmXml = await zip.file(dmTarget)?.async('string')
            if (dmXml) {
              const dmNodes = extractTopLevelBlocks(dmXml, ['dgm:t'])
              const dmTexts: string[] = []
              for (const dn of dmNodes) {
                const parsed = renderDrawingTextParagraphs(dn.inner, theme, clrMap, new Map(), isDarkSlide)
                dmTexts.push(...parsed.texts)
              }
              const uniqueDm = [...new Set(dmTexts)]
              if (uniqueDm.length > 0) {
                items.push({
                  kind: 'text',
                  html: `<ul>${uniqueDm.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`,
                  texts: uniqueDm,
                  box
                })
              }
            }
          }
          continue
        }

        // p:sp 文本框 / 形状（含 3 层占位符坐标与字号继承）
        const phTag = blk.inner.match(/<p:ph\b[^>]*>/)?.[0]
        const placeholderType = phTag ? xmlAttr(phTag, 'type') : undefined
        const placeholderIdx = phTag ? xmlAttr(phTag, 'idx') : undefined
        if (placeholderType === 'sldNum' || placeholderType === 'ftr' || placeholderType === 'dt') {
          continue
        }

        const txBody = blk.inner.match(/<p:txBody\b[^>]*>([\s\S]*?)<\/p:txBody>/)?.[1]
        if (!txBody) continue

        const spPr = extractTopLevelBlocks(blk.inner, ['p:spPr'])[0]?.inner ?? ''
        const layoutPh = phTag && layout ? findMatchingPlaceholder(layout.placeholders, placeholderType, placeholderIdx) : undefined
        const masterPh = phTag && master ? findMatchingPlaceholder(master.placeholders, placeholderType, placeholderIdx) : undefined

        const rawBox = parseRawEmuBox(spPr) ?? layoutPh?.box ?? masterPh?.box
        const box = rawBox ? emuToPct(applyGroupTransforms(rawBox, groupChain)) : undefined

        // 合并母版 txStyles → 母版占位符 → 版式占位符三级默认文本样式
        const isTitlePh = placeholderType === 'title' || placeholderType === 'ctrTitle'
        const inheritedLevels = new Map<number, TextLevelStyle>()
        const masterTxStyle = isTitlePh
          ? master?.titleStyles
          : placeholderType
            ? master?.bodyStyles
            : master?.otherStyles
        for (const srcMap of [masterTxStyle, masterPh?.levelStyles, layoutPh?.levelStyles]) {
          if (!srcMap) continue
          for (const [lvl, st] of srcMap) {
            const prev = inheritedLevels.get(lvl) ?? {}
            inheritedLevels.set(lvl, {
              fontSizePt: st.fontSizePt ?? prev.fontSizePt,
              bold: st.bold ?? prev.bold,
              color: st.color ?? prev.color,
              align: st.align ?? prev.align
            })
          }
        }
        // 未继承到字号时，给标题与正文合理默认字号，确保 isSlidePage 正常识别
        if (!inheritedLevels.get(0)?.fontSizePt) {
          inheritedLevels.set(0, {
            ...(inheritedLevels.get(0) ?? {}),
            fontSizePt: isTitlePh ? 28 : 16,
            bold: isTitlePh ? true : inheritedLevels.get(0)?.bold
          })
        }

        // 形状填充、边框、圆角与垂直居中
        const shapeFill = resolveFillCss(spPr, theme, clrMap)
        const lnBlk = extractTopLevelBlocks(spPr, ['a:ln'])[0]
        const lnColor = lnBlk && !/<a:noFill\b/.test(lnBlk.inner) ? resolveDrawingColor(lnBlk.inner, theme, clrMap) : null
        const prstGeom = spPr.match(/<a:prstGeom\b[^>]*prst="([^"]+)"/)?.[1]
        const bodyPrTag = txBody.match(/<a:bodyPr\b[^>]*>/)?.[0]
        const anchor = bodyPrTag ? xmlAttr(bodyPrTag, 'anchor') : undefined

        const boxStyles: string[] = []
        if (shapeFill.css) boxStyles.push(`background:${shapeFill.css};padding:6pt 10pt`)
        if (lnColor) boxStyles.push(`border:1pt solid ${lnColor}`)
        if (prstGeom === 'roundRect') boxStyles.push('border-radius:8pt')
        else if (prstGeom === 'ellipse') boxStyles.push('border-radius:50%')
        if (anchor === 'ctr') boxStyles.push('display:flex;flex-direction:column;justify-content:center')
        else if (anchor === 'b') boxStyles.push('display:flex;flex-direction:column;justify-content:flex-end')

        const boxDark = shapeFill.primaryHex ? isDarkHexColor(shapeFill.primaryHex) : isDarkSlide
        const parsed = renderDrawingTextParagraphs(txBody, theme, clrMap, inheritedLevels, boxDark)
        if (!parsed.texts.length) continue

        items.push({
          kind: 'text',
          placeholderType,
          html: parsed.html,
          texts: parsed.texts,
          box,
          boxStyleCss: boxStyles.join(';')
        })
      }
    }

    await collectShapes(spTree, [])
    if (items.length === 0) continue

    for (const item of items) allParagraphs.push(...item.texts)

    const titleItem = items.find(
      (it) => it.kind === 'text' && (it.placeholderType === 'title' || it.placeholderType === 'ctrTitle')
    )
    if (!firstSlideTitle && titleItem?.texts[0]) firstSlideTitle = titleItem.texts[0]

    const allHaveBox = items.length > 0 && items.every((it) => Boolean(it.box))
    const canPosition = allHaveBox && !hasSevereOverlap(items.map((it) => it.box!))
    const slideStyle = `background:${effectiveBgCss};color:${isDarkSlide ? '#f8fafc' : '#18181b'}`

    if (canPosition) {
      const boxesHtml = items
        .map((it) => {
          const b = it.box!
          const cls = it.kind === 'image' ? 'slide-box slide-box-img' : 'slide-box'
          const rot = b.rotDeg ? `;transform:rotate(${b.rotDeg.toFixed(1)}deg)` : ''
          const extra = it.boxStyleCss ? `;${it.boxStyleCss}` : ''
          return `<div class="${cls}" style="left:${b.x.toFixed(2)}%;top:${b.y.toFixed(2)}%;width:${b.w.toFixed(2)}%;height:${b.h.toFixed(2)}%${rot}${extra}">${it.html}</div>`
        })
        .join('\n')
      slideHtmls.push(
        `<section class="slide slide-positioned" style="${slideStyle}">${boxesHtml}<span class="slide-num">${idx + 1}</span></section>`
      )
    } else {
      const subtitleItem = items.find((it) => it.kind === 'text' && it.placeholderType === 'subTitle')
      const bodyItems = items.filter((it) => it !== titleItem && it !== subtitleItem && it.kind !== 'image')
      const images = items.filter((it) => it.kind === 'image')
      const titleHtml = titleItem ? `<h1 class="slide-title">${escapeHtml(titleItem.texts.join(' '))}</h1>` : ''
      const subHtml = subtitleItem ? `<div class="slide-subtitle">${escapeHtml(subtitleItem.texts.join(' '))}</div>` : ''
      const bodyHtml = bodyItems.map((it) => it.html).join('\n')
      const imgHtml = images.length
        ? `<div class="slide-media-grid">${images.map((it) => it.html).join('')}</div>`
        : ''
      slideHtmls.push(
        `<section class="slide" style="${slideStyle}">${titleHtml}${subHtml}<div class="slide-body">${bodyHtml}${imgHtml}</div><span class="slide-num">${idx + 1}</span></section>`
      )
    }
  }

  const coreTitle = await readCoreTitle(zip)
  const title = coreTitle || firstSlideTitle || basename(filePath)
  const html = wrapPrintHtml(slideHtmls.join('\n'), {
    title,
    mode: 'slides',
    pageWidthIn: slideWidthIn,
    pageHeightIn: slideHeightIn
  })
  return { title, html, paragraphs: allParagraphs, slideWidthIn, slideHeightIn }
}
