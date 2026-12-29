import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve } from 'node:path'

export const EMPTY_DOCUMENT_ERROR = '文件为空或无法解析出段落'

export interface ParsedRichDocument {
  title: string
  html: string
  paragraphs: string[]
}

/** 检测渲染正文是否包含合法的内联位图或非空 SVG 图形（用于保留纯图文档，同时拦截空白页） */
export function hasVisualHtmlMedia(html: string): boolean {
  const body =
    html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ??
    html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
  const clean = body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  return (
    /<img\b[^>]*\bsrc\s*=\s*(?:"data:image\/|'data:image\/)/i.test(clean) ||
    /<svg\b[^>]*>[\s\S]*?<[a-z][\s\S]*?<\/svg>/i.test(clean)
  )
}

export interface WrapPrintHtmlOptions {
  title?: string
  mode?: 'document' | 'slides' | 'spreadsheet' | 'image'
  /** 幻灯片页面宽度（英寸），默认 13.333（16:9） */
  pageWidthIn?: number
  /** 幻灯片页面高度（英寸），默认 7.5（16:9） */
  pageHeightIn?: number
  /** 图片页宽度（pt） */
  pageWidthPt?: number
  /** 图片页高度（pt） */
  pageHeightPt?: number
  extraCss?: string
}

const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml'
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&copy;/gi, '©')
    .replace(/&reg;/gi, '®')
    .replace(/&trade;/gi, '™')
    .replace(/&amp;/gi, '&')
}

export function mimeForImageExt(ext: string): string | null {
  return IMAGE_MIME_BY_EXT[ext.toLowerCase()] ?? null
}

