import { basename } from 'node:path'
import { escapeHtml, wrapPrintHtml, type ParsedRichDocument } from '../rich/htmlTemplate'
import { decodeByCodepage, decodeCp1252, lidToCodepage, parseOle2 } from './ole2'

/* ============ 传统二进制 Word (.doc) 解析（MS-DOC Piece Table + 脚注/文本框子流 + Word 95 兜底） ============ */

function stripWordFieldCodes(raw: string): string {
  // Word 域代码：\x13 指令 \x14 展示值 \x15（支持嵌套）
  let out = ''
  const stack: Array<'code' | 'result'> = []
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code === 0x13) {
      stack.push('code')
    } else if (code === 0x14) {
      if (stack.length > 0) stack[stack.length - 1] = 'result'
    } else if (code === 0x15) {
      if (stack.length > 0) stack.pop()
    } else if (stack.every((s) => s === 'result')) {
      out += raw[i]
    }
  }
  return out
}

interface ExtractedWordStories {
  body: string
  footnotes: string
  textboxes: string
}

function extractWordPieceTableText(wordDoc: Buffer, tableStream: Buffer): ExtractedWordStories | null {
  if (wordDoc.length < 0x20) return null
  const nFib = wordDoc.readUInt16LE(0x02)
  const lid = wordDoc.readUInt16LE(0x06)
  const codepage = lidToCodepage(lid)

  // Word 6.0 / 95（nFib < 0x00C1）采用简单的 fcMin..fcMac 连续字节区
  if (nFib < 0x00c1) {
    const fcMin = wordDoc.readUInt32LE(0x18)
    const fcMac = wordDoc.readUInt32LE(0x1c)
    if (fcMin >= 0x20 && fcMac > fcMin && fcMac <= wordDoc.length) {
      return {
        body: decodeByCodepage(wordDoc.subarray(fcMin, fcMac), codepage),
        footnotes: '',
        textboxes: ''
      }
    }
    return null
  }

  if (wordDoc.length < 0x1aa) return null

  // 动态定位 FibRgLw 与 FibRgFcLcb 起始位置以兼容不同 Word 97-2003 子版本
  const csw = wordDoc.readUInt16LE(0x20)
  const cslwOff = 0x22 + csw * 2
  if (cslwOff + 18 > wordDoc.length) return null
  const cslw = wordDoc.readUInt16LE(cslwOff)
  const lwStart = cslwOff + 2
  const readLw = (idx: number): number =>
    idx < cslw && lwStart + (idx + 1) * 4 <= wordDoc.length ? wordDoc.readUInt32LE(lwStart + idx * 4) : 0

  // FibRgLw97 子文档字符长度：3=ccpText, 4=ccpFtn, 5=ccpHdd, 6=ccpMcr, 7=ccpAtn, 8=ccpEdn, 9=ccpTxbx
  const ccpText = readLw(3)
  const ccpFtn = readLw(4)
  const ccpHdd = readLw(5)
  const ccpMcr = readLw(6)
  const ccpAtn = readLw(7)
  const ccpEdn = readLw(8)
  const ccpTxbx = readLw(9)
  const totalNeeded = ccpText + ccpFtn + ccpHdd + ccpMcr + ccpAtn + ccpEdn + ccpTxbx

  const cbRgFcLcbOff = cslwOff + 2 + cslw * 4
  if (cbRgFcLcbOff + 2 > wordDoc.length) return null
  const cbRgFcLcb = wordDoc.readUInt16LE(cbRgFcLcbOff)
  if (cbRgFcLcb <= 33) return null

  const fcClxOff = cbRgFcLcbOff + 2 + 33 * 8
  if (fcClxOff + 8 > wordDoc.length) return null
  const fcClx = wordDoc.readUInt32LE(fcClxOff)
  const lcbClx = wordDoc.readUInt32LE(fcClxOff + 4)
  if (lcbClx === 0 || fcClx + lcbClx > tableStream.length) return null

  // 遍历 Clx，跳过 Prc (0x01)，定位 Pcdt (0x02)
  let pos = fcClx
  const clxEnd = fcClx + lcbClx
  while (pos < clxEnd && tableStream[pos] === 0x01) {
    if (pos + 3 > clxEnd) return null
    const grpLen = tableStream.readUInt16LE(pos + 1)
    pos += 3 + grpLen
  }
  if (pos + 5 > clxEnd || tableStream[pos] !== 0x02) return null

  const lcbPlc = tableStream.readUInt32LE(pos + 1)
  const plcStart = pos + 5
  if (lcbPlc < 16 || plcStart + lcbPlc > tableStream.length) return null

  const pieceCount = Math.floor((lcbPlc - 4) / 12)
  if (pieceCount <= 0) return null

  const pieces: string[] = []
  let totalChars = 0
  for (let i = 0; i < pieceCount; i++) {
    const cpStart = tableStream.readUInt32LE(plcStart + i * 4)
    const cpEnd = tableStream.readUInt32LE(plcStart + (i + 1) * 4)
    if (cpEnd <= cpStart) continue
    const charCount = cpEnd - cpStart
    const pcdOff = plcStart + (pieceCount + 1) * 4 + i * 8
    if (pcdOff + 8 > tableStream.length) break
    const fcRaw = tableStream.readUInt32LE(pcdOff + 2)
    const isCompressed = (fcRaw & 0x40000000) !== 0
    const fc = fcRaw & 0x3fffffff

    let chunk = ''
    if (isCompressed) {
      const byteOff = Math.floor(fc / 2)
      const end = Math.min(wordDoc.length, byteOff + charCount)
      if (byteOff < end) chunk = decodeCp1252(wordDoc.subarray(byteOff, end))
    } else {
      const end = Math.min(wordDoc.length, fc + charCount * 2)
      if (fc < end) chunk = wordDoc.subarray(fc, end).toString('utf16le')
    }
    pieces.push(chunk)
    totalChars += chunk.length
    if (totalNeeded > 0 && totalChars >= totalNeeded) break
  }

  const fullText = pieces.join('')
  if (ccpText <= 0) return { body: fullText, footnotes: '', textboxes: '' }

  const body = fullText.slice(0, ccpText)
  const footnotes = ccpFtn > 0 ? fullText.slice(ccpText, ccpText + ccpFtn) : ''
  const txbxStart = ccpText + ccpFtn + ccpHdd + ccpMcr + ccpAtn + ccpEdn
  const textboxes = ccpTxbx > 0 && txbxStart < fullText.length
    ? fullText.slice(txbxStart, txbxStart + ccpTxbx)
    : ''
  return { body, footnotes, textboxes }
}

