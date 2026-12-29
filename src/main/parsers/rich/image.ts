import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { escapeHtml, mimeForImageExt, wrapPrintHtml } from './htmlTemplate'

export function detectImageDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16..23
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    const width = buffer.readUInt32BE(16)
    const height = buffer.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }

  // GIF: GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    const width = buffer.readUInt16LE(6)
    const height = buffer.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }

  // BMP: BM
  if (buffer[0] === 0x42 && buffer[1] === 0x4d && buffer.length >= 26) {
    const width = Math.abs(buffer.readInt32LE(18))
    const height = Math.abs(buffer.readInt32LE(22))
    if (width > 0 && height > 0) return { width, height }
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 30 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunk = buffer.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X' && buffer.length >= 30) {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16))
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && buffer.length >= 30) {
      const width = buffer.readUInt16LE(26) & 0x3fff
      const height = buffer.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }

  // JPEG: FF D8
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let off = 2
    while (off + 9 < buffer.length) {
      if (buffer[off] !== 0xff) {
        off++
        continue
      }
      while (off < buffer.length && buffer[off] === 0xff) off++
      if (off >= buffer.length) break
      const marker = buffer[off++]
      if (marker === 0xd9 || marker === 0xda) break
      if (off + 2 > buffer.length) break
      const segLen = buffer.readUInt16BE(off)
      if (segLen < 2 || off + segLen > buffer.length) break
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && off + 7 < buffer.length) {
        const height = buffer.readUInt16BE(off + 3)
        const width = buffer.readUInt16BE(off + 5)
        if (width > 0 && height > 0) return { width, height }
      }
      off += segLen
    }
  }

  return null
}

export function buildImagePrintHtml(filePath: string): {
  title: string
  html: string
  pageWidthPt: number
  pageHeightPt: number
} {
  const buffer = readFileSync(filePath)
  const mime = mimeForImageExt(extname(filePath)) ?? 'image/png'
  const dims = detectImageDimensions(buffer) ?? { width: 1200, height: 900 }

  // 保持原图宽高比，将 PDF 页面尺寸缩放到适合屏幕阅读的 pt 范围（长边 560~900pt）
  const pxToPt = 0.75
  let w = dims.width * pxToPt
  let h = dims.height * pxToPt
  const maxEdge = Math.max(w, h)
  if (maxEdge > 900) {
    const ratio = 900 / maxEdge
    w *= ratio
    h *= ratio
  } else if (maxEdge < 420) {
    const ratio = 420 / maxEdge
    w *= ratio
    h *= ratio
  }
  const pageWidthPt = Math.max(200, Math.round(w))
  const pageHeightPt = Math.max(200, Math.round(h))

  const title = basename(filePath)
  const dataUri = `data:${mime};base64,${buffer.toString('base64')}`
  const bodyHtml = `<div class="img-page"><img src="${dataUri}" alt="${escapeHtml(title)}"></div>`
  const html = wrapPrintHtml(bodyHtml, {
    title,
    mode: 'image',
    pageWidthPt,
    pageHeightPt
  })
  return { title, html, pageWidthPt, pageHeightPt }
}
