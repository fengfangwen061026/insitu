import { basename, dirname } from 'node:path'
import { parseDocument } from '../text'
import {
  decodeHtmlEntities,
  EMPTY_DOCUMENT_ERROR,
  escapeHtml,
  hasVisualHtmlMedia,
  resolveLocalImageDataUri,
  wrapPrintHtml,
  type ParsedRichDocument
} from './htmlTemplate'

/* ============ 纯文本 → HTML ============ */

export function parsePlainTextToHtml(raw: string, sourcePath: string): ParsedRichDocument {
  const parsed = parseDocument(raw, sourcePath)
  if (parsed.paragraphs.length === 0) {
    throw new Error(EMPTY_DOCUMENT_ERROR)
  }
  const blocks = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
  const html = wrapPrintHtml(blocks.join('\n'), { title: parsed.title, mode: 'document' })
  return { title: parsed.title, html, paragraphs: parsed.paragraphs }
}

/* ============ HTML 清洗与提取 ============ */

function stripNonContentBlocks(html: string, replacement: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, replacement)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, replacement)
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, replacement)
    .replace(/<!--[\s\S]*?-->/g, replacement)
}

function extractHtmlBodyFragment(rawHtml: string): string {
  const bodyMatch = rawHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  if (bodyMatch) return bodyMatch[1]
  return rawHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
}

function extractHtmlParagraphs(rawHtml: string): string[] {
  const withoutNoise = stripNonContentBlocks(rawHtml, ' ').replace(
    /<(iframe|object|applet)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ' '
  )
  const body = extractHtmlBodyFragment(withoutNoise)
  const parts = body.split(/<\/?(?:p|div|h[1-6]|li|blockquote|section|article|tr|pre|dt|dd|figcaption|br)\b[^>]*>/i)
  return parts
    .map((part) => decodeHtmlEntities(part.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
}

const MAX_PRINT_IMAGE_DATA_CHARS = 50 * 1024 * 1024

function sanitizePrintCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<\/style\b[^>]*>?/gi, '')
    .replace(/</g, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/\burl\s*\([^)]*\)/gi, 'none')
    .replace(/(?:-[a-z]+-)?\b(?:image-set|expression)\s*\([^)]*\)/gi, 'none')
}

function sanitizeBodyMarkup(body: string, baseDir: string): string {
  let remainingImageChars = MAX_PRINT_IMAGE_DATA_CHARS
  return body.replace(/<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)>|</gi,
    (_tag, close: string, rawName: string | undefined, rawAttrs: string) => {
      if (!rawName) return '&lt;'
      const name = rawName.toLowerCase()
      if (/^(?:head|html|body|meta|link|base|embed|iframe|object|applet|script|style)$/.test(name)) return ''
      if (close) return `</${name}>`
      const attrs = new Map<string, string>()
      const selfClosing = /\/\s*$/.test(rawAttrs)
      for (const match of rawAttrs.replace(/\/\s*$/, '').matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        const key = match[1].toLowerCase()
        let value = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
        if (attrs.has(key) || !/^[a-z_][\w:.-]*$/i.test(key) || key.startsWith('on')) continue
        if (key === 'src' || key === 'srcset' || key === 'background' || key === 'poster' || key === 'srcdoc') {
          if (name !== 'img' || key !== 'src' || remainingImageChars <= 0) continue
          const data = resolveLocalImageDataUri(value, baseDir)
          if (!data) continue
          remainingImageChars -= data.length
          if (remainingImageChars < 0) continue
          value = data
        }
        if (key === 'href' || key === 'xlink:href') {
          value = value.trim()
          if (!value.startsWith('#') && !(name === 'a' && /^https?:\/\//i.test(value))) continue
        }
        if (key === 'style' || (name !== 'a' && /\burl\s*\(/i.test(value))) value = sanitizePrintCss(value)
        attrs.set(key, value)
      }
      if (name === 'img' && !attrs.has('src')) return ''
      const attributes = [...attrs].map(([key, value]) => ` ${key}="${escapeHtml(value)}"`).join('')
      return `<${rawName}${attributes}${selfClosing ? ' /' : ''}>`
    })
}

export function sanitizeHtmlForPdf(rawHtml: string, sourcePath: string): ParsedRichDocument {
  const titleMatch =
    rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ??
    rawHtml.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
  const cleanTitle = titleMatch
    ? decodeHtmlEntities(titleMatch.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    : ''
  const title = cleanTitle || basename(sourcePath)
  const paragraphs = extractHtmlParagraphs(rawHtml)

  const styles = [...rawHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => sanitizePrintCss(m[1]))
    .join('\n')

  const fragment = extractHtmlBodyFragment(stripNonContentBlocks(rawHtml, ''))
    .replace(/<(iframe|object|applet)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const body = sanitizeBodyMarkup(fragment, dirname(sourcePath))

  if (paragraphs.length === 0 && !hasVisualHtmlMedia(body)) {
    throw new Error(EMPTY_DOCUMENT_ERROR)
  }

  const html = wrapPrintHtml(body, { title, mode: 'document', extraCss: styles })
  return { title, html, paragraphs }
}
