import type JSZip from 'jszip'
import { basename } from 'node:path'
import {
  decodeHtmlEntities,
  escapeHtml,
  wrapPrintHtml,
  type ParsedRichDocument
} from '../rich/htmlTemplate'
import {
  extractTopLevelBlocks,
  loadSafeZip,
  MAX_TOTAL_EMBEDDED_BYTES,
  parseRelsMap,
  parseThemeXml,
  readCoreTitle,
  readZipImageDataUri,
  resolveAlternateContent,
  resolveWordThemeColor,
  xmlAttr,
  type ImageBudget,
  type ThemePalette
} from './ooxmlCore'

/* ============ 样式与编号数据结构 ============ */

interface RunStyleProps {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  fontSizePt?: number
  color?: string
  bgColor?: string
  vertAlign?: 'superscript' | 'subscript'
}

interface ParaStyleProps {
  headingLevel?: number
  align?: 'left' | 'center' | 'right' | 'justify'
  spaceBeforePt?: number
  spaceAfterPt?: number
  lineHeight?: number
  indentLeftPt?: number
  firstLinePt?: number
  pageBreakBefore?: boolean
  bgColor?: string
  borderLeft?: string
  numId?: string
  ilvl?: number
  run: RunStyleProps
}

interface RawWordStyle {
  id: string
  type: string
  name: string
  basedOn?: string
  props: ParaStyleProps
}

interface NumberingLevelInfo {
  ordered: boolean
  listStyleType: string
  indentPt?: number
}

interface PageGeometry {
  widthPt: number
  heightPt: number
  marginTopPt: number
  marginRightPt: number
  marginBottomPt: number
  marginLeftPt: number
}

const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: '#fef08a',
  green: '#bbf7d0',
  cyan: '#a5f3fc',
  magenta: '#f5d0fe',
  blue: '#bfdbfe',
  red: '#fecaca',
  lightGray: '#e5e7eb',
  darkYellow: '#fde047'
}

function twipsToPt(val: string | undefined): number | undefined {
  if (!val) return undefined
  const n = Number(val)
  return Number.isFinite(n) ? n / 20 : undefined
}

function parseWordColorAttr(tag: string | undefined, theme: ThemePalette): string | undefined {
  if (!tag) return undefined
  const val = xmlAttr(tag, 'w:fill') ?? xmlAttr(tag, 'w:color') ?? xmlAttr(tag, 'w:val')
  if (val && /^[0-9A-Fa-f]{6}$/.test(val) && val.toLowerCase() !== 'auto') {
    return `#${val.toLowerCase()}`
  }
  const themeColor = xmlAttr(tag, 'w:themeColor') ?? xmlAttr(tag, 'w:themeFill')
  const tint = xmlAttr(tag, 'w:themeTint') ?? xmlAttr(tag, 'w:themeFillTint')
  const shade = xmlAttr(tag, 'w:themeShade') ?? xmlAttr(tag, 'w:themeFillShade')
  return resolveWordThemeColor(themeColor, theme, tint, shade) ?? undefined
}

function parseBoolProp(prXml: string, tagName: string): boolean | undefined {
  const re = new RegExp(`<${tagName}\\b([^>]*)\\/?>`)
  const m = prXml.match(re)
  if (!m) return undefined
  const val = xmlAttr(m[0], 'w:val')
  if (val === '0' || val === 'false') return false
  return true
}

function parseRunProps(rPrXml: string, theme: ThemePalette): RunStyleProps {
  if (!rPrXml) return {}
  const props: RunStyleProps = {}
  const b = parseBoolProp(rPrXml, 'w:b')
  if (b !== undefined) props.bold = b
  const i = parseBoolProp(rPrXml, 'w:i')
  if (i !== undefined) props.italic = i
  const strike = parseBoolProp(rPrXml, 'w:strike') ?? parseBoolProp(rPrXml, 'w:dstrike')
  if (strike !== undefined) props.strike = strike

  const uTag = rPrXml.match(/<w:u\b[^>]*>/)?.[0]
  if (uTag) {
    const uVal = xmlAttr(uTag, 'w:val')
    props.underline = uVal !== 'none' && uVal !== '0' && uVal !== 'false'
  }

  const szTag = rPrXml.match(/<w:sz\b[^>]*>/)?.[0]
  const szVal = szTag ? Number(xmlAttr(szTag, 'w:val')) : NaN
  if (Number.isFinite(szVal) && szVal >= 10 && szVal <= 144) {
    props.fontSizePt = szVal / 2 // Word 字号单位为半磅
  }

  const colorTag = rPrXml.match(/<w:color\b[^>]*>/)?.[0]
  const color = parseWordColorAttr(colorTag, theme)
  if (color && color !== '#ffffff') props.color = color

  const hlTag = rPrXml.match(/<w:highlight\b[^>]*>/)?.[0]
  const hlVal = hlTag ? xmlAttr(hlTag, 'w:val') : undefined
  if (hlVal && HIGHLIGHT_COLORS[hlVal]) props.bgColor = HIGHLIGHT_COLORS[hlVal]

  const shdTag = rPrXml.match(/<w:shd\b[^>]*>/)?.[0]
  if (!props.bgColor && shdTag) {
    const shd = parseWordColorAttr(shdTag, theme)
    if (shd && shd !== '#ffffff') props.bgColor = shd
  }

  const vaTag = rPrXml.match(/<w:vertAlign\b[^>]*>/)?.[0]
  const vaVal = vaTag ? xmlAttr(vaTag, 'w:val') : undefined
  if (vaVal === 'superscript' || vaVal === 'subscript') props.vertAlign = vaVal

  return props
}

