// 冒烟测试：三端 OCR 引擎策略、像素→PDF 坐标换算、旋转参数/位图旋转、PNG 尺寸读取、Tesseract TSV 与 Windows WinRT JSON 解析
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import {
  buildMacVisionOcrScript,
  buildWindowsOcrScript,
  formatOcrPageSpecs,
  parseTesseractTsv,
  parseWindowsOcrJson,
  pixelBoxToPdfBox,
  readPngDimensions,
  resolveOcrEngineOrder,
  rotatePpmToPng
} from '../../src/main/parsers/ocr.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const approx = (a: number, b: number, eps = 0.05): boolean => Math.abs(a - b) <= eps

/* ============ 1. 三端引擎调度顺序 ============ */
assert(resolveOcrEngineOrder('darwin').join(',') === 'macos-vision,tesseract', 'macOS prefers Vision with Tesseract fallback')
assert(resolveOcrEngineOrder('win32').join(',') === 'windows-winrt,tesseract', 'Windows prefers WinRT OCR with Tesseract fallback')
assert(resolveOcrEngineOrder('linux').join(',') === 'tesseract', 'Linux uses Tesseract + Poppler engine')

/* ============ 2. 像素坐标（左上原点）→ PDF 点坐标（左下原点） ============ */
const converted = pixelBoxToPdfBox(
  { left: 100, top: 200, width: 400, height: 50 },
  { width: 1000, height: 2000 },
  { width: 500, height: 1000 }
)
assert(converted !== null, 'converts valid pixel box to PDF box')
assert(
  approx(converted!.x, 50) &&
    approx(converted!.width, 200) &&
    approx(converted!.height, 25) &&
    approx(converted!.y, 875),
  `flips Y axis cleanly to PDF bottom-left origin (got x=${converted!.x}, y=${converted!.y}, w=${converted!.width}, h=${converted!.height})`
)
assert(
  pixelBoxToPdfBox({ left: 0, top: 0, width: 0, height: 10 }, { width: 100, height: 100 }, { width: 100, height: 100 }) === null,
  'rejects zero-width OCR box'
)

/* ============ 3. PNG IHDR 尺寸读取 ============ */
const pngHeader = Buffer.alloc(24)
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0)
pngHeader.write('IHDR', 12, 'ascii')
pngHeader.writeUInt32BE(1654, 16)
pngHeader.writeUInt32BE(2339, 20)
const dims = readPngDimensions(pngHeader)
assert(dims?.width === 1654 && dims?.height === 2339, 'reads exact PNG dimensions from IHDR')
assert(readPngDimensions(Buffer.from('not-a-png')) === null, 'rejects non-PNG buffers safely')

/* ============ 4. Tesseract TSV 行聚合与坐标转换 ============ */
const sampleTsv = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1200\t1600\t-1\t',
  '5\t1\t1\t1\t1\t1\t120\t160\t140\t32\t94\tCell',
  '5\t1\t1\t1\t1\t2\t280\t162\t180\t30\t90\tDivision',
  '5\t1\t1\t1\t2\t1\t120\t240\t20\t20\t-1\tnoise',
  '5\t1\t2\t1\t1\t1\t600\t800\t32\t32\t88\t基',
  '5\t1\t2\t1\t1\t2\t634\t800\t32\t32\t92\t因'
].join('\n')

const tessLines = parseTesseractTsv(
  sampleTsv,
  2,
  { width: 1200, height: 1600 },
  { width: 600, height: 800 }
)
assert(tessLines.length === 2, `groups TSV words into 2 valid lines while dropping -1 conf noise (got ${tessLines.length})`)
assert(tessLines[0].page === 2 && tessLines[0].text === 'Cell Division', `joins English words with single space (${tessLines[0].text})`)
assert(approx(tessLines[0].x, 60) && approx(tessLines[0].width, 170) && approx(tessLines[0].confidence, 0.92), 'computes union bounding box and average confidence')
assert(tessLines[1].text === '基因', `joins adjacent CJK tokens without extra spaces (${tessLines[1].text})`)

/* ============ 5. Windows WinRT OCR JSON 解析（兼容数组与 PowerShell 单对象） ============ */
const pageDims = new Map([[1, { width: 720, height: 405 }]])
const winSingleObj = JSON.stringify({
  page: 1,
  text: 'Mitosis Phase',
  left: 144,
  top: 81,
  width: 288,
  height: 40.5,
  imgWidth: 1440,
  imgHeight: 810,
  confidence: 0.85
})
const parsedSingle = parseWindowsOcrJson(winSingleObj, pageDims)
assert(parsedSingle.length === 1 && parsedSingle[0].text === 'Mitosis Phase', 'handles PowerShell single-object JSON output')
assert(
  approx(parsedSingle[0].x, 72) &&
    approx(parsedSingle[0].width, 144) &&
    approx(parsedSingle[0].height, 20.25) &&
    approx(parsedSingle[0].y, 405 - 40.5 - 20.25),
  'maps Windows WinRT pixel coordinates to PDF bottom-left coordinates'
)

const winArrayJson = JSON.stringify([
  {
    page: 3,
    text: 'Diagram Label',
    left: 50,
    top: 50,
    width: 100,
    height: 20,
    imgWidth: 500,
    imgHeight: 500,
    pageWidth: 500,
    pageHeight: 500
  }
])
const parsedArray = parseWindowsOcrJson(winArrayJson, new Map())
assert(parsedArray.length === 1 && parsedArray[0].page === 3 && approx(parsedArray[0].y, 430), 'falls back to embedded pageWidth/pageHeight when map lacks page')

