/**
 * PDF 单页保守方向判定（纯函数，无 Electron / PDF.js 依赖，可完整单测）
 *
 * 原则：宁可不转（交由阅读器手动旋转兜底），绝不把“正放正文 + 90° 旋转表格/侧栏/水印”误转。
 */

import type { PdfPageRotation } from '@shared/types'

export interface OrientationSample {
  text: string
  /** 文本框在当前可视页面左下原点坐标系下的外接轴对齐矩形（pt） */
  x: number
  y: number
  width: number
  height: number
  /** 文本阅读方向角（度，-180..180；0=水平正向，+90=向上，-90=向下，±180=倒置）；缺失时忽略 */
  angleDeg?: number
  /** 字号（pt），用于识别“单行大标题且完全无其他方向正文” */
  fontSize?: number
  /** 样本来源 */
  source: 'text' | 'ocr'
}

export interface PageOrientationInput {
  pageWidth: number
  pageHeight: number
  hasImage: boolean
  samples: readonly OrientationSample[]
}

export interface PageOrientationDecision {
  /** 建议额外施加的顺时针校正角（0 表示保持当前方向） */
  delta: PdfPageRotation
  /** 剔除边缘后各方向有效字母/CJK 字符权重 */
  weights: Record<PdfPageRotation, number>
  /** 剔除边缘后各方向独立文本框数量 */
  boxCounts: Record<PdfPageRotation, number>
  /** 总有效字数 */
  totalWeight: number
  /** 判定原因（便于调试与测试断言） */
  reason: string
}

const MARGIN_RATIO = 0.08
const ANGLE_TOLERANCE_DEG = 20
const MIN_DOMINANT_RATIO = 0.85
const MIN_SAMPLE_LETTERS = 20
const MIN_INDEPENDENT_BOXES = 2
const SINGLE_HEADING_MIN_FONT = 20
const MAX_UPRIGHT_RATIO = 0.1
const MAX_UPRIGHT_LETTERS = 15
const SPARSE_TEXT_MAX_BOXES = 2
const SPARSE_TEXT_MIN_LETTERS = 30
const LETTER_OR_CJK_RE = /\p{L}/gu

/** 统计字符串中的有效字母与 CJK 字符数（剔除数字、标点与符号） */
export function countEffectiveLetters(text: string): number {
  const matches = text.match(LETTER_OR_CJK_RE)
  return matches ? matches.length : 0
}

/**
 * 将连续阅读方向角量化到 4 个主方向（0 / 90 / 180 / 270）。
 * 偏离主方向超过 toleranceDeg（如 45° 斜向水印）返回 null，不参与投票。
 */
export function quantizeReadingAngle(
  angleDeg: number,
  toleranceDeg = ANGLE_TOLERANCE_DEG
): PdfPageRotation | null {
  if (!Number.isFinite(angleDeg)) return null
  const norm = ((angleDeg % 360) + 360) % 360
  for (const target of [0, 90, 180, 270] as const) {
    const diff = Math.min(Math.abs(norm - target), 360 - Math.abs(norm - target))
    if (diff <= toleranceDeg) return target
  }
  return null
}

function samplesOverlap(a: OrientationSample, b: OrientationSample): boolean {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width)
  const y2 = Math.min(a.y + a.height, b.y + b.height)
  if (x2 <= x1 || y2 <= y1) return false
  const inter = (x2 - x1) * (y2 - y1)
  const minArea = Math.max(1, Math.min(a.width * a.height, b.width * b.height))
  return inter / minArea > 0.45
}

function emptyWeights(): Record<PdfPageRotation, number> {
  return { 0: 0, 90: 0, 180: 0, 270: 0 }
}

/**
 * 逐页保守自动转正判定：
 * 1. 剔除纯数字/符号及四周 8% 页边区域；
 * 2. 含图稀疏文本页禁止仅凭文本层旋转，必须合并具备方向角的 OCR 结果联合投票；
 * 3. 候选非零方向需同时满足：占比 ≥ 85%、样本量足够（≥ 20 字且 ≥ 2 独立框，或单行大标题且无其他方向正文）、
 *    正放 0° 非页边字符 < 10% 且 < 15 字。
 */