function parseParaProps(pPrXml: string, theme: ThemePalette): ParaStyleProps {
  const props: ParaStyleProps = { run: {} }
  if (!pPrXml) return props

  const outline = pPrXml.match(/<w:outlineLvl\b[^>]*w:val="(\d+)"/)?.[1]
  if (outline !== undefined) {
    const lvl = Number(outline) + 1
    if (lvl >= 1 && lvl <= 6) props.headingLevel = lvl
  }

  const jcVal = pPrXml.match(/<w:jc\b[^>]*w:val="([^"]+)"/)?.[1]
  if (jcVal === 'center' || jcVal === 'right' || jcVal === 'left') props.align = jcVal
  else if (jcVal === 'both' || jcVal === 'distribute') props.align = 'justify'

  const spacingTag = pPrXml.match(/<w:spacing\b[^>]*>/)?.[0]
  if (spacingTag) {
    const before = twipsToPt(xmlAttr(spacingTag, 'w:before'))
    const after = twipsToPt(xmlAttr(spacingTag, 'w:after'))
    if (before !== undefined && before >= 0 && before <= 72) props.spaceBeforePt = before
    if (after !== undefined && after >= 0 && after <= 72) props.spaceAfterPt = after
    const lineRaw = Number(xmlAttr(spacingTag, 'w:line'))
    const lineRule = xmlAttr(spacingTag, 'w:lineRule') ?? 'auto'
    if (Number.isFinite(lineRaw) && lineRaw > 0 && lineRule === 'auto') {
      props.lineHeight = Math.max(1.15, Math.min(2.4, lineRaw / 240))
    }
  }

  const indTag = pPrXml.match(/<w:ind\b[^>]*>/)?.[0]
  if (indTag) {
    const left = twipsToPt(xmlAttr(indTag, 'w:left') ?? xmlAttr(indTag, 'w:start'))
    const first = twipsToPt(xmlAttr(indTag, 'w:firstLine'))
    if (left !== undefined && left > 0 && left <= 180) props.indentLeftPt = left
    if (first !== undefined && first > 0 && first <= 72) props.firstLinePt = first
  }

  if (/<w:pageBreakBefore\b(?![^>]*w:val="(?:0|false)")/.test(pPrXml)) {
    props.pageBreakBefore = true
  }

  const shdTag = pPrXml.match(/<w:shd\b[^>]*>/)?.[0]
  const shd = parseWordColorAttr(shdTag, theme)
  if (shd && shd !== '#ffffff') props.bgColor = shd

  const pBdr = extractTopLevelBlocks(pPrXml, ['w:pBdr'])[0]
  const pBdrLeft = pBdr ? extractTopLevelBlocks(pBdr.inner, ['w:left'])[0]?.openTag : undefined
  if (pBdrLeft && xmlAttr(pBdrLeft, 'w:val') !== 'none') {
    const bColor = parseWordColorAttr(pBdrLeft, theme) ?? '#94a3b8'
    props.borderLeft = `2.5pt solid ${bColor}`
  }

  const numPr = pPrXml.match(/<w:numPr\b[^>]*>[\s\S]*?<\/w:numPr>/)?.[0]
  if (numPr) {
    const numId = numPr.match(/<w:numId\b[^>]*w:val="([^"]+)"/)?.[1]
    const ilvl = Number(numPr.match(/<w:ilvl\b[^>]*w:val="(\d+)"/)?.[1] ?? '0')
    if (numId && numId !== '0') {
      props.numId = numId
      props.ilvl = Number.isFinite(ilvl) ? Math.min(5, Math.max(0, ilvl)) : 0
    }
  }

  const rPr = pPrXml.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/)?.[0] ?? ''
  props.run = parseRunProps(rPr, theme)
  return props
}

function mergeRunProps(base: RunStyleProps, override: RunStyleProps): RunStyleProps {
  return {
    bold: override.bold ?? base.bold,
    italic: override.italic ?? base.italic,
    underline: override.underline ?? base.underline,
    strike: override.strike ?? base.strike,
    fontSizePt: override.fontSizePt ?? base.fontSizePt,
    color: override.color ?? base.color,
    bgColor: override.bgColor ?? base.bgColor,
    vertAlign: override.vertAlign ?? base.vertAlign
  }
}

function mergeParaProps(base: ParaStyleProps, override: ParaStyleProps): ParaStyleProps {
  return {
    headingLevel: override.headingLevel ?? base.headingLevel,
    align: override.align ?? base.align,
    spaceBeforePt: override.spaceBeforePt ?? base.spaceBeforePt,
    spaceAfterPt: override.spaceAfterPt ?? base.spaceAfterPt,
    lineHeight: override.lineHeight ?? base.lineHeight,
    indentLeftPt: override.indentLeftPt ?? base.indentLeftPt,
    firstLinePt: override.firstLinePt ?? base.firstLinePt,
    pageBreakBefore: override.pageBreakBefore ?? base.pageBreakBefore,
    bgColor: override.bgColor ?? base.bgColor,
    borderLeft: override.borderLeft ?? base.borderLeft,
    numId: override.numId ?? base.numId,
    ilvl: override.ilvl ?? base.ilvl,
    run: mergeRunProps(base.run, override.run)
  }
}

/* ============ styles.xml 继承解析（docDefaults + basedOn 链） ============ */

