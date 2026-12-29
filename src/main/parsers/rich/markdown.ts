import { dirname } from 'node:path'
import { parseDocument } from '../text'
import {
  EMPTY_DOCUMENT_ERROR,
  escapeHtml,
  hasVisualHtmlMedia,
  resolveLocalImageDataUri,
  wrapPrintHtml,
  type ParsedRichDocument
} from './htmlTemplate'

function stripFrontmatter(raw: string): { content: string; frontmatterTitle?: string } {
  const normalized = raw.replace(/^\uFEFF/, '')
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return { content: normalized }
  const yaml = match[1]
  const titleMatch = yaml.match(/^\s*title\s*:\s*['"]?(.+?)['"]?\s*$/m)
  return {
    content: normalized.slice(match[0].length),
    frontmatterTitle: titleMatch?.[1]?.trim()
  }
}

function renderInlineFormattingOnly(escaped: string): string {
  return escaped
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?)]|$)/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
}

function renderInlineMarkdown(
  text: string,
  baseDir: string,
  footnoteOrder?: Map<string, number>
): string {
  // 依次保护：多反引号行内代码 → 行内数学公式 $...$ → 反斜杠转义 → 图片 → 链接 → 自动链接 → 脚注引用
  const tokens: string[] = []
  const placeholder = (html: string): string => {
    const idx = tokens.push(html) - 1
    return `\u0000MDTOK${idx}\u0000`
  }

  // 1. 支持多反引号行内代码（如 ``code with ` tick``）与单反引号
  let out = text.replace(/(`+)([^\n]+?)\1/g, (_m, _ticks: string, code: string) =>
    placeholder(`<code>${escapeHtml(code.trim())}</code>`)
  )

  // 2. 保护行内 LaTeX 数学公式 $...$（避免公式内下标 x_1 被误解析为斜体 <em>）
  out = out.replace(/(?<!\\)\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_m, expr: string) =>
    placeholder(`<span class="md-math-inline">${escapeHtml(expr)}</span>`)
  )

  // 3. CommonMark 反斜杠转义（\* \_ \# \[ \] \| \\ 等）
  out = out.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, (_m, ch: string) => placeholder(escapeHtml(ch)))

  // 4. 图片 ![alt](src "title")
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, src: string) => {
    const dataUri = resolveLocalImageDataUri(src, baseDir)
    if (dataUri) {
      return placeholder(`<img src="${dataUri}" alt="${escapeHtml(alt)}">`)
    }
    return placeholder(alt ? `<em>[Image: ${escapeHtml(alt)}]</em>` : '')
  })

  // 5. 脚注引用 [^id]
  if (footnoteOrder) {
    out = out.replace(/\[\^([^\]\s]+)\]/g, (_m, id: string) => {
      let num = footnoteOrder.get(id)
      if (!num) {
        num = footnoteOrder.size + 1
        footnoteOrder.set(id, num)
      }
      return placeholder(`<sup>[${num}]</sup>`)
    })
  }

  // 6. 链接 [text](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, href: string) => {
    const safeHref = /^(?:https?:|mailto:|#)/i.test(href.trim()) ? escapeHtml(href.trim()) : ''
    const renderedLabel = renderInlineFormattingOnly(escapeHtml(label))
    return placeholder(safeHref ? `<a href="${safeHref}">${renderedLabel}</a>` : renderedLabel)
  })

  // 7. 自动链接 <https://...>
  out = out.replace(/<(https?:\/\/[^\s>]+)>/g, (_m, url: string) => {
    const safe = escapeHtml(url)
    return placeholder(`<a href="${safe}">${safe}</a>`)
  })

  out = escapeHtml(out)
  out = renderInlineFormattingOnly(out)

  return out.replace(/\u0000MDTOK(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? '')
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim())
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('-')) return false
  const cells = splitTableRow(trimmed)
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(line).map((cell) => {
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
    if (cell.endsWith(':')) return 'right'
    return 'left'
  })
}

function renderMarkdownBlocks(
  content: string,
  baseDir: string,
  footnoteDefs?: Map<string, string>,
  footnoteOrder?: Map<string, number>
): string {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // 脚注定义 [^id]: 内容（由外层汇总到文档末尾）
    const fnDefMatch = line.match(/^\[\^([^\]\s]+)\]:\s*(.+)$/)
    if (fnDefMatch && footnoteDefs) {
      let body = fnDefMatch[2].trim()
      i++
      while (i < lines.length && /^(?:\s{2,}|\t)\S/.test(lines[i])) {
        body += ' ' + lines[i].trim()
        i++
      }
      footnoteDefs.set(fnDefMatch[1], body)
      continue
    }

    // 块级 LaTeX 数学公式 $$ ... $$
    if (/^\s*\$\$/.test(line)) {
      const sameLine = line.match(/^\s*\$\$(.+?)\$\$\s*$/)
      if (sameLine) {
        blocks.push(`<div class="md-math-block">${escapeHtml(sameLine[1].trim())}</div>`)
        i++
        continue
      }
      const mathLines: string[] = []
      const firstRest = line.replace(/^\s*\$\$/, '').trim()
      if (firstRest) mathLines.push(firstRest)
      i++
      while (i < lines.length) {
        if (/^\s*\$\$\s*$/.test(lines[i])) {
          i++
          break
        }
        mathLines.push(lines[i])
        i++
      }
      blocks.push(`<div class="md-math-block">${escapeHtml(mathLines.join('\n').trim())}</div>`)
      continue
    }

    // 围栏代码块 ``` / ~~~
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0]
      const fenceLen = fenceMatch[1].length
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        if (new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`).test(lines[i])) {
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // ATX 标题 # ~ ######
    const atxMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (atxMatch) {
      const level = atxMatch[1].length
      blocks.push(`<h${level}>${renderInlineMarkdown(atxMatch[2], baseDir, footnoteOrder)}</h${level}>`)
      i++
      continue
    }

    // 水平分隔线
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      blocks.push('<hr>')
      i++
      continue
    }

    // GFM 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line)
      const aligns = parseTableAlignments(lines[i + 1])
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i++
      }
      const headHtml = headers
        .map((cell, idx) => `<th style="text-align:${aligns[idx] ?? 'left'}">${renderInlineMarkdown(cell, baseDir, footnoteOrder)}</th>`)
        .join('')
      const bodyRowsHtml = rows
        .map(
          (row) =>
            `<tr>${headers
              .map(
                (_h, idx) =>
                  `<td style="text-align:${aligns[idx] ?? 'left'}">${renderInlineMarkdown(row[idx] ?? '', baseDir, footnoteOrder)}</td>`
              )
              .join('')}</tr>`
        )
        .join('')
      blocks.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyRowsHtml}</tbody></table>`)
      continue
    }

    // 引用块 >
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push(`<blockquote>${renderMarkdownBlocks(quoteLines.join('\n'), baseDir, footnoteDefs, footnoteOrder)}</blockquote>`)
      continue
    }

    // 支持多级缩进嵌套的有序 / 无序 / 任务列表
    const listMatch = line.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.+)$/)
    if (listMatch) {
      const listHtml: string[] = []
      const stack: Array<{ indent: number; tag: 'ol' | 'ul' }> = []
      const closeTo = (targetIndent: number, tag?: 'ol' | 'ul'): void => {
        while (stack.length > 0) {
          const top = stack[stack.length - 1]
          if (top.indent > targetIndent || (top.indent === targetIndent && tag && top.tag !== tag)) {
            listHtml.push(`</${stack.pop()!.tag}>`)
          } else {
            break
          }
        }
      }

      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.+)$/)
        if (!m) break
        const indent = m[1].replace(/\t/g, '  ').length
        const tag: 'ol' | 'ul' = m[3] ? 'ol' : 'ul'
        let itemText = m[4]
        i++
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
          !/^\s*(?:#{1,6}\s|>|`{3,}|~{3,}|\$\$)/.test(lines[i])
        ) {
          itemText += ' ' + lines[i].trim()
          i++
        }
        itemText = itemText.replace(/^\[([ xX])\]\s+/, (_tm, flag: string) => (flag.toLowerCase() === 'x' ? '☑ ' : '☐ '))
        closeTo(indent, tag)
        if (stack.length === 0 || stack[stack.length - 1].indent < indent) {
          listHtml.push(`<${tag}>`)
          stack.push({ indent, tag })
        }
        listHtml.push(`<li>${renderInlineMarkdown(itemText, baseDir, footnoteOrder)}</li>`)
      }
      while (stack.length > 0) listHtml.push(`</${stack.pop()!.tag}>`)
      blocks.push(listHtml.join(''))
      continue
    }

    // Setext 标题（下划线 === / ---）
    if (i + 1 < lines.length && /^\s*(=+|-+)\s*$/.test(lines[i + 1])) {
      const level = lines[i + 1].trim().startsWith('=') ? 1 : 2
      blocks.push(`<h${level}>${renderInlineMarkdown(trimmed, baseDir, footnoteOrder)}</h${level}>`)
      i += 2
      continue
    }

    // 普通段落
    const paraLines: string[] = [trimmed]
    i++
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(?:#{1,6}\s|>|`{3,}|~{3,}|\$\$|(?:[-*_]\s*){3,}$|(?:[-*+]|\d+\.)\s+)/.test(lines[i]) &&
      !/^\[\^[^\]\s]+\]:/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim())
      i++
    }
    blocks.push(`<p>${renderInlineMarkdown(paraLines.join(' '), baseDir, footnoteOrder)}</p>`)
  }

  return blocks.join('\n')
}

