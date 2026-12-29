import {
  normalizeAnchor,
  normalizeAnnotation,
  sortAnnotations,
  type AnnotationUpdatePatch,
  type AnnotationUpsertInput,
  type ReaderAnnotation
} from '@shared/annotations'
import type { DocData } from '@shared/types'
import type { ReaderBookmark } from '@renderer/core/docOutline'
import { SAMPLE_DOC } from '@renderer/data/sampleDoc'

export const SAMPLE_DOC_ID = SAMPLE_DOC.id

export interface SampleDemoAskPreview {
  paraIdx: number
  sourceSide: 'en' | 'zh'
  selectedText: string
  question: string
  reply: string
}

/** 判定文档 ID 是否为内置《3D 高斯泼溅》演示论文 */
export function isSampleDocId(id: string | null | undefined): boolean {
  return id === SAMPLE_DOC_ID
}

/** 深拷贝一份内置样例文档供阅读器沙盒使用，避免运行时修改污染静态常量 */
export function createSampleDocClone(): DocData {
  return {
    ...SAMPLE_DOC,
    readMask: [...SAMPLE_DOC.readMask],
    profile: SAMPLE_DOC.profile
      ? {
          ...SAMPLE_DOC.profile,
          keyTerms: SAMPLE_DOC.profile.keyTerms.map((term) => ({ ...term })),
          outline: SAMPLE_DOC.profile.outline.map((item) => ({ ...item }))
        }
      : null,
    pairs: SAMPLE_DOC.pairs.map((pair) => ({
      ...pair,
      ...(pair.sentences ? { sentences: pair.sentences.map((s) => ({ ...s })) } : {})
    }))
  }
}

/** 演示模式预置的 2 条 3DGS 示范精读笔记（仅存内存，绝不落盘） */
export function createSampleDemoAnnotations(): ReaderAnnotation[] {
  const baseTime = 1735400000000
  return [
    {
      id: 'sample-ann-core-primitive',
      docId: SAMPLE_DOC_ID,
      kind: 'highlight',
      source: 'manual',
      color: 'amber',
      quote: 'anisotropic 3D Gaussians initialized from sparse Structure-from-Motion points',
      pairedQuote: '我们采用从运动恢复结构稀疏点云初始化的各向异性三维高斯来表示场景，',
      note: '3DGS 的核心表示：用显式三维高斯替代隐式神经网络，既保留连续体素表达力，又避免空白空间无效计算。#核心表示',
      tags: ['核心表示'],
      paraIdx: 2,
      side: 'en',
      createdAt: baseTime,
      updatedAt: baseTime
    },
    {
      id: 'sample-ann-covariance-question',
      docId: SAMPLE_DOC_ID,
      kind: 'highlight',
      source: 'manual',
      color: 'blue',
      quote: 'positive semi-definite covariance during gradient descent',
      pairedQuote: '为保证梯度下降过程中协方差矩阵始终保持具有物理意义的半正定性，',
      note: '为什么梯度下降直接更新协方差矩阵容易破坏半正定性？分解为旋转四元数与缩放向量后即可自然约束。#数学推导',
      tags: ['数学推导'],
      paraIdx: 4,
      side: 'en',
      createdAt: baseTime + 1000,
      updatedAt: baseTime + 1000
    }
  ]
}

/** 演示模式预置书签（仅存内存，不写 localStorage） */
export function createSampleDemoBookmarks(): ReaderBookmark[] {
  const baseTime = 1735400000000
  return [
    {
      id: 'sample-bm-density-control',
      docId: SAMPLE_DOC_ID,
      title: '自适应密度控制：克隆与分裂',
      paraIdx: 6,
      excerpt: SAMPLE_DOC.pairs[6]?.en.slice(0, 88) ?? '',
      createdAt: baseTime,
      updatedAt: baseTime
    }
  ]
}

