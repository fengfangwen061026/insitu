// 冒烟测试：PDF 原位视图纯逻辑助手（缩放、分页归组、叠层样式、纯文本提取、命中测试）
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ParaPair } from '../../src/shared/types.ts'
import type { PlannedOverlay } from '../../src/renderer/src/core/pdfLayout.ts'
import {
  PDF_MAX_CANVAS_DIM,
  PDF_MAX_CANVAS_PIXELS,
  PDF_STAGE_TOP_PADDING,
  alignCssPxToPhysical,
  applyPreviewRotationToPageInfo,
  buildPageOverlays,
  capturePdfScrollAnchor,
  clampPdfPage,
  computePdfCanvasMetrics,
  computePdfReadingProgress,
  computePdfScale,
  computePdfScrollRestore,
  computePdfZoomPreviewOrigin,
  computePdfZoomPreviewStyle,
  extractPdfPlainText,
  findPdfPageAnchorParaIndex,
  groupPairsByPage,
  hitTestPdfPair,
  parsePageJumpInput,
  pickDominantVisiblePdfPage,
  resolveResumePdfPage,
  type PdfPageMetric
} from '../../src/renderer/src/core/pdfInplaceHelpers.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function makePair(
  id: string,
  page: number,
  x: number,
  y: number,
  width: number,
  height: number
): ParaPair {
  return {
    id,
    en: id,
    zh: id,
    zhStatus: 'done',
    bbox: { page, x, y, width, height }
  }
}

// 1) computePdfScale 边界与自适应
assert(computePdfScale(0, 800) === 1, '首页面宽为 0 时回退默认缩放 1')
assert(computePdfScale(600, 0) === 1, '容器宽为 0 时回退默认缩放 1')
assert(computePdfScale(600, 632) === 1, '容器宽刚好等于页宽 + 32 时缩放为 1')
assert(computePdfScale(600, 100) === 0.5, '极窄容器钳制下限 0.5')
assert(computePdfScale(600, 32, true) === 0, '嵌入式宽度等于页边距时允许缩放至 0')
assert(computePdfScale(200, 2000) === 2.2, '极宽容器钳制上限 2.2')
assert(computePdfScale(600, 632, false, 1.5) === 1.5, '叠加 150% 用户缩放后按基线倍增')
assert(computePdfScale(600, 632, false, 0.5) === 0.5, '叠加 50% 用户缩放后按基线缩小')
assert(computePdfScale(600, 332, true, 2) === 1, '双栏窄容器叠加 200% 缩放后突破单栏宽度')
assert(computePdfScale(200, 2000, false, 2.5) === 4.5, '高倍率缩放钳制安全上限 4.5')
assert(computePdfScale(600, 632, false, Number.NaN) === 1, '非法 zoom 倍率安全回退 1')

// 2) groupPairsByPage 跳过无 bbox 段落并按页分组
const grouped = groupPairsByPage([
  makePair('p1', 1, 10, 20, 100, 20),
  { id: 'no-bbox', en: 'skip', zh: '跳过', zhStatus: 'done' },
  makePair('p2', 2, 10, 20, 100, 20),
  makePair('p3', 1, 10, 60, 100, 20)
])
assert(Object.keys(grouped).length === 2, '仅保留包含 bbox 的两个页码分组')
assert(grouped[1].map((p) => p.id).join(',') === 'p1,p3', '第 1 页段落归组顺序正确')
assert(grouped[2].map((p) => p.id).join(',') === 'p2', '第 2 页段落归组正确')

// 3) buildPageOverlays 颜色回退与局部采样覆盖
const planned: PlannedOverlay[] = [
  {
    id: 'o1',
    text: '译文一',
    maskBox: { x: 10, y: 20, w: 120, h: 30 },
    textBox: { x: 12, y: 21, w: 116, h: 28 },
    fontSize: 13,
    lineHeight: 1.25,
    fontWeight: '400',
    overflow: false,
    clipped: false
  },
  {
    id: 'o2',
    text: '译文二',
    maskBox: { x: 10, y: 60, w: 120, h: 30 },
    textBox: { x: 12, y: 61, w: 116, h: 28 },
    fontSize: 11,
    lineHeight: 1.15,
    fontWeight: '600',
    overflow: true,
    clipped: true
  }
]
const built = buildPageOverlays(planned, {
  o2: { bg: '#222222', ink: '#f5f5f5', isDark: true }
})
assert(built[0].maskStyle.backgroundColor === '#ffffff', '未采样项默认白色遮罩')
assert(built[0].textStyle.color === '#1c1917', '未采样项默认深色字')
assert(built[1].maskStyle.backgroundColor === '#222222', '采样项应用局部背景色')
assert(built[1].textStyle.color === '#f5f5f5', '采样项应用高对比字色')
assert(built[1].textStyle.fontSize === '11px' && built[1].overflow && built[1].clipped, '译文样式与溢出标记保留')

