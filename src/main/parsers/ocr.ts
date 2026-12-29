import { app } from 'electron'
import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { deflateSync } from 'node:zlib'
import { normalizePlatformOS, type OcrCapabilityInfo } from '@shared/platform'
import { normalizePdfRotation, type PdfPageRotation } from '@shared/types'

export interface OcrLine {
  page: number
  text: string
  x: number
  y: number
  width: number
  height: number
  confidence: number
  /** 文本阅读方向角（度，PDF 左下原点坐标系中基线向量与 +X 轴夹角，-180..180） */
  angleDeg?: number
}

export interface OcrPageDimension {
  page: number
  /** 旋转后的可视页宽（pt） */
  width: number
  /** 旋转后的可视页高（pt） */
  height: number
  /** 目标显示旋转角（绝对顺时针 0/90/180/270，已包含 PDF 原生 /Rotate 与额外转正） */
  rotation?: PdfPageRotation
  /** PDF 页面原生的 /Rotate 角度（供已自动应用原生 /Rotate 的渲染器计算增量旋转角） */
  nativeRotation?: PdfPageRotation
}

export interface OcrExtractOptions {
  /** 指定需要识别的页码及 PDF 尺寸（pt）；传入后仅识别目标页，同时用于像素→PDF 坐标换算 */
  pages?: OcrPageDimension[]
}

export type OcrEngineId = 'macos-vision' | 'windows-winrt' | 'tesseract'

const execFileAsync = promisify(execFile)
const privateCacheDir = (): string => join(app.getPath('userData'), 'ocr-cache')
const visionBinaryName = 'VisionOCR-v5'

function isPrivateOcrPath(path: string, directory: boolean): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  const mode = stat ? stat.mode & 0o777 : 0
  return Boolean(stat && stat.uid === process.getuid?.() && (directory
    ? stat.isDirectory() && mode === 0o700
    : stat.isFile() && (mode & 0o122) === 0o100))
}

/** mkdtemp 在 POSIX 上以 0700 创建目录；Windows 使用用户临时目录的继承 ACL。 */
function createOcrWorkDir(parent = tmpdir()): string {
  return mkdtempSync(join(parent, 'bilingual-reader-ocr-'))
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

let cachedCapability: OcrCapabilityInfo | null = null
let cachedTesseractLang: string | null = null

/** 各平台 OCR 引擎尝试顺序（首选原生能力，其次通用 Tesseract CLI） */
export function resolveOcrEngineOrder(platform: string = process.platform): OcrEngineId[] {
  const os = normalizePlatformOS(platform)
  if (os === 'darwin') return ['macos-vision', 'tesseract']
  if (os === 'win32') return ['windows-winrt', 'tesseract']
  return ['tesseract']
}

/** 将左上角原点的像素矩形换算为 PDF 左下角原点的点坐标（pt） */
export function pixelBoxToPdfBox(
  box: { left: number; top: number; width: number; height: number },
  imageSize: { width: number; height: number },
  pageSize: { width: number; height: number }
): { x: number; y: number; width: number; height: number } | null {
  if (
    !Number.isFinite(imageSize.width) ||
    !Number.isFinite(imageSize.height) ||
    imageSize.width <= 0 ||
    imageSize.height <= 0 ||
    !Number.isFinite(pageSize.width) ||
    !Number.isFinite(pageSize.height) ||
    pageSize.width <= 0 ||
    pageSize.height <= 0 ||
    !Number.isFinite(box.left) ||
    !Number.isFinite(box.top) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height) ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    return null
  }

  const scaleX = pageSize.width / imageSize.width
  const scaleY = pageSize.height / imageSize.height
  const x = Math.max(0, Math.min(pageSize.width, box.left * scaleX))
  const width = Math.max(0, Math.min(pageSize.width - x, box.width * scaleX))
  const topPt = box.top * scaleY
  const height = Math.max(0, Math.min(pageSize.height, box.height * scaleY))
  const y = Math.max(0, Math.min(pageSize.height - height, pageSize.height - (topPt + height)))

  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** 格式化页码与旋转角参数供原生 OCR 辅助脚本解析（如 "1:90,2:0" 或 "1,2"） */
export function formatOcrPageSpecs(pages?: readonly OcrPageDimension[]): string {
  if (!pages?.length) return ''
  return pages
    .map((p) => (p.rotation !== undefined ? `${p.page}:${normalizePdfRotation(p.rotation)}` : `${p.page}`))
    .join(',')
}

/** 从 PNG Buffer 的 IHDR 头读取像素尺寸（零外部依赖） */
export function readPngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (!buf || buf.length < 24) return null
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return null
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (width <= 0 || height <= 0) return null
  return { width, height }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.allocUnsafe(4)
  len.writeUInt32BE(data.length, 0)
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.allocUnsafe(4)
  crc.writeUInt32BE(crc32(typeAndData), 0)
  return Buffer.concat([len, typeAndData, crc])
}

