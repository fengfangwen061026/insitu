// 冒烟测试：方向判定、滑块几何计算与全站动效契约校验
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  APP_VIEW_ORDER,
  computeIndicatorMetrics,
  resolveOrderedSlideDirection,
  resolveViewTransitionName
} from '../../src/renderer/src/core/motion.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

/* ============ 1. 视图与设置子页切换方向判定 ============ */

assert(APP_VIEW_ORDER.length === 4, 'APP_VIEW_ORDER registers all 4 primary views')
assert(resolveViewTransitionName('shelf', 'reader') === 'view-slide-left', 'shelf -> reader slides left')
assert(resolveViewTransitionName('reader', 'vocab') === 'view-slide-left', 'reader -> vocab slides left')
assert(resolveViewTransitionName('vocab', 'settings') === 'view-slide-left', 'vocab -> settings slides left')
assert(resolveViewTransitionName('settings', 'shelf') === 'view-slide-right', 'settings -> shelf slides right')
assert(resolveViewTransitionName('reader', 'reader') === 'view-fade', 'same view falls back to fade')
assert(resolveViewTransitionName(null, 'shelf') === 'view-fade', 'initial mount falls back to fade')

const subpages = ['appearance', 'reading', 'llm', 'environment', 'updates', 'guide'] as const
assert(resolveOrderedSlideDirection('appearance', 'llm', subpages) === 'forward', 'appearance -> llm moves forward')
assert(resolveOrderedSlideDirection('guide', 'reading', subpages) === 'backward', 'guide -> reading moves backward')
assert(resolveOrderedSlideDirection('llm', 'llm', subpages) === 'none', 'same subpage has no direction')

/* ============ 2. 物理滑块指示器几何计算 ============ */

const pill = computeIndicatorMetrics(
  { left: 220, top: 14, width: 84, height: 28 },
  { left: 120, top: 10, width: 320, height: 36 }
)
assert(pill.visible && pill.x === 100 && pill.y === 4 && pill.width === 84 && pill.height === 28, 'computes pill coordinates accurately')

const railWithScroll = computeIndicatorMetrics(
  { left: 10, top: 160, width: 210, height: 42 },
  { left: 0, top: 60, width: 236, height: 500 },
  { top: 120 }
)
assert(railWithScroll.visible && railWithScroll.y === 220, 'compensates vertical scrollTop for sidebar rail')

const emptyMetrics = computeIndicatorMetrics(null, { left: 0, top: 0, width: 100, height: 40 })
assert(!emptyMetrics.visible, 'returns invisible metrics when target is missing')

/* ============ 3. 全站动效样式表与无障碍降级契约 ============ */

const repoRoot = process.cwd()
const motionCss = readFileSync(join(repoRoot, 'src', 'renderer', 'src', 'styles', 'motion.css'), 'utf-8')
assert(motionCss.includes('--ease-spring-snappy: linear('), 'motion.css defines physical snappy spring curve')
assert(motionCss.includes('--ease-spring-gentle: linear('), 'motion.css defines physical gentle spring curve')
assert(motionCss.includes('--ease-spring-bouncy: linear('), 'motion.css defines physical bouncy spring curve')
assert(motionCss.includes('@keyframes motion-breath-dot'), 'motion.css defines breathing dot animation')
assert(motionCss.includes('@keyframes motion-breath-glow'), 'motion.css defines breathing glow animation')
assert(motionCss.includes('@keyframes motion-breath-float'), 'motion.css defines breathing float animation')
assert(motionCss.includes('@media (prefers-reduced-motion: reduce)'), 'motion.css respects prefers-reduced-motion')
assert(motionCss.includes('.view-slide-left-enter-active'), 'motion.css defines directional view transitions')
assert(motionCss.includes('.modal-spring-enter-active'), 'motion.css defines modal spring transitions')
assert(motionCss.includes('.drawer-right-enter-active'), 'motion.css defines right drawer transitions')

const mainTs = readFileSync(join(repoRoot, 'src', 'renderer', 'src', 'main.ts'), 'utf-8')
assert(mainTs.includes("import './styles/motion.css'"), 'main.ts loads motion.css globally')

// 校验四个主视图的 <template> 均为单一根元素，避免 Vue <Transition> 失效
for (const viewFile of ['ShelfView.vue', 'ReaderView.vue', 'VocabView.vue', 'SettingsView.vue']) {
  const src = readFileSync(join(repoRoot, 'src', 'renderer', 'src', 'views', viewFile), 'utf-8')
  const tplMatch = src.match(/<template>([\s\S]*?)<\/template>/)
  assert(Boolean(tplMatch), `${viewFile} contains a <template> block`)
  const tpl = tplMatch![1].trim()
  assert(tpl.startsWith('<div') && tpl.endsWith('</div>'), `${viewFile} has a single root <div> for <Transition> compatibility`)
}

console.log('\nALL MOTION SMOKE TESTS PASSED')