// 4) extractPdfPlainText 空白与换行规范化
const extracted = extractPdfPlainText([
  { str: 'Hello', hasEOL: false },
  { str: 'world', hasEOL: true },
  { str: '  ', hasEOL: true },
  { str: '', hasEOL: true },
  { str: '', hasEOL: true },
  { str: 'Second line', hasEOL: false }
])
assert(extracted === 'Hello world\n\nSecond line', 'PDF 文本项正确拼接空格并折叠多余空行')

// 5) hitTestPdfPair 坐标系换算、2pt 容差与最小面积优先
const outer = makePair('outer', 1, 50, 100, 200, 100)
const inner = makePair('inner', 1, 80, 120, 40, 20)
// pageHeight = 400, scale = 2 => PDF (90, 130) 对应像素 relX = 180, relY = (400 - 130) * 2 = 540
const nestedHit = hitTestPdfPair([outer, inner], 400, 2, 180, 540)
assert(nestedHit?.id === 'inner', '重叠框命中时优先返回面积最小的段落')
// 容差 2pt 测试：outer 左边界 x=50，xPdf=48.5 => relX = 97, yPdf=150 => relY = 500
const edgeHit = hitTestPdfPair([outer, inner], 400, 2, 97, 500)
assert(edgeHit?.id === 'outer', '2pt 边界容差内正确命中外层框')
assert(hitTestPdfPair([outer, inner], 400, 0, 180, 540) === null, '非法缩放比例返回 null')
assert(hitTestPdfPair([outer, inner], 400, 2, 10, 10) === null, '框外坐标返回 null')

// 6) PDF 主可见页选择、进度计算与断点恢复
assert(pickDominantVisiblePdfPage(new Map()) === null, '无可见页时返回 null')
assert(
  pickDominantVisiblePdfPage(new Map([[1, 180], [2, 520], [3, 40]])) === 2,
  '多页同时可见时选取视口占比最大的页'
)
assert(
  pickDominantVisiblePdfPage(new Map([[3, 300], [2, 300]])) === 2,
  '可见高度相同时选取更靠前的页码'
)
assert(
  pickDominantVisiblePdfPage(new Map([[0, 999], [-1, 500], [4, 0], [5, 120]])) === 5,
  '忽略非法页码与非正高度'
)

const multiPagePairs: ParaPair[] = [
  makePair('p0', 1, 10, 10, 100, 20),
  makePair('p1', 1, 10, 40, 100, 20),
  makePair('p2', 3, 10, 10, 100, 20),
  makePair('p3', 5, 10, 10, 100, 20)
]

assert(findPdfPageAnchorParaIndex(multiPagePairs, 3, 10) === 2, '精确命中目标页的首个段落')
assert(findPdfPageAnchorParaIndex(multiPagePairs, 4, 10) === 2, '无段落页回退至最近前序页段落')
assert(findPdfPageAnchorParaIndex([], 3, 10) === 0, '无段落文档安全返回 0')

assert(
  resolveResumePdfPage({ lastPdfPage: 7, lastParaIdx: 0, pct: 20, pairs: multiPagePairs }, 10) === 7,
  '优先恢复持久化 lastPdfPage'
)
assert(
  resolveResumePdfPage({ lastPdfPage: 99, lastParaIdx: 0, pct: 0, pairs: multiPagePairs }, 10) === 10,
  '超范围 lastPdfPage 钳制至总页数'
)
assert(
  resolveResumePdfPage({ lastParaIdx: 2, pct: 0, pairs: multiPagePairs }, 10) === 3,
  '无 lastPdfPage 时回退至 lastParaIdx 所在页'
)
assert(
  resolveResumePdfPage({ lastParaIdx: 0, pct: 50, pairs: multiPagePairs }, 10) === 5,
  '两者均缺失时按百分比估算恢复页码'
)

