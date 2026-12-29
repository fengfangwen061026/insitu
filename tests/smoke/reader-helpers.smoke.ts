// 冒烟测试：阅读器纯逻辑助手（英文分词、查词规范化、单词本提示、浮窗定位、断点恢复与顶栏 AI 入口契约）
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildWordbookHint,
  computeResumeParaIndex,
  computeWordPopoverPosition,
  normalizeLookupWord,
  tokenizeEnglishWords
} from '../../src/renderer/src/core/readerHelpers.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

// 1) tokenizeEnglishWords
assert(tokenizeEnglishWords('   ').length === 0, '纯空白返回空 token 列表')
const tokens = tokenizeEnglishWords("It’s a state-of-the-art model, isn't it?")
const words = tokens.filter((t) => t.isWord)
assert(
  words.map((t) => t.normalized).join('|') === "it's|a|state-of-the-art|model|isn't|it",
  '弯撇号与连字符复合词分词与规范化正确'
)
assert(tokens.map((t) => t.text).join('') === "It’s a state-of-the-art model, isn't it?", '拼接全部 token 还原原文')

// 2) normalizeLookupWord
assert(normalizeLookupWord("  --Don’t!  ") === "don't", '去除首尾连字符、标点并统一弯撇号')
assert(normalizeLookupWord('12345!!!') === '', '无英文字母时返回空串')

// 3) buildWordbookHint
assert(
  buildWordbookHint('论文 / AI', ['核心词汇', '精读本']) === '论文 / AI · 自动收录至 「核心词汇」、「精读本」',
  '同时存在目录与单词本时拼接完整提示'
)
assert(buildWordbookHint('', ['精读本']) === '自动收录至 「精读本」', '仅存在单词本时提示正确')
assert(
  buildWordbookHint('论文 / AI', []).includes('创建关联该文件夹的单词本'),
  '无关联单词本时给出引导提示'
)
assert(buildWordbookHint('', []) === '', '两者均空时返回空串')

// 4) computeWordPopoverPosition
const belowPos = computeWordPopoverPosition(
  { left: 100, top: 80, bottom: 100 },
  { width: 352, height: 200 },
  { width: 1200, height: 800 }
)
assert(belowPos.x === 100 && belowPos.y === 110, '视口下方空间充足时定位在锚点下方')

const abovePos = computeWordPopoverPosition(
  { left: 1100, top: 700, bottom: 720 },
  { width: 352, height: 200 },
  { width: 1200, height: 800 }
)
assert(abovePos.x === 1200 - 352 - 12 && abovePos.y === 700 - 200 - 10, '底部不足且右越界时翻至上方并左移钳制')

const clampedPos = computeWordPopoverPosition(
  { left: -20, top: 120, bottom: 140 },
  { width: 352, height: 220 },
  { width: 800, height: 280 }
)
assert(clampedPos.x === 12 && clampedPos.y === 48, '上下均放不下时安全钳制在视口底边距内')

// 5) computeResumeParaIndex
assert(computeResumeParaIndex(0, 5, 50) === 0, '空文档返回 0')
assert(computeResumeParaIndex(100, 25, 80) === 25, '优先使用有效 lastParaIdx')
assert(computeResumeParaIndex(100, 0, 50) === 50, 'lastParaIdx 为 0 时按百分比估算')
assert(computeResumeParaIndex(10, 99, 100) === 9, '越界下标钳制到末段')

// 6) 阅读页面顶栏与更多菜单接线契约（保留导航/笔记/搜索/问 AI 与更多菜单，不回流重复纸色/助手入口）
const readerToolbarSrc = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'components', 'reader', 'ReaderToolbar.vue'),
  'utf-8'
)
const readerMoreSrc = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'components', 'reader', 'ReaderMorePopover.vue'),
  'utf-8'
)
const readerViewSrc = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'views', 'ReaderView.vue'),
  'utf-8'
)
assert(
  readerToolbarSrc.includes('<span>问 AI</span>') && readerToolbarSrc.includes("emit('toggleAsk')"),
  '阅读页顶栏保留「问 AI」入口'
)
assert(
  readerToolbarSrc.includes('<ReaderMorePopover') &&
    readerToolbarSrc.includes("emit('openSearch')") &&
    readerToolbarSrc.includes('<span>导航</span>') &&
    readerToolbarSrc.includes('<span>笔记</span>') &&
    readerToolbarSrc.includes('note-mode-dot'),
  '阅读页顶栏保留更多菜单、搜索、导航与笔记模式入口'
)
assert(
  !readerToolbarSrc.includes('<span>助手</span>') &&
    !readerToolbarSrc.includes('toggleAssistant') &&
    !readerToolbarSrc.includes('showAssistant') &&
    !readerToolbarSrc.includes('selectManualTheme') &&
    !readerToolbarSrc.includes('vocab-pill'),
  '阅读页顶栏不渲染重复纸色、顶层单词本或冗余助手入口'
)
assert(
  !readerMoreSrc.includes('selectManualTheme') &&
    readerMoreSrc.includes("emit('quickLookup'") &&
    readerMoreSrc.includes("emit('openGlossary')") &&
    readerMoreSrc.includes("emit('openExport')") &&
    readerMoreSrc.includes("emit('openVocab')") &&
    readerMoreSrc.includes("openSettingsPage('appearance')") &&
    readerMoreSrc.includes('PDF 双语阅读指南'),
  '更多菜单收拢查词、术语表、导出、单词本、外观设置与阅读指南'
)
assert(
  !readerViewSrc.includes('AssistantPanel') && !readerViewSrc.includes('toggleAssistant'),
  '阅读视图不再挂载侧栏 AssistantPanel'
)