interface DocxStyleRegistry {
  defaults: ParaStyleProps
  resolveParagraphStyle: (styleId: string) => ParaStyleProps
  resolveRunStyle: (styleId: string) => RunStyleProps
}

function parseStylesXml(stylesXml: string | undefined, theme: ThemePalette): DocxStyleRegistry {
  const defaults: ParaStyleProps = { run: {} }
  const rawMap = new Map<string, RawWordStyle>()

  if (stylesXml) {
    const docDef = stylesXml.match(/<w:docDefaults\b[^>]*>([\s\S]*?)<\/w:docDefaults>/)?.[1] ?? ''
    const defPPr = docDef.match(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/)?.[0] ?? ''
    const defRPr = docDef.match(/<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/)?.[0] ?? ''
    Object.assign(defaults, parseParaProps(defPPr, theme))
    defaults.run = mergeRunProps(defaults.run, parseRunProps(defRPr, theme))

    for (const blk of extractTopLevelBlocks(stylesXml, ['w:style'])) {
      const id = xmlAttr(blk.openTag, 'w:styleId')
      const type = xmlAttr(blk.openTag, 'w:type') ?? 'paragraph'
      if (!id) continue
      const name = blk.inner.match(/<w:name\b[^>]*w:val="([^"]+)"/)?.[1] ?? ''
      const basedOn = blk.inner.match(/<w:basedOn\b[^>]*w:val="([^"]+)"/)?.[1]
      const styleBlocks = extractTopLevelBlocks(blk.inner, ['w:pPr', 'w:rPr'])
      const pPr = styleBlocks.find((block) => block.tag === 'w:pPr')?.raw ?? ''
      const rPr = styleBlocks.find((block) => block.tag === 'w:rPr')?.raw ?? ''
      const props = parseParaProps(pPr, theme)
      props.run = mergeRunProps(props.run, parseRunProps(rPr, theme))

      if (!props.headingLevel) {
        if (/^title$/i.test(name) || /^title$/i.test(id)) props.headingLevel = 1
        else if (/^subtitle$/i.test(name) || /^subtitle$/i.test(id)) props.headingLevel = 2
        else {
          const hm = name.match(/^heading\s*([1-6])$/i) ?? id.match(/^heading([1-6])$/i)
          if (hm) props.headingLevel = Number(hm[1])
        }
      }
      rawMap.set(id, { id, type, name, basedOn, props })
    }
  }

  const paraCache = new Map<string, ParaStyleProps>()
  const resolveParagraphStyle = (styleId: string, visited = new Set<string>()): ParaStyleProps => {
    if (!styleId) return defaults
    const cached = paraCache.get(styleId)
    if (cached) return cached
    const entry = rawMap.get(styleId)
    if (!entry || visited.has(styleId)) return defaults
    visited.add(styleId)
    const parent = entry.basedOn ? resolveParagraphStyle(entry.basedOn, visited) : defaults
    const merged = mergeParaProps(parent, entry.props)
    paraCache.set(styleId, merged)
    return merged
  }

  const runCache = new Map<string, RunStyleProps>()
  const resolveRunStyle = (styleId: string, visited = new Set<string>()): RunStyleProps => {
    if (!styleId) return {}
    const cached = runCache.get(styleId)
    if (cached) return cached
    const entry = rawMap.get(styleId)
    if (!entry || visited.has(styleId)) return {}
    visited.add(styleId)
    const parent = entry.basedOn ? resolveRunStyle(entry.basedOn, visited) : {}
    const merged = mergeRunProps(parent, entry.props.run)
    runCache.set(styleId, merged)
    return merged
  }

  return { defaults, resolveParagraphStyle, resolveRunStyle }
}

/* ============ numbering.xml 有序/无序多级列表解析 ============ */

function parseNumberingXml(numberingXml: string | undefined): Map<string, Map<number, NumberingLevelInfo>> {
  const result = new Map<string, Map<number, NumberingLevelInfo>>()
  if (!numberingXml) return result

  const abstracts = new Map<string, Map<number, NumberingLevelInfo>>()
  for (const abs of extractTopLevelBlocks(numberingXml, ['w:abstractNum'])) {
    const absId = xmlAttr(abs.openTag, 'w:abstractNumId')
    if (!absId) continue
    const lvlMap = new Map<number, NumberingLevelInfo>()
    for (const lvl of extractTopLevelBlocks(abs.inner, ['w:lvl'])) {
      const ilvl = Number(xmlAttr(lvl.openTag, 'w:ilvl') ?? '0')
      const fmt = lvl.inner.match(/<w:numFmt\b[^>]*w:val="([^"]+)"/)?.[1] ?? 'bullet'
      const indTag = lvl.inner.match(/<w:ind\b[^>]*>/)?.[0]
      const indentPt = twipsToPt(indTag ? (xmlAttr(indTag, 'w:left') ?? xmlAttr(indTag, 'w:start')) : undefined)
      const ordered = fmt !== 'bullet' && fmt !== 'none'
      let listStyleType = 'disc'
      if (fmt === 'decimal' || fmt === 'decimalZero') listStyleType = 'decimal'
      else if (fmt === 'lowerLetter') listStyleType = 'lower-alpha'
      else if (fmt === 'upperLetter') listStyleType = 'upper-alpha'
      else if (fmt === 'lowerRoman') listStyleType = 'lower-roman'
      else if (fmt === 'upperRoman') listStyleType = 'upper-roman'
      else if (fmt === 'none') listStyleType = 'none'
      lvlMap.set(ilvl, { ordered, listStyleType, indentPt })
    }
    abstracts.set(absId, lvlMap)
  }

  for (const num of extractTopLevelBlocks(numberingXml, ['w:num'])) {
    const numId = xmlAttr(num.openTag, 'w:numId')
    const absId = num.inner.match(/<w:abstractNumId\b[^>]*w:val="([^"]+)"/)?.[1]
    if (!numId || !absId) continue
    const abs = abstracts.get(absId)
    if (abs) result.set(numId, abs)
  }
  return result
}

