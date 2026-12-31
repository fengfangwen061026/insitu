import { ANNOTATION_COLORS, ANNOTATION_COLOR_META } from '@shared/annotations'
import {
  describeKeyStorageMechanism,
  formatReaderLookupHint,
  formatReaderPageJumpHint,
  formatReaderZoomHint,
  type PlatformOS
} from '@shared/platform'
import { LLM_PROVIDER_PRESETS } from './settings'

export const ONBOARDING_VERSION = 3
export const WHATS_NEW_VERSION = 2
export const ONBOARDING_STORAGE_KEY = 'insitu:onboarding:v1'
export const ONBOARDING_STATE_STORAGE_KEY = 'insitu:onboarding-state:v2'
export const LEGACY_ONBOARDING_STORAGE_KEY = 'bilingual-reader:onboarding:v1'
export const LEGACY_ONBOARDING_STATE_STORAGE_KEY = 'bilingual-reader:onboarding-state:v2'

export type OnboardingView = 'shelf' | 'reader' | 'vocab' | 'settings'
export type TourMode = 'main' | 'reader'
export type TourPlacement = 'center' | 'bottom' | 'top' | 'left' | 'right' | 'bottom-left' | 'bottom-right'
export type TourVisualKind =
  | 'overview'
  | 'import-pipeline'
  | 'assistant-and-vocab'
  | 'theme-and-llm'
  | 'reader-nav'
  | 'reader-notes'
  | 'reader-ai-tools'

export type TourIconKey =
  | 'shelf'
  | 'book-open'
  | 'vocab'
  | 'settings'
  | 'folder'
  | 'sparkle'
  | 'search'
  | 'compass'
  | 'layers'
  | 'award'
  | 'export'
  | 'type'
  | 'sliders'
  | 'sun'
  | 'check-circle'
  | 'edit'
  | 'list'
  | 'link'
  | 'bulb'
  | 'bookmark'

export interface TourHighlightItem {
  icon: TourIconKey
  title: string
  detail: string
}

/** 阅读器实景演示步骤声明式场景编排（由 useReaderTourScene 响应式执行并自动复位） */
export interface TourReaderScene {
  /** 自动滚动并聚焦的正文段落下标（0-indexed） */
  scrollToPara?: number
  /** 自动高亮联动的句子下标 */
  linkedSent?: number
  /** 自动在左栏正文定位该词并弹出离线查词浮窗 */
  demoLookupWord?: string
  /** 是否开启 4 色荧光笔笔记模式 */
  noteMode?: boolean
  /** 是否展开右侧精读笔记工作台 */
  annotationsOpen?: boolean
  /** 是否展开右侧统一导航抽屉 */
  tocOpen?: boolean
  /** 是否展示预置示范「划词问 AI」浮窗 */
  demoAskOpen?: boolean
}

export interface OnboardingStep {
  id: string
  kicker: string
  title: string
  summary: string
  view: OnboardingView
  targetSelector?: string
  /** 联合镂空的扩展目标区域（与主目标一同透过遮罩可见） */
  extraSpotlights?: string[]
  placement: TourPlacement
  spotlightPadding?: number
  /** 紧凑导览卡模式（实景演示步骤下收窄卡片以减少对主画布的遮挡） */
  compact?: boolean
  /** 允许鼠标点穿聚光灯区域直接操作真实页面，同时仍可随时点下一步 */
  interactiveSpotlight?: boolean
  /** 卡片内展示的轻交互提示 */
  interactionHint?: string
  /** 切入阅读器步骤时自动载入内置《3D 高斯泼溅》演示论文 */
  useSampleDoc?: boolean
  readerScene?: TourReaderScene
  requireAssistantOpen?: boolean
  visual?: TourVisualKind
  tags?: string[]
  highlights: TourHighlightItem[]
}

export interface WhatsNewItem {
  id: string
  icon: TourIconKey
  badge: string
  title: string
  detail: string
  tourStepId?: string
}

export interface ShortcutItem {
  keys: string[]
  label: string
  detail: string
}

export interface ShortcutGroup {
  id: string
  title: string
  icon: TourIconKey
  items: ShortcutItem[]
}

export type GettingStartedActionId = 'sample' | 'import' | 'auth' | 'notes' | 'vocab'

export interface GettingStartedItem {
  id: string
  title: string
  detail: string
  done: boolean
  actionLabel: string
  actionId: GettingStartedActionId
  secondaryLabel?: string
  secondaryActionId?: GettingStartedActionId
}

export interface GettingStartedSnapshot {
  hasDoc: boolean
  sampleVisited: boolean
  sampleDismissed?: boolean
  aiReady: boolean
  hasAnnotation: boolean
  hasWord: boolean
}