export function parseMarkdownToHtml(raw: string, sourcePath: string): ParsedRichDocument {
  const { content, frontmatterTitle } = stripFrontmatter(raw)
  const parsed = parseDocument(content, sourcePath)
  const title = frontmatterTitle || parsed.title
  const baseDir = dirname(sourcePath)
  const footnoteDefs = new Map<string, string>()
  const footnoteOrder = new Map<string, number>()
  let bodyHtml = renderMarkdownBlocks(content, baseDir, footnoteDefs, footnoteOrder)

  if (footnoteDefs.size > 0) {
    const orderedIds = [...footnoteOrder.keys()].filter((id) => footnoteDefs.has(id))
    for (const id of footnoteDefs.keys()) {
      if (!orderedIds.includes(id)) orderedIds.push(id)
    }
    const items = orderedIds
      .map((id) => `<li>${renderInlineMarkdown(footnoteDefs.get(id)!, baseDir)}</li>`)
      .join('')
    bodyHtml += `\n<section class="md-footnotes"><hr><ol>${items}</ol></section>`
  }

  const hasMedia = hasVisualHtmlMedia(bodyHtml)
  const hasVisibleText = bodyHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length > 0
  if (!hasMedia && (parsed.paragraphs.length === 0 || !hasVisibleText)) {
    throw new Error(EMPTY_DOCUMENT_ERROR)
  }

  const html = wrapPrintHtml(bodyHtml, { title, mode: 'document' })
  return { title, html, paragraphs: parsed.paragraphs }
}