/** 将 P6 二进制 PPM 位图顺时针旋转指定角度并编码为标准 RGB PNG（零外部依赖） */
export function rotatePpmToPng(
  ppmBuf: Buffer,
  rotation: PdfPageRotation
): { width: number; height: number; png: Buffer } | null {
  if (!ppmBuf || ppmBuf.length < 11) return null
  const tokens: string[] = []
  let pos = 0
  const isWs = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d
  while (tokens.length < 4 && pos < ppmBuf.length) {
    while (pos < ppmBuf.length) {
      if (isWs(ppmBuf[pos])) {
        pos++
      } else if (ppmBuf[pos] === 0x23) {
        while (pos < ppmBuf.length && ppmBuf[pos] !== 0x0a) pos++
      } else {
        break
      }
    }
    const start = pos
    while (pos < ppmBuf.length && !isWs(ppmBuf[pos]) && ppmBuf[pos] !== 0x23) pos++
    if (pos > start) tokens.push(ppmBuf.subarray(start, pos).toString('ascii'))
  }
  if (tokens.length < 4 || tokens[0] !== 'P6') return null
  const width = Number(tokens[1])
  const height = Number(tokens[2])
  const maxVal = Number(tokens[3])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || maxVal !== 255) {
    return null
  }
  if (pos >= ppmBuf.length || !isWs(ppmBuf[pos])) return null
  const dataOffset = pos + 1
  if (dataOffset + width * height * 3 > ppmBuf.length) return null

  const rot = normalizePdfRotation(rotation)
  const outW = rot === 90 || rot === 270 ? height : width
  const outH = rot === 90 || rot === 270 ? width : height
  const rowStride = outW * 3 + 1
  const raw = Buffer.allocUnsafe(outH * rowStride)

  for (let dy = 0; dy < outH; dy++) {
    const rowOff = dy * rowStride
    raw[rowOff] = 0
    for (let dx = 0; dx < outW; dx++) {
      let sx = dx
      let sy = dy
      if (rot === 90) {
        sx = dy
        sy = height - 1 - dx
      } else if (rot === 180) {
        sx = width - 1 - dx
        sy = height - 1 - dy
      } else if (rot === 270) {
        sx = width - 1 - dy
        sy = dx
      }
      const srcOff = dataOffset + (sy * width + sx) * 3
      const dstOff = rowOff + 1 + dx * 3
      raw[dstOff] = ppmBuf[srcOff]
      raw[dstOff + 1] = ppmBuf[srcOff + 1]
      raw[dstOff + 2] = ppmBuf[srcOff + 2]
    }
  }

  const ihdr = Buffer.allocUnsafe(13)
  ihdr.writeUInt32BE(outW, 0)
  ihdr.writeUInt32BE(outH, 4)
  ihdr[8] = 8 // 8-bit
  ihdr[9] = 2 // RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const png = Buffer.concat([
    PNG_MAGIC,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
  return { width: outW, height: outH, png }
}

function joinOcrTokens(tokens: string[]): string {
  let out = ''
  for (const raw of tokens) {
    const token = raw.trim()
    if (!token) continue
    if (!out) {
      out = token
      continue
    }
    const prevCh = out[out.length - 1]
    const nextCh = token[0]
    if (CJK_CHAR_RE.test(prevCh) && CJK_CHAR_RE.test(nextCh)) {
      out += token
    } else {
      out += ` ${token}`
    }
  }
  return out
}

/**
 * 解析 Tesseract `tsv` 输出，将词级（level=5）结果聚合为行级 OcrLine，
 * 并转换至 PDF 左下角坐标系。
 */