export interface PersistedOnboardingState {
  tourVersion: number
  whatsNewVersion: number
  readerTourDone: boolean
  checklistDismissed: boolean
  sampleVisited: boolean
  sampleDismissed: boolean
}

export type StartupOnboardingAction = 'full-tour' | 'whats-new' | 'none'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export interface TourPopoverLayout {
  x: number
  y: number
  placement: TourPlacement
  spotlight: Rect | null
}

function primaryKeyLabel(os: PlatformOS): string {
  return os === 'darwin' ? '⌘' : 'Ctrl+'
}

function noteColorSummary(): string {
  return ANNOTATION_COLORS.map(
    (c) => `${ANNOTATION_COLOR_META[c].label}·${ANNOTATION_COLOR_META[c].shortLabel}`
  ).join(' / ')
}

/** 规范化持久化引导状态，平滑兼容 v1/v2 存储 */
export function normalizePersistedOnboardingState(
  raw: unknown,
  legacyV1Version = 0
): PersistedOnboardingState {
  const legacy = Number.isFinite(legacyV1Version) && legacyV1Version > 0 ? Math.floor(legacyV1Version) : 0
  const obj = raw && typeof raw === 'object' ? (raw as Partial<PersistedOnboardingState>) : {}
  const parsedTour =
    typeof obj.tourVersion === 'number' && Number.isFinite(obj.tourVersion) && obj.tourVersion > 0
      ? Math.floor(obj.tourVersion)
      : 0
  const parsedWhatsNew =
    typeof obj.whatsNewVersion === 'number' && Number.isFinite(obj.whatsNewVersion) && obj.whatsNewVersion > 0
      ? Math.floor(obj.whatsNewVersion)
      : 0

  return {
    tourVersion: Math.max(parsedTour, legacy),
    whatsNewVersion: parsedWhatsNew,
    readerTourDone: obj.readerTourDone === true,
    checklistDismissed: obj.checklistDismissed === true,
    sampleVisited: obj.sampleVisited === true,
    sampleDismissed: obj.sampleDismissed === true
  }
}

/**
 * 启动引导分流决策：
 * - 纯新用户（从未完成任何版本导览）：播放新版 9 步实景导览；
 * - 已完成 v1 旧版导览的老用户：仅弹一屏「新功能速览」，不强推重走全量导览；
 * - 已完成 v2 或新版导览、或已看过当前版本速览：静默不打扰（指南页随时可重看）。
 */
export function resolveStartupOnboardingAction(
  state: PersistedOnboardingState
): StartupOnboardingAction {
  if (state.tourVersion <= 0) return 'full-tour'
  if (state.tourVersion < 2 && state.whatsNewVersion < WHATS_NEW_VERSION) {
    return 'whats-new'
  }
  return 'none'
}

