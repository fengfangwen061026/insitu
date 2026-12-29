import { basename } from 'node:path'
import { escapeHtml, wrapPrintHtml, type ParsedRichDocument } from '../rich/htmlTemplate'
import { decodeCp1252, parseOle2 } from './ole2'

/* ============ 传统二进制 PowerPoint (.ppt) 解析（MS-PPT Record Tree） ============ */

const RT_SLIDE = 0x03ee
const RT_NOTES = 0x03f0
const RT_SLIDE_PERSIST_ATOM = 0x03f3
const RT_MAIN_MASTER = 0x03f8
const RT_TEXT_HEADER_ATOM = 0x0f9f
const RT_TEXT_CHARS_ATOM = 0x0fa0
const RT_TEXT_BYTES_ATOM = 0x0fa8
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0

interface LegacySlideContent {
  title: string
  lines: string[]
}

function cleanSlideTextBlock(raw: string): string[] {
  return raw
    .replace(/\u000b/g, '\n')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '')
    .split('\n')
    .map((s) => s.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
}

export function parseLegacyPpt(buffer: Buffer, filePath: string): ParsedRichDocument {
  const ole = parseOle2(buffer)
  const pptStream = ole.readStream('PowerPoint Document')
  if (!pptStream || pptStream.length < 8) {
    throw new Error('该 .ppt 文件结构异常或已损坏，请另存为 .pptx 或 .pdf 后导入')
  }

  const listSlides: LegacySlideContent[] = []
  const containerSlides: LegacySlideContent[] = []

  const appendSlideText = (slide: LegacySlideContent, textType: number | undefined, parts: string[]): void => {
    if (parts.length === 0 || textType === 2) return // textType === 2 为演讲者备注，跳过
    const isTitle = textType === 0 || textType === 6
    if (isTitle && !slide.title) {
      slide.title = parts.join(' ')
    } else {
      slide.lines.push(...parts)
    }
  }

  const walkRecords = (
    start: number,
    end: number,
    ctx: { target?: LegacySlideContent; textType?: number }
  ): void => {
    let pos = start
    let localTextType = ctx.textType
    while (pos + 8 <= end) {
      const verInst = pptStream.readUInt16LE(pos)
      const recVer = verInst & 0x000f
      const recInstance = verInst >> 4
      const recType = pptStream.readUInt16LE(pos + 2)
      const recLen = pptStream.readUInt32LE(pos + 4)
      const dataStart = pos + 8
      const dataEnd = Math.min(end, dataStart + recLen)
      if (dataEnd < dataStart) break

      if (recType === RT_MAIN_MASTER || recType === RT_NOTES) {
        pos = dataEnd
        continue
      }

      if (recVer === 0x0f) {
        if (recType === RT_SLIDE_LIST_WITH_TEXT) {
          // recInstance === 0 为正文幻灯片列表；1=母版，2=备注
          if (recInstance === 0) {
            let curSlide: LegacySlideContent | null = null
            let curTextType: number | undefined
            let p2 = dataStart
            while (p2 + 8 <= dataEnd) {
              const vi2 = pptStream.readUInt16LE(p2)
              const rt2 = pptStream.readUInt16LE(p2 + 2)
              const rl2 = pptStream.readUInt32LE(p2 + 4)
              const d2Start = p2 + 8
              const d2End = Math.min(dataEnd, d2Start + rl2)
              if (rt2 === RT_SLIDE_PERSIST_ATOM) {
                curSlide = { title: '', lines: [] }
                curTextType = undefined
                listSlides.push(curSlide)
              } else if (rt2 === RT_TEXT_HEADER_ATOM && d2Start + 4 <= d2End) {
                curTextType = pptStream.readUInt32LE(d2Start)
              } else if (rt2 === RT_TEXT_CHARS_ATOM && curSlide) {
                appendSlideText(
                  curSlide,
                  curTextType,
                  cleanSlideTextBlock(pptStream.subarray(d2Start, d2End).toString('utf16le'))
                )
              } else if (rt2 === RT_TEXT_BYTES_ATOM && curSlide) {
                appendSlideText(
                  curSlide,
                  curTextType,
                  cleanSlideTextBlock(decodeCp1252(pptStream.subarray(d2Start, d2End)))
                )
              } else if ((vi2 & 0x000f) === 0x0f && curSlide) {
                walkRecords(d2Start, d2End, { target: curSlide, textType: curTextType })
              }
              p2 = d2End
            }
          }
        } else if (recType === RT_SLIDE) {
          const slideObj: LegacySlideContent = { title: '', lines: [] }
          walkRecords(dataStart, dataEnd, { target: slideObj })
          if (slideObj.title || slideObj.lines.length > 0) containerSlides.push(slideObj)
        } else {
          walkRecords(dataStart, dataEnd, { target: ctx.target, textType: localTextType })
        }
      } else {
        if (recType === RT_TEXT_HEADER_ATOM && dataStart + 4 <= dataEnd) {
          localTextType = pptStream.readUInt32LE(dataStart)
        } else if (ctx.target) {
          if (recType === RT_TEXT_CHARS_ATOM) {
            appendSlideText(
              ctx.target,
              localTextType,
              cleanSlideTextBlock(pptStream.subarray(dataStart, dataEnd).toString('utf16le'))
            )
          } else if (recType === RT_TEXT_BYTES_ATOM) {
            appendSlideText(
              ctx.target,
              localTextType,
              cleanSlideTextBlock(decodeCp1252(pptStream.subarray(dataStart, dataEnd)))
            )
          }
        }
      }

      pos = dataEnd
    }
  }

  walkRecords(0, pptStream.length, {})

  const hasContent = (s: LegacySlideContent): boolean => Boolean(s.title || s.lines.length > 0)
  const nonEmptyList = listSlides.filter(hasContent)
  const slides = nonEmptyList.length > 0 ? [...nonEmptyList] : [...containerSlides]

  // 合并非重复的补充 Slide 容器文本（部分 .ppt 将部分文本框仅放在 Slide 容器内）
  if (nonEmptyList.length > 0 && containerSlides.length > 0) {
    const existingSet = new Set(nonEmptyList.flatMap((s) => (s.title ? [s.title, ...s.lines] : s.lines)))
    for (const cs of containerSlides) {
      const extraTitle = cs.title && !existingSet.has(cs.title) ? cs.title : ''
      const extraLines = cs.lines.filter((line) => !existingSet.has(line))
      if (extraTitle || extraLines.length > 0) {
        slides.push({ title: extraTitle, lines: extraLines })
        if (extraTitle) existingSet.add(extraTitle)
        extraLines.forEach((l) => existingSet.add(l))
      }
    }
  }

  if (slides.length === 0) {
    throw new Error('未能从该 .ppt 文件中提取到幻灯片文本，请另存为 .pptx 或 .pdf 后导入')
  }

  const paragraphs: string[] = []
  const slideHtmls = slides.map((s, idx) => {
    const head = s.title || s.lines[0] || ''
    const rest = s.title ? s.lines : s.lines.slice(1)
    if (head) paragraphs.push(head)
    paragraphs.push(...rest)
    const titleHtml = head ? `<h1 class="slide-title">${escapeHtml(head)}</h1>` : ''
    const bodyHtml = rest.length
      ? `<ul>${rest.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`
      : ''
    return `<section class="slide">${titleHtml}<div class="slide-body">${bodyHtml}</div><span class="slide-num">${idx + 1}</span></section>`
  })

  const firstHeading = slides[0]?.title || slides[0]?.lines[0] || ''
  const title = firstHeading && firstHeading.length <= 100 ? firstHeading : basename(filePath)

  return {
    title,
    html: wrapPrintHtml(slideHtmls.join('\n'), { title, mode: 'slides' }),
    paragraphs
  }
}