export function parseTesseractTsv(
  tsv: string,
  page: number,
  imageSize: { width: number; height: number },
  pageSize: { width: number; height: number }
): OcrLine[] {
  const lines = tsv.split(/\r?\n/)
  if (lines.length < 2) return []

  interface LineGroup {
    tokens: string[]
    minLeft: number
    minTop: number
    maxRight: number
    maxBottom: number
    confSum: number
    confCount: number
  }

  const groups = new Map<string, LineGroup>()

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i]
    if (!raw) continue
    const cols = raw.split('\t')
    if (cols.length < 12) continue
    const level = Number(cols[0])
    if (level !== 5) continue

    const text = cols.slice(11).join('\t').trim()
    if (!text) continue

    const left = Number(cols[6])
    const top = Number(cols[7])
    const width = Number(cols[8])
    const height = Number(cols[9])
    const conf = Number(cols[10])
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue
    }
    // Tesseract 对噪声框会输出 -1 置信度
    if (!Number.isFinite(conf) || conf < 0) continue

    const key = `${cols[2]}:${cols[3]}:${cols[4]}`
    const existing = groups.get(key)
    if (existing) {
      existing.tokens.push(text)
      existing.minLeft = Math.min(existing.minLeft, left)
      existing.minTop = Math.min(existing.minTop, top)
      existing.maxRight = Math.max(existing.maxRight, left + width)
      existing.maxBottom = Math.max(existing.maxBottom, top + height)
      existing.confSum += conf
      existing.confCount += 1
    } else {
      groups.set(key, {
        tokens: [text],
        minLeft: left,
        minTop: top,
        maxRight: left + width,
        maxBottom: top + height,
        confSum: conf,
        confCount: 1
      })
    }
  }

  const result: OcrLine[] = []
  for (const g of groups.values()) {
    const text = joinOcrTokens(g.tokens)
    if (!text) continue
    const pdfBox = pixelBoxToPdfBox(
      {
        left: g.minLeft,
        top: g.minTop,
        width: g.maxRight - g.minLeft,
        height: g.maxBottom - g.minTop
      },
      imageSize,
      pageSize
    )
    if (!pdfBox) continue
    const confidence = Math.max(0, Math.min(1, g.confCount > 0 ? g.confSum / (g.confCount * 100) : 0))
    result.push({
      page,
      text,
      x: pdfBox.x,
      y: pdfBox.y,
      width: pdfBox.width,
      height: pdfBox.height,
      confidence
    })
  }
  return result
}

/** 解析 Windows WinRT OCR PowerShell 脚本输出的 JSON 并换算为 PDF 坐标 */
export function parseWindowsOcrJson(
  stdout: string,
  pageDims: Map<number, { width: number; height: number }>
): OcrLine[] {
  const trimmed = stdout.trim()
  if (!trimmed) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return []
  }

  // PowerShell 5.1 ConvertTo-Json 在单元素数组时可能解包为单个对象，两种形式均兼容
  const rawList = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : []
  const result: OcrLine[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const page = Number(r.page)
    const text = typeof r.text === 'string' ? r.text.trim() : ''
    const left = Number(r.left)
    const top = Number(r.top)
    const width = Number(r.width)
    const height = Number(r.height)
    const imgWidth = Number(r.imgWidth)
    const imgHeight = Number(r.imgHeight)
    const confidence = Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : 0.85

    if (!Number.isInteger(page) || page <= 0 || !text) continue
    const pageSize = pageDims.get(page) ?? {
      width: Number(r.pageWidth) || 0,
      height: Number(r.pageHeight) || 0
    }
    const pdfBox = pixelBoxToPdfBox(
      { left, top, width, height },
      { width: imgWidth, height: imgHeight },
      pageSize
    )
    if (!pdfBox) continue
    result.push({
      page,
      text,
      x: pdfBox.x,
      y: pdfBox.y,
      width: pdfBox.width,
      height: pdfBox.height,
      confidence: Math.max(0, Math.min(1, confidence))
    })
  }
  return result
}

/* ============ 引擎 1：macOS 原生 Vision + PDFKit ============ */

/**
 * 生成 macOS 原生 Vision + PDFKit OCR Swift 辅助源码：
 * 按目标旋转角（合并 PDF 原生 /Rotate 与额外转正）将 CropBox 离屏正向渲染到 CGContext，
 * 再将 Vision 返回的左下原点归一化坐标按旋转后的可视尺寸换算为 PDF pt，同时输出
 * 由 topLeft → topRight 计算出的阅读方向角。
 */