const step1 = computePdfReadingProgress({
  currentPage: 1,
  visiblePages: [1],
  totalPages: 10,
  pairs: multiPagePairs
})
assert(step1.pct === 10 && step1.lastPdfPage === 1 && step1.lastParaIdx === 0, '打开第 1/10 页记录 10% 进度')

const step2 = computePdfReadingProgress({
  currentPage: 5,
  visiblePages: [5],
  totalPages: 10,
  pairs: multiPagePairs,
  prevPct: step1.pct
})
assert(step2.pct === 50 && step2.lastPdfPage === 5 && step2.lastParaIdx === 3, '滚至第 5/10 页进度推进至 50% 并锚定 p3')

const step3 = computePdfReadingProgress({
  currentPage: 2,
  visiblePages: [2],
  totalPages: 10,
  pairs: multiPagePairs,
  prevPct: step2.pct
})
assert(step3.pct === 50 && step3.lastPdfPage === 2, '回翻至第 2 页保持最高进度 50% 并更新当前页为 2')

const singlePage = computePdfReadingProgress({
  currentPage: 1,
  visiblePages: [1],
  totalPages: 1,
  pairs: []
})
assert(singlePage.pct === 100 && singlePage.lastPdfPage === 1, '单页纯图 PDF 直接计为 100%')

// 7) PDF 滚动锚点捕获与还原（跨双栏/单栏切换与缩放保位）
function buildPageMetrics(pageCount: number, pageHeight: number, gap = 28): PdfPageMetric[] {
  const list: PdfPageMetric[] = []
  let top = PDF_STAGE_TOP_PADDING
  for (let p = 1; p <= pageCount; p++) {
    list.push({ pageNum: p, top, height: pageHeight })
    top += pageHeight + gap
  }
  return list
}

const singlePages = buildPageMetrics(5, 1000)
const dualPages = buildPageMetrics(5, 600)
const singleContainer = {
  scrollTop: 0,
  scrollLeft: 0,
  clientHeight: 800,
  clientWidth: 1000,
  scrollHeight: 5 * 1028 + PDF_STAGE_TOP_PADDING + 480,
  scrollWidth: 1000
}
const dualContainer = {
  scrollTop: 0,
  scrollLeft: 0,
  clientHeight: 800,
  clientWidth: 500,
  scrollHeight: 5 * 628 + PDF_STAGE_TOP_PADDING + 480,
  scrollWidth: 500
}

assert(capturePdfScrollAnchor([], singleContainer, 'top') === null, '无页面时滚动锚点返回 null')

// 位于文档最顶部时，即使双栏单页高度小于视口，也固定锚定第 1 页顶端而非漂移至页中/第 2 页
const topAtOrigin = capturePdfScrollAnchor(dualPages, { ...dualContainer, scrollTop: 0 }, 'center')
assert(
  topAtOrigin !== null && topAtOrigin.pageNum === 1 && topAtOrigin.relY === 0 && topAtOrigin.align === 'top',
  '文档顶部 scrollTop=0 时始终锚定第 1 页顶端'
)
const restoredTopInSingle = computePdfScrollRestore(singlePages[0], singleContainer, topAtOrigin!)
assert(restoredTopInSingle.scrollTop === 0, '从双栏顶部切至单栏保持 scrollTop=0')

// 第 3 页中段滚动：单栏 -> 双栏 -> 单栏往返零漂移
const page3MidScrollTop = singlePages[2].top + 420 - PDF_STAGE_TOP_PADDING
const anchorFromSingle = capturePdfScrollAnchor(
  singlePages,
  { ...singleContainer, scrollTop: page3MidScrollTop },
  'top'
)
assert(
  anchorFromSingle !== null &&
    anchorFromSingle.pageNum === 3 &&
    Math.abs(anchorFromSingle.relY - 0.42) < 1e-6 &&
    anchorFromSingle.align === 'top',
  '单栏第 3 页 42% 位置精确捕获页内相对锚点'
)
const restoredInDual = computePdfScrollRestore(dualPages[2], dualContainer, anchorFromSingle!)
const expectedDualScrollTop = dualPages[2].top + 0.42 * dualPages[2].height - PDF_STAGE_TOP_PADDING
assert(
  Math.abs(restoredInDual.scrollTop - expectedDualScrollTop) < 1e-6,
  '切至双栏后还原至第 3 页同等 42% 相对位置而非页顶'
)
const roundTripAnchor = capturePdfScrollAnchor(
  dualPages,
  { ...dualContainer, scrollTop: restoredInDual.scrollTop },
  'top'
)
const restoredBackSingle = computePdfScrollRestore(singlePages[2], singleContainer, roundTripAnchor!)
assert(
  Math.abs(restoredBackSingle.scrollTop - page3MidScrollTop) < 1e-6,
  '单栏 -> 双栏 -> 单栏往返还原至原像素位置'
)

