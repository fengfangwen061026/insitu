// 冒烟测试：9 步实景基础引导锚点、3DGS 阅读器内存沙盒隔离、v1/v2/v3 启动分流、角落停靠与交互点穿定位
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildGettingStartedItems,
  buildShortcutGroups,
  buildWhatsNewItems,
  computeTourPopoverLayout,
  isPointInsideRects,
  normalizePersistedOnboardingState,
  ONBOARDING_STEPS,
  ONBOARDING_VERSION,
  READER_TOUR_STEPS,
  resolveStartupOnboardingAction,
  WHATS_NEW_VERSION
} from '../../src/renderer/src/core/onboarding.ts'
import {
  buildSampleAskReply,
  createSampleDemoAnnotations,
  createSampleDemoBookmarks,
  createSampleDocClone,
  deleteSampleAnnotation,
  isSampleDocId,
  SAMPLE_DEMO_ASK_PREVIEW,
  SAMPLE_DOC_ID,
  updateSampleAnnotation,
  upsertSampleAnnotation
} from '../../src/renderer/src/core/sampleReaderSandbox.ts'
import { SAMPLE_DOC } from '../../src/renderer/src/data/sampleDoc.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function collectVueFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectVueFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.vue')) {
      results.push(fullPath)
    }
  }
  return results
}

/* ============ 1. 9 步实景引导、3DGS 阅读器场景与 DOM 锚点一致性 ============ */

const rendererFiles = collectVueFiles(join(process.cwd(), 'src', 'renderer', 'src'))
const combinedRendererSource = rendererFiles.map((f) => readFileSync(f, 'utf-8')).join('\n')

assert(ONBOARDING_STEPS.length === 9, 'main onboarding tour has 9 focused live-demo steps')
assert(READER_TOUR_STEPS.length === 3, 'contextual reader tour keeps 3 focused steps')

const liveReaderSteps = ONBOARDING_STEPS.filter((step) => step.view === 'reader' && step.useSampleDoc)
assert(
  liveReaderSteps.length === 4 &&
    liveReaderSteps.every((step) => Boolean(step.readerScene) && step.interactiveSpotlight === true),
  'main tour includes 4 interactive live reader steps powered by builtin 3D Gaussian Splatting sample'
)

for (const step of [...ONBOARDING_STEPS, ...READER_TOUR_STEPS]) {
  const selectors = [
    ...(step.targetSelector ? [step.targetSelector] : []),
    ...(step.extraSpotlights ?? [])
  ]
  for (const selector of selectors) {
    const match = selector.match(/\[data-tour="([^"]+)"\]/)
    assert(Boolean(match), `step "${step.id}" selector "${selector}" uses data-tour`)
    const anchorName = match![1]
    assert(
      combinedRendererSource.includes(`data-tour="${anchorName}"`),
      `renderer templates define data-tour="${anchorName}"`
    )
  }
}

const lastStep = ONBOARDING_STEPS[ONBOARDING_STEPS.length - 1]
assert(
  lastStep.view === 'shelf' && lastStep.targetSelector === '[data-tour="sidebar-dock"]' && lastStep.placement === 'right',
  'final onboarding step spotlights bottom-left sidebar dock on shelf view'
)

const appVue = readFileSync(join(process.cwd(), 'src', 'renderer', 'src', 'App.vue'), 'utf-8')
assert(
  appVue.includes('<div class="header-right" aria-hidden="true" />') &&
    appVue.includes('<AccountAuthModal />') &&
    appVue.includes('<WhatsNewModal />') &&
    !appVue.includes('SamplePreviewModal'),
  'App.vue keeps top-right header empty, mounts AccountAuthModal and WhatsNewModal, and delegates sample reading to real ReaderView'
)
assert(
  !existsSync(join(process.cwd(), 'src', 'renderer', 'src', 'components', 'shelf', 'SamplePreviewModal.vue')),
  'retired SamplePreviewModal.vue has been removed in favor of real ReaderView sandbox'
)

