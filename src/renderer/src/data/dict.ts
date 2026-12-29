import type { WordItem } from '@shared/types'
import { normalizeWordText } from '@shared/wordbooks'
import { lemmatize } from '../core/lemmatize'
import { lookupOfflineCore } from './offlineDictCore'

/** 本地词典条目；eg 为可选字段以兼容早期 14 词导出。 */
export interface DictEntry {
  phon: string
  def: string
  pos?: string
  eg?: string
}

export const DICT: Record<string, DictEntry> = Object.assign(Object.create(null), {
  photosynthesis: { phon: '/ˌfəʊtəʊˈsɪnθəsɪs/', def: 'n. 光合作用；光能合成作用' },
  chloroplasts: { phon: '/ˈklɒrəplɑːsts/', def: 'n. 叶绿体（chloroplast 的复数）' },
  chloroplast: { phon: '/ˈklɒrəplɑːst/', def: 'n. 叶绿体' },
  chlorophyll: { phon: '/ˈklɒrəfɪl/', def: 'n. 叶绿素' },
  pigment: { phon: '/ˈpɪɡmənt/', def: 'n. 色素；颜料' },
  glucose: { phon: '/ˈɡluːkəʊs/', def: 'n. 葡萄糖' },
  mesophyll: { phon: '/ˈmesə(ʊ)fɪl/', def: 'n. 叶肉' },
  photon: { phon: '/ˈfəʊtɒn/', def: 'n. 光子；光量子' },
  pathway: { phon: '/ˈpɑːθweɪ/', def: 'n. 途径；路径' },
  pathways: { phon: '/ˈpɑːθweɪz/', def: 'n. 途径（pathway 的复数）' },
  resilient: { phon: '/rɪˈzɪliənt/', def: 'adj. 有韧性的；能快速恢复的' },
  organelles: { phon: '/ˌɔːɡəˈnelz/', def: 'n. 细胞器（organelle 的复数）' },
  'by-product': { phon: '/ˈbaɪˌprɒdʌkt/', def: 'n. 副产品' },
  spectrum: { phon: '/ˈspektrəm/', def: 'n. 光谱；范围' }
})

/** 统一走原词、词形候选与紧凑核心词库，首查后仅做 Map 查询。 */
export function lookupLocalDict(rawWord: string): DictEntry | undefined {
  for (const candidate of lemmatize(rawWord)) {
    const legacy = DICT[candidate]
    if (legacy) return legacy
    const core = lookupOfflineCore(candidate)
    if (core) {
      return {
        ...core,
        eg: ''
      }
    }
  }
  return undefined
}

/** 按词形候选在已有单词本中查找带释义的词条，避免跨文档/单词本补全重复调 AI */
export function findSavedWordDefinition(
  words: readonly WordItem[],
  rawWord: string,
  excludeId?: string
): WordItem | undefined {
  const candidates = new Set(lemmatize(rawWord).map(normalizeWordText))
  return words.find(
    (item) => item.id !== excludeId && Boolean(item.def.trim()) && candidates.has(normalizeWordText(item.word))
  )
}
