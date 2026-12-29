import type { WordItem } from '@shared/types'

const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\t': '&#9;'
}
const html = (value: string): string => value.replace(/[&<>"'\t]/g, (char) => HTML_ENTITIES[char])
  .replace(/\r\n?|\n/g, '<br>')
const tagPart = (value: string): string => value.normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '_')
  .replace(/^_+|_+$/g, '')
const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim()
const md = (value: string): string => value.replace(/([\\`*_{}\[\]()#+.!|<>~=-])/g, '\\$1')
const quote = (value: string): string => value.split(/\r\n?|\n/).map((line) => `> ${md(line.trim())}`).join('\n')

function exportTags(bookName: string, source = ''): string[] {
  const book = tagPart(bookName)
  const doc = source === '—' ? '' : tagPart(source)
  return [book ? `单词本-${book}` : '单词本', ...(doc ? [`来源-${doc}`] : [])]
}

export function buildAnkiTsv(words: readonly WordItem[], bookName: string): string {
  const rows = words.map((word) => {
    const front = `<b>${html(word.word)}</b>${word.phon ? `<br><small>${html(word.phon)}</small>` : ''}`
    const back = [
      word.pos ? `<i>${html(word.pos)}</i>` : '',
      html(word.def || '—'),
      word.eg ? `<blockquote>${html(word.eg)}</blockquote>` : '',
      `<small>来源：${html(word.src || '—')}</small>`
    ].filter(Boolean).join('<br>')
    return [front, back, '', exportTags(bookName, word.src).join(' ')].join('\t')
  })
  return ['#separator:tab', '#html:true', '#tags column:4', ...rows].join('\n') + '\n'
}

export function buildObsidianMarkdown(words: readonly WordItem[], bookName: string): string {
  const title = oneLine(bookName) || '单词本'
  const entries = words.map((word) => {
    const heading = oneLine(word.word) || '未命名词条'
    // Obsidian 双链将这些字符解释为目标路径、锚点或别名；保留原词显示并禁用歧义链接。
    const link = /[\[\]#|^:/\\<>"?*]/.test(heading) || heading === '.' || heading === '..'
      ? md(heading) : `[[${heading}]]`
    const notation = [word.pos ?? '', word.phon].map((value) => md(oneLine(value))).filter(Boolean).join(' · ')
    return [
      `## ${link}`,
      '',
      `> [!note] ${notation || '释义'}`,
      quote(word.def || '—'),
      ...(word.eg ? ['', '> [!example] 例句', quote(word.eg)] : []),
      '',
      `来源：${md(oneLine(word.src) || '—')}`,
      `标签：${exportTags(bookName, word.src).map((item) => `#${item}`).join(' ')}`
    ].join('\n')
  })
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    `tags: [${exportTags(bookName).map((item) => JSON.stringify(item)).join(', ')}]`,
    '---',
    '',
    `# ${md(title)}`,
    '',
    entries.join('\n\n')
  ].join('\n') + '\n'
}