const readerViewVue = readFileSync(join(process.cwd(), 'src', 'renderer', 'src', 'views', 'ReaderView.vue'), 'utf-8')
const shelfViewVue = readFileSync(join(process.cwd(), 'src', 'renderer', 'src', 'views', 'ShelfView.vue'), 'utf-8')
const shelfDocListVue = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'components', 'shelf', 'ShelfDocList.vue'),
  'utf-8'
)
const guidePageVue = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'components', 'settings', 'SettingsGuidePage.vue'),
  'utf-8'
)
assert(
  readerViewVue.includes('<ReaderSampleBanner') &&
    readerViewVue.includes('useReaderTourScene') &&
    readerViewVue.includes('closeSamplePreview()'),
  'ReaderView mounts ReaderSampleBanner, useReaderTourScene, and persists dismissal via closeSamplePreview on exit'
)
assert(
  shelfViewVue.includes(':show-sample-entry="!onboardingState.persisted.sampleDismissed"') &&
    shelfViewVue.includes('@dismiss-sample="dismissSampleEntry"') &&
    shelfDocListVue.includes('v-if="showSampleEntry"') &&
    shelfDocListVue.includes("emit('dismissSample')") &&
    guidePageVue.includes('openSamplePreview()'),
  'shelf gates sample entry on sampleDismissed with direct dismiss button while SettingsGuidePage keeps manual reopen entry'
)

/* ============ 2. 3D 高斯泼溅阅读器内存沙盒零污染校验 ============ */

assert(isSampleDocId(SAMPLE_DOC_ID) && !isSampleDocId('user-doc-1'), 'isSampleDocId distinguishes builtin sample from user docs')

const cloned = createSampleDocClone()
cloned.pairs[0].zh = 'mutated'
assert(SAMPLE_DOC.pairs[0].zh !== 'mutated', 'createSampleDocClone isolates mutations from static SAMPLE_DOC')

const demoAnnotations = createSampleDemoAnnotations()
assert(demoAnnotations.length === 2, 'provides 2 pre-seeded 3DGS demo annotations')
for (const ann of demoAnnotations) {
  const pair = SAMPLE_DOC.pairs[ann.paraIdx]
  assert(
    Boolean(pair && pair.en.includes(ann.quote)),
    `demo annotation "${ann.id}" quote matches paragraph ${ann.paraIdx} verbatim`
  )
}

const { list: afterUpsert, item: addedAnn } = upsertSampleAnnotation(demoAnnotations, {
  docId: SAMPLE_DOC_ID,
  kind: 'highlight',
  source: 'manual',
  color: 'green',
  quote: 'spherical harmonics',
  note: '测试内存批注',
  paraIdx: 3,
  side: 'en'
})
assert(Boolean(addedAnn) && afterUpsert.length === 3, 'upsertSampleAnnotation inserts in memory without IPC')
const afterUpdate = updateSampleAnnotation(afterUpsert, addedAnn!.id, { note: '已更新' })
assert(afterUpdate.find((i) => i.id === addedAnn!.id)?.note === '已更新', 'updateSampleAnnotation edits in memory')
const afterDelete = deleteSampleAnnotation(afterUpdate, addedAnn!.id)
assert(afterDelete.length === 2, 'deleteSampleAnnotation removes in memory')

const demoBookmarks = createSampleDemoBookmarks()
assert(
  demoBookmarks.length === 1 && demoBookmarks[0].paraIdx >= 0 && demoBookmarks[0].paraIdx < SAMPLE_DOC.pairs.length,
  'createSampleDemoBookmarks returns valid in-memory bookmark'
)
assert(
  SAMPLE_DOC.pairs[SAMPLE_DEMO_ASK_PREVIEW.paraIdx].en.includes(SAMPLE_DEMO_ASK_PREVIEW.selectedText),
  'SAMPLE_DEMO_ASK_PREVIEW quote matches target 3DGS paragraph verbatim'
)
const localAskReply = buildSampleAskReply('什么是球谐函数？', 'spherical harmonics', 3)
assert(
  localAskReply.includes('spherical harmonics') && localAskReply.includes('球谐函数'),
  'buildSampleAskReply produces contextual offline demo response using 3DGS glossary'
)

/* ============ 3. 新老用户启动分流与状态迁移 ============ */

const freshState = normalizePersistedOnboardingState(null, 0)
assert(
  resolveStartupOnboardingAction(freshState) === 'full-tour' && freshState.sampleDismissed === false,
  'brand-new user receives full v3 live-demo tour on first launch with sampleDismissed defaulting to false'
)

