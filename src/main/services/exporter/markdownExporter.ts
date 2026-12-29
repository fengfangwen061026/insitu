import { ANNOTATION_COLOR_META, formatAnnotationLocation, sortAnnotations, type ReaderAnnotation } from '@shared/annotations'
import type { ExportOptions } from '@shared/export'
import type { DocData, DocProfile, ParaPair } from '@shared/types'

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim()
}

function markdownCell(value: string): string {
  return cleanText(value).replace(/\|/g, '\\|').replace(/\n/g, '<br>')
}

function profileMarkdown(profile: DocProfile | null | undefined): string {
  if (!profile) return ''
  const lines = [
    '## 文档简介',
    '',
    `- **领域**：${markdownCell(profile.domain)}`,
    `- **摘要**：${markdownCell(profile.summary)}`,
    `- **适读对象**：${markdownCell(profile.audience)}`,
    `- **风格**：${markdownCell(profile.style)}`
  ]
  if (profile.keyTerms.length > 0) {
    lines.push('', '### 术语表', '', '| 原文 | 译文 | 备注 |', '| --- | --- | --- |')
    for (const term of profile.keyTerms) {
      lines.push(`| ${markdownCell(term.en)} | ${markdownCell(term.zh)} | ${markdownCell(term.note)} |`)
    }
  }
  if (profile.outline.length > 0) {
    lines.push('', '### 结构提要')
    for (const item of profile.outline) lines.push(`- ${markdownCell(item.gist)}`)
  }
  return lines.join('\n')
}

function watermarkMarkdown(options: ExportOptions): string {
  if (!options.includeWatermark) return ''
  const text = cleanText(options.watermarkText) || `原页 · Insitu 导出 · ${new Date().toLocaleDateString('zh-CN')}`
  return `> **导出水印**：${markdownCell(text)}`
}

function translatedText(pair: ParaPair): string {
  return pair.zhStatus === 'done' && cleanText(pair.zh) ? cleanText(pair.zh) : '（待翻译）'
}

function annotationsMarkdown(annotations: ReaderAnnotation[]): string {
  if (annotations.length === 0) return ''
  const sorted = sortAnnotations(annotations, 'position')
  const lines = ['## 精读笔记与高亮', '']
  for (const item of sorted) {
    const meta = ANNOTATION_COLOR_META[item.color]
    lines.push(`### ${formatAnnotationLocation(item)} · ${meta.label}（${meta.shortLabel}）`, '')
    if (item.quote.trim()) {
      for (const qLine of cleanText(item.quote).split('\n')) lines.push(`> ${qLine}`)
      lines.push('')
    }
    if (item.pairedQuote?.trim()) {
      lines.push(`- **${item.side === 'en' ? '对应译文' : '对应原文'}**：${cleanText(item.pairedQuote)}`, '')
    }
    if (item.note.trim()) {
      lines.push(cleanText(item.note), '')
    }
  }
  return lines.join('\n')
}

export function exportMarkdown(
  doc: DocData,
  format: 'md-bilingual' | 'md-zh',
  options: ExportOptions = {},
  annotations: ReaderAnnotation[] = []
): string {
  const title = cleanText(doc.title || doc.name) || '未命名文档'
  const lines = [`# ${title}`, '']
  if (options.includeWatermark) lines.push(watermarkMarkdown(options), '')
  if (options.includeProfile) lines.push(profileMarkdown(doc.profile), '')

  doc.pairs.forEach((pair, index) => {
    const en = cleanText(pair.en)
    const zh = translatedText(pair)
    lines.push(`## ${index + 1}`, '')
    if (format === 'md-zh') {
      lines.push(zh, '')
    } else {
      lines.push(`**原文**`, '', en || '（空段落）', '', `**译文**`, '', zh, '')
    }
  })
  if (options.includeAnnotations && annotations.length > 0) {
    lines.push(annotationsMarkdown(annotations), '')
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
}