// 第 1 页中段滚动：同样不得回弹至第 1 页顶部
const page1MidScrollTop = singlePages[0].top + 650 - PDF_STAGE_TOP_PADDING
const page1Anchor = capturePdfScrollAnchor(singlePages, { ...singleContainer, scrollTop: page1MidScrollTop }, 'top')
assert(page1Anchor !== null && page1Anchor.pageNum === 1 && Math.abs(page1Anchor.relY - 0.65) < 1e-6, '第 1 页中段正确捕获 65% 锚点')
const restoredPage1 = computePdfScrollRestore(dualPages[0], dualContainer, page1Anchor!)
assert(
  Math.abs(restoredPage1.scrollTop - (dualPages[0].top + 0.65 * dualPages[0].height - PDF_STAGE_TOP_PADDING)) < 1e-6,
  '第 1 页中段切换视图不回弹至页顶'
)

// 参考线落入第 2/3 页间距中时，向前对齐至即将占据视口的第 3 页顶部
const gapScrollTop = singlePages[1].top + singlePages[1].height + 10 - PDF_STAGE_TOP_PADDING
const gapAnchor = capturePdfScrollAnchor(singlePages, { ...singleContainer, scrollTop: gapScrollTop }, 'top')
assert(gapAnchor !== null && gapAnchor.pageNum === 3 && gapAnchor.relY === 0, '页间缝隙对齐至下一页顶部而非回跳上一页')

// 中心对齐与横向缩放平移保位
const zoomedContainer = {
  ...singleContainer,
  scrollTop: singlePages[2].top + 500 - singleContainer.clientHeight * 0.5,
  scrollLeft: 300,
  scrollWidth: 1600
}
const centerAnchor = capturePdfScrollAnchor(singlePages, zoomedContainer, 'center')
assert(
  centerAnchor !== null &&
    centerAnchor.pageNum === 3 &&
    Math.abs(centerAnchor.relY - 0.5) < 1e-6 &&
    Math.abs(centerAnchor.relX - 0.5) < 1e-6,
  '缩放场景捕获视口中心纵横锚点'
)
const restoredZoomed = computePdfScrollRestore(singlePages[2], zoomedContainer, centerAnchor!)
assert(
  Math.abs(restoredZoomed.scrollTop - zoomedContainer.scrollTop) < 1e-6 &&
    Math.abs(restoredZoomed.scrollLeft - zoomedContainer.scrollLeft) < 1e-6,
  '同比例还原中心锚点纵横坐标完全一致'
)

// 8) 回归校验：单栏原位译文/原文切换复用同一 PdfInplace 实例且动态响应 mode 变更
const readerPdfCanvasVue = readFileSync(
  join(process.cwd(), 'src/renderer/src/components/reader/ReaderPdfCanvas.vue'),
  'utf-8'
)
assert(
  !readerPdfCanvasVue.includes("'-' + viewMode") && !readerPdfCanvasVue.includes('doc.id + viewMode'),
  'ReaderPdfCanvas 单栏切换原位译文/原文时不以 viewMode 作为重建 key'
)
const pdfRendererTs = readFileSync(
  join(process.cwd(), 'src/renderer/src/composables/usePdfDocumentRenderer.ts'),
  'utf-8'
)
assert(
  pdfRendererTs.includes('() => options.getMode()'),
  'usePdfDocumentRenderer 监听 mode 变化以支持原位无损切换'
)

// 9) 页码钳制与用户输入页码解析（边界、空白、全角数字、越界与非法字符）
assert(clampPdfPage(0, 12) === 1, '小于 1 的页码钳制为 1')
assert(clampPdfPage(99, 12) === 12, '超出总页数的页码钳制为总页数')
assert(clampPdfPage(3.9, 12) === 3, '小数页码向下取整')
assert(clampPdfPage(Number.NaN, 12) === 1, '非法数字页码回退为 1')
assert(clampPdfPage(5, 0) === 1, '总页数为 0 时安全返回 1')

const jumpOk = parsePageJumpInput(' 12 ', 48)
assert(jumpOk.ok && jumpOk.page === 12, '解析前后带空白的有效页码')