/** 按运行平台生成新版 9 步实景基础导览（阅读阶段自动打开内置《3D 高斯泼溅》论文现场演示） */
export function buildOnboardingSteps(os: PlatformOS = 'darwin'): OnboardingStep[] {
  const keyStorage = describeKeyStorageMechanism(os)
  const mod = primaryKeyLabel(os)
  const alt = os === 'darwin' ? 'Option' : 'Alt'
  const multiSelectKey = os === 'darwin' ? 'Cmd' : 'Ctrl'
  const pageJumpKey = formatReaderPageJumpHint(os)
  const lookupHint = formatReaderLookupHint(os)
  const zoomHint = formatReaderZoomHint(os)

  return [
    {
      id: 'welcome',
      kicker: '欢迎使用 · 原页 · Insitu',
      title: '一站式英文原版双语精读与知识整理工作台',
      summary:
        '接下来 1 分钟，我们将直接在真实页面中带你走完导入流程，并自动打开内置《3D 高斯泼溅》论文，现场演示双栏精读、查词、荧光笔笔记与 AI 伴读。',
      view: 'shelf',
      placement: 'center',
      visual: 'overview',
      tags: ['多源导入', '实景演练', '精读笔记', 'AI 伴读', '间隔复习'],
      highlights: [
        {
          icon: 'shelf',
          title: '本地 20 类格式 + arXiv / DOI 链接直入',
          detail: '支持 PDF（含原位译文与扫描识别）、Office、EPUB、Markdown 及网页与论文链接导入'
        },
        {
          icon: 'book-open',
          title: '内置《3D 高斯泼溅》论文实景演示',
          detail: '无需提前导入文档或登录，导览中可直接动手试查词、切荧光笔与浏览目录'
        },
        {
          icon: 'sparkle',
          title: '划词问 AI + 知识库深度思考伴读',
          detail: '阅读时自动携带本页上下文追问，右侧助手支持跨文档检索、逐节精讲与一键存笔记'
        },
        {
          icon: 'vocab',
          title: '科学间隔复习与多格式学习导出',
          detail: '查词按文件夹自动收录，支持英文发音、4 档智能复习及 Anki / Obsidian 导出'
        }
      ]
    },
    {
      id: 'shelf-import',
      kicker: '01 · 书架与多源导入',
      title: '拖入文件或点击导入，随时边翻边看',
      summary:
        '顶栏集中了文档搜索、跨文档笔记库、本地文件导入与右侧知识库助手开关；把本地文件直接拖进窗口即可自动解析并按需翻读。',
      view: 'shelf',
      targetSelector: '[data-tour="shelf-actions"]',
      placement: 'bottom',
      spotlightPadding: 8,
      visual: 'import-pipeline',
      tags: ['20 类格式', '边翻边看', '跨文档笔记库'],
      highlights: [
        {
          icon: 'shelf',
          title: '本地 20 类常见格式开箱即用',
          detail: 'PDF、Word、PPT、EPUB、Markdown、网页与图片均可拖入，支持按页范围翻译与积分预估'
        },
        {
          icon: 'edit',
          title: '跨文档「笔记库」统一检索',
          detail: '在一处按颜色、#标签或关键词回顾全部藏书的高亮摘录与精读批注，点击直达原文段落'
        }
      ]
    },
    {
      id: 'shelf-folders',
      kicker: '02 · 文库目录与链接直入',
      title: '粘贴论文链接直入，用多级目录整理藏书',
      summary:
        '左侧文库目录顶栏可粘贴网页、arXiv 或 DOI 链接直接导入；下方的多级文件夹与单词本自动联动，支持拖拽或快捷键批量归档。',
      view: 'shelf',
      targetSelector: '[data-tour="shelf-sidebar"]',
      placement: 'right',
      spotlightPadding: 6,
      compact: true,
      interactiveSpotlight: true,
      interactionHint: '可点击左侧顶部的下载图标试看链接导入弹窗，或直接点「下一步」打开论文实景演示',
      tags: ['arXiv / DOI', '多级文件夹', '批量归类'],
      highlights: [
        {
          icon: 'link',
          title: '网页与论文链接一键入库',
          detail: '点击「文库目录」右侧下载图标，粘贴网页地址、arXiv 编号或 DOI 即可自动抓取排版'
        },
        {
          icon: 'folder',
          title: '多级文件夹树与多选归档',
          detail: `支持多层嵌套折叠；按住 Shift 或 ${multiSelectKey}+单击可多选文档批量拖入指定目录`
        }
      ]
    },
    {
      id: 'reader-bilingual',
      kicker: '03 · 阅读器实景 · 双栏精读与查词',
      title: '英中逐句联动高亮，双击英文即刻语境查词',
      summary:
        '已为你打开内置案例《3D 高斯泼溅》论文并聚焦第 3 段核心句，同时演练了离线查词浮窗——滚动任一栏时左右自动同步对齐。',
      view: 'reader',
      useSampleDoc: true,
      targetSelector: '[data-tour="reader-panes"]',
      placement: 'bottom-right',
      spotlightPadding: 4,
      compact: true,
      interactiveSpotlight: true,
      interactionHint: '现在就可直接双击左栏其他词（如 splatting、quaternion）试试查词，或直接点「下一步」',
      readerScene: {
        scrollToPara: 2,
        linkedSent: 0,
        demoLookupWord: 'anisotropic'
      },
      tags: ['3D 高斯泼溅实景', '逐句联动', '语境查词'],
      highlights: [
        {
          icon: 'book-open',
          title: '段落同步滚动 + 句子级柔和联动',
          detail: '划选左栏或点击右栏任意句子，对侧译文/原文立即同步高亮，学术长难句对照一目了然'
        },
        {
          icon: 'search',
          title: '离线词典秒查 + 术语表提示',
          detail: `${lookupHint} 命中论文术语表时会同步提示统一译法，查词后可自动归入对应文件夹单词本`
        }
      ]
    },
    {
      id: 'reader-notes',
      kicker: '04 · 阅读器实景 · 笔记模式与工作台',
      title: '4 色荧光笔划选即标，右侧工作台集中整理',
      summary:
        '已自动开启笔记模式并载入 2 条《3D 高斯泼溅》示范标注（仅本次演示生效）：上方悬浮选色栏切色，右侧工作台集中筛选、分组、AI 总结与导出。',
      view: 'reader',
      useSampleDoc: true,
      targetSelector: '[data-tour="reader-note-btn"]',
      extraSpotlights: [
        '[data-tour="reader-note-bar"]',
        '[data-tour="reader-annotations-drawer"]',
        '[data-tour="reader-panes"]'
      ],
      placement: 'bottom-left',
      spotlightPadding: 6,
      compact: true,
      interactiveSpotlight: true,
      interactionHint: '可点击顶部荧光笔圆点试切颜色或在正文试划一句高亮，也可以直接点「下一步」',
      readerScene: {
        scrollToPara: 2,
        noteMode: true,
        annotationsOpen: true
      },
      tags: ['4 色荧光笔', '敲字即记', 'AI 总结', 'Obsidian 导出'],
      highlights: [
        {
          icon: 'edit',
          title: `选色划选即高亮，直接打字写批注（${alt}+1~4 秒切）`,
          detail: `${noteColorSummary()}；自动配对双语摘录，支持 Markdown、公式、#标签与 ${mod}Z 撤销`
        },
        {
          icon: 'sparkle',
          title: '右侧精读工作台：筛选、AI 总结与一键导出',
          detail: '支持写全文自由笔记、按章节分组、定位待查疑问，一键生成 AI 精读总结或导出 Obsidian'
        }
      ]
    },
    {
      id: 'reader-nav',
      kicker: '05 · 阅读器实景 · 统一导航与检索',
      title: '目录、书签与段号直达，PDF 更支持原位译文',
      summary:
        '已自动展开右侧导航抽屉展示《3D 高斯泼溅》摘要、4 节双语脉络与示范书签；顶部左侧同时提供全文检索与双栏缩放。',
      view: 'reader',
      useSampleDoc: true,
      targetSelector: '[data-tour="reader-nav-group"]',
      extraSpotlights: ['[data-tour="reader-toc-drawer"]'],
      placement: 'bottom-left',
      spotlightPadding: 6,
      compact: true,
      interactiveSpotlight: true,
      interactionHint: '可点击右侧目录脉络或书签试跳段落，也可以直接点「下一步」',
      readerScene: {
        scrollToPara: 2,
        tocOpen: true
      },
      tags: ['统一导航', '全文检索', 'PDF 原位'],
      highlights: [
        {
          icon: 'list',
          title: `导航抽屉（${pageJumpKey}）与全文检索（${mod}F）`,
          detail: `一站式完成页码/段号跳转、目录定位与书签收藏；支持 ${zoomHint} 同步或独立缩放双栏`
        },
        {
          icon: 'layers',
          title: '导入 PDF 额外解锁「原位译文」三视图',
          detail: '阅读真实 PDF 时可在顶栏秒切「双栏对照 / 原位译文 / 原版 PDF」，完整保留插图与公式'
        }
      ]
    },
    {
      id: 'reader-ai-tools',
      kicker: '06 · 阅读器实景 · 划词问 AI 与更多工具',
      title: '带上下文划词追问，随时编辑术语表与导出',
      summary:
        '右侧已展示基于第 3 段预置的「划词问 AI」示范对话，回复可一键存入精读笔记；顶栏「更多」还收拢了术语表局部重译与多格式导出。',
      view: 'reader',
      useSampleDoc: true,
      targetSelector: '[data-tour="reader-more-group"]',
      extraSpotlights: ['[data-tour="selection-ask-float"]'],
      placement: 'bottom-left',
      spotlightPadding: 6,
      compact: true,
      interactiveSpotlight: true,
      interactionHint: '可点击「更多」浏览 10 个 3DGS 术语，或点击示范回复的「存为笔记」试试，也可直接点「下一步」',
      readerScene: {
        scrollToPara: 2,
        demoAskOpen: true
      },
      tags: ['划词问 AI', '术语表重译', '双语导出'],
      highlights: [
        {
          icon: 'sparkle',
          title: '划词问 AI 自动带文档简介与本页语境',
          detail: '选词后点「问 AI」即可连续追问长难句或公式推导，满意的解答一键沉淀为精读笔记'
        },
        {
          icon: 'export',
          title: '术语表局部重译与多格式文档导出',
          detail: '修改某条专业术语译法后可仅重译相关段落；也支持导出双语 PDF、Word 与 Markdown'
        }
      ]
    },
    {
      id: 'assistant-and-vocab',
      kicker: '07 · AI 知识库与间隔复习',
      title: '右侧知识库深度伴读，生词按文件夹科学复习',
      summary:
        '回到书架后，右侧助手支持切换全部知识库、文件夹或单文档逐节导读；顶部「单词本」则按多级目录自动收词，采用四档科学间隔复习。',
      view: 'shelf',
      requireAssistantOpen: true,
      targetSelector: '[data-tour="assistant-panel"]',
      placement: 'left',
      spotlightPadding: 4,
      visual: 'assistant-and-vocab',
      tags: ['三级知识库', '深度思考', '4 档复习', 'Anki / Obsidian'],
      highlights: [
        {
          icon: 'bulb',
          title: '跨文档对比来源直达 + 单文档「深度思考」导读',
          detail: '自动追踪已读章节与疑问清单，复杂推导可点亮「深度思考」，优质回复一键存入文档笔记'
        },
        {
          icon: 'vocab',
          title: '多级目录自动收词 + 四档闪卡发音复习',
          detail: '单词本支持空格翻面、1/← 忘记到 4 简单动态排期、P 键朗读，以及 CSV / Markdown / Anki / Obsidian 导出'
        }
      ]
    },
    {
      id: 'settings',
      kicker: '08 · 账号积分、纸色与个性化',
      title: '左下角一站式管理账号、三套纸色与 AI 接口',
      summary:
        '左下角卡片可随时查看积分与充值，并一键切换宣纸 / 羊皮 / 墨夜三套纸色。完成导览后可邮箱登录领 300 体验积分，或配置自定义 API。',
      view: 'shelf',
      targetSelector: '[data-tour="sidebar-dock"]',
      placement: 'right',
      spotlightPadding: 6,
      visual: 'theme-and-llm',
      tags: ['300 体验积分', '三套纸色', '自定义 API'],
      highlights: [
        {
          icon: 'award',
          title: '首次邮箱登录即赠 300 体验积分',
          detail: '3 天有效，开箱即可体验全文翻译与 AI 伴读；首充还可解锁多格式双语文档导出'
        },
        {
          icon: 'type',
          title: '三套纸色、本地字体与墨夜 PDF 护眼',
          detail: '现在就可点击上方色块实时预览纸色，设置页还支持跟随系统深浅色与译文风格定制'
        },
        {
          icon: 'sliders',
          title: '随时切换自定义 API 与本地模型',
          detail: `内置 ${LLM_PROVIDER_PRESETS.length} 家常用接口预设（含本地 Ollama / LM Studio；密钥仅存本机，优先启用${keyStorage.secureLabel}）`
        }
      ]
    }
  ]
}