export function detectPageOrientation(input: PageOrientationInput): PageOrientationDecision {
  const weights = emptyWeights()
  const boxCounts = emptyWeights()
  if (
    !Number.isFinite(input.pageWidth) ||
    !Number.isFinite(input.pageHeight) ||
    input.pageWidth <= 0 ||
    input.pageHeight <= 0
  ) {
    return { delta: 0, weights, boxCounts, totalWeight: 0, reason: 'invalid-page-size' }
  }

  const minX = input.pageWidth * MARGIN_RATIO
  const maxX = input.pageWidth * (1 - MARGIN_RATIO)
  const minY = input.pageHeight * MARGIN_RATIO
  const maxY = input.pageHeight * (1 - MARGIN_RATIO)

  const buckets: Record<PdfPageRotation, Set<number>> = {
    0: new Set(),
    90: new Set(),
    180: new Set(),
    270: new Set()
  }
  const maxFontSize = emptyWeights()
  const textBuckets = new Set<string>()
  let textWeight = 0
  let hasOcrAngleEvidence = false

  const interiorTextSamples: OrientationSample[] = []
  const accepted: Array<{ sample: OrientationSample; dir: PdfPageRotation; letters: number }> = []

  for (const sample of input.samples) {
    if (sample.angleDeg === undefined || !Number.isFinite(sample.angleDeg)) continue
    if (sample.source === 'ocr') hasOcrAngleEvidence = true
    const dir = quantizeReadingAngle(sample.angleDeg)
    if (dir === null) continue
    const letters = countEffectiveLetters(sample.text)
    if (letters === 0) continue

    const w = Math.max(0, Number.isFinite(sample.width) ? sample.width : 0)
    const h = Math.max(0, Number.isFinite(sample.height) ? sample.height : 0)
    const cx = sample.x + w / 2
    const cy = sample.y + h / 2
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) continue

    if (sample.source === 'text') {
      interiorTextSamples.push(sample)
      accepted.push({ sample, dir, letters })
    } else {
      accepted.push({ sample, dir, letters })
    }
  }

  for (const { sample, dir, letters } of accepted) {
    // 联合投票时去除与文本层高度重叠的 OCR 框，避免同一行文字重复计票
    if (sample.source === 'ocr' && interiorTextSamples.some((t) => samplesOverlap(sample, t))) {
      continue
    }
    const fontSize = Math.max(
      0,
      Number.isFinite(sample.fontSize) ? sample.fontSize! : (dir === 90 || dir === 270 ? sample.width : sample.height)
    )
    const bucketStep = Math.max(8, (fontSize || 12) * 0.8)
    const cx = sample.x + Math.max(0, sample.width) / 2
    const cy = sample.y + Math.max(0, sample.height) / 2
    // 水平行按 Y 轴区分独立框，竖排（90°/270°）按 X 轴区分独立框
    const lineBucket = Math.round((dir === 90 || dir === 270 ? cx : cy) / bucketStep)

    weights[dir] += letters
    buckets[dir].add(lineBucket)
    if (fontSize > maxFontSize[dir]) maxFontSize[dir] = fontSize

    if (sample.source === 'text') {
      textWeight += letters
      textBuckets.add(`${dir}:${lineBucket}`)
    }
  }

  for (const d of [0, 90, 180, 270] as const) {
    boxCounts[d] = buckets[d].size
  }
  const totalWeight = weights[0] + weights[90] + weights[180] + weights[270]

  // 含图稀疏文本页保护：防止“正常扫描件 + 侧边竖排水印”仅凭文本层被误转
  if (
    input.hasImage &&
    !hasOcrAngleEvidence &&
    (textBuckets.size <= SPARSE_TEXT_MAX_BOXES || textWeight < SPARSE_TEXT_MIN_LETTERS)
  ) {
    return { delta: 0, weights, boxCounts, totalWeight, reason: 'sparse-text-image-guard' }
  }

  if (totalWeight === 0) {
    return { delta: 0, weights, boxCounts, totalWeight, reason: 'no-valid-samples' }
  }

  let bestDir: PdfPageRotation = 90
  for (const d of [180, 270] as const) {
    if (weights[d] > weights[bestDir]) bestDir = d
  }

  const candidateWeight = weights[bestDir]
  const candidateRatio = candidateWeight / totalWeight
  if (candidateRatio < MIN_DOMINANT_RATIO) {
    return { delta: 0, weights, boxCounts, totalWeight, reason: 'below-dominance-threshold' }
  }

  const hasMultiBoxSample =
    candidateWeight >= MIN_SAMPLE_LETTERS && boxCounts[bestDir] >= MIN_INDEPENDENT_BOXES
  const hasSoloBigHeading =
    candidateWeight >= MIN_SAMPLE_LETTERS &&
    maxFontSize[bestDir] >= SINGLE_HEADING_MIN_FONT &&
    totalWeight === candidateWeight
  if (!hasMultiBoxSample && !hasSoloBigHeading) {
    return { delta: 0, weights, boxCounts, totalWeight, reason: 'insufficient-sample-size' }
  }

  const uprightWeight = weights[0]
  const uprightRatio = uprightWeight / totalWeight
  if (uprightWeight >= MAX_UPRIGHT_LETTERS || uprightRatio >= MAX_UPRIGHT_RATIO) {
    return { delta: 0, weights, boxCounts, totalWeight, reason: 'upright-content-present' }
  }

  return { delta: bestDir, weights, boxCounts, totalWeight, reason: 'auto-rotate' }
}