/** 阅读器引导第 7 步展示的「划词问 AI」示范对话（零请求、免积分） */
export const SAMPLE_DEMO_ASK_PREVIEW: SampleDemoAskPreview = {
  paraIdx: 2,
  sourceSide: 'en',
  selectedText: 'anisotropic 3D Gaussians initialized from sparse Structure-from-Motion points',
  question: '为什么 3DGS 要从 SfM 稀疏点云初始化各向异性三维高斯？',
  reply: [
    '这里包含两个关键设计取舍：',
    '',
    '1. **为什么选「各向异性（anisotropic）」三维高斯**：真实场景中的表面往往是细长或扁平的，允许椭球在三个轴向上独立旋转与缩放，可以用更少基元紧贴复杂几何边界。',
    '2. **为什么从 SfM 稀疏点云起步**：多视角拍摄标定相机位姿时本身就会产出稀疏三维点，将其直接作为高斯初始中心，能跳过空白区域的无效采样，让优化收敛快得多。',
    '',
    '> 提示：当前为内置案例示范回复，导入你的文档并登录后即可结合整页上下文随时向 AI 深度追问，并一键存入精读笔记。'
  ].join('\n')
}

/** 沙盒自由试读时本地响应「划词问 AI」，避免因样例未入库触发主进程报错 */
export function buildSampleAskReply(question: string, selectedText: string, paraIdx?: number): string {
  const normalizedQuote = selectedText.trim()
  const normalizedQ = question.trim()
  const pair =
    paraIdx !== undefined && paraIdx >= 0 && paraIdx < SAMPLE_DOC.pairs.length
      ? SAMPLE_DOC.pairs[paraIdx]
      : SAMPLE_DOC.pairs.find(
          (item) =>
            normalizedQuote &&
            (item.en.toLowerCase().includes(normalizedQuote.toLowerCase()) ||
              item.zh.includes(normalizedQuote))
        ) ?? SAMPLE_DOC.pairs[2]

  const matchedTerms = (SAMPLE_DOC.profile?.keyTerms ?? []).filter((term) => {
    const haystack = `${normalizedQuote} ${normalizedQ} ${pair.en}`.toLowerCase()
    return haystack.includes(term.en.toLowerCase()) || haystack.includes(term.zh)
  })

  const lines: string[] = []
  if (normalizedQuote) {
    lines.push(`针对你选中的片段「${normalizedQuote.slice(0, 96)}${normalizedQuote.length > 96 ? '…' : ''}」：`, '')
  } else {
    lines.push('结合当前《3D 高斯泼溅》演示段落，为你梳理要点：', '')
  }
  lines.push(`- **对应译文**：${pair.zh}`)
  if (matchedTerms.length > 0) {
    lines.push('- **关联术语**：')
    for (const term of matchedTerms.slice(0, 3)) {
      lines.push(`  - **${term.en}（${term.zh}）**：${term.note ?? ''}`)
    }
  }
  lines.push(
    '',
    '> 当前处于内置案例本地演示模式（免登录、不消耗积分）；导入你的文档并启用 AI 后，即可针对任意段落进行实时深度问答与追问。'
  )
  return lines.join('\n')
}

/* ============ 内存标注沙盒操作（完全不触发主进程持久化） ============ */

export function upsertSampleAnnotation(
  current: ReaderAnnotation[],
  input: AnnotationUpsertInput
): { list: ReaderAnnotation[]; item: ReaderAnnotation | null } {
  const now = Date.now()
  const id = input.id || `sample_ann_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const existing = current.find((entry) => entry.id === id)
  const normalized = normalizeAnnotation(
    {
      ...input,
      id,
      docId: SAMPLE_DOC_ID,
      ...(input.anchor ? { anchor: normalizeAnchor(input.anchor) } : {}),
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: now
    },
    SAMPLE_DOC_ID
  )
  if (!normalized) return { list: current, item: null }
  const next = sortAnnotations([
    ...current.filter((entry) => entry.id !== normalized.id),
    normalized
  ])
  return { list: next, item: normalized }
}

export function updateSampleAnnotation(
  current: ReaderAnnotation[],
  id: string,
  patch: AnnotationUpdatePatch
): ReaderAnnotation[] {
  const target = current.find((entry) => entry.id === id)
  if (!target) return current
  const updated = normalizeAnnotation(
    {
      ...target,
      ...patch,
      ...(patch.anchor !== undefined ? { anchor: normalizeAnchor(patch.anchor) } : {}),
      updatedAt: Date.now()
    },
    SAMPLE_DOC_ID
  )
  if (!updated) return current
  return sortAnnotations(current.map((entry) => (entry.id === id ? updated : entry)))
}

export function deleteSampleAnnotation(current: ReaderAnnotation[], id: string): ReaderAnnotation[] {
  return current.filter((entry) => entry.id !== id)
}