/** 阅读器首次打开真实文档时的 3 步现场微引导（聚焦真实文档与 PDF 原位/范围翻译体验） */
export function buildReaderTourSteps(os: PlatformOS = 'darwin'): OnboardingStep[] {
  const mod = primaryKeyLabel(os)
  const pageJumpKey = formatReaderPageJumpHint(os)
  const zoomHint = formatReaderZoomHint(os)

  return [
    {
      id: 'reader-nav',
      kicker: '阅读器现场导览 · 1 / 3',
      title: '双语视图、统一导航与全文检索',
      summary:
        '顶部工具栏集中了视图切换（PDF 支持双栏 / 原位译文 / 原版三模式）、缩放、全文检索与统一导航抽屉，长篇文档也能秒级定位。',
      view: 'reader',
      targetSelector: '[data-tour="reader-nav-group"]',
      placement: 'bottom',
      spotlightPadding: 6,
      visual: 'reader-nav',
      highlights: [
        {
          icon: 'list',
          title: `统一导航抽屉（${pageJumpKey}）`,
          detail: '一站式完成页码/段号跳转、双语目录浏览、PDF 按页速览与书签收藏'
        },
        {
          icon: 'search',
          title: `全文检索（${mod}F）与双栏缩放`,
          detail: `支持 ${zoomHint} 缩放页面，可在设置中切换双栏同步或独立缩放`
        }
      ]
    },
    {
      id: 'reader-notes',
      kicker: '阅读器现场导览 · 2 / 3',
      title: '点击「笔记」开启 4 色荧光笔模式',
      summary:
        '无需繁琐弹窗：开启笔记模式后，选好荧光笔颜色划选文字即刻高亮，紧接着直接打字即可实时写入批注。',
      view: 'reader',
      targetSelector: '[data-tour="reader-note-btn"]',
      placement: 'bottom',
      spotlightPadding: 6,
      visual: 'reader-notes',
      highlights: [
        {
          icon: 'edit',
          title: `4 色语义标色（${os === 'darwin' ? 'Option' : 'Alt'}+1~4 秒切）`,
          detail: `${noteColorSummary()}；支持 Markdown、公式、#标签 与 ${mod}Z 撤销，自动配对对侧双语摘录`
        },
        {
          icon: 'sparkle',
          title: '右侧精读工作台：AI 总结与导出',
          detail: '支持写全文自由笔记、按章节分组、筛选待查疑问，一键 AI 总结并导出标准 Markdown 或 Obsidian'
        }
      ]
    },
    {
      id: 'reader-tools',
      kicker: '阅读器现场导览 · 3 / 3',
      title: '划词问 AI、术语表重译与多格式导出',
      summary:
        '划选任意原文或译文即可弹出快捷条（问 AI / 查词 / 高亮 / 记笔记），顶栏「更多」则收拢了术语表、导出与随时可查的手势指南。',
      view: 'reader',
      targetSelector: '[data-tour="reader-more-group"]',
      placement: 'bottom',
      spotlightPadding: 6,
      visual: 'reader-ai-tools',
      highlights: [
        {
          icon: 'sparkle',
          title: '划词问 AI + 一键存笔记',
          detail: '悬浮窗自动结合文档简介与本页内容支持连续追问，回答可直接存入精读笔记'
        },
        {
          icon: 'export',
          title: '术语表局部重译与文档导出',
          detail: '在「更多」中可修改术语译法仅重译相关段落，或导出双语 PDF、原位译文 PDF、Word 与 Markdown'
        }
      ]
    }
  ]
}

