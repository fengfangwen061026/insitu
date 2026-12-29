// 冒烟测试：双栏同步滚动单调插值算法、二分查找与防回声仲裁器
import {
  buildSyncMap,
  createSyncArbiter,
  findAnchorIndex,
  findVisibleIndexRange,
  mapScrollPosition,
  type ParaAnchor
} from '../../src/renderer/src/core/syncScroll.ts'
import { createDualSyncScroll } from '../../src/renderer/src/composables/useDualSyncScroll.ts'
import { createPdfDualSyncScroll } from '../../src/renderer/src/composables/usePdfDualSyncScroll.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function makeAnchors(heights: number[], topStart = 80, gap = 10): ParaAnchor[] {
  const out: ParaAnchor[] = []
  let y = topStart
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]
    out.push({ idx: i, top: y, height: h, bottom: y + h })
    y += h + gap
  }
  return out
}

// 1) 构造中英文高度差异显著且包含 10px margin 间隙的文档（旧算法在间隙处会算负比例并倒跳）
const enHeights = [60, 120, 44, 240, 38, 180, 90, 310, 50, 140, 75, 200]
const zhHeights = [45, 95, 190, 150, 140, 120, 70, 210, 160, 100, 60, 155]
const enAnchors = makeAnchors(enHeights, 80, 10)
const zhAnchors = makeAnchors(zhHeights, 80, 10)
const clientH = 500
const enMax = enAnchors[enAnchors.length - 1].bottom + 300 - clientH
const zhMax = zhAnchors[zhAnchors.length - 1].bottom + 300 - clientH

const points = buildSyncMap(enAnchors, zhAnchors, clientH, clientH, enMax, zhMax)

// 顶部、底部与弹性过冲夹紧
assert(mapScrollPosition(points, 'left', 0) === 0, '左栏在顶部 0 时右栏严格对齐 0')
assert(mapScrollPosition(points, 'left', -40) === 0, '顶部弹性过冲（负 scrollTop）夹紧为 0')
assert(
  Math.abs(mapScrollPosition(points, 'left', enMax) - zhMax) < 1e-6,
  '左栏滑到底部时右栏严格对齐底部'
)
assert(
  Math.abs(mapScrollPosition(points, 'left', enMax + 80) - zhMax) < 1e-6,
  '底部弹性过冲夹紧为最大可滚高度'
)

// 逐像素步进：全行程（含所有 10px 段落间隙）严格单调递增，杜绝间隙倒跳
let prevRight = -1
let maxJump = 0
let monotonic = true
for (let y = 0; y <= enMax; y += 1) {
  const mapped = mapScrollPosition(points, 'left', y)
  if (!Number.isFinite(mapped) || (prevRight >= 0 && mapped < prevRight - 1e-9)) {
    monotonic = false
    break
  }
  if (prevRight >= 0) maxJump = Math.max(maxJump, mapped - prevRight)
  prevRight = mapped
}
assert(monotonic, '全行程逐像素映射有限且严格单调非递减')
assert(maxJump < 10, `逐像素滚动无瞬移跳变（最大单像素增量=${maxJump.toFixed(2)}px）`)

// 段内精确中线对齐校验（取中间段落 idx=5 的中点）
const midParaEn = enAnchors[5]
const midParaZh = zhAnchors[5]
const enMidScroll = midParaEn.top + midParaEn.height * 0.5 - clientH * 0.5
const expectedZhMidScroll = midParaZh.top + midParaZh.height * 0.5 - clientH * 0.5
const actualZhMidScroll = mapScrollPosition(points, 'left', enMidScroll)
assert(
  Math.abs(actualZhMidScroll - expectedZhMidScroll) < 1e-6,
  `段内中线精准对齐（expected=${expectedZhMidScroll}, actual=${actualZhMidScroll}）`
)