function fallbackScanDocText(wordDoc: Buffer): string {
  // 对极旧 Word 95 或无标准 Piece Table 的 .doc 做安全可读文本扫描兜底
  const chunks: string[] = []
  let cur = ''
  for (let i = 0; i + 1 < wordDoc.length; i += 2) {
    const code = wordDoc.readUInt16LE(i)
    const printable =
      code === 0x0d ||
      code === 0x0a ||
      code === 0x09 ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x4e00 && code <= 0x9fff)
    if (printable) {
      cur += String.fromCharCode(code)
    } else {
      if (cur.trim().length >= 16) chunks.push(cur.trim())
      cur = ''
    }
  }
  if (cur.trim().length >= 16) chunks.push(cur.trim())
  return chunks.join('\n')
}

export function parseLegacyDoc(buffer: Buffer, filePath: string): ParsedRichDocument {
  const ole = parseOle2(buffer)
  const wordDoc = ole.readStream('WordDocument')
  if (!wordDoc || wordDoc.length < 32) {
    throw new Error('该 .doc 文件结构异常或已损坏，请另存为 .docx 或 .pdf 后导入')
  }

  const flags = wordDoc.readUInt16LE(0x0a)
  const isEncrypted = (flags & 0x0100) !== 0
  if (isEncrypted) {
    throw new Error('该 .doc 文件已加密保护，请先解除密码后再导入')
  }
  const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table'
  const tableStream = ole.readStream(tableName) ?? ole.readStream('1Table') ?? ole.readStream('0Table')

  const extracted =
    extractWordPieceTableText(wordDoc, tableStream ?? Buffer.alloc(0)) ?? {
      body: fallbackScanDocText(wordDoc),
      footnotes: '',
      textboxes: ''
    }
  const combinedRaw = [extracted.body, extracted.textboxes, extracted.footnotes]
    .filter((part) => part.trim().length > 0)
    .join('\n')

  const normalized = stripWordFieldCodes(combinedRaw)
    .replace(/[\u000b\u000c]/g, '\n')
    .replace(/\r\n?/g, '\n')
    // 保留 \u0007 以识别 Word 表格单元格，其余不可见控制字符清除
    .replace(/[\u0000-\u0006\u0008\u000e-\u001f\u007f]/g, '')

  // 解析普通段落与 \u0007 分隔的 Word 表格行
  const rawLines = normalized.replace(/\u0007\u0007/g, '\u0007\n').split('\n')
  const htmlBlocks: string[] = []
  const paragraphs: string[] = []
  let tableRows: string[][] = []
  let firstTitle = ''

  const flushTable = (): void => {
    if (tableRows.length === 0) return
    const cols = tableRows.reduce((m, r) => Math.max(m, r.length), 0)
    const rowsHtml = tableRows
      .map((r, rIdx) => {
        const tag = rIdx === 0 ? 'th' : 'td'
        return `<tr>${Array.from({ length: cols }, (_, c) => `<${tag}>${escapeHtml(r[c] ?? '')}</${tag}>`).join('')}</tr>`
      })
      .join('')
    htmlBlocks.push(`<table><tbody>${rowsHtml}</tbody></table>`)
    tableRows = []
  }

  for (const rawLine of rawLines) {
    if (rawLine.includes('\u0007')) {
      const cells = rawLine
        .split('\u0007')
        .map((c) => c.replace(/[ \t]+/g, ' ').trim())
      // 去掉行尾 \u0007 产生的尾部空项
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop()
      if (cells.some(Boolean)) {
        tableRows.push(cells)
        paragraphs.push(cells.filter(Boolean).join(' | '))
      }
      continue
    }
    flushTable()
    const line = rawLine.replace(/[ \t]+/g, ' ').trim()
    if (!line) continue
    if (!firstTitle && htmlBlocks.length === 0 && line.length <= 80) {
      firstTitle = line
      htmlBlocks.push(`<h1>${escapeHtml(line)}</h1>`)
    } else {
      htmlBlocks.push(`<p>${escapeHtml(line)}</p>`)
    }
    paragraphs.push(line)
  }
  flushTable()

  if (paragraphs.length === 0) {
    throw new Error('未能从该 .doc 文件中提取到正文，请另存为 .docx 或 .pdf 后导入')
  }

  const title = firstTitle || (paragraphs[0].length <= 80 ? paragraphs[0] : basename(filePath))

  return {
    title,
    html: wrapPrintHtml(htmlBlocks.join('\n'), { title, mode: 'document' }),
    paragraphs
  }
}
