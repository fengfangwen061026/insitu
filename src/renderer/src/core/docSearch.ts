import type { ParaPair } from '@shared/types'

export type SearchSide = 'en' | 'zh'
export interface DocSearchHit {
  paraIdx: number
  page?: number
  side: SearchSide
  snippet: string
}

export const MAX_DOC_SEARCH_HITS = 200

function snippet(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const at = clean.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
  if (at < 0 || clean.length <= 120) return clean.slice(0, 160)
  const start = Math.max(0, at - 48)
  const end = Math.min(clean.length, at + query.length + 72)
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
}

export function searchDocPairs(pairs: ParaPair[], query: string, maxHits = MAX_DOC_SEARCH_HITS): DocSearchHit[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle || maxHits <= 0) return []
  const results: DocSearchHit[] = []
  for (let paraIdx = 0; paraIdx < pairs.length && results.length < maxHits; paraIdx++) {
    const pair = pairs[paraIdx]
    for (const side of ['en', 'zh'] as const) {
      const text = pair[side] || ''
      if (text.toLocaleLowerCase().includes(needle)) {
        results.push({
          paraIdx,
          page: pair.bbox?.page,
          side,
          snippet: snippet(text, query.trim())
        })
        if (results.length >= maxHits) break
      }
    }
  }
  return results
}
