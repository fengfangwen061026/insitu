import { createHash } from 'node:crypto'
import type { LookupContext, LookupResult, PhoneticPreference } from '@shared/ipc'
import { createPersistentLruCache } from '../storage/persistentLruCache'
import { getPhoneticPreference } from '../storage/settings'
import { chat, parseJsonLoose, type ChatMessage } from './llm'
import { termMatchesSource } from './translationCache'

const MAX_LOOKUP_CACHE_ENTRIES = 5_000
const MAX_LOOKUP_SENTENCE_CHARS = 480

type LookupCacheEntry = Omit<LookupResult, 'word'>

const lookupCache = createPersistentLruCache<LookupCacheEntry>({
  fileName: 'lookup-cache.json',
  maxEntries: MAX_LOOKUP_CACHE_ENTRIES,
  logTag: 'lookup-cache',
  isValid: (entry) => typeof entry.def === 'string' && entry.def.trim().length > 0
})

/** 合并同键并发查词请求，避免快速双击或单词本重复触发同一 AI 查词调用 */
const inFlightLookups = new Map<string, Promise<LookupCacheEntry>>()

/** 围绕目标词将过长原句收敛到合理窗口，避免单次查词发送整段长文本消耗无谓输入积分 */
export function clipLookupSentence(sentence: string, word: string): string {
  const normalized = sentence.replace(/\s+/g, ' ').trim()
  if (normalized.length <= MAX_LOOKUP_SENTENCE_CHARS) return normalized
  const needle = word.trim().toLowerCase()
  const idx = needle ? normalized.toLowerCase().indexOf(needle) : -1
  if (idx >= 0) {
    const half = Math.floor(MAX_LOOKUP_SENTENCE_CHARS / 2)
    const start = Math.max(0, idx - half)
    const end = Math.min(normalized.length, start + MAX_LOOKUP_SENTENCE_CHARS)
    return normalized.slice(start, end).trim()
  }
  return normalized.slice(0, MAX_LOOKUP_SENTENCE_CHARS).trim()
}

export function lookupCacheKey(
  word: string,
  ctx: LookupContext,
  phonetic: PhoneticPreference
): string {
  const normWord = word.trim().toLowerCase()
  const clippedSentence = clipLookupSentence(ctx.sentence || '', word)
  const haystack = `${normWord} ${clippedSentence.toLowerCase()}`
  const relevantTerms = [...new Set(
    ctx.terms
      .map((t) => t.trim())
      .filter((t) => {
        const head = t.match(/^[a-z0-9][a-z0-9\s/_-]*[a-z0-9]/i)?.[0].toLowerCase()
        return head !== undefined && termMatchesSource(haystack, head)
      })
  )]
    .sort()
    .join('\n')
  const material = [
    normWord,
    phonetic,
    (ctx.domain || '').trim().toLowerCase(),
    relevantTerms,
    clippedSentence.toLowerCase()
  ].join('\n')
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

/** 构造语境查词消息：将同文档恒定的文档元信息与术语表放入 system 前缀，变动单词与原句放入 user 尾部 */
export function buildLookupMessages(
  word: string,
  ctx: LookupContext,
  phonetic: PhoneticPreference
): { messages: ChatMessage[]; clippedSentence: string } {
  const phonLabel = phonetic === 'uk' ? '英式音标（IPA）' : '美式音标（IPA）'
  const termsText =
    [...new Set(ctx.terms.map((t) => t.trim()).filter(Boolean))]
      .sort((a, b) => a.toLocaleLowerCase().localeCompare(b.toLocaleLowerCase()))
      .join('；') || '（无）'
  const clippedSentence = clipLookupSentence(ctx.sentence || '', word)
  const sys = `你是一位英文学术词典助手。用户正在阅读一篇英文文档时查询单词，请结合文档语境给出简洁准确的中文释义。
只输出 JSON（无任何解释文字、无 markdown 代码块）：
{
  "phon": "${phonLabel}",
  "pos": "词性缩写，如 n. / v. / adj. / adv.",
  "def": "该语境下的精炼中文释义（10～28 字，先给核心词义，必要时括号内极简补充语境含义，勿写百科式长句）",
  "eg": "仅在未提供原句时输出一句简短贴合语境的例句（25 字以内）；若已提供原句，请省略 eg 字段或留空"
}

【文档】${ctx.docTitle}（领域：${ctx.domain}）
【术语表】${termsText}`
  const user = clippedSentence
    ? `【单词】${word}\n【原句】${clippedSentence}`
    : `【单词】${word}`
  return {
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: user }
    ],
    clippedSentence
  }
}

function toLookupResult(word: string, entry: LookupCacheEntry): LookupResult {
  return {
    word,
    phon: entry.phon,
    pos: entry.pos,
    def: entry.def,
    eg: entry.eg
  }
}

/** 结合文档定位的语境化查词（带本地持久化 LRU 缓存、并发去重与同文档前缀缓存对齐） */
export async function lookupWord(word: string, ctx: LookupContext): Promise<LookupResult> {
  const phonetic = getPhoneticPreference()
  const key = lookupCacheKey(word, ctx, phonetic)
  const cached = lookupCache.get(key)
  if (cached) {
    return toLookupResult(word, cached)
  }

  let pending = inFlightLookups.get(key)
  if (!pending) {
    const { messages, clippedSentence } = buildLookupMessages(word, ctx, phonetic)
    pending = (async () => {
      const raw = await chat({
        messages,
        feature: 'lookup',
        maxTokens: 512,
        temperature: 0.2
      })
      const parsed = parseJsonLoose(raw) as Partial<LookupResult>
      const entry: LookupCacheEntry = {
        phon: parsed.phon?.trim() ?? '',
        pos: parsed.pos?.trim() ?? '',
        def: parsed.def?.trim() ?? '',
        eg: parsed.eg?.trim() || clippedSentence
      }
      if (entry.def) {
        lookupCache.set(key, entry)
      }
      return entry
    })()
    inFlightLookups.set(key, pending)
    void pending.finally(() => {
      if (inFlightLookups.get(key) === pending) inFlightLookups.delete(key)
    }).catch(() => {})
  }

  return toLookupResult(word, await pending)
}