// 正反方向对称互逆：从左侧停下后换右侧滚动零跳变
let roundTripsMatch = true
for (let y = 0; y <= enMax; y += 23) {
  const zhY = mapScrollPosition(points, 'left', y)
  const roundTrip = mapScrollPosition(points, 'right', zhY)
  if (Math.abs(roundTrip - y) >= 1e-6) {
    roundTripsMatch = false
    break
  }
}
assert(roundTripsMatch, '双向映射互为严格反函数')

// 极端退化输入安全（含空段、不可滚短文档）
const degenerateLeft = makeAnchors([0, 40, 0, 80], 40, 10)
const degenerateRight = makeAnchors([0, 60, 0, 50], 40, 10)
const degPoints = buildSyncMap(degenerateLeft, degenerateRight, 300, 300, 0, 0)
assert(mapScrollPosition(degPoints, 'left', 50) === 0, '不可滚短文档安全返回 0 不产生 NaN')

// 2) O(log N) 锚点与可见段落区间二分查找校验（与 O(N) 暴力对比）
const largeHeights = Array.from({ length: 500 }, (_, i) => 40 + ((i * 37) % 160))
const largeAnchors = makeAnchors(largeHeights, 80, 10)

assert(findAnchorIndex([], 100) === -1, '空数组返回 -1')
assert(findAnchorIndex(largeAnchors, 0) === 0, '顶越界返回第 0 段')
assert(findAnchorIndex(largeAnchors, 999999) === 499, '底越界返回末段')

// 段中与段间间隙定位
const a10 = largeAnchors[10]
assert(findAnchorIndex(largeAnchors, a10.top + 5) === 10, '段内中线精准命中当前段')
assert(findAnchorIndex(largeAnchors, a10.bottom + 3) === 11, '段间间隙命中紧邻下一段')

for (const viewTop of [0, 120, 4500, 22000, 55000]) {
  const viewBottom = viewTop + 620
  const range = findVisibleIndexRange(largeAnchors, viewTop, viewBottom)
  const brute: number[] = []
  for (const a of largeAnchors) {
    if (a.bottom > viewTop && a.top < viewBottom) brute.push(a.idx)
  }
  if (brute.length === 0) {
    assert(range === null, `viewTop=${viewTop} 无可见段时返回 null`)
  } else {
    assert(
      range !== null &&
        largeAnchors[range[0]].idx === brute[0] &&
        largeAnchors[range[1]].idx === brute[brute.length - 1],
      `viewTop=${viewTop} 二分可见区间 [${range?.[0]}, ${range?.[1]}] 与全量扫描 [${brute[0]}, ${brute[brute.length - 1]}] 完全一致`
    )
  }
}

// 3) SyncArbiter 跨帧回声拦截、连续 60 帧零丢帧与即时切侧接管测试
const arbiter = createSyncArbiter({ echoWindowMs: 180, echoTolerancePx: 2.5, driverLockMs: 140 })

// 模拟连续 60 帧左栏滑动（每帧 16ms），下一帧开始先到达右栏上一帧写入的回声（带 1px 舍入误差）
arbiter.markUserIntent('left', 0)
let leftSyncedFrames = 0
let rightEchoLeaks = 0
let prevTarget = 0
for (let frame = 0; frame < 60; frame++) {
  const t = frame * 16
  // 上一帧程序改写右栏 scrollTop 在本帧先触发回声（带 DPR/取整误差 +1px）
  if (frame > 0) {
    const echoAllowed = arbiter.shouldSyncFrom('right', prevTarget + 1, t)
    if (echoAllowed) rightEchoLeaks++
  }
  // 本帧左栏真实滚动
  const leftTop = frame * 25
  const leftAllowed = arbiter.shouldSyncFrom('left', leftTop, t)
  if (leftAllowed) {
    leftSyncedFrames++
    prevTarget = leftTop * 1.15
    arbiter.recordProgrammaticScroll('right', prevTarget, t)
  }
}
assert(rightEchoLeaks === 0, '连续 60 帧滚动中右侧程序回声 100% 被拦截（0 次反向覆写）')
assert(leftSyncedFrames === 60, '连续 60 帧左栏真实滚动 0 丢帧（60/60 帧全量同步）')

