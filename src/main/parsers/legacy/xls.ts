import { basename } from 'node:path'
import { escapeHtml, wrapPrintHtml, type ParsedRichDocument } from '../rich/htmlTemplate'
import { decodeCp1252, parseOle2 } from './ole2'

/* ============ 传统二进制 Excel (.xls BIFF8) 内置解析 ============ */

function decodeRkNumber(rk: number): number {
  const isInt = (rk & 0x02) !== 0
  const div100 = (rk & 0x01) !== 0
  let val: number
  if (isInt) {
    val = rk >> 2
  } else {
    const tmp = Buffer.alloc(8)
    tmp.writeUInt32LE(0, 0)
    tmp.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4)
    val = tmp.readDoubleLE(0)
  }
  return div100 ? val / 100 : val
}

function formatExcelNumber(val: number): string {
  if (!Number.isFinite(val)) return ''
  if (Number.isInteger(val)) return String(val)
  return Number(val.toFixed(6)).toString()
}

export function parseLegacyXls(buffer: Buffer, filePath: string): ParsedRichDocument {
  const ole = parseOle2(buffer)
  const wb = ole.readStream('Workbook') ?? ole.readStream('Book')
  if (!wb || wb.length < 4) {
    throw new Error('该 .xls 文件结构异常或已损坏，请另存为 .xlsx 或 .pdf 后导入')
  }

  const sst: string[] = []
  const sheetNames: string[] = []
  const sheets: Array<{ name: string; grid: Map<number, Map<number, string>> }> = []
  let currentGrid: Map<number, Map<number, string>> | null = null
  let sheetIdx = 0

  const setCell = (row: number, col: number, val: string): void => {
    const trimmed = val.trim()
    if (!trimmed || row > 2000 || col > 40) return
    if (!currentGrid) {
      currentGrid = new Map()
      sheets.push({ name: sheetNames[sheetIdx] ?? `Sheet ${sheetIdx + 1}`, grid: currentGrid })
      sheetIdx++
    }
    let rowMap = currentGrid.get(row)
    if (!rowMap) {
      rowMap = new Map()
      currentGrid.set(row, rowMap)
    }
    rowMap.set(col, trimmed)
  }

  let pos = 0
  while (pos + 4 <= wb.length) {
    const recId = wb.readUInt16LE(pos)
    const recLen = wb.readUInt16LE(pos + 2)
    const dataStart = pos + 4
    const dataEnd = Math.min(wb.length, dataStart + recLen)

    if (recId === 0x0809 && recLen >= 4) {
      // BOF: dt === 0x0010 表示新工作表开始
      const dt = wb.readUInt16LE(dataStart + 2)
      if (dt === 0x0010) {
        currentGrid = new Map()
        sheets.push({ name: sheetNames[sheetIdx] ?? `Sheet ${sheetIdx + 1}`, grid: currentGrid })
        sheetIdx++
      }
    } else if (recId === 0x0085 && recLen >= 8) {
      // BOUNDSHEET：工作表名称
      const nameLen = wb[dataStart + 6]
      const flags = wb[dataStart + 7]
      const isUtf16 = (flags & 0x01) !== 0
      const byteLen = isUtf16 ? nameLen * 2 : nameLen
      if (dataStart + 8 + byteLen <= dataEnd) {
        const name = isUtf16
          ? wb.subarray(dataStart + 8, dataStart + 8 + byteLen).toString('utf16le')
          : decodeCp1252(wb.subarray(dataStart + 8, dataStart + 8 + byteLen))
        if (name.trim()) sheetNames.push(name.trim())
      }
    } else if (recId === 0x00fc && recLen >= 8) {
      // BIFF8 SST（Shared String Table，支持紧随其后的 CONTINUE 0x003C 分块拼接）
      const sstChunks: Buffer[] = [wb.subarray(dataStart, dataEnd)]
      let look = dataEnd
      while (look + 4 <= wb.length && wb.readUInt16LE(look) === 0x003c) {
        const contLen = wb.readUInt16LE(look + 2)
        const contStart = look + 4
        const contEnd = Math.min(wb.length, contStart + contLen)
        sstChunks.push(wb.subarray(contStart, contEnd))
        look = contEnd
      }
      // 记录块边界位置以便跨 CONTINUE 边界时正确读取新块首字节编码标志
      const chunkEnds: number[] = []
      let acc = 0
      for (const ch of sstChunks) {
        acc += ch.length
        chunkEnds.push(acc)
      }
      const sstBuf = Buffer.concat(sstChunks)
      const uniqueCount = Math.min(10000, sstBuf.readUInt32LE(4))
      let p = 8
      let chunkIdx = 0

      for (let i = 0; i < uniqueCount && p + 3 <= sstBuf.length; i++) {
        while (chunkIdx < chunkEnds.length && p >= chunkEnds[chunkIdx]) chunkIdx++
        const cch = sstBuf.readUInt16LE(p)
        let isUtf16 = (sstBuf[p + 2] & 0x01) !== 0
        const hasRichText = (sstBuf[p + 2] & 0x08) !== 0
        const hasExt = (sstBuf[p + 2] & 0x04) !== 0
        p += 3
        let rtRuns = 0
        let extLen = 0
        if (hasRichText && p + 2 <= sstBuf.length) {
          rtRuns = sstBuf.readUInt16LE(p)
          p += 2
        }
        if (hasExt && p + 4 <= sstBuf.length) {
          extLen = sstBuf.readUInt32LE(p)
          p += 4
        }

        let remainingChars = cch
        let str = ''
        while (remainingChars > 0 && p < sstBuf.length) {
          while (chunkIdx < chunkEnds.length && p >= chunkEnds[chunkIdx]) chunkIdx++
          const blockEnd = chunkEnds[chunkIdx] ?? sstBuf.length
          const availBytes = blockEnd - p
          const charWidth = isUtf16 ? 2 : 1
          const takeChars = Math.min(remainingChars, Math.floor(availBytes / charWidth))
          if (takeChars <= 0) break
          const byteLen = takeChars * charWidth
          str += isUtf16
            ? sstBuf.subarray(p, p + byteLen).toString('utf16le')
            : decodeCp1252(sstBuf.subarray(p, p + byteLen))
          p += byteLen
          remainingChars -= takeChars
          // 跨 CONTINUE 块边界：新块首字节为续段编码标志（0=Latin1, 1=UTF-16LE）
          if (remainingChars > 0 && p === blockEnd && p < sstBuf.length) {
            isUtf16 = (sstBuf[p] & 0x01) !== 0
            p++
            chunkIdx++
          }
        }
        sst.push(str.trim())
        p += rtRuns * 4 + extLen
      }
      pos = look
      continue
    } else if (recId === 0x0006 && recLen >= 20) {
      // BIFF8 FORMULA：读取缓存的数值结果（非字符串/错误占位）
      const row = wb.readUInt16LE(dataStart)
      const col = wb.readUInt16LE(dataStart + 2)
      const isSpecial = wb.readUInt16LE(dataStart + 12) === 0xffff
      if (!isSpecial) {
        const num = wb.readDoubleLE(dataStart + 6)
        setCell(row, col, formatExcelNumber(num))
      } else if (wb[dataStart + 6] === 0x00 && dataEnd + 4 <= wb.length && wb.readUInt16LE(dataEnd) === 0x0207) {
        // 紧随 FORMULA 的 STRING (0x0207) 缓存字符串结果
        const sLen = wb.readUInt16LE(dataEnd + 2)
        const sStart = dataEnd + 4
        if (sLen >= 3 && sStart + 3 <= wb.length) {
          const cch = wb.readUInt16LE(sStart)
          const isUtf16 = (wb[sStart + 2] & 0x01) !== 0
          const bLen = isUtf16 ? cch * 2 : cch
          if (sStart + 3 + bLen <= wb.length) {
            const val = isUtf16
              ? wb.subarray(sStart + 3, sStart + 3 + bLen).toString('utf16le')
              : decodeCp1252(wb.subarray(sStart + 3, sStart + 3 + bLen))
            setCell(row, col, val)
          }
        }
      }
    } else if (recId === 0x00fd && recLen >= 10) {
      // LABELSST：行、列、SST 下标
      const row = wb.readUInt16LE(dataStart)
      const col = wb.readUInt16LE(dataStart + 2)
      const sstIdx = wb.readUInt32LE(dataStart + 6)
      if (sstIdx < sst.length) setCell(row, col, sst[sstIdx])
    } else if (recId === 0x0203 && recLen >= 14) {
      // NUMBER：IEEE 754 浮点数
      const row = wb.readUInt16LE(dataStart)
      const col = wb.readUInt16LE(dataStart + 2)
      const num = wb.readDoubleLE(dataStart + 6)
      setCell(row, col, formatExcelNumber(num))
    } else if (recId === 0x027e && recLen >= 10) {
      // RK：紧凑数值
      const row = wb.readUInt16LE(dataStart)
      const col = wb.readUInt16LE(dataStart + 2)
      const rk = wb.readInt32LE(dataStart + 6)
      setCell(row, col, formatExcelNumber(decodeRkNumber(rk)))
    } else if (recId === 0x00bd && recLen >= 10) {
      // MULRK：同行连续多列 RK 数值
      const row = wb.readUInt16LE(dataStart)
      const colFirst = wb.readUInt16LE(dataStart + 2)
      const colLast = wb.readUInt16LE(dataEnd - 2)
      let p = dataStart + 4
      for (let col = colFirst; col <= colLast && p + 6 <= dataEnd - 2; col++, p += 6) {
        const rk = wb.readInt32LE(p + 2)
        setCell(row, col, formatExcelNumber(decodeRkNumber(rk)))
      }
    } else if (recId === 0x0204 && recLen >= 8) {
      // LABEL
      const row = wb.readUInt16LE(dataStart)
      const col = wb.readUInt16LE(dataStart + 2)
      const cch = wb.readUInt16LE(dataStart + 6)
      if (dataStart + 8 + cch <= dataEnd) {
        const str = decodeCp1252(wb.subarray(dataStart + 8, dataStart + 8 + cch))
        setCell(row, col, str)
      }
    }
    pos = dataEnd
  }

  const title = basename(filePath)
  const nonEmptySheets = sheets.filter((s) => s.grid.size > 0)

  if (nonEmptySheets.length > 0) {
    const sectionHtmls: string[] = []
    const paragraphs: string[] = []
    for (const s of nonEmptySheets) {
      const sortedRows = [...s.grid.keys()].sort((a, b) => a - b)
      let maxCol = 0
      for (const r of sortedRows) {
        for (const c of s.grid.get(r)!.keys()) {
          if (c + 1 > maxCol) maxCol = c + 1
        }
      }
      const rowsData = sortedRows.map((r) => {
        const rm = s.grid.get(r)!
        return Array.from({ length: maxCol }, (_, c) => rm.get(c) ?? '')
      })
      const [header, ...bodyRows] = rowsData
      const thead = `<thead><tr>${header.map((v) => `<th>${escapeHtml(v)}</th>`).join('')}</tr></thead>`
      const tbody = bodyRows
        .map((r) => `<tr>${r.map((v) => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`)
        .join('')
      sectionHtmls.push(
        `<section class="sheet-section"><h2 class="sheet-title">${escapeHtml(s.name)}</h2><table>${thead}<tbody>${tbody}</tbody></table></section>`
      )
      paragraphs.push(`[${s.name}]`, ...rowsData.map((r) => r.filter(Boolean).join(' | ')).filter(Boolean))
    }
    return {
      title,
      html: wrapPrintHtml(sectionHtmls.join('\n'), { title, mode: 'spreadsheet' }),
      paragraphs
    }
  }

  // 若文件不含单元格坐标记录，则回退为 SST 文本列表
  const fallbackStrings = sst.filter(Boolean)
  if (fallbackStrings.length === 0) {
    throw new Error('未能从该 .xls 文件中提取到文本，请另存为 .xlsx 或 .pdf 后导入')
  }
  const rowsHtml = fallbackStrings.map((s) => `<tr><td>${escapeHtml(s)}</td></tr>`).join('')
  const bodyHtml = `<section class="sheet-section"><h2 class="sheet-title">${escapeHtml(title)}</h2><table><tbody>${rowsHtml}</tbody></table></section>`
  return {
    title,
    html: wrapPrintHtml(bodyHtml, { title, mode: 'spreadsheet' }),
    paragraphs: fallbackStrings
  }
}