const dismissedSampleState = normalizePersistedOnboardingState({ sampleDismissed: true }, ONBOARDING_VERSION)
assert(
  dismissedSampleState.sampleDismissed === true,
  'persisted sampleDismissed flag survives state normalization'
)

const legacyV1User = normalizePersistedOnboardingState(null, 1)
assert(
  legacyV1User.tourVersion === 1 && resolveStartupOnboardingAction(legacyV1User) === 'whats-new',
  'upgraded v1 user receives single-page whats-new instead of repeating full tour'
)

const legacyAfterWhatsNew = normalizePersistedOnboardingState(
  { tourVersion: 1, whatsNewVersion: WHATS_NEW_VERSION },
  1
)
assert(
  resolveStartupOnboardingAction(legacyAfterWhatsNew) === 'none',
  'v1 user who dismissed whats-new stays silent on subsequent launches'
)

const v2CompletedUser = normalizePersistedOnboardingState(
  { tourVersion: 2, whatsNewVersion: WHATS_NEW_VERSION, readerTourDone: true },
  2
)
assert(
  resolveStartupOnboardingAction(v2CompletedUser) === 'none' && v2CompletedUser.readerTourDone === true,
  'v2 user stays silent on upgrade without forced full-tour interruption'
)

/* ============ 4. 新功能速览、快捷键表与书架上手清单 ============ */

const mainStepIds = new Set(ONBOARDING_STEPS.map((s) => s.id))
const whatsNew = buildWhatsNewItems('darwin')
assert(whatsNew.length >= 4, 'whats-new highlights major recent upgrades')
for (const item of whatsNew) {
  if (item.tourStepId) {
    assert(mainStepIds.has(item.tourStepId), `whats-new item "${item.id}" references valid step "${item.tourStepId}"`)
  }
}

const shortcutGroups = buildShortcutGroups('darwin')
assert(shortcutGroups.length === 4 && shortcutGroups.every((g) => g.items.length >= 3), 'shortcut cheatsheet covers all 4 areas')

const emptyChecklist = buildGettingStartedItems({
  hasDoc: false,
  sampleVisited: false,
  aiReady: false,
  hasAnnotation: false,
  hasWord: false
})
assert(
  emptyChecklist.completedCount === 0 && emptyChecklist.totalCount === 4 && !emptyChecklist.allDone,
  'getting-started checklist reports 0/4 on empty state'
)

const doneChecklist = buildGettingStartedItems({
  hasDoc: true,
  sampleVisited: false,
  aiReady: true,
  hasAnnotation: true,
  hasWord: true
})
assert(
  doneChecklist.completedCount === 4 && doneChecklist.allDone,
  'getting-started checklist auto-completes once all 4 milestones are reached'
)

const dismissedSampleChecklist = buildGettingStartedItems({
  hasDoc: false,
  sampleVisited: false,
  sampleDismissed: true,
  aiReady: false,
  hasAnnotation: false,
  hasWord: false
})
assert(
  dismissedSampleChecklist.items.every(
    (item) => item.actionId !== 'sample' && item.secondaryActionId !== 'sample'
  ) &&
    dismissedSampleChecklist.items[0].actionId === 'import' &&
    dismissedSampleChecklist.items[2].actionId === 'import',
  'getting-started checklist hides sample prompts once sampleDismissed is true'
)

/* ============ 5. 聚光灯、角落避让停靠与交互点穿命中算法 ============ */
const viewport = { width: 1280, height: 800 }
const card = { width: 460, height: 420 }

const centerLayout = computeTourPopoverLayout({
  target: null,
  viewport,
  card: { width: 540, height: 460 },
  preferred: 'center'
})
assert(centerLayout.placement === 'center' && centerLayout.spotlight === null, 'centers welcome card without spotlight')
assert(centerLayout.x === 370 && centerLayout.y === 170, `computes exact center coordinates (${centerLayout.x}, ${centerLayout.y})`)