export function buildMacVisionOcrScript(): string {
  return String.raw`
import Foundation
import Vision
import PDFKit
import CoreGraphics

struct Item: Codable {
  let page: Int
  let text: String
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let confidence: Double
  let angleDeg: Double?
}

let args = CommandLine.arguments
guard args.count >= 2, let document = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
  fputs("invalid PDF path\n", stderr)
  exit(2)
}

var targetPages: [Int: Int]? = nil
if args.count >= 3 && !args[2].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
  var parsed: [Int: Int] = [:]
  for rawToken in args[2].split(separator: ",") {
    let token = rawToken.trimmingCharacters(in: .whitespaces)
    let parts = token.split(separator: ":", maxSplits: 1)
    if let pageNum = Int(parts[0].trimmingCharacters(in: .whitespaces)), pageNum > 0 {
      if parts.count > 1, let rot = Int(parts[1].trimmingCharacters(in: .whitespaces)) {
        parsed[pageNum] = ((rot % 360) + 360) % 360
      } else {
        parsed[pageNum] = -1
      }
    }
  }
  if !parsed.isEmpty {
    targetPages = parsed
  }
}

let colorSpace = CGColorSpaceCreateDeviceRGB()
var items: [Item] = []
for pageIndex in 0..<document.pageCount {
  let pageNum = pageIndex + 1
  if let allowed = targetPages, allowed[pageNum] == nil { continue }
  guard let page = document.page(at: pageIndex) else { continue }
  let bounds = page.bounds(for: .cropBox)
  guard bounds.width > 0, bounds.height > 0 else { continue }

  let explicitRot = targetPages?[pageNum] ?? -1
  let rawRot = explicitRot >= 0 ? explicitRot : page.rotation
  let modRot = ((rawRot % 360) + 360) % 360
  let rot = (modRot == 90 || modRot == 180 || modRot == 270) ? modRot : 0
  let outWidth = (rot == 90 || rot == 270) ? bounds.height : bounds.width
  let outHeight = (rot == 90 || rot == 270) ? bounds.width : bounds.height

  let maxEdge = max(outWidth, outHeight)
  let renderScale: CGFloat = min(4.0, 8192.0 / maxEdge)
  let pixelWidth = max(1, Int((outWidth * renderScale).rounded()))
  let pixelHeight = max(1, Int((outHeight * renderScale).rounded()))
  let scaleX = CGFloat(pixelWidth) / outWidth
  let scaleY = CGFloat(pixelHeight) / outHeight

  guard let ctx = CGContext(
    data: nil,
    width: pixelWidth,
    height: pixelHeight,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else { continue }

  ctx.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
  ctx.fill(CGRect(x: 0, y: 0, width: pixelWidth, height: pixelHeight))
  ctx.interpolationQuality = .high

  ctx.saveGState()
  ctx.scaleBy(x: scaleX, y: scaleY)
  ctx.clip(to: CGRect(origin: .zero, size: CGSize(width: outWidth, height: outHeight)))
  if let cgPage = page.pageRef {
    switch rot {
    case 90:
      ctx.translateBy(x: 0, y: outHeight)
      ctx.rotate(by: -.pi / 2)
    case 180:
      ctx.translateBy(x: outWidth, y: outHeight)
      ctx.rotate(by: .pi)
    case 270:
      ctx.translateBy(x: outWidth, y: 0)
      ctx.rotate(by: .pi / 2)
    default:
      break
    }
    ctx.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)
    ctx.drawPDFPage(cgPage)
  } else {
    let deltaRot = (((rot - page.rotation) % 360) + 360) % 360
    switch deltaRot {
    case 90:
      ctx.translateBy(x: 0, y: outHeight)
      ctx.rotate(by: -.pi / 2)
    case 180:
      ctx.translateBy(x: outWidth, y: outHeight)
      ctx.rotate(by: .pi)
    case 270:
      ctx.translateBy(x: outWidth, y: 0)
      ctx.rotate(by: .pi / 2)
    default:
      break
    }
    page.draw(with: .cropBox, to: ctx)
  }
  ctx.restoreGState()

  guard let cgImage = ctx.makeImage() else { continue }

  let semaphore = DispatchSemaphore(value: 0)
  let request = VNRecognizeTextRequest { request, _ in
    if let observations = request.results as? [VNRecognizedTextObservation] {
      for observation in observations {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let box = observation.boundingBox
        let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        let dx = Double(observation.topRight.x - observation.topLeft.x) * Double(outWidth)
        let dy = Double(observation.topRight.y - observation.topLeft.y) * Double(outHeight)
        let angleDeg: Double? = hypot(dx, dy) > 1e-3 ? (atan2(dy, dx) * 180.0 / Double.pi) : nil
        items.append(Item(
          page: pageNum,
          text: text,
          x: Double(box.origin.x) * Double(outWidth),
          y: Double(box.origin.y) * Double(outHeight),
          width: Double(box.size.width) * Double(outWidth),
          height: Double(box.size.height) * Double(outHeight),
          confidence: Double(candidate.confidence),
          angleDeg: angleDeg
        ))
      }
    }
    semaphore.signal()
  }
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = ["en-US", "zh-Hans"]
  request.minimumTextHeight = 0.003
  do {
    try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([request])
  } catch {
    semaphore.signal()
  }
  semaphore.wait()
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
FileHandle.standardOutput.write((try! encoder.encode(items)) + Data([10]))
`
}

