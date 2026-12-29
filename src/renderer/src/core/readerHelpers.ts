export interface ReaderTextToken {
  text: string
  isWord: boolean
  normalized: string
}

/** 将英文段落拆分为可点击的单词与非单词片段（供 PDF 底部取词条渲染） */
export function tokenizeEnglishWords(raw: string): ReaderTextToken[] {
  if (!raw.trim()) return []
  const tokens: ReaderTextToken[] = []
  const re = /[a-zA-Z]+(?:['’-][a-zA-Z]+)*/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(raw)) !== null) {
    if (match.index > last) {
      tokens.push({ text: raw.slice(last, match.index), isWord: false, normalized: '' })
    }
    const wordText = match[0]
    tokens.push({
      text: wordText,
      isWord: true,
      normalized: wordText.replace(/’/g, "'").toLowerCase()
    })
    last = match.index + wordText.length
  }
  if (last < raw.length) {
    tokens.push({ text: raw.slice(last), isWord: false, normalized: '' })
  }
  return tokens
}

/** 规范化查词输入的英文单词：统一弯撇号、去除两端连字符/撇号并小写 */
export function normalizeLookupWord(rawWord: string): string {
  return rawWord
    .replace(/’/g, "'")
    .replace(/[^a-zA-Z'-]/g, '')
    .replace(/^['-]+|['-]+$/g, '')
    .toLowerCase()
}

/** 生成查词浮窗底部的单词本归属提示文案 */
export function buildWordbookHint(folderPath: string, wordbookNames: string[]): string {
  const books = wordbookNames.map((name) => `「${name}」`)
  if (books.length > 0 && folderPath) return `${folderPath} · 自动收录至 ${books.join('、')}`
  if (books.length > 0) return `自动收录至 ${books.join('、')}`
  if (folderPath) return `${folderPath}（创建关联该文件夹的单词本后会自动归入）`
  return ''
}

/** 计算查词浮窗在视口内的安全定位坐标（优先显示在锚点下方，放不下时翻转至上方） */
export function computeWordPopoverPosition(
  anchor: { left: number; top: number; bottom: number },
  popSize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 12,
  gap = 10
): { x: number; y: number } {
  const x = Math.min(Math.max(margin, anchor.left), Math.max(margin, viewport.width - popSize.width - margin))
  const belowY = anchor.bottom + gap
  const aboveY = anchor.top - popSize.height - gap
  let y: number
  if (belowY + popSize.height <= viewport.height - margin) {
    y = Math.max(margin, belowY)
  } else if (aboveY >= margin) {
    y = aboveY
  } else {
    y = Math.max(margin, viewport.height - popSize.height - margin)
  }
  return { x, y }
}

/** 根据已保存的段落下标与百分比恢复安全的段落下标 */
export function computeResumeParaIndex(
  pairsLength: number,
  lastParaIdx: number | undefined,
  pct: number
): number {
  if (pairsLength <= 0) return 0
  const raw = lastParaIdx || Math.floor((pct / 100) * pairsLength)
  return Math.max(0, Math.min(pairsLength - 1, raw))
}