// 实景阅读器大画布角落停靠：bottom-right / bottom-left 均紧贴安全边距且不越界
const bottomRightLayout = computeTourPopoverLayout({
  target: { x: 0, y: 90, width: 1280, height: 710 },
  viewport,
  card: { width: 364, height: 300 },
  preferred: 'bottom-right',
  padding: 4,
  margin: 16
})
assert(
  bottomRightLayout.placement === 'bottom-right' &&
    bottomRightLayout.x === 1280 - 364 - 16 &&
    bottomRightLayout.y === 800 - 300 - 16 &&
    bottomRightLayout.spotlight !== null,
  'docks compact tour card cleanly in bottom-right corner over large canvas spotlight'
)

const bottomLeftLayout = computeTourPopoverLayout({
  target: { x: 860, y: 52, width: 80, height: 32 },
  viewport,
  card: { width: 364, height: 300 },
  preferred: 'bottom-left',
  padding: 6,
  margin: 16
})
assert(
  bottomLeftLayout.placement === 'bottom-left' &&
    bottomLeftLayout.x === 16 &&
    bottomLeftLayout.y === 800 - 300 - 16 &&
    bottomLeftLayout.spotlight !== null,
  'docks compact tour card cleanly in bottom-left corner away from right drawers'
)

assert(
  isPointInsideRects(150, 200, [{ x: 100, y: 150, width: 200, height: 100 }]) &&
    !isPointInsideRects(50, 50, [{ x: 100, y: 150, width: 200, height: 100 }]),
  'isPointInsideRects accurately guards interactive spotlight passthrough'
)

// 顶部右偏按钮：应位于下方且贴右不越界
const topRightTarget = { x: 1020, y: 10, width: 240, height: 32 }
const bottomLayout = computeTourPopoverLayout({
  target: topRightTarget,
  viewport,
  card,
  preferred: 'bottom',
  padding: 6,
  gap: 16,
  margin: 16
})
assert(bottomLayout.placement === 'bottom' && bottomLayout.spotlight !== null, 'places card below top header target')
assert(bottomLayout.y >= bottomLayout.spotlight!.y + bottomLayout.spotlight!.height + 16, 'does not overlap top target vertically')
assert(bottomLayout.x + card.width <= viewport.width - 16, 'clamps horizontal position inside right viewport margin')

// 贴底目标：底部空间不足时自动翻转至上方
const bottomTarget = { x: 400, y: 740, width: 220, height: 40 }
const flippedTop = computeTourPopoverLayout({
  target: bottomTarget,
  viewport,
  card,
  preferred: 'bottom'
})
assert(flippedTop.placement === 'top' && flippedTop.y + card.height <= flippedTop.spotlight!.y, 'flips from bottom to top when near bottom edge')

// 右侧助手面板：卡片应位于其左侧且不重叠
const rightPanelTarget = { x: 920, y: 52, width: 360, height: 748 }
const leftOfPanel = computeTourPopoverLayout({
  target: rightPanelTarget,
  viewport,
  card,
  preferred: 'left',
  padding: 4,
  gap: 16,
  margin: 16
})
assert(leftOfPanel.placement === 'left', 'places card to the left of right-hand assistant panel')
assert(leftOfPanel.x + card.width <= leftOfPanel.spotlight!.x - 16, 'keeps gap between card and assistant panel')

// 贴左大面板：左侧空间不足时自动翻转至右侧
const leftPanelTarget = { x: 0, y: 52, width: 260, height: 748 }
const flippedRight = computeTourPopoverLayout({
  target: leftPanelTarget,
  viewport,
  card,
  preferred: 'left'
})
assert(flippedRight.placement === 'right' && flippedRight.x >= flippedRight.spotlight!.x + flippedRight.spotlight!.width, 'flips from left to right when near left edge')

// 极小窗口四边均放不下时回退居中且不越过左上边距
const tinyFallback = computeTourPopoverLayout({
  target: { x: 200, y: 120, width: 360, height: 320 },
  viewport: { width: 640, height: 520 },
  card: { width: 460, height: 420 },
  preferred: 'left',
  margin: 16
})
assert(tinyFallback.placement === 'center' && tinyFallback.x >= 16 && tinyFallback.y >= 16, 'falls back to centered placement on cramped viewports')

console.log('\nALL ONBOARDING SMOKE TESTS PASSED')