const jumpFirst = parsePageJumpInput('1', 48)
assert(jumpFirst.ok && jumpFirst.page === 1, '解析首页边界 1')

const jumpLast = parsePageJumpInput('48', 48)
assert(jumpLast.ok && jumpLast.page === 48, '解析末页边界 48')

const jumpFullwidth = parsePageJumpInput('　２４ ', 48)
assert(jumpFullwidth.ok && jumpFullwidth.page === 24, '兼容中文输入法全角数字页码')

const jumpEmpty = parsePageJumpInput('   ', 48)
assert(!jumpEmpty.ok && jumpEmpty.reason === 'empty', '纯空白输入标记为 empty')

const jumpZero = parsePageJumpInput('0', 48)
assert(!jumpZero.ok && jumpZero.reason === 'out-of-range' && jumpZero.max === 48, '页码 0 判定为越界')

const jumpNeg = parsePageJumpInput('-3', 48)
assert(!jumpNeg.ok && jumpNeg.reason === 'out-of-range', '负页码判定为越界')

const jumpFullwidthNeg = parsePageJumpInput('－５', 48)
assert(!jumpFullwidthNeg.ok && jumpFullwidthNeg.reason === 'out-of-range', '全角负号页码判定为越界')

const jumpOver = parsePageJumpInput('49', 48)
assert(!jumpOver.ok && jumpOver.reason === 'out-of-range' && jumpOver.max === 48, '超出总页数判定为越界')

const jumpFloat = parsePageJumpInput('3.5', 48)
assert(!jumpFloat.ok && jumpFloat.reason === 'invalid', '小数输入判定为非法页码')

const jumpAlpha = parsePageJumpInput('p12', 48)
assert(!jumpAlpha.ok && jumpAlpha.reason === 'invalid', '包含非数字字符判定为非法页码')

// 10) 单页手动旋转前端即时预览宽高换算
const basePage = { page: 2, width: 600, height: 800, rotation: 0 as const }
assert(applyPreviewRotationToPageInfo(basePage) === basePage, '无预览旋转角时原样返回 PdfPageInfo')
assert(applyPreviewRotationToPageInfo(basePage, 0) === basePage, '预览角与持久化角一致时原样返回')
const preview90 = applyPreviewRotationToPageInfo(basePage, 90)
assert(
  preview90.width === 800 && preview90.height === 600 && preview90.rotation === 90,
  '单页预览旋转 90° 时即时交换可视宽高并更新 rotation'
)
const preview180 = applyPreviewRotationToPageInfo(basePage, 180)
assert(
  preview180.width === 600 && preview180.height === 800 && preview180.rotation === 180,
  '单页预览旋转 180° 时保持宽高并更新 rotation'
)
const from90To270 = applyPreviewRotationToPageInfo({ page: 2, width: 800, height: 600, rotation: 90 }, 270)
assert(
  from90To270.width === 800 && from90To270.height === 600 && from90To270.rotation === 270,
  '从 90° 预览至 270°（增量 180°）保持横屏宽高'
)

// 11) GPU 缩放预览原点、样式计算与高分屏 Canvas 像素预算钳制
const topOrigin = computePdfZoomPreviewOrigin({
  scrollTop: 0,
  scrollLeft: 0,
  clientWidth: 600,
  clientHeight: 800
})
assert(
  topOrigin.x === 300 && topOrigin.y === PDF_STAGE_TOP_PADDING,
  '文档顶部缩放预览原点锁定顶部中心避免页眉偏移'
)
const midOrigin = computePdfZoomPreviewOrigin({
  scrollTop: 1200,
  scrollLeft: 100,
  clientWidth: 600,
  clientHeight: 800
})
assert(
  midOrigin.x === 400 && midOrigin.y === 1600,
  '滚至中段时缩放预览原点锁定视口几何中心'
)
assert(
  computePdfZoomPreviewStyle(1.2, 1.2, midOrigin) === undefined,
  '目标比例与当前布局比例一致时不施加多余 transform'
)
const previewStyle = computePdfZoomPreviewStyle(1, 1.5, midOrigin)
assert(
  previewStyle?.transform === 'scale(1.5)' &&
    previewStyle?.transformOrigin === '400px 1600px' &&
    previewStyle?.willChange === 'transform',
  '交互缩放阶段输出 GPU transform 预览样式'
)
const highZoom = computePdfCanvasMetrics(600 * 3.5, 800 * 3.5, 2)
assert(
  highZoom.effectiveDpr < 2 &&
    highZoom.backingWidth <= PDF_MAX_CANVAS_DIM &&
    highZoom.backingHeight <= PDF_MAX_CANVAS_DIM &&
    highZoom.backingWidth * highZoom.backingHeight <= PDF_MAX_CANVAS_PIXELS + 1024,
  `极端高倍缩放按总像素预算平滑钳制 DPR（got ${highZoom.effectiveDpr.toFixed(3)}）`
)