// 用户立刻切到右栏划触控板（无需等待锁定过期）
const switchAt = 60 * 16 + 10
arbiter.markUserIntent('right', switchAt)
assert(arbiter.shouldSyncFrom('right', prevTarget + 30, switchAt) === true, '切到右栏后 0ms 立即接管同步')
// 左栏残余惯性不能反向夺权
assert(
  arbiter.shouldSyncFrom('left', 60 * 25 + 12, switchAt + 16) === false,
  '右栏接管后左栏残余惯性被抑制，不互相拉扯'
)

// 静默超过 driverLockMs 且无回声后，无需显式手势也可由另一侧自然接管（如无障碍/脚本滚动）
const afterIdle = switchAt + 300
assert(arbiter.shouldSyncFrom('left', 1000, afterIdle) === true, '静止超时后另一侧可自然接管')

// suppressAll 期间双侧静音（用于打开文档恢复进度或 click scrollIntoView）
arbiter.suppressAll(200, afterIdle + 10)
assert(arbiter.shouldSyncFrom('left', 500, afterIdle + 50) === false, 'suppressAll 期内左栏静音')
assert(arbiter.shouldSyncFrom('right', 500, afterIdle + 50) === false, 'suppressAll 期内右栏静音')
assert(arbiter.shouldSyncFrom('left', 520, afterIdle + 250) === true, 'suppressAll 过期后恢复同步')

// 快速连滚跨帧中间态回声拦截：连续写入 500 -> 1200 -> 2200 后，即便超过 driverLockMs，
// 只要仍在 echoWindowMs 内且回声落在 [prev, latest] 区间，仍拦截且绝不反向夺权拉扯
const burstArbiter = createSyncArbiter({ echoWindowMs: 360, echoTolerancePx: 3, driverLockMs: 140 })
burstArbiter.markUserIntent('left', 0)
burstArbiter.recordProgrammaticScroll('right', 500, 16, 0)
burstArbiter.recordProgrammaticScroll('right', 1200, 32, 500)
burstArbiter.recordProgrammaticScroll('right', 2200, 48, 1200)
assert(
  burstArbiter.shouldSyncFrom('right', 1180, 260) === false,
  '快速滚动后超过 driverLockMs 到达的中间态回声仍被拦截，不反向拉回主动侧'
)
assert(
  burstArbiter.shouldSyncFrom('right', 2202.5, 320) === false,
  'Windows 125%/150% DPI 亚像素舍入误差（2.5px）内的程序回声仍被拦截'
)
burstArbiter.markUserIntent('right', 330)
assert(
  burstArbiter.shouldSyncFrom('right', 1500, 330) === true,
  '用户显式切到右栏后立即清除回声区间并 0ms 接管'
)

// 4) createDualSyncScroll：关闭双栏联动时，右栏独立滚动不覆写左栏位置、活跃段落与进度
type FakeListener = (ev?: unknown) => void
interface FakeParaEl {
  dataset: { p: string }
  offsetTop: number
  offsetHeight: number
  attrs: Map<string, string>
  setAttribute: (k: string, v: string) => void
  removeAttribute: (k: string) => void
}
interface FakePane {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  firstElementChild: null
  listeners: Map<string, Set<FakeListener>>
  paras: FakeParaEl[]
  querySelectorAll: () => FakeParaEl[]
  addEventListener: (type: string, fn: FakeListener) => void
  removeEventListener: (type: string, fn: FakeListener) => void
  dispatch: (type: string, ev?: unknown) => void
}

function makeFakePane(heights: number[], clientHeight: number): FakePane {
  const paras: FakeParaEl[] = []
  let y = 0
  for (let i = 0; i < heights.length; i++) {
    const attrs = new Map<string, string>()
    paras.push({
      dataset: { p: String(i) },
      offsetTop: y,
      offsetHeight: heights[i],
      attrs,
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k)
    })
    y += heights[i] + 10
  }
  const listeners = new Map<string, Set<FakeListener>>()
  return {
    scrollTop: 0,
    clientHeight,
    scrollHeight: y + 200,
    firstElementChild: null,
    listeners,
    paras,
    querySelectorAll: () => paras,
    addEventListener: (type, fn) => {
      const set = listeners.get(type) ?? new Set<FakeListener>()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn)
    },
    dispatch: (type, ev) => {
      for (const fn of listeners.get(type) ?? []) fn(ev)
    }
  }
}

