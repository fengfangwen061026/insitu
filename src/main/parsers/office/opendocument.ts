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
  readZipImageDataUri,
  xmlAttr
} from './ooxmlCore'

const MAX_SHEET_ROWS = 2000

function extractOdfPlainText(xml: string): string {
  return decodeHtmlEntities(
    xml
      .replace(/<text:tab\b[^>]*\/>/g, ' ')
      .replace(/<text:line-break\b[^>]*\/>/g, '\n')
      .replace(/<text:s\b[^>]*\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/** OpenDocument (ODT / ODP / ODS) 解析 */
export async function parseOpenDocument(
  filePath: string,
  kind: 'odt' | 'odp' | 'ods',
  zipInput?: Awaited<ReturnType<typeof loadSafeZip>>
): Promise<ParsedRichDocument> {
  const zip = zipInput ?? await loadSafeZip(filePath)
  const contentXml = await zip.file('content.xml')?.async('string')
  if (!contentXml) throw new Error(`该 ${kind.toUpperCase()} 文件结构异常或已损坏，无法导入`)
  const metaXml = await zip.file('meta.xml')?.async('string')
  const metaTitle = metaXml?.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i)?.[1]?.trim() ?? ''
  const title = (metaTitle ? decodeHtmlEntities(metaTitle) : '') || basename(filePath)

  if (kind === 'odp') {
    const pages = extractTopLevelBlocks(contentXml, ['draw:page'])
    const slideHtmls: string[] = []
    const paragraphs: string[] = []
    const imgBudget = { remaining: MAX_TOTAL_EMBEDDED_BYTES }

    for (let i = 0; i < pages.length; i++) {
      const pBlocks = extractTopLevelBlocks(pages[i].inner, ['text:h', 'text:p'])
      const slideTexts = pBlocks.map((b) => extractOdfPlainText(b.inner)).filter(Boolean)
      const imgRefs = [...pages[i].inner.matchAll(/<draw:image\b[^>]*xlink:href="([^"]+)"/g)].map((m) => m[1])
      const imgs: string[] = []
      for (const href of imgRefs) {
        const uri = await readZipImageDataUri(zip, href, imgBudget)
        if (uri) imgs.push(`<img src="${uri}" alt="">`)
      }
      if (slideTexts.length === 0 && imgs.length === 0) continue
      paragraphs.push(...slideTexts)
      const [first, ...rest] = slideTexts
      const titleHtml = first ? `<h1 class="slide-title">${escapeHtml(first)}</h1>` : ''
      const bodyHtml = rest.map((t) => `<p>${escapeHtml(t)}</p>`).join('')
      const imgHtml = imgs.length ? `<div class="slide-media-grid">${imgs.join('')}</div>` : ''
      slideHtmls.push(
        `<section class="slide">${titleHtml}<div class="slide-body">${bodyHtml}${imgHtml}</div><span class="slide-num">${i + 1}</span></section>`
      )
    }

    return {
      title,
      html: wrapPrintHtml(slideHtmls.join('\n'), { title, mode: 'slides' }),
      paragraphs
    }
  }

  if (kind === 'ods') {
    const tables = extractTopLevelBlocks(contentXml, ['table:table'])
    const sectionHtmls: string[] = []
    const paragraphs: string[] = []

    for (let tIdx = 0; tIdx < tables.length; tIdx++) {
      const tableName = xmlAttr(tables[tIdx].openTag, 'table:name') ?? `Sheet ${tIdx + 1}`
      const rowBlocks = extractTopLevelBlocks(tables[tIdx].inner, ['table:table-row'])
      const rows: string[][] = []
      for (const rb of rowBlocks) {
        if (rows.length >= MAX_SHEET_ROWS) break
        const cellBlocks = extractTopLevelBlocks(rb.inner, ['table:table-cell'])
        const values: string[] = []
        for (const cb of cellBlocks) {
          const repeat = Math.min(50, Number(xmlAttr(cb.openTag, 'table:number-columns-repeated') ?? '1') || 1)
          const text = extractOdfPlainText(cb.inner)
          if (!text && repeat > 10) break
          for (let r = 0; r < repeat; r++) values.push(text)
        }
        if (values.some(Boolean)) rows.push(values)
      }
      if (rows.length === 0) continue
      const maxCol = Math.min(40, rows.reduce((m, r) => Math.max(m, r.length), 0))
      const thead = `<thead><tr>${Array.from({ length: maxCol }, (_, i) => `<th>${escapeHtml(rows[0][i] ?? '')}</th>`).join('')}</tr></thead>`
      const tbody = rows
        .slice(1)
        .map((r) => `<tr>${Array.from({ length: maxCol }, (_, i) => `<td>${escapeHtml(r[i] ?? '')}</td>`).join('')}</tr>`)
        .join('')
      sectionHtmls.push(
        `<section class="sheet-section"><h2 class="sheet-title">${escapeHtml(tableName)}</h2><table>${thead}<tbody>${tbody}</tbody></table></section>`
      )
      paragraphs.push(`[${tableName}]`, ...rows.map((r) => r.filter(Boolean).join(' | ')).filter(Boolean))
    }

    return {
      title,
      html: wrapPrintHtml(sectionHtmls.join('\n'), { title, mode: 'spreadsheet' }),
      paragraphs
    }
  }

  // ODT 文档
  const bodyXml = contentXml.match(/<office:text\b[^>]*>([\s\S]*?)<\/office:text>/)?.[1] ?? contentXml
  const blocks = extractTopLevelBlocks(bodyXml, ['text:h', 'text:p', 'text:list', 'table:table'])
  const htmlParts: string[] = []
  const paragraphs: string[] = []

  for (const blk of blocks) {
    if (blk.tag === 'text:h') {
      const level = Math.min(6, Math.max(1, Number(xmlAttr(blk.openTag, 'text:outline-level') ?? '2') || 2))
      const text = extractOdfPlainText(blk.inner)
      if (!text) continue
      htmlParts.push(`<h${level}>${escapeHtml(text)}</h${level}>`)
      paragraphs.push(text)
    } else if (blk.tag === 'text:p') {
      const text = extractOdfPlainText(blk.inner)
      if (!text) continue
      htmlParts.push(`<p>${escapeHtml(text)}</p>`)
      paragraphs.push(text)
    } else if (blk.tag === 'text:list') {
      const items = extractTopLevelBlocks(blk.inner, ['text:list-item'])
        .map((li) => extractOdfPlainText(li.inner))
        .filter(Boolean)
      if (items.length === 0) continue
      htmlParts.push(`<ul>${items.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`)
      paragraphs.push(...items)
    } else if (blk.tag === 'table:table') {
      const rows = extractTopLevelBlocks(blk.inner, ['table:table-row'])
      const rowHtmls: string[] = []
      for (let r = 0; r < rows.length; r++) {
        const cells = extractTopLevelBlocks(rows[r].inner, ['table:table-cell'])
        const texts = cells.map((c) => extractOdfPlainText(c.inner))
        const tag = r === 0 ? 'th' : 'td'
        rowHtmls.push(`<tr>${texts.map((t) => `<${tag}>${escapeHtml(t)}</${tag}>`).join('')}</tr>`)
        const joined = texts.filter(Boolean).join(' | ')
        if (joined) paragraphs.push(joined)
      }
      if (rowHtmls.length) htmlParts.push(`<table><tbody>${rowHtmls.join('')}</tbody></table>`)
    }
  }

  return {
    title,
    html: wrapPrintHtml(htmlParts.join('\n'), { title, mode: 'document' }),
    paragraphs
  }
}