/** 面向已完成 v1 老用户的单页重磅新功能速览 */
export function buildWhatsNewItems(os: PlatformOS = 'darwin'): WhatsNewItem[] {
  const mod = primaryKeyLabel(os)
  const pageJumpKey = formatReaderPageJumpHint(os)

  return [
    {
      id: 'notes-mode',
      icon: 'edit',
      badge: '新功能',
      title: '精读笔记与 4 色荧光笔模式',
      detail: `阅读器点击「笔记」开启悬浮选色栏，${os === 'darwin' ? 'Option' : 'Alt'}+1~4 切换语义颜色，划选即标色、直接打字写批注（支持 Markdown、公式、#标签与 ${mod}Z 撤销），并支持 AI 总结与 Obsidian 导出。`,
      tourStepId: 'reader-notes'
    },
    {
      id: 'unified-nav',
      icon: 'list',
      badge: '阅读体验',
      title: `统一阅读导航抽屉（${pageJumpKey}）与全文检索`,
      detail: `将页码/段号直达、双语目录、PDF 按页速览与书签收藏整合进右侧导航抽屉，搭配 ${mod}F 全文检索与双栏同步/独立缩放。`,
      tourStepId: 'reader-nav'
    },
    {
      id: 'url-and-control',
      icon: 'link',
      badge: '导入与翻译',
      title: '网页 / 论文链接导入、范围翻译与术语表局部重译',
      detail: '书架左侧可直接粘贴网页、arXiv 或 DOI 链接导入；阅读器顶部支持按页范围翻译、积分预估与随时暂停，修改术语表后可仅重译相关段落。',
      tourStepId: 'shelf-folders'
    },
    {
      id: 'fsrs-and-export',
      icon: 'award',
      badge: '记忆与输出',
      title: '科学间隔复习、英文发音与多格式导出',
      detail: '单词本升级 4 档科学复习排期、支持单词与例句英文发音（P 键）及 Anki / Obsidian 导出；文档支持导出双语 PDF / Word / Markdown。',
      tourStepId: 'assistant-and-vocab'
    },
    {
      id: 'thinking-and-notes-lib',
      icon: 'bulb',
      badge: 'AI 伴读',
      title: '导读深度思考与跨文档笔记库',
      detail: '单文档逐节导读可按需开启深度思考；划词问 AI 与助手回复支持一键存入精读笔记，可在书架顶栏「笔记库」跨文档统一检索。',
      tourStepId: 'reader-ai-tools'
    }
  ]
}

