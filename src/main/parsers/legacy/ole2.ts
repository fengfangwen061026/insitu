import { OLE2_MAGIC } from './sniff'

/* ============ 纯 TS OLE2 / CFBF 复合文档流读取器 ============ */

const ENDOFCHAIN = 0xfffffffe
const FREESECT = 0xffffffff
const MAXREGSECT = 0xfffffffa

interface Ole2DirEntry {
  name: string
  type: number
  startSector: number
  size: number
}

export interface Ole2CompoundFile {
  readStream: (name: string) => Buffer | null
  listStreams: () => string[]
}

export function parseOle2(buffer: Buffer): Ole2CompoundFile {
  if (buffer.length < 512 || !buffer.subarray(0, 8).equals(OLE2_MAGIC)) {
    throw new Error('文件格式异常或已损坏，无法读取')
  }

  const sectorShift = buffer.readUInt16LE(0x1e)
  const miniSectorShift = buffer.readUInt16LE(0x20)
  if ((sectorShift !== 9 && sectorShift !== 12) || miniSectorShift < 3 || miniSectorShift > sectorShift) {
    throw new Error('文件格式异常或已损坏，无法读取')
  }
  const sectorSize = 1 << sectorShift
  const miniSectorSize = 1 << miniSectorShift

  const firstDirSector = buffer.readUInt32LE(0x30)
  const miniStreamCutoff = buffer.readUInt32LE(0x38)
  const firstMiniFatSector = buffer.readUInt32LE(0x3c)
  const numMiniFatSectors = buffer.readUInt32LE(0x40)
  const firstDifatSector = buffer.readUInt32LE(0x44)
  const numDifatSectors = buffer.readUInt32LE(0x48)

  const sectorOffset = (sec: number): number => (sec + 1) * sectorSize
  const readSector = (sec: number): Buffer | null => {
    const off = sectorOffset(sec)
    if (off < 0 || off + sectorSize > buffer.length) return null
    return buffer.subarray(off, off + sectorSize)
  }

  // 1. 收集所有 FAT 扇区 ID（头部 109 个 + DIFAT 链）
  const maxSectors = Math.floor(buffer.length / sectorSize) - 1
  const fatSectorIds: number[] = []
  const seenFat = new Set<number>()
  const addFatSector = (id: number): void => {
    if (id > MAXREGSECT) return
    if (id >= maxSectors || seenFat.has(id)) throw new Error('文件格式异常或已损坏，无法读取')
    seenFat.add(id)
    fatSectorIds.push(id)
  }
  for (let i = 0; i < 109; i++) addFatSector(buffer.readUInt32LE(0x4c + i * 4))
  let difatSec = firstDifatSector
  const seenDifat = new Set<number>()
  for (let d = 0; d < numDifatSectors && difatSec <= MAXREGSECT && !seenDifat.has(difatSec); d++) {
    seenDifat.add(difatSec)
    const block = readSector(difatSec)
    if (!block) break
    const entriesPerSector = sectorSize / 4 - 1
    for (let i = 0; i < entriesPerSector; i++) {
      addFatSector(block.readUInt32LE(i * 4))
    }
    difatSec = block.readUInt32LE(entriesPerSector * 4)
  }

  // 2. 构建 FAT 表
  const fatEntriesPerSector = sectorSize / 4
  const fat = new Uint32Array(fatSectorIds.length * fatEntriesPerSector)
  for (let i = 0; i < fatSectorIds.length; i++) {
    const block = readSector(fatSectorIds[i])
    if (!block) continue
    for (let j = 0; j < fatEntriesPerSector; j++) {
      fat[i * fatEntriesPerSector + j] = block.readUInt32LE(j * 4)
    }
  }

  const readChain = (startSector: number, maxBytes?: number): Buffer => {
    const chunks: Buffer[] = []
    const visited = new Set<number>()
    let sec = startSector
    let total = 0
    while (sec <= MAXREGSECT && !visited.has(sec)) {
      visited.add(sec)
      const block = readSector(sec)
      if (!block) break
      chunks.push(block)
      total += block.length
      if (maxBytes !== undefined && total >= maxBytes) break
      const next = sec < fat.length ? fat[sec] : ENDOFCHAIN
      if (next === ENDOFCHAIN || next === FREESECT) break
      sec = next
    }
    const merged = Buffer.concat(chunks)
    return maxBytes !== undefined && merged.length > maxBytes ? merged.subarray(0, maxBytes) : merged
  }

  // 3. 解析目录项（每项 128 字节）
  const dirBuf = readChain(firstDirSector)
  const entries: Ole2DirEntry[] = []
  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const type = dirBuf[off + 0x42]
    if (type !== 2 && type !== 5) continue
    const nameLen = Math.min(64, dirBuf.readUInt16LE(off + 0x40))
    const rawName = nameLen >= 2 ? dirBuf.subarray(off, off + nameLen - 2).toString('utf16le') : ''
    const startSector = dirBuf.readUInt32LE(off + 0x74)
    const sizeLow = dirBuf.readUInt32LE(off + 0x78)
    const sizeHigh = sectorSize === 4096 ? dirBuf.readUInt32LE(off + 0x7c) : 0
    const size = sizeHigh * 0x100000000 + sizeLow
    entries.push({ name: rawName, type, startSector, size })
  }

  // 4. Mini FAT 与 Root Mini Stream（小于 miniStreamCutoff 的流存放在此处）
  const rootEntry = entries.find((e) => e.type === 5)
  const miniStream =
    rootEntry && rootEntry.startSector <= MAXREGSECT && rootEntry.size > 0
      ? readChain(rootEntry.startSector, rootEntry.size)
      : Buffer.alloc(0)

  const miniFatBuf =
    firstMiniFatSector <= MAXREGSECT && numMiniFatSectors > 0
      ? readChain(firstMiniFatSector, numMiniFatSectors * sectorSize)
      : Buffer.alloc(0)
  const miniFat = new Uint32Array(Math.floor(miniFatBuf.length / 4))
  for (let i = 0; i < miniFat.length; i++) {
    miniFat[i] = miniFatBuf.readUInt32LE(i * 4)
  }

  const readMiniChain = (startSector: number, size: number): Buffer => {
    const chunks: Buffer[] = []
    const visited = new Set<number>()
    let sec = startSector
    let total = 0
    while (sec <= MAXREGSECT && !visited.has(sec) && total < size) {
      visited.add(sec)
      const off = sec * miniSectorSize
      if (off + miniSectorSize > miniStream.length) {
        if (off < miniStream.length) chunks.push(miniStream.subarray(off))
        break
      }
      chunks.push(miniStream.subarray(off, off + miniSectorSize))
      total += miniSectorSize
      const next = sec < miniFat.length ? miniFat[sec] : ENDOFCHAIN
      if (next === ENDOFCHAIN || next === FREESECT) break
      sec = next
    }
    const merged = Buffer.concat(chunks)
    return merged.length > size ? merged.subarray(0, size) : merged
  }

  return {
    listStreams: () => entries.filter((e) => e.type === 2).map((e) => e.name),
    readStream: (name: string): Buffer | null => {
      const target = entries.find((e) => e.type === 2 && e.name.toLowerCase() === name.toLowerCase())
      if (!target || target.size === 0) return null
      if (target.size < miniStreamCutoff && miniStream.length > 0) {
        return readMiniChain(target.startSector, target.size)
      }
      return readChain(target.startSector, target.size)
    }
  }
}

/* ============ CP1252 与多代码页文本解码 ============ */

const CP1252_HIGH: Record<number, number> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020,
  0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152,
  0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022,
  0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a,
  0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178
}

export function decodeCp1252(buf: Buffer): string {
  let out = ''
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]
    out += String.fromCharCode(CP1252_HIGH[b] ?? b)
  }
  return out
}

const CODEPAGE_MAP: Record<number, string> = {
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  65001: 'utf-8'
}

export function decodeByCodepage(bytes: Uint8Array, codepage?: number): string {
  const label = codepage ? CODEPAGE_MAP[codepage] : undefined
  if (label) {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes)
    } catch {
      // 运行时不支持该编码时回退 CP1252
    }
  }
  return decodeCp1252(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
}

export function lidToCodepage(lid: number): number {
  const primary = lid & 0x03ff
  if (lid === 0x0804 || lid === 0x1004) return 936 // 简体中文 GBK
  if (lid === 0x0404 || lid === 0x0c04 || lid === 0x1404) return 950 // 繁体中文 Big5
  if (primary === 0x11) return 932 // 日语 Shift-JIS
  if (primary === 0x12) return 949 // 韩语
  if (primary === 0x19 || primary === 0x22) return 1251 // 俄/乌
  return 1252
}
