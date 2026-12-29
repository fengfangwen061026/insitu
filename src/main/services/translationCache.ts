import { createHash } from 'node:crypto'
import { normalizeDocProfile, type DocProfile } from '@shared/types'
import { createPersistentLruCache } from '../storage/persistentLruCache'

const MAX_ENTRIES = 20_000

const translationCache = createPersistentLruCache<{ value: string }>({
  fileName: 'translation-cache.json',
  maxEntries: MAX_ENTRIES,
  logTag: 'translation-cache',
  isValid: (entry) => typeof entry.value === 'string'
})

export function normalizeCacheText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim()
}

export function termMatchesSource(normalizedLowerSource: string, lowerTerm: string): boolean {
  if (!lowerTerm) return false
  // 英文/数字术语做词边界匹配，避免如 "AI" / "in" / "at" 误命中 "said" / "detail" 等普通词
  if (/^[a-z0-9]/.test(lowerTerm) && /[a-z0-9]$/.test(lowerTerm)) {
    const escaped = lowerTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(normalizedLowerSource)
  }
  return normalizedLowerSource.includes(lowerTerm)
}

/** 计算与指定原文相关的术语表指纹（忽略未传入翻译 prompt 的 note 字段，且按原文词边界过滤无关术语以支持跨文档复用） */
export function glossaryHash(
  keyTerms: readonly { en: string; zh: string; note?: string }[],
  sourceText?: string
): string {
  const normalizedSource = sourceText === undefined ? undefined : normalizeCacheText(sourceText).toLocaleLowerCase()
  const canonical = [...new Set(
    keyTerms
      .map((term) => ({ en: term.en.trim().toLocaleLowerCase(), zh: term.zh.trim() }))
      .filter((term) => term.en && term.zh && (normalizedSource === undefined || termMatchesSource(normalizedSource, term.en)))
      .map((term) => `${term.en}=${term.zh}`)
  )]
    .sort()
    .join('\n')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export function translationCacheKey(
  en: string,
  style: string,
  termsHash: string,
  customPrompt = '',
  scope = ''
): string {
  const normalizedEn = normalizeCacheText(en)
  const normalizedCustom = customPrompt.trim()
  const normalizedScope = scope.trim()
  if (normalizedScope) {
    // 带 scope 的键使用结构化编码和独立前缀，避免与任意 customPrompt 字符串发生拼接碰撞
    const scopedMaterial = JSON.stringify([normalizedScope, normalizedEn, style, termsHash, normalizedCustom])
    return `scoped:${createHash('sha256').update(scopedMaterial, 'utf8').digest('hex')}`
  }
  const keyMaterial = normalizedCustom
    ? `${normalizedEn}\n${style}\n${termsHash}\n${normalizedCustom}`
    : `${normalizedEn}\n${style}\n${termsHash}`
  return createHash('sha256').update(keyMaterial, 'utf8').digest('hex')
}

export function getCachedTranslation(
  en: string,
  style: string,
  termsHash: string,
  customPrompt = '',
  scope = ''
): string | undefined {
  return translationCache.get(translationCacheKey(en, style, termsHash, customPrompt, scope))?.value
}

export function setCachedTranslation(
  en: string,
  style: string,
  termsHash: string,
  value: string,
  customPrompt = '',
  scope = ''
): void {
  translationCache.set(translationCacheKey(en, style, termsHash, customPrompt, scope), { value })
}

/** 句子级翻译缓存兜底：当整段缓存未命中时，若全部子句均已有单句缓存则直接拼回逐句译文 */
export function getCachedSentencesTranslation(
  enSentences: readonly string[],
  style: string,
  keyTerms: readonly { en: string; zh: string; note?: string }[],
  customPrompt = ''
): string[] | undefined {
  if (enSentences.length < 2) return undefined
  const resolved: string[] = []
  for (const sentence of enSentences) {
    const cached = getCachedTranslation(sentence, style, glossaryHash(keyTerms, sentence), customPrompt)
    if (cached === undefined) return undefined
    let text = cached.trim()
    try {
      const parsed = JSON.parse(cached) as unknown
      if (Array.isArray(parsed)) text = String(parsed[0] ?? '').trim()
    } catch {
      // 非 JSON 字符串直接按纯文本单句译文处理
    }
    if (!text) return undefined
    resolved.push(text)
  }
  return resolved
}

function profileCacheKey(sampledText: string): string {
  const normalized = normalizeCacheText(sampledText)
  return `profile:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`
}

/** 读取基于采样正文的文档定位本地缓存，避免重导或跨格式同文重复消耗 12K 预读积分 */
export function getCachedProfile(sampledText: string): DocProfile | undefined {
  const entry = translationCache.get(profileCacheKey(sampledText))
  if (!entry) return undefined
  try {
    return normalizeDocProfile(JSON.parse(entry.value))
  } catch {
    return undefined
  }
}

export function setCachedProfile(sampledText: string, profile: DocProfile): void {
  translationCache.set(profileCacheKey(sampledText), { value: JSON.stringify(profile) })
}