async function ensureVisionHelper(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const dir = privateCacheDir()
  const binary = join(dir, visionBinaryName)
  let workDir: string | undefined
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!isPrivateOcrPath(dir, true)) throw new Error('OCR 缓存目录权限或所有者不安全')
    if (isPrivateOcrPath(binary, false)) return binary
    workDir = createOcrWorkDir(dir)
    const source = join(workDir, 'VisionOCR.swift')
    const compiled = join(workDir, visionBinaryName)
    writeFileSync(source, buildMacVisionOcrScript(), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await execFileAsync('/usr/bin/swiftc', [source, '-O', '-o', compiled], {
      timeout: 120_000,
      maxBuffer: 2 * 1024 * 1024
    })
    if (!isPrivateOcrPath(compiled, false)) throw new Error('OCR 辅助程序权限或所有者不安全')
    renameSync(compiled, binary)
    return isPrivateOcrPath(binary, false) ? binary : null
  } catch (err) {
    console.warn('[ocr] macOS Vision helper 编译失败，尝试回退其他 OCR 引擎:', err)
    return null
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true })
  }
}

async function runMacVisionOcr(pdfPath: string, options?: OcrExtractOptions): Promise<OcrLine[] | null> {
  const helper = await ensureVisionHelper()
  if (!helper) return null
  const pageCsv = formatOcrPageSpecs(options?.pages)
  const args = pageCsv ? [pdfPath, pageCsv] : [pdfPath]
  try {
    const result = await execFileAsync(helper, args, {
      timeout: 15 * 60_000,
      maxBuffer: 64 * 1024 * 1024
    })
    const parsed = JSON.parse(result.stdout) as unknown
    if (!Array.isArray(parsed)) return []
    const lines: OcrLine[] = []
    for (const v of parsed) {
      if (!v || typeof v !== 'object') continue
      const x = v as Record<string, unknown>
      if (
        typeof x.page !== 'number' ||
        typeof x.text !== 'string' ||
        typeof x.x !== 'number' ||
        typeof x.y !== 'number' ||
        typeof x.width !== 'number' ||
        typeof x.height !== 'number'
      ) {
        continue
      }
      const line: OcrLine = {
        page: x.page,
        text: x.text,
        x: x.x,
        y: x.y,
        width: x.width,
        height: x.height,
        confidence: typeof x.confidence === 'number' && Number.isFinite(x.confidence) ? x.confidence : 0
      }
      if (typeof x.angleDeg === 'number' && Number.isFinite(x.angleDeg)) {
        line.angleDeg = x.angleDeg
      }
      lines.push(line)
    }
    return lines
  } catch (err) {
    console.warn('[ocr] macOS Vision OCR 执行失败:', err)
    return null
  }
}

/* ============ 引擎 2：Windows 原生 WinRT OCR + PdfDocument ============ */

