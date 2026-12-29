import { deepEqual, match, ok, strictEqual } from 'node:assert/strict'
import { lemmatize } from '../../src/renderer/src/core/lemmatize.ts'
import { DICT, lookupLocalDict } from '../../src/renderer/src/data/dict.ts'
import { listOfflineCoreEntries } from '../../src/renderer/src/data/offlineDictCore.ts'
import { SAMPLE_DOC } from '../../src/renderer/src/data/sampleDoc.ts'

strictEqual(Object.getPrototypeOf(DICT), null)
strictEqual(DICT['constructor'], undefined)
match(lookupLocalDict('glucose')?.def ?? '', /葡萄糖/)

const coreEntries = listOfflineCoreEntries()
ok(coreEntries.size >= 500 && coreEntries.size <= 800, `核心词库应有 500–800 条，实际 ${coreEntries.size}`)
const definitionCounts = new Map<string, number>()
for (const [word, entry] of [...coreEntries, ...Object.entries(DICT)]) {
  match(entry.def, /\p{Script=Han}/u, `${word} 缺少中文释义`)
  ok(!/请结合原句理解|常用词|暂无释义|待补充/.test(entry.def), `${word} 含占位释义`)
  ok(!/frequently used in academic reading/i.test(lookupLocalDict(word)?.eg ?? ''), `${word} 含模板例句`)
  const definition = entry.def.trim()
  definitionCounts.set(definition, (definitionCounts.get(definition) ?? 0) + 1)
}
for (const [word, entry] of coreEntries) {
  match(entry.phon, /^\/.+\/$/, `${word} 缺少音标`)
  match(entry.pos, /^(?:(?:n|v|adj|adv|art|aux|conj|det|num|prep|pron)\.)(?:\/(?:n|v|adj|adv|art|aux|conj|det|num|prep|pron)\.)*$/, `${word} 缺少有效词性`)
}
for (const [definition, count] of definitionCounts) {
  ok(count <= 5, `释义「${definition}」被 ${count} 个词共用`)
}

for (const word of ['constructor', 'toString', 'valueOf']) {
  const candidates = lemmatize(word)
  strictEqual(candidates[0], word.toLowerCase())
  ok(candidates.every((candidate) => typeof candidate === 'string'), `${word} 的词形候选必须全部是字符串`)
  strictEqual(lookupLocalDict(word), undefined)
}

for (const [word, meaning] of [
  ['Transformers', /注意力/],
  ['embeddings', /向量/],
  ['generalized', /广义/],
  ['approximating', /近似/],
  ['optimization', /最优|优化/],
  ['matrices', /矩阵/],
  ['Gaussians', /高斯/],
  ['splatting', /泼溅/],
  ['anisotropic', /各向异性/],
  ['opacity', /不透明度/],
  ['quaternions', /四元数/],
  ['primitives', /基元/],
  ['tiles', /图块/],
  ['blending', /混合/]
] as const) {
  const entry = lookupLocalDict(word)
  match(entry?.def ?? '', meaning, `${word} 应命中准确释义`)
  strictEqual(entry?.eg, '', `${word} 没有定制例句时应回退到文档原句`)
}
strictEqual(lookupLocalDict('for')?.pos, 'prep./conj.')
strictEqual(lookupLocalDict('demonstrate')?.pos, 'v.')
strictEqual(lookupLocalDict('casino'), undefined)
strictEqual(lookupLocalDict('quantum-widget'), undefined)
match(lookupLocalDict('self-attention')?.def ?? '', /自注意力/)

deepEqual(lemmatize('running').slice(0, 2), ['running', 'run'])
ok(lemmatize('stopped').includes('stop'))
ok(lemmatize('studies').includes('study'))

// 内置双语精读样例文档完整性（3D Gaussian Splatting）
strictEqual(SAMPLE_DOC.id, 'builtin-3dgs-sample')
match(SAMPLE_DOC.title, /3D 高斯泼溅.*Gaussian Splatting/)
strictEqual(SAMPLE_DOC.translationStatus, 'done')
ok(SAMPLE_DOC.pairs.length >= 8 && SAMPLE_DOC.pairs.length <= 12)
ok(Boolean(SAMPLE_DOC.profile?.keyTerms.length))
ok(SAMPLE_DOC.pairs.some((pair) => /Radiance field/i.test(pair.en)))
ok(SAMPLE_DOC.pairs.some((pair) => /splatting/i.test(pair.en)))
ok(SAMPLE_DOC.pairs.every((pair) => pair.zhStatus === 'done' && pair.sentences?.length))
ok(SAMPLE_DOC.pairs.every((pair) => pair.sentences?.every((sentence) => sentence.en && sentence.zh)))
strictEqual(SAMPLE_DOC.sourcePath, '')

console.log(`核心词库 ${coreEntries.size} 条，保留原有词条 ${Object.keys(DICT).length} 条；词典与内置样例冒烟测试通过`)