/** 仅允许加载文档所在目录树内的相对路径图片，防止 ../ 或绝对路径越权读取本机文件 */
export function resolveLocalImageDataUri(src: string, baseDir: string): string | null {
  const trimmed = src.trim().replace(/^<|>$/g, '')
  if (!trimmed) return null
  if (/^data:image\//i.test(trimmed)) {
    // 调用方也会把返回值用于 HTML 属性，仅接收无需引号或实体的图片数据。
    return trimmed.length <= MAX_INLINE_IMAGE_BYTES * 1.4 &&
      /^data:image\/(?:png|jpe?g|webp|gif|bmp|svg\+xml)(?:;[a-z0-9=-]+)*,[^\s\x00-\x1f"'&<>]+$/i.test(trimmed)
      ? trimmed : null
  }
  if (/^[a-z][a-z0-9+.-]*:|^[\\/]{2}/i.test(trimmed)) return null

  const cleanSrc = trimmed.split(/[?#]/)[0]
  let decoded = cleanSrc
  try {
    decoded = decodeURIComponent(cleanSrc)
  } catch {
    // 保留原始路径
  }
  if (isAbsolute(decoded) || /^[\\/]|^[a-z][a-z0-9+.-]*:/i.test(decoded)) return null
  const resolvedBase = resolve(baseDir)
  const absPath = resolve(resolvedBase, decoded)
  const rel = relative(resolvedBase, absPath)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  const mime = mimeForImageExt(extname(absPath))
  if (!mime || !existsSync(absPath)) return null
  try {
    const realBase = realpathSync(resolvedBase)
    const realPath = realpathSync(absPath)
    const realRel = relative(realBase, realPath)
    if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) return null
    const st = statSync(realPath)
    if (!st.isFile() || st.size <= 0 || st.size > MAX_INLINE_IMAGE_BYTES) return null
    const data = readFileSync(realPath)
    return `data:${mime};base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

/** 构造带严格 CSP 与打印 CSS 的独立 HTML 文档（供 Electron printToPDF 使用） */
export function wrapPrintHtml(bodyHtml: string, options: WrapPrintHtmlOptions = {}): string {
  const mode = options.mode ?? 'document'
  const title = escapeHtml(options.title ?? 'Document')

  let pageRule = '@page { size: A4 portrait; margin: 18mm 18mm 18mm 18mm; }'
  let modeCss = `
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', 'PingFang SC', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', Arial, sans-serif;
      font-size: 11pt;
      line-height: 1.68;
      color: #1c1917;
      background: #ffffff;
      margin: 0;
      padding: 0;
      word-wrap: break-word;
      overflow-wrap: break-word;
    }
    h1, h2, h3, h4, h5, h6 {
      color: #111827;
      font-weight: 700;
      line-height: 1.32;
      margin: 16pt 0 7pt;
      break-after: avoid;
      page-break-after: avoid;
    }
    h1 { font-size: 20pt; margin-top: 0; padding-bottom: 5pt; border-bottom: 1pt solid #e5e7eb; }
    h2 { font-size: 15.5pt; }
    h3 { font-size: 13pt; }
    h4 { font-size: 11.5pt; }
    p { margin: 0 0 9pt; }
    ul, ol { margin: 0 0 10pt; padding-left: 20pt; }
    li { margin: 3pt 0; }
    p, li { orphans: 3; widows: 3; }
    blockquote {
      margin: 10pt 0;
      padding: 6pt 12pt;
      border-left: 3pt solid #cbd5e1;
      background: #f8fafc;
      color: #334155;
      break-inside: avoid;
    }
    blockquote p:last-child { margin-bottom: 0; }
    .md-math-block {
      margin: 10pt 0;
      padding: 8pt 12pt;
      background: #f8fafc;
      border: 0.6pt solid #e2e8f0;
      border-radius: 4pt;
      font-family: 'Cambria Math', 'STIX Two Math', Georgia, serif;
      text-align: center;
      break-inside: avoid;
    }
    .md-math-inline {
      font-family: 'Cambria Math', 'STIX Two Math', Georgia, serif;
      background: #f8fafc;
      padding: 0 3pt;
      border-radius: 2pt;
    }
    .md-footnotes { margin-top: 16pt; font-size: 9pt; color: #475569; }
    .md-footnotes ol { padding-left: 16pt; }
    pre {
      margin: 10pt 0;
      padding: 9pt 11pt;
      background: #f5f5f4;
      border: 0.6pt solid #e7e5e4;
      border-radius: 4pt;
      font-family: 'SF Mono', Menlo, 'Cascadia Mono', Consolas, 'Microsoft YaHei', 'Liberation Mono', monospace;
      font-size: 9.2pt;
      line-height: 1.48;
      white-space: pre-wrap;
      word-break: break-word;
      break-inside: avoid;
    }
    code {
      font-family: 'SF Mono', Menlo, 'Cascadia Mono', Consolas, 'Microsoft YaHei', 'Liberation Mono', monospace;
      font-size: 9.5pt;
      background: #f5f5f4;
      padding: 1pt 3.5pt;
      border-radius: 3pt;
    }
    pre code { background: transparent; padding: 0; border-radius: 0; font-size: inherit; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 10pt 0 12pt;
      font-size: 9.8pt;
      line-height: 1.45;
    }
    th, td {
      border: 0.6pt solid #d6d3d1;
      padding: 5pt 7pt;
      text-align: left;
      vertical-align: top;
    }
    th { background: #f5f5f4; font-weight: 600; color: #1c1917; }
    tr { break-inside: avoid; }
    hr { border: none; border-top: 0.8pt solid #e5e7eb; margin: 14pt 0; }
    img { max-width: 100%; height: auto; display: block; margin: 10pt auto; break-inside: avoid; }
    a { color: #1d4ed8; text-decoration: none; }
    .doc-meta-note { font-size: 9.5pt; color: #6b7280; margin-bottom: 12pt; }
  `

  if (mode === 'slides') {
    const w = Math.max(4, Math.min(20, options.pageWidthIn ?? 13.333))
    const h = Math.max(3, Math.min(15, options.pageHeightIn ?? 7.5))
    pageRule = `@page { size: ${w.toFixed(3)}in ${h.toFixed(3)}in; margin: 0; }`
    modeCss = `
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; background: #ffffff; }
      body {
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Helvetica Neue', 'PingFang SC', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', Arial, sans-serif;
        color: #18181b;
      }
      .slide {
        position: relative;
        width: ${w.toFixed(3)}in;
        height: ${h.toFixed(3)}in;
        padding: 0.55in 0.7in;
        background: #ffffff;
        overflow: hidden;
        page-break-after: always;
        break-after: page;
        display: flex;
        flex-direction: column;
        gap: 14pt;
      }
      .slide:last-child { page-break-after: auto; break-after: auto; }
      .slide-positioned { padding: 0; display: block; }
      .slide-box {
        position: absolute;
        overflow: hidden;
        line-height: 1.35;
        word-wrap: break-word;
      }
      .slide-box p { margin: 0 0 6pt; }
      .slide-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
      .slide-title {
        font-size: 26pt;
        font-weight: 700;
        line-height: 1.25;
        color: #0f172a;
        margin: 0 0 6pt;
        border-bottom: 1.5pt solid #e2e8f0;
        padding-bottom: 8pt;
      }
      .slide-subtitle {
        font-size: 18pt;
        font-weight: 500;
        color: #475569;
        margin: 0 0 8pt;
      }
      .slide-body {
        flex: 1;
        min-height: 0;
        font-size: 16pt;
        line-height: 1.5;
        color: #1e293b;
        display: flex;
        flex-direction: column;
        gap: 10pt;
      }
      .slide-body p { margin: 0 0 8pt; }
      .slide-body ul { margin: 0 0 8pt; padding-left: 24pt; }
      .slide-body li { margin: 5pt 0; }
      .slide-media-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 12pt;
        align-items: center;
        justify-content: center;
        margin-top: 6pt;
      }
      .slide-media-grid img {
        max-width: 100%;
        max-height: ${(h * 0.48).toFixed(2)}in;
        object-fit: contain;
        border-radius: 4pt;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 13pt;
        line-height: 1.35;
      }
      th, td { border: 0.8pt solid #cbd5e1; padding: 6pt 9pt; text-align: left; }
      th { background: #f1f5f9; font-weight: 600; }
      .slide-num {
        position: absolute;
        right: 0.45in;
        bottom: 0.25in;
        font-size: 10pt;
        color: #94a3b8;
      }
    `
  } else if (mode === 'spreadsheet') {
    pageRule = '@page { size: A4 landscape; margin: 12mm; }'
    modeCss = `
      body {
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', 'PingFang SC', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', Arial, sans-serif;
        font-size: 9.5pt;
        line-height: 1.45;
        color: #1c1917;
        background: #ffffff;
        margin: 0;
      }
      .sheet-section { page-break-after: always; break-after: page; }
      .sheet-section:last-child { page-break-after: auto; break-after: auto; }
      h2.sheet-title {
        font-size: 14pt;
        font-weight: 700;
        margin: 0 0 8pt;
        color: #0f172a;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        table-layout: auto;
        font-size: 9pt;
      }
      thead { display: table-header-group; }
      th, td {
        border: 0.5pt solid #d6d3d1;
        padding: 4pt 6pt;
        text-align: left;
        vertical-align: top;
        word-break: break-word;
      }
      th { background: #f5f5f4; font-weight: 600; }
      tr:nth-child(even) td { background: #fafaf9; }
      tr { break-inside: avoid; }
      .sheet-note { font-size: 8.5pt; color: #78716c; margin-top: 6pt; }
    `
  } else if (mode === 'image') {
    const w = Math.max(200, Math.round(options.pageWidthPt ?? 595))
    const h = Math.max(200, Math.round(options.pageHeightPt ?? 842))
    pageRule = `@page { size: ${w}pt ${h}pt; margin: 0; }`
    modeCss = `
      html, body {
        margin: 0;
        padding: 0;
        width: ${w}pt;
        height: ${h}pt;
        background: #ffffff;
        overflow: hidden;
      }
      .img-page {
        width: ${w}pt;
        height: ${h}pt;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .img-page img {
        max-width: 100%;
        max-height: 100%;
        width: 100%;
        height: 100%;
        object-fit: contain;
        display: block;
      }
    `
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline';">
<title>${title}</title>
<style>
${pageRule}
${modeCss}
${options.extraCss ?? ''}
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`
}