const g = globalThis as unknown as Record<string, unknown>
const origResizeObserver = g.ResizeObserver
const origRaf = g.requestAnimationFrame
const origCancelRaf = g.cancelAnimationFrame
g.ResizeObserver = class {
  observe(): void {}
  disconnect(): void {}
}
g.requestAnimationFrame = (cb: () => void) => {
  cb()
  return 1
}
g.cancelAnimationFrame = () => {}

try {
  const leftPane = makeFakePane(Array.from({ length: 20 }, () => 100), 300)
  const rightPane = makeFakePane(Array.from({ length: 20 }, () => 100), 300)
  let syncEnabled = false
  const activeEvents: number[] = []
  let visibleRangeCalls = 0

  const ctrl = createDualSyncScroll({
    leftPane: leftPane as unknown as HTMLElement,
    rightPane: rightPane as unknown as HTMLElement,
    isSyncEnabled: () => syncEnabled,
    onActiveChange: (idx) => activeEvents.push(idx),
    onVisibleRange: () => {
      visibleRangeCalls++
    }
  })

  // 关闭联动：仅滚右栏到第 10 段，不能篡改左栏 scrollTop、activeIdx 或触发进度保存
  rightPane.dispatch('wheel', { ctrlKey: false, metaKey: false })
  rightPane.scrollTop = 1000
  rightPane.dispatch('scroll')
  assert(leftPane.scrollTop === 0, '关闭联动时滚动右栏不推动左栏 scrollTop')
  assert(activeEvents.length === 0, '关闭联动时滚动右栏不覆写活跃段落下标')
  assert(visibleRangeCalls === 0, '关闭联动时滚动右栏不触发进度保存回调')

  // 关闭联动：滚动左栏仍正常跟踪左栏活跃段与进度，且不推动右栏
  leftPane.dispatch('wheel', { ctrlKey: false, metaKey: false })
  leftPane.scrollTop = 400
  leftPane.dispatch('scroll')
  assert(rightPane.scrollTop === 1000, '关闭联动时滚动左栏不覆写右栏 scrollTop')
  assert(activeEvents[activeEvents.length - 1] === 5, `关闭联动时左栏滚动正常更新活跃段（got ${activeEvents[activeEvents.length - 1]}）`)
  assert(visibleRangeCalls === 1, '关闭联动时左栏滚动正常上报可见段落进度')

  // 重新开启联动：滚动右栏立即同步左栏并更新活跃段
  syncEnabled = true
  rightPane.dispatch('wheel', { ctrlKey: false, metaKey: false })
  rightPane.scrollTop = 800
  rightPane.dispatch('scroll')
  assert(Math.abs(leftPane.scrollTop - 800) < 2, `开启联动后滚动右栏同步左栏（got ${leftPane.scrollTop}）`)
  assert(activeEvents[activeEvents.length - 1] === 8, `开启联动后右栏滚动更新活跃段（got ${activeEvents[activeEvents.length - 1]}）`)

  // mousedown（Windows 原生滚动条拖拽不触发 pointerdown）与 scrollend 尾随对齐校验
  leftPane.dispatch('mousedown')
  leftPane.scrollTop = 1200
  leftPane.dispatch('scroll')
  assert(Math.abs(rightPane.scrollTop - 1200) < 2, `mousedown 拖拽左栏同步右栏（got ${rightPane.scrollTop}）`)
  // 模拟高速惯性末帧合成器多推进 180px 且在 scrollend 时对齐
  leftPane.scrollTop = 1380
  leftPane.dispatch('scrollend')
  assert(Math.abs(rightPane.scrollTop - 1380) < 2, `scrollend 尾随校准消除高速惯性漂移（got ${rightPane.scrollTop}）`)

  ctrl.destroy()

  // 5) createPdfDualSyncScroll：不同缩放比 PDF 双栏同步、clamped/DPI 写入防回声与 scrollend 尾随对齐
  const origMutationObserver = g.MutationObserver
  g.MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  try {
    const makeFakePdfPane = (pageHeights: number[], clientHeight: number) => {
      const pages: Array<{ dataset: { page: string }; offsetTop: number; offsetHeight: number }> = []
      let y = 22
      for (let i = 0; i < pageHeights.length; i++) {
        pages.push({ dataset: { page: String(i + 1) }, offsetTop: y, offsetHeight: pageHeights[i] })
        y += pageHeights[i] + 28
      }
      const scrollHeight = y + 400
      const maxTop = Math.max(0, scrollHeight - clientHeight)
      let rawTop = 0
      let rawLeft = 0
      const listeners = new Map<string, Set<FakeListener>>()
      return {
        get scrollTop() {
          return rawTop
        },
        set scrollTop(v: number) {
          // 模拟 Windows 125% DPI 取整 + 边界钳制
          rawTop = Math.round(Math.max(0, Math.min(maxTop, v)))
        },
        get scrollLeft() {
          return rawLeft
        },
        set scrollLeft(v: number) {
          rawLeft = Math.round(Math.max(0, v))
        },
        clientHeight,
        clientWidth: 500,
        scrollHeight,
        scrollWidth: 500,
        firstElementChild: null,
        querySelectorAll: () => pages,
        addEventListener: (type: string, fn: FakeListener) => {
          const set = listeners.get(type) ?? new Set<FakeListener>()
          set.add(fn)
          listeners.set(type, set)
        },
        removeEventListener: (type: string, fn: FakeListener) => {
          listeners.get(type)?.delete(fn)
        },
        dispatch: (type: string, ev?: unknown) => {
          for (const fn of listeners.get(type) ?? []) fn(ev)
        }
      }
    }

    const pdfLeft = makeFakePdfPane([800, 800, 800, 800, 800], 600)
    const pdfRight = makeFakePdfPane([1200, 1200, 1200, 1200, 1200], 600)
    const pdfCtrl = createPdfDualSyncScroll({
      leftPane: pdfLeft as unknown as HTMLElement,
      rightPane: pdfRight as unknown as HTMLElement
    })

    pdfLeft.dispatch('mousedown')
    pdfLeft.scrollTop = 1656
    pdfLeft.dispatch('scroll')
    const syncedRight = pdfRight.scrollTop
    assert(syncedRight > 2000 && syncedRight < 2800, `不同缩放比 PDF 左栏驱动右栏按页锚点映射（got ${syncedRight}）`)

    // 右栏回声（即使带 DPI 舍入）不得反推左栏
    pdfRight.dispatch('scroll')
    assert(pdfLeft.scrollTop === 1656, 'PDF 右栏程序写入回声不反向覆写左栏位置')

    // 高速滚动末尾由 scrollend 校准残余偏移
    pdfLeft.scrollTop = 2484
    pdfLeft.dispatch('scrollend')
    assert(pdfRight.scrollTop > syncedRight + 800, `PDF scrollend 尾随校准同步至最新页位（got ${pdfRight.scrollTop}）`)

    pdfCtrl.destroy()
  } finally {
    if (origMutationObserver === undefined) delete g.MutationObserver
    else g.MutationObserver = origMutationObserver
  }
} finally {
  if (origResizeObserver === undefined) delete g.ResizeObserver
  else g.ResizeObserver = origResizeObserver
  if (origRaf === undefined) delete g.requestAnimationFrame
  else g.requestAnimationFrame = origRaf
  if (origCancelRaf === undefined) delete g.cancelAnimationFrame
  else g.cancelAnimationFrame = origCancelRaf
}

console.log('ALL SYNC SCROLL SMOKE TESTS PASSED')