/* ============ 页面尺寸与页边距（w:sectPr） ============ */

function parsePageGeometry(bodyXml: string): PageGeometry {
  const sectPrMatches = bodyXml.match(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)
  const lastSect = sectPrMatches?.[sectPrMatches.length - 1] ?? ''
  const pgSz = lastSect.match(/<w:pgSz\b[^>]*>/)?.[0]
  const pgMar = lastSect.match(/<w:pgMar\b[^>]*>/)?.[0]

  const widthPt = Math.max(300, Math.min(1200, twipsToPt(pgSz ? xmlAttr(pgSz, 'w:w') : undefined) ?? 595.3))
  const heightPt = Math.max(300, Math.min(1600, twipsToPt(pgSz ? xmlAttr(pgSz, 'w:h') : undefined) ?? 841.9))
  const marginTopPt = Math.max(18, Math.min(120, twipsToPt(pgMar ? xmlAttr(pgMar, 'w:top') : undefined) ?? 54))
  const marginRightPt = Math.max(18, Math.min(120, twipsToPt(pgMar ? xmlAttr(pgMar, 'w:right') : undefined) ?? 54))
  const marginBottomPt = Math.max(18, Math.min(120, twipsToPt(pgMar ? xmlAttr(pgMar, 'w:bottom') : undefined) ?? 54))
  const marginLeftPt = Math.max(18, Math.min(120, twipsToPt(pgMar ? xmlAttr(pgMar, 'w:left') : undefined) ?? 54))

  return { widthPt, heightPt, marginTopPt, marginRightPt, marginBottomPt, marginLeftPt }
}

/* ============ 脚注 / 尾注解析 ============ */

async function parseNotesMap(zip: JSZip, path: string, tagName: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const xml = await zip.file(path)?.async('string')
  if (!xml) return map
  for (const blk of extractTopLevelBlocks(xml, [tagName])) {
    const id = xmlAttr(blk.openTag, 'w:id')
    const type = xmlAttr(blk.openTag, 'w:type')
    if (!id || Number(id) < 1 || type === 'separator' || type === 'continuationSeparator') continue
    const text = [...blk.inner.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
      .map((m) => decodeHtmlEntities(m[1]))
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) map.set(id, text)
  }
  return map
}

/* ============ 段落、文本框与表格渲染 ============ */

interface DocxRenderCtx {
  zip: JSZip
  rels: Map<string, string>
  theme: ThemePalette
  styles: DocxStyleRegistry
  numbering: Map<string, Map<number, NumberingLevelInfo>>
  footnotes: Map<string, string>
  endnotes: Map<string, string>
  usedNotes: Array<{ marker: string; text: string }>
  imgBudget: ImageBudget
}

interface RenderedPara {
  html: string
  text: string
  headingLevel: number
  listInfo?: { ordered: boolean; listStyleType: string; ilvl: number }
  pageBreakBefore: boolean
  extraTexts: string[]
}

function buildParaInlineStyle(p: ParaStyleProps): string {
  const rules: string[] = []
  if (p.align) rules.push(`text-align:${p.align}`)
  if (p.spaceBeforePt !== undefined && !p.headingLevel) rules.push(`margin-top:${p.spaceBeforePt.toFixed(1)}pt`)
  if (p.spaceAfterPt !== undefined && !p.headingLevel) rules.push(`margin-bottom:${p.spaceAfterPt.toFixed(1)}pt`)
  if (p.lineHeight !== undefined) rules.push(`line-height:${p.lineHeight.toFixed(2)}`)
  if (p.indentLeftPt !== undefined && !p.numId) rules.push(`margin-left:${p.indentLeftPt.toFixed(1)}pt`)
  if (p.firstLinePt !== undefined && !p.numId) rules.push(`text-indent:${p.firstLinePt.toFixed(1)}pt`)
  if (p.bgColor) rules.push(`background:${p.bgColor};padding:4pt 8pt;border-radius:3pt`)
  if (p.borderLeft) rules.push(`border-left:${p.borderLeft};padding-left:10pt`)
  if (p.pageBreakBefore) rules.push('break-before:page;page-break-before:always')
  return rules.length ? ` style="${rules.join(';')}"` : ''
}