// 12) PDF 画布物理像素对齐与低 DPR 超采样计算（Windows 100%/125%/150%/175% 与 macOS 200%）
assert(alignCssPxToPhysical(554.4259, 1) === 554, '100% DPR 下 CSS 尺寸对齐至整数物理像素')
assert(
  Math.abs(alignCssPxToPhysical(554.4259, 1.25) * 1.25 - 693) < 1e-9,
  '125% DPR 下 CSS 尺寸对齐至精确物理像素整数'
)
assert(
  Math.abs(alignCssPxToPhysical(587.8, 1.5) * 1.5 - 882) < 1e-9,
  '150% DPR 下 CSS 尺寸对齐至精确物理像素整数'
)
assert(alignCssPxToPhysical(0, 1.25) === 0 && alignCssPxToPhysical(Number.NaN, 1.25) === 0, '非法尺寸安全返回 0')

const win100 = computePdfCanvasMetrics(595.28, 841.89, 1.0)
assert(
  win100.effectiveDpr === 2 &&
    win100.cssWidth === 595 &&
    win100.backingWidth === 1190 &&
    win100.backingHeight === 1684,
  'Windows 100% (DPR=1.0) 触发 2× 整倍超采样，位图宽度为物理像素精确 2 倍'
)

const win125 = computePdfCanvasMetrics(554.4259, 784.11, 1.25)
assert(
  win125.effectiveDpr === 2.5 &&
    Math.abs(win125.cssWidth * 1.25 - 693) < 1e-9 &&
    win125.backingWidth === 1386 &&
    win125.backingHeight === Math.round(win125.cssHeight * 1.25) * 2,
  'Windows 125% (DPR=1.25) 触发 2.5× (2× 物理像素) 整倍超采样，消除二次插值发糊'
)

const win150 = computePdfCanvasMetrics(587.8, 831.2, 1.5)
assert(
  win150.effectiveDpr === 1.5 &&
    win150.backingWidth === Math.round(win150.cssWidth * 1.5) &&
    win150.backingHeight === Math.round(win150.cssHeight * 1.5),
  'Windows 150% (DPR=1.5) 保持 1:1 物理像素精确对齐'
)

const mac200 = computePdfCanvasMetrics(595.28, 841.89, 2.0)
assert(
  mac200.effectiveDpr === 2 &&
    mac200.backingWidth === Math.round(mac200.cssWidth * 2) &&
    mac200.backingHeight === Math.round(mac200.cssHeight * 2),
  'macOS Retina (DPR=2.0) 保持 1:1 物理像素精确对齐'
)

const zoomedWin125 = computePdfCanvasMetrics(1400, 2000, 1.25, PDF_MAX_CANVAS_DIM)
assert(
  zoomedWin125.effectiveDpr === 1.25 &&
    zoomedWin125.backingHeight <= PDF_MAX_CANVAS_DIM &&
    zoomedWin125.backingHeight === 2500,
  '高倍缩放下 2× 超采样超过像素预算时回落至精确 1× 物理像素而非非整倍插值'
)

const hugePage = computePdfCanvasMetrics(1000, 5000, 2.0, PDF_MAX_CANVAS_DIM)
assert(
  hugePage.backingWidth <= PDF_MAX_CANVAS_DIM &&
    hugePage.backingHeight === PDF_MAX_CANVAS_DIM &&
    hugePage.effectiveDpr < 1,
  '超大单边页面严格受 MAX_CANVAS_DIM 封顶保护'
)

const subOneDpr = computePdfCanvasMetrics(600, 800, 0.75)
assert(
  subOneDpr.effectiveDpr === 1.5 && subOneDpr.backingWidth === 900,
  '小于 1 的异常 DPR 仍保证至少 1.5× 清晰超采样'
)

console.log('ALL PDF INPLACE SMOKE TESTS PASSED')