/* ============ 6. Windows WinRT 脚本完整性与旋转支持检查 ============ */
const psScript = buildWindowsOcrScript()
assert(
  psScript.includes('Windows.Data.Pdf.PdfDocument') &&
    psScript.includes('Windows.Media.Ocr.OcrEngine') &&
    psScript.includes('MaxImageDimension') &&
    psScript.includes('UTF8Encoding') &&
    psScript.includes('Await-Action') &&
    psScript.includes('Windows.Graphics.Imaging.BitmapTransform') &&
    psScript.includes('Clockwise90Degrees') &&
    psScript.includes('Clockwise180Degrees') &&
    psScript.includes('Clockwise270Degrees') &&
    psScript.includes('$page.Rotation'),
  'Windows WinRT PowerShell OCR script includes PDF rendering, MaxImageDimension guard, UTF-8 output, async helpers, and per-page bitmap rotation'
)

/* ============ 7. macOS VisionOCR-v5 Swift 脚本旋转矩阵、四角朝向与 CropBox 对齐检查 ============ */
const ocrSource = readFileSync(join(process.cwd(), 'src/main/parsers/ocr.ts'), 'utf-8')
assert(ocrSource.includes("visionBinaryName = 'VisionOCR-v5'"), 'macOS Vision helper cache bumped to VisionOCR-v5')

const macScript = buildMacVisionOcrScript()
assert(
  macScript.includes('page.bounds(for: .cropBox)') &&
    !macScript.includes('.mediaBox') &&
    !macScript.includes('thumbnail(of:'),
  'macOS Vision Swift helper uses .cropBox via CGContext instead of .mediaBox thumbnail'
)
assert(
  macScript.includes('ctx.scaleBy(x: scaleX, y: scaleY)') &&
    macScript.includes('ctx.clip(to: CGRect(origin: .zero, size: CGSize(width: outWidth, height: outHeight)))') &&
    macScript.includes('ctx.rotate(by: -.pi / 2)') &&
    macScript.includes('ctx.rotate(by: .pi)') &&
    macScript.includes('ctx.rotate(by: .pi / 2)') &&
    macScript.includes('ctx.translateBy(x: -bounds.origin.x, y: -bounds.origin.y)') &&
    macScript.includes('ctx.drawPDFPage(cgPage)') &&
    macScript.includes('observation.topRight.x - observation.topLeft.x') &&
    macScript.includes('observation.topRight.y - observation.topLeft.y') &&
    macScript.includes('let angleDeg: Double?') &&
    macScript.includes('Double(box.origin.x) * Double(outWidth)') &&
    macScript.includes('Double(box.origin.y) * Double(outHeight)'),
  'macOS VisionOCR-v5 applies rotation transforms, aligns CropBox, extracts topLeft->topRight angleDeg, and scales Vision boxes to rotated pt coordinates'
)

/* ============ 8. 三端旋转参数与 Linux/Tesseract PPM 位图旋转校验 ============ */
assert(
  formatOcrPageSpecs([
    { page: 1, width: 800, height: 600, rotation: 90 },
    { page: 3, width: 600, height: 800 },
    { page: 5, width: 600, height: 800, rotation: 270 }
  ]) === '1:90,3,5:270',
  'formats per-page OCR rotation specs cleanly'
)

// 构造 2x3 P6 PPM，6 个像素各具唯一 R 值 (10..60)，校验 90° / 180° / 270° 旋转后的尺寸与精确像素
const ppmHeader = Buffer.from('P6\n2 3\n255\n', 'ascii')
const ppmPixels = Buffer.from([
  10, 0, 0,  20, 0, 0,
  30, 0, 0,  40, 0, 0,
  50, 0, 0,  60, 0, 0
])
const ppmBuf = Buffer.concat([ppmHeader, ppmPixels])

function extractPngRedChannel(png: Buffer): number[] {
  const dims = readPngDimensions(png)
  if (!dims) return []
  // 跳过 8-byte signature + IHDR chunk (4 len + 4 type + 13 data + 4 crc = 25)
  const idatOff = 8 + 25
  const idatLen = png.readUInt32BE(idatOff)
  const idatData = png.subarray(idatOff + 8, idatOff + 8 + idatLen)
  const raw = inflateSync(idatData)
  const out: number[] = []
  const rowStride = dims.width * 3 + 1
  for (let y = 0; y < dims.height; y++) {
    for (let x = 0; x < dims.width; x++) {
      out.push(raw[y * rowStride + 1 + x * 3])
    }
  }
  return out
}

const rot90Png = rotatePpmToPng(ppmBuf, 90)
assert(
  rot90Png !== null &&
    rot90Png.width === 3 &&
    rot90Png.height === 2 &&
    readPngDimensions(rot90Png.png)?.width === 3 &&
    readPngDimensions(rot90Png.png)?.height === 2 &&
    extractPngRedChannel(rot90Png.png).join(',') === '50,30,10,60,40,20',
  'rotates P6 PPM 90° clockwise into valid 3x2 PNG with exact pixel order'
)

const rot180Png = rotatePpmToPng(ppmBuf, 180)
assert(
  rot180Png !== null &&
    rot180Png.width === 2 &&
    rot180Png.height === 3 &&
    extractPngRedChannel(rot180Png.png).join(',') === '60,50,40,30,20,10',
  'rotates P6 PPM 180° into valid 2x3 PNG with exact pixel order'
)

const rot270Png = rotatePpmToPng(ppmBuf, 270)
assert(
  rot270Png !== null &&
    rot270Png.width === 3 &&
    rot270Png.height === 2 &&
    extractPngRedChannel(rot270Png.png).join(',') === '20,40,60,10,30,50',
  'rotates P6 PPM 270° clockwise into valid 3x2 PNG with exact pixel order'
)

console.log('\nALL OCR SMOKE TESTS PASSED')
