// 冒烟测试：阅读器放大缩小纯逻辑（边界钳制、步进、滚轮/捏合、双栏同步与独立模式、文案格式化）
import {
  applyContinuousWheelZoom,
  applyPaneZoomChange,
  clampReaderZoom,
  createReaderWindowZoomGuard,
  DEFAULT_READER_ZOOM,
  formatDualZoomLabel,
  formatZoomPercent,
  MAX_READER_ZOOM,
  MIN_READER_ZOOM,
  normalizeWheelDeltaY,
  resolveZoomTargetForView,
  stepPaneZoom,
  stepReaderZoom,
  syncReaderZoomState
} from '../../src/renderer/src/core/readerZoom.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

// 1) clampReaderZoom 边界与容错
assert(clampReaderZoom(Number.NaN) === DEFAULT_READER_ZOOM, '非有限数值回退默认 100%')
assert(clampReaderZoom(0.1) === MIN_READER_ZOOM, '低于下限钳制到 50%')
assert(clampReaderZoom(4.2) === MAX_READER_ZOOM, '高于上限钳制到 250%')
assert(clampReaderZoom(1.1000000000000003) === 1.1, '消除浮点尾差并保留两位小数')

// 2) stepReaderZoom 10% 整档步进与跨预设对齐
assert(stepReaderZoom(1, 1) === 1.1, '100% 放大一档为 110%')
assert(stepReaderZoom(1, -1) === 0.9, '100% 缩小一档为 90%')
assert(stepReaderZoom(1.25, 1) === 1.3, '125% 放大一档对齐至 130%')
assert(stepReaderZoom(1.25, -1) === 1.2, '125% 缩小一档对齐至 120%')
assert(stepReaderZoom(1.03, 1) === 1.1 && stepReaderZoom(1.03, -1) === 1, '细粒度捏合值可顺滑回落至整档')
assert(stepReaderZoom(MIN_READER_ZOOM, -1) === MIN_READER_ZOOM, '到达下限后继续缩小保持 50%')
assert(stepReaderZoom(MAX_READER_ZOOM, 1) === MAX_READER_ZOOM, '到达上限后继续放大保持 250%')

// 3) 滚轮单位换算与触控板连续捏合缩放
assert(normalizeWheelDeltaY(-120, 0) === -120, '像素模式滚轮保持原位移')
assert(normalizeWheelDeltaY(-3, 1) === -120 && normalizeWheelDeltaY(1, 2) === 120, '兼容 Windows 行/页滚轮单位换算')
assert(normalizeWheelDeltaY(0, 0) === 0 && normalizeWheelDeltaY(Number.NaN, 1) === 0, '零或非有限滚轮位移归零')
const pinchIn = applyContinuousWheelZoom(1, -10)
const pinchOut = applyContinuousWheelZoom(1, 10)
assert(pinchIn > 1 && pinchIn < 1.1, `触控板放大捏合连续微调 (${pinchIn})`)
assert(pinchOut < 1 && pinchOut > 0.9, `触控板缩小捏合连续微调 (${pinchOut})`)
assert(applyContinuousWheelZoom(1, -1) === 1.01, '极轻微捏合也保证至少 1% 响应')
assert(applyContinuousWheelZoom(1.2, 0) === 1.2, '零滚轮位移保持原倍率')
const coalescedPinch = applyContinuousWheelZoom(1, -30)
assert(coalescedPinch > pinchIn && coalescedPinch <= 1.25, `单帧累积触控板捏合连续缩放 (${coalescedPinch})`)

// 4) 双栏同步 vs 双栏独立缩放
const initial = { left: 1, right: 1 }
const syncedLeft = applyPaneZoomChange(initial, 'left', 1.4, true)
assert(syncedLeft.left === 1.4 && syncedLeft.right === 1.4, '开启双栏同步时缩放左栏同步更新右栏')

const syncedRight = stepPaneZoom(syncedLeft, 'right', -1, true)
assert(syncedRight.left === 1.3 && syncedRight.right === 1.3, '开启双栏同步时步进右栏同步更新左栏')

const indepLeft = applyPaneZoomChange(initial, 'left', 1.5, false)
assert(indepLeft.left === 1.5 && indepLeft.right === 1, '关闭双栏同步时缩放左栏不影响右栏')