/** 设置页「使用指南与快捷键中心」的跨平台快捷键速查表 */
export function buildShortcutGroups(os: PlatformOS = 'darwin'): ShortcutGroup[] {
  const isMac = os === 'darwin'
  const mod = isMac ? '⌘' : 'Ctrl'
  const alt = isMac ? 'Option' : 'Alt'

  return [
    {
      id: 'reader-nav',
      title: '阅读与导航',
      icon: 'book-open',
      items: [
        { keys: [`${mod}+F`], label: '全文搜索', detail: '在当前文档中检索关键词并跳转命中段' },
        { keys: [`${mod}+G`], label: '阅读导航与跳页', detail: '打开导航抽屉并直接定位页码或段号输入框' },
        {
          keys: isMac ? ['⌘+', '⌘-', '⌘0'] : ['Ctrl+', 'Ctrl-', 'Ctrl+0'],
          label: '放大 / 缩小 / 还原',
          detail: isMac ? '也支持触控板双指捏合或 ⌘+滚轮缩放' : '也支持 Ctrl+滚轮缩放页面'
        },
        { keys: ['双击', `${alt}+单击`], label: '语境查词', detail: isMac ? '左栏双击、Option+单击或触控板重按（Force Click）英文词' : '左栏双击或 Alt+单击英文词（PDF 可点段底部取词）' }
      ]
    },
    {
      id: 'reader-notes',
      title: '精读笔记模式',
      icon: 'edit',
      items: [
        { keys: [`${alt}+1~4`], label: '切换荧光笔颜色', detail: noteColorSummary() },
        { keys: ['直接打字'], label: '划选后即时批注', detail: '笔记模式下高亮文字后无需点击，直接键入即可写入批注' },
        { keys: [`${mod}+Z`], label: '撤销标注操作', detail: '未输入文字时撤回最近一次高亮或删除' },
        { keys: ['Esc'], label: '逐级收起 / 退出', detail: '依次关闭查词浮窗、笔记气泡、抽屉、笔记模式或问 AI 悬浮窗' }
      ]
    },
    {
      id: 'vocab-fsrs',
      title: '单词本间隔复习',
      icon: 'vocab',
      items: [
        { keys: ['空格', 'Enter'], label: '翻转闪卡', detail: '切换单词面与释义面' },
        { keys: ['P'], label: '播放英文发音', detail: '单词面朗读单词，释义面朗读上下文例句' },
        { keys: ['1 / ←', '2', '3 / →', '4'], label: '四档熟练度评分', detail: '依次对应「忘记 / 困难 / 记得 / 简单」并动态排期' },
        { keys: ['Esc'], label: '返回词表', detail: '结束当前复习视图并保留已提交进度' }
      ]
    },
    {
      id: 'shelf-assistant',
      title: '书架与 AI 助手',
      icon: 'shelf',
      items: [
        { keys: ['Shift', `${mod}+单击`], label: '多选文档', detail: '快速批量移动多个文档到指定文件夹' },
        { keys: [`${mod}+A`], label: '全选当前列表', detail: '在书架多选模式下选中全部可见文档' },
        { keys: ['Enter', 'Shift+Enter'], label: '发送 / 换行', detail: 'AI 助手与划词问 AI 输入框通用' }
      ]
    }
  ]
}