async function renderDocxParagraph(pXml: string, ctx: DocxRenderCtx): Promise<RenderedPara> {
  const pPr = extractTopLevelBlocks(pXml, ['w:pPr', 'w:r', 'w:hyperlink', 'm:oMath', 'm:oMathPara', 'w:ins']).find((block) => block.tag === 'w:pPr')?.raw ?? ''
  const styleId = pPr.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1] ?? ''
  const baseStyle = ctx.styles.resolveParagraphStyle(styleId)
  const localStyle = parseParaProps(pPr, ctx.theme)
  const resolved = mergeParaProps(baseStyle, localStyle)

  let headingLevel = resolved.headingLevel ?? 0
  if (!headingLevel && /^heading\s*([1-6])$/i.test(styleId)) {
    headingLevel = Number(styleId.match(/([1-6])$/)?.[1] ?? 0)
  } else if (!headingLevel && /^title$/i.test(styleId)) {
    headingLevel = 1
  }

  let listInfo: RenderedPara['listInfo']
  if (!headingLevel && resolved.numId) {
    const ilvl = resolved.ilvl ?? 0
    const lvlInfo = ctx.numbering.get(resolved.numId)?.get(ilvl)
    listInfo = {
      ordered: lvlInfo?.ordered ?? false,
      listStyleType: lvlInfo?.listStyleType ?? 'disc',
      ilvl
    }
  }

  const runs = extractTopLevelBlocks(pXml, ['w:r', 'w:hyperlink', 'm:oMath', 'm:oMathPara', 'w:ins'])
  const htmlParts: string[] = []
  const textParts: string[] = []
  const extraTexts: string[] = []
  let hasInlinePageBreak = false

  const processRun = async (runInner: string): Promise<void> => {
    const rPr = extractTopLevelBlocks(runInner, ['w:rPr', 'w:drawing', 'w:pict', 'w:txbxContent']).find((block) => block.tag === 'w:rPr')?.raw ?? ''
    const rStyleId = rPr.match(/<w:rStyle\b[^>]*w:val="([^"]+)"/)?.[1] ?? ''
    const runProps = mergeRunProps(
      mergeRunProps(resolved.run, ctx.styles.resolveRunStyle(rStyleId)),
      parseRunProps(rPr, ctx.theme)
    )

    // 提取内嵌文本框内容（<w:txbxContent>）避免图形框里的文字丢失
    const txbxBlocks = extractTopLevelBlocks(runInner, ['w:txbxContent'])
    for (const tb of txbxBlocks) {
      const tbParas = extractTopLevelBlocks(tb.inner, ['w:p'])
      const tbHtmls: string[] = []
      for (const tp of tbParas) {
        const rendered = await renderDocxParagraph(tp.inner, ctx)
        if (rendered.html) tbHtmls.push(rendered.html)
        if (rendered.text) extraTexts.push(rendered.text)
      }
      if (tbHtmls.length > 0) {
        htmlParts.push(`<div class="docx-textbox">${tbHtmls.join('')}</div>`)
      }
    }

    // 检查内嵌图片并按 wp:extent 保留比例宽度
    const drawingBlocks = extractTopLevelBlocks(runInner, ['w:drawing', 'w:pict'])
    for (const dw of drawingBlocks) {
      // 若 drawing 内已有文本框且无位图，不重复处理
      const embedIds = [
        ...[...dw.inner.matchAll(/\br:embed="([^"]+)"/g)].map((m) => m[1]),
        ...[...dw.inner.matchAll(/<v:imagedata\b[^>]*\br:id="([^"]+)"/g)].map((m) => m[1])
      ]
      const extentTag = dw.inner.match(/<wp:extent\b[^>]*>/)?.[0]
      const cxEmu = extentTag ? Number(xmlAttr(extentTag, 'cx')) : NaN
      const widthPt = Number.isFinite(cxEmu) && cxEmu > 0 ? Math.min(480, cxEmu / 12700) : undefined
      const widthAttr = widthPt ? ` style="width:${widthPt.toFixed(1)}pt;max-width:100%"` : ''
      for (const rId of embedIds) {
        const target = ctx.rels.get(rId)
        if (!target) continue
        const uri = await readZipImageDataUri(ctx.zip, target, ctx.imgBudget)
        if (uri) htmlParts.push(`<img src="${uri}" alt=""${widthAttr}>`)
      }
    }

    // 检查脚注/尾注引用
    const fnRef = runInner.match(/<w:footnoteReference\b[^>]*w:id="([^"]+)"/)?.[1]
    if (fnRef && ctx.footnotes.has(fnRef)) {
      const marker = String(ctx.usedNotes.length + 1)
      ctx.usedNotes.push({ marker, text: ctx.footnotes.get(fnRef)! })
      htmlParts.push(`<sup class="docx-fn-ref">[${marker}]</sup>`)
    }
    const enRef = runInner.match(/<w:endnoteReference\b[^>]*w:id="([^"]+)"/)?.[1]
    if (enRef && ctx.endnotes.has(enRef)) {
      const marker = String(ctx.usedNotes.length + 1)
      ctx.usedNotes.push({ marker, text: ctx.endnotes.get(enRef)! })
      htmlParts.push(`<sup class="docx-fn-ref">[${marker}]</sup>`)
    }

    // 去除文本框内部 XML 后再提取本 run 的文本节点，避免把文本框内的 <w:t> 重复提取
    const cleanRun = txbxBlocks.length > 0 ? runInner.replace(/<w:txbxContent\b[\s\S]*?<\/w:txbxContent>/g, '') : runInner
    let runText = ''
    let runHtml = ''
    const pieceRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(br|cr|tab)\b([^>]*)\/>/g
    let pm: RegExpExecArray | null
    while ((pm = pieceRe.exec(cleanRun))) {
      if (pm[1] !== undefined) {
        const chunk = decodeHtmlEntities(pm[1])
        runText += chunk
        runHtml += escapeHtml(chunk)
      } else if (pm[2] === 'tab') {
        runText += ' '
        runHtml += '&emsp;'
      } else if (pm[2] === 'br' && /w:type="page"/.test(pm[3] ?? '')) {
        hasInlinePageBreak = true
      } else {
        runText += '\n'
        runHtml += '<br>'
      }
    }

    if (runHtml) {
      let wrapped = runHtml
      if (runProps.bold) wrapped = `<strong>${wrapped}</strong>`
      if (runProps.italic) wrapped = `<em>${wrapped}</em>`
      if (runProps.underline) wrapped = `<u>${wrapped}</u>`
      if (runProps.strike) wrapped = `<del>${wrapped}</del>`
      if (runProps.vertAlign === 'superscript') wrapped = `<sup>${wrapped}</sup>`
      else if (runProps.vertAlign === 'subscript') wrapped = `<sub>${wrapped}</sub>`

      const spanStyles: string[] = []
      if (!headingLevel && runProps.fontSizePt && Math.abs(runProps.fontSizePt - 11) > 0.6) {
        spanStyles.push(`font-size:${runProps.fontSizePt.toFixed(1)}pt`)
      }
      if (runProps.color) spanStyles.push(`color:${runProps.color}`)
      if (runProps.bgColor) spanStyles.push(`background:${runProps.bgColor};padding:0 2pt`)
      if (spanStyles.length > 0) wrapped = `<span style="${spanStyles.join(';')}">${wrapped}</span>`

      htmlParts.push(wrapped)
      textParts.push(runText)
    }
  }

  for (const node of runs) {
    if (node.tag === 'w:hyperlink' || node.tag === 'w:ins') {
      const innerRuns = extractTopLevelBlocks(node.inner, ['w:r'])
      for (const r of innerRuns) await processRun(r.inner)
    } else if (node.tag === 'm:oMath' || node.tag === 'm:oMathPara') {
      const mathText = [...node.inner.matchAll(/<m:t\b[^>]*>([\s\S]*?)<\/m:t>/g)]
        .map((m) => decodeHtmlEntities(m[1]))
        .join('')
        .trim()
      if (mathText) {
        htmlParts.push(`<code class="docx-math">${escapeHtml(mathText)}</code>`)
        textParts.push(mathText)
      }
    } else {
      await processRun(node.inner)
    }
  }

  const text = textParts.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  const contentHtml = htmlParts.join('')
  if (!contentHtml) {
    return {
      html: hasInlinePageBreak ? '<div class="docx-page-break"></div>' : '',
      text: '',
      headingLevel: 0,
      pageBreakBefore: Boolean(resolved.pageBreakBefore),
      extraTexts
    }
  }

  const styleAttr = buildParaInlineStyle(resolved)
  const breakSuffix = hasInlinePageBreak ? '<div class="docx-page-break"></div>' : ''

  if (headingLevel > 0) {
    return {
      html: `<h${headingLevel}${styleAttr}>${contentHtml}</h${headingLevel}>${breakSuffix}`,
      text,
      headingLevel,
      pageBreakBefore: Boolean(resolved.pageBreakBefore),
      extraTexts
    }
  }
  if (listInfo) {
    return {
      html: `<li${styleAttr}>${contentHtml}</li>${breakSuffix}`,
      text,
      headingLevel: 0,
      listInfo,
      pageBreakBefore: Boolean(resolved.pageBreakBefore),
      extraTexts
    }
  }
  return {
    html: `<p${styleAttr}>${contentHtml}</p>${breakSuffix}`,
    text,
    headingLevel: 0,
    pageBreakBefore: Boolean(resolved.pageBreakBefore),
    extraTexts
  }
}