const indepRight = stepPaneZoom(indepLeft, 'right', -1, false)
assert(indepRight.left === 1.5 && indepRight.right === 0.9, '关闭双栏同步时缩放右栏不影响左栏')

const bothReset = applyPaneZoomChange(indepRight, 'both', 1, false)
assert(bothReset.left === 1 && bothReset.right === 1, '目标为 both 时无论同步开关均同时更新双栏')

// 5) 重新开启同步时按活跃栏对齐双栏
const syncedToLeft = syncReaderZoomState({ left: 1.5, right: 0.9 }, 'left')
assert(syncedToLeft.left === 1.5 && syncedToLeft.right === 1.5, '切回同步时可对齐到左栏倍率')
const syncedToRight = syncReaderZoomState({ left: 1.5, right: 0.9 }, 'right')
assert(syncedToRight.left === 0.9 && syncedToRight.right === 0.9, '切回同步时可对齐到右栏倍率')

// 6) 不同视图模式下的缩放目标解析
assert(resolveZoomTargetForView(true, 'dual', 'right', true) === 'both', '同步开启时 PDF 双栏目标为 both')
assert(resolveZoomTargetForView(true, 'orig', 'right', true) === 'both', '同步开启时 PDF 原版单栏仍保持双侧一致')
assert(resolveZoomTargetForView(true, 'orig', 'right', false) === 'left', '独立模式下 PDF 原版单栏作用于原文侧（left）')
assert(resolveZoomTargetForView(true, 'inplace', 'left', false) === 'right', '独立模式下 PDF 原位单栏作用于译文侧（right）')
assert(resolveZoomTargetForView(true, 'dual', 'right', false) === 'right', '独立模式下 PDF 双栏作用于最近交互栏')
assert(resolveZoomTargetForView(false, 'dual', 'left', false) === 'left', '独立模式下文本双栏作用于最近交互栏')

// 7) 百分比与工具栏紧凑双值文案
assert(formatZoomPercent(1.25) === '125%', '格式化单栏百分比')
assert(formatDualZoomLabel(1.2, 1.2, true, true) === '120%', '双栏同步显示单值百分比')
assert(formatDualZoomLabel(1.2, 1.2, true, false) === '120%', '双栏独立但左右相等时显示单值百分比')
assert(formatDualZoomLabel(1.4, 1, true, false) === '140/100%', '双栏独立且比例不同时显示紧凑双值')
assert(formatDualZoomLabel(1.4, 0.85, false, false, 'right') === '85%', '单栏原位视图显示右栏（译文）比例')
assert(formatDualZoomLabel(1.4, 0.85, false, false, 'left') === '140%', '单栏原版视图显示左栏（原文）比例')

// 8) 阅读器主视图与窗口级 webFrame.setZoomLevel 隔离
let mockWindowZoom = 0
const readerActions: string[] = []
const guard = createReaderWindowZoomGuard({
  getZoomLevel: () => mockWindowZoom,
  setZoomLevel: (level) => {
    mockWindowZoom = level
  },
  applyWindowZoom: (action) => {
    if (action === 'reset') mockWindowZoom = 0
    else mockWindowZoom += action === 'in' ? 0.5 : -0.5
  }
})

guard.handleZoomCommand(false, 'in', () => false)
assert(mockWindowZoom === 0.5, '非阅读页缩放命令正常作用于窗口缩放')

guard.syncView(true)
assert(mockWindowZoom === 0, '进入阅读器主视图时立即归零窗口级缩放以保护 DPR 清晰度')

guard.handleZoomCommand(true, 'in', (action) => {
  readerActions.push(action)
  return true
})
assert(
  mockWindowZoom === 0 && readerActions.join(',') === 'in',
  '阅读器内缩放命令仅作用于阅读器原生缩放，不污染窗口级 zoomLevel'
)

mockWindowZoom = -0.5
guard.handleZoomCommand(true, 'reset', (action) => {
  readerActions.push(action)
  return false
})
assert(
  mockWindowZoom === 0 && readerActions.join(',') === 'in,reset',
  '即使阅读器内外部 zoomLevel 发生漂移或未命中分发，也强制保持窗口缩放归零'
)

guard.syncView(false)
assert(mockWindowZoom === 0.5, '离开阅读器后恢复此前在非阅读页设置的窗口缩放')

console.log('\nALL READER ZOOM SMOKE TESTS PASSED')
