import JSZip from 'jszip'
import { ANNOTATION_COLOR_META, formatAnnotationLocation, sortAnnotations, type ReaderAnnotation } from '@shared/annotations'
import type { ExportOptions } from '@shared/export'
import type { DocData, DocProfile } from '@shared/types'

function xmlEscape(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function run(text: string, bold = false): string {
  const props = bold ? '<w:rPr><w:b/></w:rPr>' : ''
  const chunks = xmlEscape(text).split('\n')
  return `<w:r>${props}<w:t xml:space="preserve">${chunks.join('</w:t></w:r><w:r><w:br/><w:t xml:space="preserve">')}</w:t></w:r>`
}

function paragraph(text: string, style?: string, bold = false): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''
  return `<w:p>${pPr}${run(text, bold)}</w:p>`
}

function tableRow(cells: string[]): string {
  return `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(cell)}</w:tc>`).join('')}</w:tr>`
}

function profileBody(profile: DocProfile | null | undefined): string {
  if (!profile) return ''
  let body = paragraph('文档简介', 'Heading1')
  body += paragraph(`领域：${profile.domain}`)
  body += paragraph(`摘要：${profile.summary}`)
  body += paragraph(`适读对象：${profile.audience}`)
  body += paragraph(`风格：${profile.style}`)
  if (profile.keyTerms.length > 0) {
    body += paragraph('术语表', 'Heading2')
    body += `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>`
    body += tableRow(['原文', '译文', '备注'])
    for (const term of profile.keyTerms) body += tableRow([term.en, term.zh, term.note])
    body += '</w:tbl>'
  }
  return body
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

function contentTypes(includeHeader: boolean): string {
  if (!includeHeader) return CONTENT_TYPES
  return CONTENT_TYPES.replace('</Types>', '  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>\n</Types>')
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`

function documentRels(includeHeader: boolean): string {
  const headerRel = includeHeader
    ? '\n  <Relationship Id="rIdHeader1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
    : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${headerRel}
</Relationships>`
}

function headerXml(options: ExportOptions): string {
  const value = options.watermarkText?.trim() || `原页 · Insitu 导出 · ${new Date().toLocaleDateString('zh-CN')}`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:color w:val="999999"/><w:sz w:val="16"/></w:rPr><w:t>${xmlEscape(value)}</w:t></w:r></w:p></w:hdr>`
}

function annotationsBody(annotations: ReaderAnnotation[]): string {
  if (annotations.length === 0) return ''
  let body = paragraph('精读笔记与高亮', 'Heading1')
  for (const item of sortAnnotations(annotations, 'position')) {
    const meta = ANNOTATION_COLOR_META[item.color]
    body += paragraph(`${formatAnnotationLocation(item)} · ${meta.label}（${meta.shortLabel}）`, 'Heading2')
    if (item.quote.trim()) body += paragraph(`摘录：${item.quote.trim()}`)
    if (item.pairedQuote?.trim()) {
      body += paragraph(`${item.side === 'en' ? '对应译文' : '对应原文'}：${item.pairedQuote.trim()}`)
    }
    if (item.note.trim()) body += paragraph(`批注：${item.note.trim()}`)
    body += paragraph('')
  }
  return body
}

function documentXml(doc: DocData, options: ExportOptions, annotations: ReaderAnnotation[]): string {
  const title = doc.title || doc.name || '未命名文档'
  let body = paragraph(title, 'Heading1')
  if (options.includeWatermark) {
    body += paragraph(`导出水印：${options.watermarkText?.trim() || `原页 · Insitu 导出 · ${new Date().toLocaleDateString('zh-CN')}`}`, undefined, true)
  }
  if (options.includeProfile) body += profileBody(doc.profile)
  for (const [index, pair] of doc.pairs.entries()) {
    body += paragraph(`${index + 1}. ${pair.en}`, undefined, true)
    body += paragraph(pair.zhStatus === 'done' && pair.zh.trim() ? pair.zh : '（待翻译）')
    body += paragraph('')
  }
  if (options.includeAnnotations && annotations.length > 0) {
    body += annotationsBody(annotations)
  }
  const headerReference = options.includeWatermark ? '<w:headerReference w:type="default" r:id="rIdHeader1"/>' : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr>${headerReference}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`
}

export async function buildDocx(
  doc: DocData,
  options: ExportOptions = {},
  annotations: ReaderAnnotation[] = []
): Promise<Buffer> {
  const includeHeader = options.includeWatermark === true
  const zip = new JSZip()
  zip.file('[Content_Types].xml', contentTypes(includeHeader))
  zip.folder('_rels')!.file('.rels', ROOT_RELS)
  const word = zip.folder('word')!
  word.file('document.xml', documentXml(doc, options, annotations)).file('styles.xml', STYLES)
  word.folder('_rels')!.file('document.xml.rels', documentRels(includeHeader))
  if (includeHeader) word.file('header1.xml', headerXml(options))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