/** 书架轻量 4 步自动勾选上手清单（纯函数，依据真实应用状态计算） */
export function buildGettingStartedItems(snapshot: GettingStartedSnapshot): {
  items: GettingStartedItem[]
  completedCount: number
  totalCount: number
  allDone: boolean
} {
  const sampleDismissed = snapshot.sampleDismissed === true
  const items: GettingStartedItem[] = [
    {
      id: 'read-or-import',
      title: sampleDismissed ? '导入首篇资料' : '导入首篇资料或试读样例',
      detail: snapshot.hasDoc
        ? '书架已有藏书，点击即可进入双语精读'
        : sampleDismissed
          ? '拖入本地文件或贴 arXiv / DOI 链接开始双语精读'
          : '拖入本地文件、贴 arXiv 链接，或在真实阅读器体验《3D 高斯泼溅》样例',
      done: snapshot.hasDoc || snapshot.sampleVisited,
      actionLabel: sampleDismissed ? '导入文档' : '体验样例',
      actionId: sampleDismissed ? 'import' : 'sample',
      ...(sampleDismissed
        ? {}
        : {
            secondaryLabel: '导入文档',
            secondaryActionId: 'import' as const
          })
    },
    {
      id: 'ai-ready',
      title: '启用 AI 翻译与伴读',
      detail: '邮箱登录即赠 300 体验积分，或配置自定义 API',
      done: snapshot.aiReady,
      actionLabel: '登录或配置接口',
      actionId: 'auth'
    },
    {
      id: 'first-note',
      title: '记下第一条荧光笔笔记',
      detail: '在阅读器点开「笔记」，划选即标色并支持 AI 总结导出',
      done: snapshot.hasAnnotation,
      actionLabel: snapshot.hasDoc ? '去阅读器试试' : sampleDismissed ? '导入文档' : '先看样例',
      actionId: snapshot.hasDoc ? 'notes' : sampleDismissed ? 'import' : 'sample'
    },
    {
      id: 'first-vocab',
      title: '查词收录并体验间隔复习',
      detail: '阅读时双击查词自动收录，在单词本用四档间隔巩固记忆',
      done: snapshot.hasWord,
      actionLabel: '打开单词本',
      actionId: 'vocab'
    }
  ]

  const completedCount = items.filter((item) => item.done).length
  const totalCount = items.length
  return {
    items,
    completedCount,
    totalCount,
    allDone: completedCount === totalCount
  }
}

export const ONBOARDING_STEPS: OnboardingStep[] = buildOnboardingSteps('darwin')
export const READER_TOUR_STEPS: OnboardingStep[] = buildReaderTourSteps('darwin')

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

