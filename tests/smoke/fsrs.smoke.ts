import assert from 'node:assert/strict'
import { buildDueReviewQueue, previewFsrsIntervals, scheduleFsrs, type FsrsRating } from '../../src/shared/fsrs.ts'
import type { WordItem } from '../../src/shared/types.ts'
import { buildAnkiTsv, buildObsidianMarkdown } from '../../src/renderer/src/core/vocabExport.ts'

const now = Date.UTC(2026, 0, 10)
const minute = 60_000
const day = 24 * 60 * minute
const ratings = [1, 2, 3, 4] as const satisfies readonly FsrsRating[]
const legacy: WordItem = { id: 'legacy', word: 'recall', phon: '', def: '', eg: '', src: '', time: '' }
const first = ratings.map((rating) => scheduleFsrs(legacy, rating, now))
assert.deepEqual(first.map((card) => card.fsrsStability), [0.4872, 1.4003, 3.7145, 13.8206])
assert.deepEqual(first.map((card) => card.fsrsState), ['learning', 'learning', 'review', 'review'])
assert.deepEqual(first.map((card) => card.known), [false, false, true, true])
assert.deepEqual(previewFsrsIntervals(legacy, now), { 1: '1分钟', 2: '5分钟', 3: '4天', 4: '14天' })
assert.equal(first[0].fsrsLapses, 0)
assert.equal(first[0].reviewCount, 1)
assert.equal(first[0].lastReviewedAt, now)
assert.equal(legacy.nextReviewAt, undefined)

const learned = { ...legacy, ...first[2], reviewCount: 7 }
const late = now + 6 * day
const followup = ratings.map((rating) => scheduleFsrs(learned, rating, late))
for (let i = 1; i < followup.length; i++) {
  assert.ok(followup[i].nextReviewAt > followup[i - 1].nextReviewAt)
  assert.ok(followup[i].fsrsStability > followup[i - 1].fsrsStability)
  assert.ok(followup[i].fsrsDifficulty < followup[i - 1].fsrsDifficulty)
}
const [lapse, hard, good] = followup
assert.equal(hard.known, true)
assert.ok(good.fsrsStability > learned.fsrsStability)
assert.ok(scheduleFsrs(learned, 3, now + 2 * day).fsrsStability < good.fsrsStability)
assert.equal(lapse.fsrsState, 'relearning')
assert.equal(lapse.fsrsLapses, 1)
assert.equal(lapse.known, false)
assert.equal(lapse.reviewCount, 8)
assert.equal(lapse.nextReviewAt, late + 10 * minute)
assert.equal(scheduleFsrs({ ...learned, ...lapse }, 1, lapse.nextReviewAt).fsrsLapses, 1)
const recovered = scheduleFsrs({ ...learned, ...lapse }, 3, lapse.nextReviewAt)
assert.equal(recovered.fsrsState, 'review')
assert.equal(recovered.fsrsLapses, 1)
assert.equal(recovered.known, true)
assert.equal(recovered.reviewCount, 9)
assert.ok(recovered.nextReviewAt >= lapse.nextReviewAt + day)

const legacyKnown = { ...legacy, id: 'legacy-known', known: true, reviewCount: 12, lastReviewedAt: now - day }
const old = { ...learned, id: 'old', nextReviewAt: late - day }
const exactlyDue = { ...learned, id: 'now', nextReviewAt: late }
const future = { ...learned, id: 'future', nextReviewAt: late + minute, known: false }
assert.deepEqual(buildDueReviewQueue([legacy, exactlyDue, future, legacyKnown, old], late).map((card) => card.id),
  ['old', 'now', 'legacy', 'legacy-known'])
assert.equal(scheduleFsrs(legacyKnown, 3, late).reviewCount, 13)
console.log('PASS: FSRS-4.5 四档评分、遗忘重学、到期排序及旧数据兼容')

const entry: WordItem = {
  ...legacy,
  word: 'look\t<&"',
  phon: '/lʊk/',
  pos: 'v.',
  def: '第一行\r\n<script>\t第二行\r第三行',
  eg: 'Read [this](file)!\n> [!warning] 原文',
  src: 'Sample | Document'
}
const book = '科研: "英语"'
const anki = buildAnkiTsv([entry], book).trimEnd().split('\n')
assert.deepEqual(anki.slice(0, 3), ['#separator:tab', '#html:true', '#tags column:4'])
assert.equal(anki.length, 4)
const columns = anki[3].split('\t')
assert.equal(columns.length, 4)
assert.match(columns[0], /look&#9;&lt;&amp;&quot;.*lʊk/)
assert.match(columns[1], /<i>v\.<\/i>.*第一行<br>&lt;script&gt;&#9;第二行<br>第三行/)
assert.match(columns[1], /<blockquote>.*<\/blockquote>.*来源：Sample \| Document/)
assert.equal(columns[2], '')
assert.equal(columns[3], '单词本-科研_英语 来源-Sample_Document')

const obsidian = buildObsidianMarkdown([legacy, { ...entry, word: 'foo]]|#bar' }], book)
assert.ok(obsidian.startsWith('---\ntitle: "科研: \\"英语\\""\ntags: ["单词本-科研_英语"]\n---\n'))
assert.ok(obsidian.includes('## [[recall]]'))
assert.ok(obsidian.includes('## foo\\]\\]\\|\\#bar'))
assert.ok(obsidian.includes('> [!note] v\\. · /lʊk/\n> 第一行\n> \\<script\\>'))
assert.ok(obsidian.includes('> [!example] 例句\n> Read \\[this\\]\\(file\\)\\!\n> \\> \\[\\!warning\\] 原文'))
assert.ok(obsidian.includes('#来源-Sample_Document'))
console.log('PASS: Anki TSV 列与转义、Obsidian frontmatter、双链与 Callout')