/** 生成 Windows 10/11 零依赖原生 WinRT PDF 渲染 + OCR PowerShell 脚本 */
export function buildWindowsOcrScript(): string {
  return String.raw`
param(
  [Parameter(Mandatory = $true)][string]$PdfPath,
  [string]$PagesCsv = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1'
})[0]
$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

function Await-Op($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

function Await-Action($WinRtTask) {
  $netTask = $asTaskAction.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
}

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapRotation, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.ExifOrientationMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.ColorManagementMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]

$engine = $null
try {
  $enLang = [Windows.Globalization.Language]::new('en-US')
  if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($enLang)) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($enLang)
  }
} catch {}

if ($null -eq $engine) {
  foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($lang.LanguageTag -like 'en*') {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($null -ne $engine) { break }
    }
  }
}

if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}

if ($null -eq $engine) {
  [Console]::Error.WriteLine('WinRT OcrEngine unavailable')
  exit 3
}

$targetPages = $null
if (-not [string]::IsNullOrWhiteSpace($PagesCsv)) {
  $targetPages = New-Object 'System.Collections.Generic.Dictionary[int,int]'
  foreach ($part in $PagesCsv.Split(',')) {
    $tokens = $part.Trim().Split(':')
    $n = 0
    if ($tokens.Length -ge 1 -and [int]::TryParse($tokens[0].Trim(), [ref]$n) -and $n -gt 0) {
      $r = -1
      if ($tokens.Length -ge 2) {
        $parsedRot = 0
        if ([int]::TryParse($tokens[1].Trim(), [ref]$parsedRot)) {
          $r = (($parsedRot % 360) + 360) % 360
        }
      }
      $targetPages[$n] = $r
    }
  }
}

$fullPath = [System.IO.Path]::GetFullPath($PdfPath)
$file = Await-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
$pdfDoc = Await-Op ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$maxDim = [double][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
if ($maxDim -le 0) { $maxDim = 2600.0 }

$results = New-Object System.Collections.Generic.List[object]

for ($idx = 0; $idx -lt $pdfDoc.PageCount; $idx++) {
  $pageNum = $idx + 1
  if ($null -ne $targetPages -and -not $targetPages.ContainsKey($pageNum)) { continue }

  $page = $pdfDoc.GetPage([uint32]$idx)
  try {
    $pw = [double]$page.Size.Width
    $ph = [double]$page.Size.Height
    if ($pw -le 0 -or $ph -le 0) { continue }

    $nativeRot = (([int]$page.Rotation * 90) % 360 + 360) % 360
    $targetRot = $nativeRot
    if ($null -ne $targetPages -and $targetPages[$pageNum] -ge 0) {
      $targetRot = $targetPages[$pageNum]
    }
    $deltaRot = (($targetRot - $nativeRot) % 360 + 360) % 360
    $outPw = if ($deltaRot -eq 90 -or $deltaRot -eq 270) { $ph } else { $pw }
    $outPh = if ($deltaRot -eq 90 -or $deltaRot -eq 270) { $pw } else { $ph }

    $scale = [Math]::Min(3.0, $maxDim / [Math]::Max($pw, $ph))
    $destW = [uint32][Math]::Max(1, [Math]::Floor($pw * $scale))
    $destH = [uint32][Math]::Max(1, [Math]::Floor($ph * $scale))

    $renderOpts = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $renderOpts.DestinationWidth = $destW
    $renderOpts.DestinationHeight = $destH

    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    try {
      Await-Action ($page.RenderToStreamAsync($stream, $renderOpts))
      $stream.Seek(0)
      $decoder = Await-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      if ($deltaRot -eq 0) {
        $bitmap = Await-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      } else {
        $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
        if ($deltaRot -eq 90) {
          $transform.Rotation = [Windows.Graphics.Imaging.BitmapRotation]::Clockwise90Degrees
        } elseif ($deltaRot -eq 180) {
          $transform.Rotation = [Windows.Graphics.Imaging.BitmapRotation]::Clockwise180Degrees
        } elseif ($deltaRot -eq 270) {
          $transform.Rotation = [Windows.Graphics.Imaging.BitmapRotation]::Clockwise270Degrees
        }
        $bitmap = Await-Op (
          $decoder.GetSoftwareBitmapAsync(
            $decoder.BitmapPixelFormat,
            $decoder.BitmapAlphaMode,
            $transform,
            [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
            [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage
          )
        ) ([Windows.Graphics.Imaging.SoftwareBitmap])
      }
      try {
        $ocrResult = Await-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $imgW = [double]$bitmap.PixelWidth
        $imgH = [double]$bitmap.PixelHeight
        foreach ($line in $ocrResult.Lines) {
          $lineText = $line.Text.Trim()
          if ([string]::IsNullOrWhiteSpace($lineText) -or $line.Words.Count -eq 0) { continue }
          $minX = [double]::PositiveInfinity
          $minY = [double]::PositiveInfinity
          $maxX = 0.0
          $maxY = 0.0
          foreach ($w in $line.Words) {
            $r = $w.BoundingRect
            if ($r.X -lt $minX) { $minX = $r.X }
            if ($r.Y -lt $minY) { $minY = $r.Y }
            if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
            if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
          }
          if ($maxX -gt $minX -and $maxY -gt $minY) {
            $results.Add([PSCustomObject]@{
              page = $pageNum
              text = $lineText
              left = $minX
              top = $minY
              width = ($maxX - $minX)
              height = ($maxY - $minY)
              imgWidth = $imgW
              imgHeight = $imgH
              pageWidth = $outPw
              pageHeight = $outPh
              confidence = 0.85
            })
          }
        }
      } finally {
        $bitmap.Dispose()
      }
    } finally {
      $stream.Dispose()
    }
  } finally {
    $page.Dispose()
  }
}

if ($results.Count -eq 0) {
  [Console]::Out.WriteLine('[]')
} else {
  [Console]::Out.WriteLine(($results | ConvertTo-Json -Compress -Depth 4))
}
`
}

