import { app, BrowserWindow } from 'electron'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { ANNOTATION_COLOR_META, formatAnnotationLocation, sortAnnotations, type ReaderAnnotation } from '@shared/annotations'
import type { ExportFormat, ExportOptions } from '@shared/export'
import type { DocData, ParaPair } from '@shared/types'

const PDF_HEADER = Buffer.from('%PDF-')
const PRINT_TIMEOUT_MS = 60_000

export interface PdfRendererDeps {
  renderHtmlToPdf: (html: string, outputPdfPath: string) => Promise<boolean>
}

export interface PdfExportResult {
  ok: boolean
  effectiveFormat: 'pdf-bilingual' | 'pdf-zh' | 'pdf-inplace'
  bytes: number
}

function htmlEscape(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function text(value: unknown): string {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim()
}

function watermark(options: ExportOptions): string {
  if (!options.includeWatermark) return ''
  return `<div class="watermark">${htmlEscape(text(options.watermarkText) || `原页 · Insitu 导出 · ${new Date().toLocaleDateString('zh-CN')}`)}</div>`
}

function profileHtml(doc: DocData): string {
  const profile = doc.profile
  if (!profile) return ''
  const terms = profile.keyTerms.length > 0
    ? `<h2>术语表</h2><table><thead><tr><th>原文</th><th>译文</th><th>备注</th></tr></thead><tbody>${profile.keyTerms
        .map((term) => `<tr><td>${htmlEscape(term.en)}</td><td>${htmlEscape(term.zh)}</td><td>${htmlEscape(term.note)}</td></tr>`)
        .join('')}</tbody></table>`
    : ''
  return `<section class="profile"><h1>文档简介</h1><p><b>领域：</b>${htmlEscape(profile.domain)}</p><p><b>摘要：</b>${htmlEscape(profile.summary)}</p><p><b>适读对象：</b>${htmlEscape(profile.audience)}</p><p><b>风格：</b>${htmlEscape(profile.style)}</p>${terms}</section>`
}

function translated(pair: ParaPair): string {
  return pair.zhStatus === 'done' && text(pair.zh) ? text(pair.zh) : '（待翻译）'
}

function pairHtml(pair: ParaPair, index: number, mode: 'bilingual' | 'zh'): string {
  if (mode === 'zh') return `<article class="pair zh-only"><h2>${index + 1}</h2><p>${htmlEscape(translated(pair))}</p></article>`
  return `<article class="pair"><div class="en"><span class="label">原文</span>${htmlEscape(text(pair.en))}</div><div class="zh"><span class="label">译文</span>${htmlEscape(translated(pair))}</div></article>`
}

function inplacePairHtml(pair: ParaPair, pageHeight: number): string {
  if (!pair.bbox || pair.layoutType === 'formula' || pair.layoutType === 'unknown') return ''
  const bbox = pair.bbox
  const top = Math.max(0, pageHeight - bbox.y - bbox.height)
  const size = Math.max(7, Math.min(30, pair.fontSize ?? Math.max(8, bbox.height * 0.72)))
  return `<div class="inplace-text" style="left:${bbox.x}pt;top:${top}pt;width:${Math.max(12, bbox.width)}pt;min-height:${Math.max(8, bbox.height)}pt;font-size:${size}pt">${htmlEscape(translated(pair))}</div>`
}

const CSS = `
@page { size: A4; margin: 16mm 14mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; color: #1d1b19; background: #fff; }
body { font-family: "Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "Source Han Sans SC", Arial, sans-serif; font-size: 10.5pt; line-height: 1.62; }
h1 { font-family: "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "Microsoft YaHei", "SimSun", serif; font-size: 20pt; margin: 0 0 12pt; }
h2 { font-size: 12pt; margin: 12pt 0 5pt; }
p { margin: 0 0 7pt; white-space: pre-wrap; overflow-wrap: anywhere; }
.cover { page-break-after: always; }
.cover h1 { margin-top: 18mm; }
.profile { border-top: 1px solid #bbb; padding-top: 8pt; margin-bottom: 12pt; }
.profile p { margin-bottom: 4pt; }
table { width: 100%; border-collapse: collapse; margin: 6pt 0 12pt; font-size: 9pt; }
th, td { border: 1px solid #aaa; padding: 4pt 6pt; text-align: left; vertical-align: top; }
.pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16pt; border-bottom: 1px solid #e0ddd8; padding: 8pt 0; break-inside: avoid; }
.pair .en, .pair .zh { white-space: pre-wrap; overflow-wrap: anywhere; }
.label { display: block; color: #766e65; font-size: 8pt; letter-spacing: 0; margin-bottom: 2pt; }
.zh-only { display: block; }
.watermark { position: fixed; right: 5mm; bottom: 4mm; color: rgba(100, 94, 88, .35); font-size: 7.5pt; transform: rotate(-8deg); }
.inplace-page { position: relative; page-break-after: always; overflow: hidden; }
.inplace-page .source-note { position: absolute; left: 0; top: 0; color: #777; font-size: 7pt; }
.inplace-text { position: absolute; overflow: hidden; background: rgba(255,255,255,.94); color: #171513; line-height: 1.2; padding: 1pt 2pt; overflow-wrap: anywhere; }
.notes-section { page-break-before: always; border-top: 1px solid #bbb; padding-top: 10pt; }
.note-card { border-left: 3pt solid #c48820; padding: 5pt 8pt; margin: 0 0 8pt; background: #faf8f4; break-inside: avoid; }
.note-card.green { border-left-color: #3d9968; }
.note-card.blue { border-left-color: #447fc9; }
.note-card.rose { border-left-color: #cf5b75; }
.note-meta { font-size: 8.5pt; color: #6c655c; margin-bottom: 3pt; }
.note-quote { font-size: 9.5pt; color: #3d3832; margin: 0 0 4pt; }
.note-paired { font-size: 9pt; color: #6c655c; margin: 0 0 4pt; }
`

function annotationsHtml(annotations: ReaderAnnotation[]): string {
  if (annotations.length === 0) return ''
  const cards = sortAnnotations(annotations, 'position')
    .map((item) => {
      const meta = ANNOTATION_COLOR_META[item.color]
      const quote = item.quote.trim() ? `<p class="note-quote">「${htmlEscape(text(item.quote))}」</p>` : ''
      const paired = item.pairedQuote?.trim()
        ? `<p class="note-paired">${item.side === 'en' ? '对应译文' : '对应原文'}：${htmlEscape(text(item.pairedQuote))}</p>`
        : ''
      const note = item.note.trim() ? `<p>${htmlEscape(text(item.note))}</p>` : ''
      return `<article class="note-card ${item.color}"><div class="note-meta">${htmlEscape(`${formatAnnotationLocation(item)} · ${meta.label}（${meta.shortLabel}）`)}</div>${quote}${paired}${note}</article>`
    })
    .join('')
  return `<section class="notes-section"><h1>精读笔记与高亮</h1>${cards}</section>`
}

export function buildPdfHtml(
  doc: DocData,
  format: ExportFormat,
  options: ExportOptions = {},
  annotations: ReaderAnnotation[] = []
): { html: string; effectiveFormat: 'pdf-bilingual' | 'pdf-zh' | 'pdf-inplace' } {
  const canInplace = format === 'pdf-inplace' && doc.sourceFormat === 'pdf' && Boolean(doc.pdfPages?.length) && doc.pairs.some((pair) => pair.bbox)
  const effectiveFormat = canInplace ? 'pdf-inplace' : format === 'pdf-zh' ? 'pdf-zh' : 'pdf-bilingual'
  const title = text(doc.title || doc.name) || '未命名文档'
  let extraCss = ''
  let body = `<section class="cover"><h1>${htmlEscape(title)}</h1>${watermark(options)}${options.includeProfile ? profileHtml(doc) : ''}</section>`
  if (effectiveFormat === 'pdf-inplace') {
    const pageRuleBySize = new Map<string, string>()
    const pageRules: string[] = []
    body += doc.pdfPages!
      .map((page) => {
        const w = Math.max(1, Number.isFinite(page.width) ? page.width : 595)
        const h = Math.max(1, Number.isFinite(page.height) ? page.height : 842)
        const sizeKey = `${w}x${h}`
        let pageName = pageRuleBySize.get(sizeKey)
        if (!pageName) {
          pageName = `inplace-p${pageRuleBySize.size}`
          pageRuleBySize.set(sizeKey, pageName)
          pageRules.push(`@page ${pageName} { size: ${w}pt ${h}pt; margin: 0; }`)
        }
        return `<section class="inplace-page" style="page:${pageName};width:${w}pt;height:${h}pt"><div class="source-note">${page.page}</div>${doc.pairs
          .filter((pair) => pair.bbox?.page === page.page)
          .map((pair) => inplacePairHtml(pair, h))
          .join('')}</section>`
      })
      .join('')
    if (pageRules.length > 0) extraCss = `\n${pageRules.join('\n')}`
  } else {
    body += `<main class="pairs">${doc.pairs.map((pair, index) => pairHtml(pair, index, effectiveFormat === 'pdf-zh' ? 'zh' : 'bilingual')).join('')}</main>`
  }
  if (options.includeAnnotations && annotations.length > 0) {
    body += annotationsHtml(annotations)
  }
  return {
    effectiveFormat,
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';"><style>${CSS}${extraCss}</style></head><body>${body}</body></html>`
  }
}

async function renderHtmlToPdfDefault(html: string, outputPdfPath: string): Promise<boolean> {
  if (typeof BrowserWindow !== 'function' || (typeof app?.isReady === 'function' && !app.isReady())) return false
  const tmpDir = mkdtempSync(join(tmpdir(), 'bilingual-reader-export-'))
  const htmlPath = join(tmpDir, 'document.html')
  writeFileSync(htmlPath, html, 'utf8')
  let win: BrowserWindow | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      width: 1024,
      height: 768,
      webPreferences: { javascript: false, sandbox: true }
    })
    const print = async (): Promise<Buffer> => {
      await win!.loadFile(htmlPath)
      return win!.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
    }
    const pdf = await Promise.race<Buffer>([
      print(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('PDF 渲染超时')), PRINT_TIMEOUT_MS)
      })
    ])
    if (!pdf || pdf.length < 32 || !pdf.subarray(0, 5).equals(PDF_HEADER)) return false
    mkdirSync(dirname(outputPdfPath), { recursive: true })
    writeFileSync(outputPdfPath, pdf)
    return true
  } catch (err) {
    console.warn('[exporter] PDF 渲染失败:', err)
    return false
  } finally {
    if (timer) clearTimeout(timer)
    if (win && !win.isDestroyed()) win.destroy()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

const DEFAULT_DEPS: PdfRendererDeps = { renderHtmlToPdf: renderHtmlToPdfDefault }

export async function exportPdf(
  doc: DocData,
  outputPdfPath: string,
  format: 'pdf-bilingual' | 'pdf-zh' | 'pdf-inplace',
  options: ExportOptions = {},
  deps: Partial<PdfRendererDeps> = {},
  annotations: ReaderAnnotation[] = []
): Promise<PdfExportResult> {
  const built = buildPdfHtml(doc, format, options, annotations)
  const ok = await ({ ...DEFAULT_DEPS, ...deps }).renderHtmlToPdf(built.html, outputPdfPath)
  return { ok, effectiveFormat: built.effectiveFormat, bytes: ok && existsSync(outputPdfPath) ? readFileSync(outputPdfPath).length : 0 }
}