export function expandAndClampSpotlight(target: Rect, viewport: Size, padding: number): Rect {
  const edge = 2
  const left = clamp(target.x - padding, edge, Math.max(edge, viewport.width - edge))
  const top = clamp(target.y - padding, edge, Math.max(edge, viewport.height - edge))
  const right = clamp(target.x + target.width + padding, left, Math.max(left, viewport.width - edge))
  const bottom = clamp(target.y + target.height + padding, top, Math.max(top, viewport.height - edge))
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(0, Math.round(right - left)),
    height: Math.max(0, Math.round(bottom - top))
  }
}

function candidateOrder(
  preferred: Exclude<TourPlacement, 'center' | 'bottom-left' | 'bottom-right'>
): Exclude<TourPlacement, 'center' | 'bottom-left' | 'bottom-right'>[] {
  switch (preferred) {
    case 'left':
      return ['left', 'right', 'bottom', 'top']
    case 'right':
      return ['right', 'left', 'bottom', 'top']
    case 'top':
      return ['top', 'bottom', 'left', 'right']
    case 'bottom':
    default:
      return ['bottom', 'top', 'left', 'right']
  }
}

/** 判断点击坐标是否落在任意聚光灯镂空矩形内（用于交互点穿保护） */
export function isPointInsideRects(x: number, y: number, rects: readonly Rect[]): boolean {
  return rects.some(
    (rect) => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
  )
}

/**
 * 计算聚光灯裁切框与引导浮层卡片坐标：
 * - 无目标元素或指定居中时直接居中；
 * - 指定 bottom-left / bottom-right 时固定停靠在对应视口角落（适合大画布实景演示避让）；
 * - 其余方向优先贴靠高亮目标，空间不足时自动尝试其他方向并保证不溢出边界。
 */
export function computeTourPopoverLayout(options: {
  target: Rect | null
  viewport: Size
  card: Size
  preferred: TourPlacement
  padding?: number
  gap?: number
  margin?: number
}): TourPopoverLayout {
  const { target, viewport, card, preferred } = options
  const padding = options.padding ?? 8
  const gap = options.gap ?? 16
  const margin = options.margin ?? 16

  const centeredX = Math.round(clamp((viewport.width - card.width) / 2, margin, viewport.width - card.width - margin))
  const centeredY = Math.round(clamp((viewport.height - card.height) / 2, margin, viewport.height - card.height - margin))

  const spotlight =
    target && target.width > 0 && target.height > 0
      ? expandAndClampSpotlight(target, viewport, padding)
      : null

  if (preferred === 'bottom-left') {
    return {
      x: Math.round(margin),
      y: Math.round(clamp(viewport.height - card.height - margin, margin, viewport.height - card.height - margin)),
      placement: 'bottom-left',
      spotlight
    }
  }

  if (preferred === 'bottom-right') {
    return {
      x: Math.round(clamp(viewport.width - card.width - margin, margin, viewport.width - card.width - margin)),
      y: Math.round(clamp(viewport.height - card.height - margin, margin, viewport.height - card.height - margin)),
      placement: 'bottom-right',
      spotlight
    }
  }

  if (!spotlight || preferred === 'center') {
    return {
      x: centeredX,
      y: centeredY,
      placement: 'center',
      spotlight
    }
  }

  const targetCenterX = spotlight.x + spotlight.width / 2
  const targetCenterY = spotlight.y + spotlight.height / 2

  for (const side of candidateOrder(preferred)) {
    if (side === 'bottom') {
      const y = spotlight.y + spotlight.height + gap
      if (y + card.height <= viewport.height - margin) {
        const x = clamp(targetCenterX - card.width / 2, margin, viewport.width - card.width - margin)
        return { x: Math.round(x), y: Math.round(y), placement: 'bottom', spotlight }
      }
    } else if (side === 'top') {
      const y = spotlight.y - gap - card.height
      if (y >= margin) {
        const x = clamp(targetCenterX - card.width / 2, margin, viewport.width - card.width - margin)
        return { x: Math.round(x), y: Math.round(y), placement: 'top', spotlight }
      }
    } else if (side === 'left') {
      const x = spotlight.x - gap - card.width
      if (x >= margin) {
        const y = clamp(targetCenterY - card.height / 2, margin, viewport.height - card.height - margin)
        return { x: Math.round(x), y: Math.round(y), placement: 'left', spotlight }
      }
    } else if (side === 'right') {
      const x = spotlight.x + spotlight.width + gap
      if (x + card.width <= viewport.width - margin) {
        const y = clamp(targetCenterY - card.height / 2, margin, viewport.height - card.height - margin)
        return { x: Math.round(x), y: Math.round(y), placement: 'right', spotlight }
      }
    }
  }

  return {
    x: centeredX,
    y: centeredY,
    placement: 'center',
    spotlight
  }
}