async function checkWindowsWinRtOcrAvailable(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const probe = `
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
$e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $e) {
  foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($lang.LanguageTag -like 'en*') { $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang); break }
  }
}
if ($null -ne $e) { Write-Output 'OK' } else { exit 1 }
`
  try {
    const res = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', probe],
      { timeout: 10_000, maxBuffer: 512 * 1024, windowsHide: true }
    )
    return res.stdout.includes('OK')
  } catch {
    return false
  }
}

async function runWindowsWinRtOcr(pdfPath: string, options?: OcrExtractOptions): Promise<OcrLine[] | null> {
  if (process.platform !== 'win32') return null
  const workDir = createOcrWorkDir()
  const scriptPath = join(workDir, 'WindowsOcr.ps1')
  try {
    writeFileSync(scriptPath, buildWindowsOcrScript(), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    const pageCsv = formatOcrPageSpecs(options?.pages)
    const pageDims = new Map((options?.pages ?? []).map((p) => [p.page, { width: p.width, height: p.height }]))
    const result = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, pdfPath, pageCsv],
      { timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }
    )
    return parseWindowsOcrJson(result.stdout, pageDims)
  } catch (err) {
    console.warn('[ocr] Windows WinRT OCR 不可用或执行失败，尝试回退 Tesseract:', err)
    return null
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

/* ============ 引擎 3：Linux / 跨平台兜底 Tesseract CLI + Poppler pdftoppm ============ */

async function commandAvailable(bin: string, versionArg = '--version'): Promise<boolean> {
  try {
    await execFileAsync(bin, [versionArg], { timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function checkTesseractStackAvailable(): Promise<boolean> {
  const [hasTesseract, hasPdftoppm] = await Promise.all([
    commandAvailable('tesseract', '--version'),
    commandAvailable('pdftoppm', '-v')
  ])
  return hasTesseract && hasPdftoppm
}

async function resolveTesseractLang(): Promise<string> {
  if (cachedTesseractLang) return cachedTesseractLang
  try {
    const res = await execFileAsync('tesseract', ['--list-langs'], { timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true })
    const langs = new Set(
      `${res.stdout}\n${res.stderr}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    )
    if (langs.has('eng') && langs.has('chi_sim')) cachedTesseractLang = 'eng+chi_sim'
    else if (langs.has('eng')) cachedTesseractLang = 'eng'
    else cachedTesseractLang = 'eng'
  } catch {
    cachedTesseractLang = 'eng'
  }
  return cachedTesseractLang
}

async function runTesseractOcr(pdfPath: string, options?: OcrExtractOptions): Promise<OcrLine[] | null> {
  if (!(await checkTesseractStackAvailable())) return null
  const targets = options?.pages ?? []
  if (targets.length === 0) return []

  const workDir = createOcrWorkDir()
  const lines: OcrLine[] = []

  try {
    const lang = await resolveTesseractLang()
    const absolutePdfPath = resolve(pdfPath)
    for (const info of targets) {
      const prefix = join(workDir, `p${info.page}`)
      const dpi = Math.max(1, Math.min(220, Math.floor(4096 * 72 / Math.max(info.width, info.height))))
      const deltaRot =
        info.rotation !== undefined
          ? normalizePdfRotation(info.rotation - (info.nativeRotation ?? 0))
          : 0

      let pngPath: string
      let imgSize: { width: number; height: number } | null = null
      if (deltaRot === 0) {
        await execFileAsync(
          'pdftoppm',
          ['-png', '-r', String(dpi), '-f', String(info.page), '-l', String(info.page), '--', absolutePdfPath, prefix],
          { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
        )
        const pngName = readdirSync(workDir).find(
          (f) => f.startsWith(`p${info.page}-`) && f.endsWith('.png')
        )
        if (!pngName) continue
        pngPath = join(workDir, pngName)
        imgSize = readPngDimensions(readFileSync(pngPath))
      } else {
        await execFileAsync(
          'pdftoppm',
          ['-r', String(dpi), '-f', String(info.page), '-l', String(info.page), '--', absolutePdfPath, prefix],
          { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
        )
        const ppmName = readdirSync(workDir).find(
          (f) => f.startsWith(`p${info.page}-`) && f.endsWith('.ppm')
        )
        if (!ppmName) continue
        const ppmPath = join(workDir, ppmName)
        const rotated = rotatePpmToPng(readFileSync(ppmPath), deltaRot)
        rmSync(ppmPath, { force: true })
        if (!rotated) continue
        pngPath = join(workDir, `p${info.page}-rot.png`)
        writeFileSync(pngPath, rotated.png)
        imgSize = { width: rotated.width, height: rotated.height }
      }
      if (!imgSize) {
        rmSync(pngPath, { force: true })
        continue
      }

      const tess = await execFileAsync(
        'tesseract',
        [pngPath, 'stdout', '--oem', '1', '--psm', '6', '-l', lang, 'tsv'],
        { timeout: 120_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }
      )
      lines.push(...parseTesseractTsv(tess.stdout, info.page, imgSize, info))
      rmSync(pngPath, { force: true })
    }
    return lines
  } catch (err) {
    console.warn('[ocr] Tesseract OCR 执行失败，将保留原 PDF 页面:', err)
    return null
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

/* ============ 统一入口与能力自检 ============ */

/** 探测本机可用的 OCR 引擎及面向用户的引导说明（按会话缓存） */
export async function detectOcrCapability(forceRefresh = false): Promise<OcrCapabilityInfo> {
  if (cachedCapability && !forceRefresh) return cachedCapability
  const os = normalizePlatformOS(process.platform)

  if (os === 'darwin') {
    const dir = privateCacheDir()
    const helperReady = isPrivateOcrPath(dir, true) && isPrivateOcrPath(join(dir, visionBinaryName), false)
    if (helperReady || (await commandAvailable('/usr/bin/swiftc', '--version'))) {
      cachedCapability = {
        available: true,
        engine: 'macos-vision',
        label: '系统内置文字识别',
        hint: '扫描页与图片中的文字将自动使用系统内置能力识别并原位排版。'
      }
      return cachedCapability
    }
    if (await checkTesseractStackAvailable()) {
      cachedCapability = {
        available: true,
        engine: 'tesseract',
        label: '本地文字识别组件',
        hint: '已检测到本地文字识别组件，扫描页与图片中的文字将自动识别。'
      }
      return cachedCapability
    }
    cachedCapability = {
      available: false,
      engine: 'none',
      label: '未就绪',
      hint: '当前系统尚未就绪文字识别组件；文本型 PDF 不受影响，如需识别扫描件请先安装系统命令行工具后重启应用。'
    }
    return cachedCapability
  }

  if (os === 'win32') {
    if (await checkWindowsWinRtOcrAvailable()) {
      cachedCapability = {
        available: true,
        engine: 'windows-winrt',
        label: 'Windows 内置文字识别',
        hint: '扫描页与图片中的文字将自动使用 Windows 内置能力识别并原位排版。'
      }
      return cachedCapability
    }
    if (await checkTesseractStackAvailable()) {
      cachedCapability = {
        available: true,
        engine: 'tesseract',
        label: '本地文字识别组件',
        hint: '已检测到本地文字识别组件，扫描页与图片中的文字将自动识别。'
      }
      return cachedCapability
    }
    cachedCapability = {
      available: false,
      engine: 'none',
      label: '未就绪',
      hint: '文本型 PDF 可正常阅读；如需识别扫描页，请在 Windows「设置 → 时间和语言」中安装英语语言包。'
    }
    return cachedCapability
  }

  if (await checkTesseractStackAvailable()) {
    cachedCapability = {
      available: true,
      engine: 'tesseract',
      label: '本地文字识别组件',
      hint: '已检测到本地文字识别组件，扫描页与图片中的文字将自动识别。'
    }
    return cachedCapability
  }

  cachedCapability = {
    available: false,
    engine: 'none',
    label: '未安装识别组件',
    hint: '文本型 PDF 可直接精读；如需识别扫描件或图片中的文字，请先安装系统文字识别组件后重启应用。'
  }
  return cachedCapability
}

/** 按当前平台顺序调用可用 OCR 引擎；任何 OCR 不可用情况均为非致命降级，保留原 PDF 页面 */
export async function extractOcrLines(pdfPath: string, options?: OcrExtractOptions): Promise<OcrLine[]> {
  for (const engine of resolveOcrEngineOrder(process.platform)) {
    let lines: OcrLine[] | null = null
    if (engine === 'macos-vision') {
      lines = await runMacVisionOcr(pdfPath, options)
    } else if (engine === 'windows-winrt') {
      lines = await runWindowsWinRtOcr(pdfPath, options)
    } else if (engine === 'tesseract') {
      lines = await runTesseractOcr(pdfPath, options)
    }
    if (lines !== null) return lines
  }
  return []
}