interface ParsedCell {
  html: string
  text: string
  colspan: number
  rowspan: number
  vMerge: 'none' | 'restart' | 'continue'
  widthCss?: string
  bgColor?: string
  vAlign?: string
  skip: boolean
}

async function renderDocxTable(tblInner: string, ctx: DocxRenderCtx): Promise<{ html: string; paragraphs: string[] }> {
  // 解析 tblGrid 列宽，计算列比例
  const gridCols = [...tblInner.matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)].map((m) => Number(m[1]))
  const totalGridW = gridCols.reduce((a, b) => a + b, 0)

  const rowBlocks = extractTopLevelBlocks(tblInner, ['w:tr'])
  const matrix: Array<{ isHeader: boolean; cells: ParsedCell[] }> = []
  const paragraphs: string[] = []

  for (let rIdx = 0; rIdx < rowBlocks.length; rIdx++) {
    const rowXml = rowBlocks[rIdx].inner
    const isHeader = rIdx === 0 || /<w:tblHeader\b(?![^>]*w:val="(?:0|false)")/.test(rowXml)
    const tcBlocks = extractTopLevelBlocks(rowXml, ['w:tc'])
    const cells: ParsedCell[] = []
    const rowTexts: string[] = []
    let colCursor = 0

    for (const tc of tcBlocks) {
      const tcPr = tc.inner.match(/<w:tcPr\b[^>]*>[\s\S]*?<\/w:tcPr>/)?.[0] ?? ''
      const spanMatch = tcPr.match(/<w:gridSpan\b[^>]*w:val="(\d+)"/)
      const colspan = spanMatch ? Math.max(1, Number(spanMatch[1])) : 1

      let vMerge: ParsedCell['vMerge'] = 'none'
      const vmTag = tcPr.match(/<w:vMerge\b[^>]*>/)?.[0]
      if (vmTag) {
        vMerge = xmlAttr(vmTag, 'w:val') === 'restart' ? 'restart' : 'continue'
      }

      let widthCss: string | undefined
      const tcWTag = tcPr.match(/<w:tcW\b[^>]*>/)?.[0]
      if (tcWTag) {
        const wVal = Number(xmlAttr(tcWTag, 'w:w'))
        const wType = xmlAttr(tcWTag, 'w:type') ?? 'dxa'
        if (wType === 'pct' && Number.isFinite(wVal) && wVal > 0) {
          widthCss = `${Math.min(100, wVal / 50).toFixed(1)}%`
        } else if (wType === 'dxa' && Number.isFinite(wVal) && wVal > 0 && totalGridW > 0) {
          widthCss = `${Math.min(100, (wVal / totalGridW) * 100).toFixed(1)}%`
        }
      } else if (totalGridW > 0 && colCursor < gridCols.length) {
        const spanW = gridCols.slice(colCursor, colCursor + colspan).reduce((a, b) => a + b, 0)
        if (spanW > 0) widthCss = `${Math.min(100, (spanW / totalGridW) * 100).toFixed(1)}%`
      }

      const shdTag = tcPr.match(/<w:shd\b[^>]*>/)?.[0]
      const bgColor = parseWordColorAttr(shdTag, ctx.theme)
      const vaVal = tcPr.match(/<w:vAlign\b[^>]*w:val="([^"]+)"/)?.[1]
      const vAlign = vaVal === 'center' ? 'middle' : vaVal === 'bottom' ? 'bottom' : undefined

      const cellParas = extractTopLevelBlocks(tc.inner, ['w:p'])
      const innerHtmls: string[] = []
      const innerTexts: string[] = []
      for (const cp of cellParas) {
        const rendered = await renderDocxParagraph(cp.inner, ctx)
        if (rendered.html) innerHtmls.push(rendered.html)
        if (rendered.text) innerTexts.push(rendered.text)
        if (rendered.extraTexts.length) innerTexts.push(...rendered.extraTexts)
      }

      const cellText = innerTexts.join(' ').trim()
      if (cellText) rowTexts.push(cellText)
      cells.push({
        html: innerHtmls.join(''),
        text: cellText,
        colspan,
        rowspan: 1,
        vMerge,
        widthCss,
        bgColor: bgColor && bgColor !== '#ffffff' ? bgColor : undefined,
        vAlign,
        skip: false
      })
      colCursor += colspan
    }

    matrix.push({ isHeader, cells })
    if (rowTexts.length > 0) paragraphs.push(rowTexts.join(' | '))
  }

  // 根据 w:vMerge 跨行计算 rowspan，并标记被合并的延续单元格跳过渲染
  const activeMergeByCol = new Map<number, ParsedCell>()
  for (const row of matrix) {
    let col = 0
    for (const cell of row.cells) {
      if (cell.vMerge === 'continue') {
        const anchor = activeMergeByCol.get(col)
        const anchorRow = anchor && matrix.find((candidate) => candidate.cells.includes(anchor))
        if (anchor && anchorRow?.isHeader === row.isHeader) {
          anchor.rowspan++
          cell.skip = true
        } else {
          activeMergeByCol.delete(col)
        }
      } else if (cell.vMerge === 'restart') {
        activeMergeByCol.set(col, cell)
      } else {
        for (let c = col; c < col + cell.colspan; c++) activeMergeByCol.delete(c)
      }
      col += cell.colspan
    }
  }

  const headRowsHtml: string[] = []
  const bodyRowsHtml: string[] = []

  for (let rIdx = 0; rIdx < matrix.length; rIdx++) {
    const row = matrix[rIdx]
    const cellsHtml = row.cells
      .filter((c) => !c.skip)
      .map((c) => {
        const tag = row.isHeader ? 'th' : 'td'
        const attrs: string[] = []
        if (c.colspan > 1) attrs.push(`colspan="${c.colspan}"`)
        if (c.rowspan > 1) attrs.push(`rowspan="${c.rowspan}"`)
        const styles: string[] = []
        if (c.widthCss) styles.push(`width:${c.widthCss}`)
        if (c.bgColor) styles.push(`background:${c.bgColor}`)
        if (c.vAlign) styles.push(`vertical-align:${c.vAlign}`)
        if (styles.length) attrs.push(`style="${styles.join(';')}"`)
        return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${c.html}</${tag}>`
      })
      .join('')
    if (!cellsHtml) continue
    const tr = `<tr>${cellsHtml}</tr>`
    if (row.isHeader && bodyRowsHtml.length === 0) headRowsHtml.push(tr)
    else bodyRowsHtml.push(tr)
  }

  if (headRowsHtml.length === 0 && bodyRowsHtml.length === 0) {
    return { html: '', paragraphs }
  }
  const thead = headRowsHtml.length ? `<thead>${headRowsHtml.join('')}</thead>` : ''
  const tbody = bodyRowsHtml.length ? `<tbody>${bodyRowsHtml.join('')}</tbody>` : ''
  return { html: `<table>${thead}${tbody}</table>`, paragraphs }
}

/* ============ DOCX 主入口 ============ */

export async function parseDocx(
  filePath: string,
  zipInput?: Awaited<ReturnType<typeof loadSafeZip>>
): Promise<ParsedRichDocument> {
  const zip = zipInput ?? await loadSafeZip(filePath)
  const rawDocXml = await zip.file('word/document.xml')?.async('string')
  if (!rawDocXml) throw new Error('该 Word 文档（.docx）结构异常或已损坏，无法导入')

  // 消除 mc:AlternateContent 双份副本（优先 Choice 以保留现代排版/公式）
  const docXml = resolveAlternateContent(rawDocXml, 'choice')
  const relsXml = await zip.file('word/_rels/document.xml.rels')?.async('string')
  const stylesXml = await zip.file('word/styles.xml')?.async('string')
  const numberingXml = await zip.file('word/numbering.xml')?.async('string')
  const themeXml = await zip.file('word/theme/theme1.xml')?.async('string')

  const rels = parseRelsMap(relsXml, 'word')
  const theme = parseThemeXml(themeXml)
  const styles = parseStylesXml(stylesXml, theme)
  const numbering = parseNumberingXml(numberingXml)
  const footnotes = await parseNotesMap(zip, 'word/footnotes.xml', 'w:footnote')
  const endnotes = await parseNotesMap(zip, 'word/endnotes.xml', 'w:endnote')

  const ctx: DocxRenderCtx = {
    zip,
    rels,
    theme,
    styles,
    numbering,
    footnotes,
    endnotes,
    usedNotes: [],
    imgBudget: { remaining: MAX_TOTAL_EMBEDDED_BYTES }
  }

  const bodyXml = docXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)?.[1] ?? docXml
  const pageGeo = parsePageGeometry(bodyXml)
  const topBlocks = extractTopLevelBlocks(bodyXml, ['w:p', 'w:tbl', 'w:sdt'])

  const htmlParts: string[] = []
  const paragraphs: string[] = []
  let firstHeading = ''
  const listStack: Array<{ tag: 'ol' | 'ul'; ilvl: number }> = []

  const closeListsTo = (targetLevel: number): void => {
    while (listStack.length > 0 && listStack[listStack.length - 1].ilvl >= targetLevel) {
      const closed = listStack.pop()!
      htmlParts.push(`</${closed.tag}>`)
    }
  }

  const handleBlocks = async (blocks: Array<{ tag: string; inner: string }>): Promise<void> => {
    for (const block of blocks) {
      if (block.tag === 'w:sdt') {
        const content = block.inner.match(/<w:sdtContent\b[^>]*>([\s\S]*?)<\/w:sdtContent>/)?.[1]
        if (content) {
          await handleBlocks(extractTopLevelBlocks(content, ['w:p', 'w:tbl']))
        }
        continue
      }
      if (block.tag === 'w:tbl') {
        closeListsTo(0)
        const tbl = await renderDocxTable(block.inner, ctx)
        if (tbl.html) htmlParts.push(tbl.html)
        paragraphs.push(...tbl.paragraphs)
        continue
      }
      const p = await renderDocxParagraph(block.inner, ctx)
      if (!p.html) continue
      if (p.listInfo) {
        const wantedTag: 'ol' | 'ul' = p.listInfo.ordered ? 'ol' : 'ul'
        while (
          listStack.length > 0 &&
          (listStack[listStack.length - 1].ilvl > p.listInfo.ilvl ||
            (listStack[listStack.length - 1].ilvl === p.listInfo.ilvl &&
              listStack[listStack.length - 1].tag !== wantedTag))
        ) {
          const closed = listStack.pop()!
          htmlParts.push(`</${closed.tag}>`)
        }
        if (listStack.length === 0 || listStack[listStack.length - 1].ilvl < p.listInfo.ilvl) {
          htmlParts.push(`<${wantedTag} style="list-style-type:${p.listInfo.listStyleType}">`)
          listStack.push({ tag: wantedTag, ilvl: p.listInfo.ilvl })
        }
      } else {
        closeListsTo(0)
      }
      htmlParts.push(p.html)
      if (p.text) {
        if (!firstHeading && p.headingLevel === 1) firstHeading = p.text
        paragraphs.push(p.text)
      }
      if (p.extraTexts.length > 0) paragraphs.push(...p.extraTexts)
    }
  }

  await handleBlocks(topBlocks)
  closeListsTo(0)

  // 追加正文引用的脚注 / 尾注
  if (ctx.usedNotes.length > 0) {
    const notesHtml = ctx.usedNotes
      .map((n) => `<p class="docx-fn-item"><sup>[${n.marker}]</sup> ${escapeHtml(n.text)}</p>`)
      .join('\n')
    htmlParts.push(`<section class="docx-footnotes"><hr>${notesHtml}</section>`)
    ctx.usedNotes.forEach((n) => paragraphs.push(`[${n.marker}] ${n.text}`))
  }

  const coreTitle = await readCoreTitle(zip)
  const title = coreTitle || firstHeading || basename(filePath)
  const extraCss = `
    @page {
      size: ${pageGeo.widthPt.toFixed(1)}pt ${pageGeo.heightPt.toFixed(1)}pt;
      margin: ${pageGeo.marginTopPt.toFixed(1)}pt ${pageGeo.marginRightPt.toFixed(1)}pt ${pageGeo.marginBottomPt.toFixed(1)}pt ${pageGeo.marginLeftPt.toFixed(1)}pt;
    }
    .docx-page-break { break-after: page; page-break-after: always; height: 0; }
    .docx-textbox { margin: 8pt 0; padding: 8pt 12pt; border: 0.8pt solid #cbd5e1; border-radius: 4pt; background: #f8fafc; break-inside: avoid; }
    .docx-math { font-family: 'Cambria Math', 'STIX Two Math', Georgia, serif; background: #f8fafc; padding: 1pt 4pt; }
    .docx-fn-ref { font-size: 7.5pt; color: #2563eb; margin-left: 1pt; }
    .docx-footnotes { margin-top: 16pt; font-size: 9pt; color: #475569; }
    .docx-fn-item { margin: 3pt 0; }
    table p { margin: 0 0 3pt; }
    table p:last-child { margin-bottom: 0; }
  `

  const html = wrapPrintHtml(htmlParts.join('\n'), { title, mode: 'document', extraCss })
  return { title, html, paragraphs }
}
