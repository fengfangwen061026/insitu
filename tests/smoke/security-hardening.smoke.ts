import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain } from 'electron'
import JSZip from 'jszip'
import { registerDocsIpc } from '../../src/main/ipc/docs.ts'
import { registerFoldersIpc } from '../../src/main/ipc/folders.ts'
import { registerWordsIpc } from '../../src/main/ipc/words.ts'
import { registerSettingsIpc } from '../../src/main/ipc/settings.ts'
import { registerAssistantIpc } from '../../src/main/ipc/assistant.ts'
import { parseOle2 } from '../../src/main/parsers/legacy/ole2.ts'
import { loadSafeZip } from '../../src/main/parsers/office/ooxmlCore.ts'
import { parseXlsx } from '../../src/main/parsers/office/xlsx.ts'
import { extractPdfText } from '../../src/main/parsers/pdf.ts'
import { resolveLocalImageDataUri } from '../../src/main/parsers/rich/htmlTemplate.ts'
import { sanitizeHtmlForPdf } from '../../src/main/parsers/rich/plainAndHtml.ts'
import { convertDocumentForImport } from '../../src/main/services/converter.ts'
import * as urlImporter from '../../src/main/services/urlImporter.ts'
import { renderMarkdown } from '../../src/renderer/src/utils/markdown.ts'

const root = mkdtempSync(join(tmpdir(), 'reader-security-smoke-'))
process.env.READER_TEST_USER_DATA = join(root, 'userdata')
try {
  const docs = join(root, 'docs')
  const media = join(root, 'media')
  mkdirSync(docs)
  mkdirSync(media)
  writeFileSync(join(media, 'outside.png'), '外部占位图')
  writeFileSync(join(docs, 'inside.png'), '内部占位图')
  symlinkSync(media, join(docs, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(resolveLocalImageDataUri('escape/outside.png', docs), null)
  assert.match(resolveLocalImageDataUri('inside.png', docs) ?? '', /^data:image\/png;base64,/)

  const localUrl = pathToFileURL(join(media, 'outside.png')).href
  const html = sanitizeHtmlForPdf(`
    <style>.x { background: url(${localUrl}) } @import url(https://example.invalid/style);</style>
    <p style="background:url(${localUrl});color:red">正文</p>
    <img src=${localUrl}><svg><image href="${localUrl}" /></svg>
    <img src=inside.png alt='说明"文字'><img src='data:image/png;base64,ab"cd'>
  `, join(docs, 'doc.html')).html
  assert.ok(html.includes('img-src data:;') && !html.includes('img-src data: file:'))
  assert.ok(!html.includes(localUrl) && !html.includes('https://example.invalid'))
  assert.match(html, /style="background:none;color:red"/)
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" alt="说明&quot;文字">/)
  assert.ok(!html.includes('ab"cd'))

  const address = 'https://example.invalid/[P1]/**bold**/*em*'
  assert.ok(renderMarkdown(`[链接](${address})`).includes(`href="${address}"`))
  assert.doesNotMatch(renderMarkdown('[链接](https://example.invalid/`code`)'), /<a href=/)

  registerDocsIpc()
  registerFoldersIpc()
  registerWordsIpc()
  registerSettingsIpc()
  registerAssistantIpc()
  const handlers = (ipcMain as unknown as { _handlers: Map<string, (event: unknown, arg: unknown) => unknown> })._handlers
  const invoke = async (channel: string, arg: unknown): Promise<unknown> => handlers.get(channel)!({}, arg)
  for (const id of ['../other', 'nested/other', 'nested\\other', join(root, 'absolute')]) {
    await assert.rejects(invoke('docs:get', id), /文档 ID格式无效/)
    await assert.rejects(invoke('words:add', { id: 'w1', word: 'test', docId: id }), /文档 ID格式无效/)
    await assert.rejects(invoke('assistant:session', { type: 'doc', docId: id }), /文档 ID格式无效/)
  }
  await assert.rejects(invoke('docs:retranslatePara', { id: 'd1', paraIdx: -1 }), /段落下标/)
  await assert.rejects(invoke('docs:moveBatch', { ids: Array(1001).fill('d1'), folderId: 'root' }), /最多 1000 项/)
  await assert.rejects(invoke('folders:remove', { id: 'f1', moveDocsToRoot: 'false' }), /布尔值/)
  await assert.rejects(invoke('settings:save', { translateConcurrency: 13 }), /翻译并发数/)
  const progress = { id: 'd1', pct: 100, lastParaId: '', lastParaIdx: 0, offsetRatio: 0, readMask: [], lastPdfPage: 1 }
  await assert.rejects(invoke('docs:saveReadingProgress', { ...progress, pct: Infinity }), /阅读进度/)
  assert.equal(await invoke('docs:saveReadingProgress', progress), undefined)
  await assert.rejects(
    invoke('reader:askSelection', {
      context: { docId: 'd1', selectedText: '' },
      messages: [{ role: 'user', content: '概括本页核心内容' }]
    }),
    (err: unknown) => err instanceof Error && !err.message.includes('划词内容')
  )

  const stableZip = new JSZip()
  stableZip.file('text.xml', '<p>archived text</p>'.repeat(100))
  stableZip.file('empty.xml', '')
  const stableZipBytes = await stableZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  const reopened = await loadSafeZip(stableZipBytes)
  assert.equal(await reopened.file('empty.xml')?.async('string'), '')
  assert.match(await reopened.file('text.xml')!.async('string'), /archived text/)
  const inconsistentZip = Buffer.from(stableZipBytes)
  const centralOffset = inconsistentZip.readUInt32LE(inconsistentZip.length - 22 + 16)
  inconsistentZip.writeUInt32LE(1, centralOffset + 24)
  await assert.rejects(loadSafeZip(inconsistentZip), /实际解压长度/)

  const dense = new JSZip()
  dense.file('content.xml', 'x'.repeat(1024 * 1024))
  const compressed = await dense.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  await assert.rejects(loadSafeZip(compressed), /膨胀率过高/)
  const odtPath = join(root, 'dense.odt')
  const targetPdfPath = join(root, 'output.pdf')
  writeFileSync(odtPath, compressed)
  await assert.rejects(convertDocumentForImport(odtPath, { targetPdfPath }), /膨胀率过高/)

  const xlsxPath = join(root, 'wide-merge.xlsx')
  const xlsx = new JSZip()
  xlsx.file('xl/workbook.xml', '<workbook><sheets><sheet name="wide" r:id="rId1"/></sheets></workbook>')
  xlsx.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  xlsx.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>safe</t></is></c></row>
    <row r="2"><c r="AN2" t="inlineStr"><is><t>visible</t></is></c></row>
  </sheetData><mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells></worksheet>`)
  writeFileSync(xlsxPath, await xlsx.generateAsync({ type: 'nodebuffer' }))
  const parsed = await parseXlsx(xlsxPath)
  assert.match(parsed.html, /colspan="40"/)
  assert.ok(parsed.html.length < 20_000)

  const malformedOle = Buffer.alloc(512)
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(malformedOle)
  malformedOle.writeUInt16LE(9, 0x1e)
  malformedOle.writeUInt16LE(31, 0x20)
  assert.throws(() => parseOle2(malformedOle), /文件格式异常或已损坏/)

  const largePdf = join(root, 'oversized.pdf')
  writeFileSync(largePdf, '%PDF-1.4')
  truncateSync(largePdf, 150 * 1024 * 1024 + 1)
  await assert.rejects(extractPdfText(largePdf), /超过 150 MB/)
  await assert.rejects(convertDocumentForImport(largePdf, { targetPdfPath }), /超过 150 MB/)

  // URL 导入安全边界与 SSRF 防护
  assert.equal(
    urlImporter.normalizeUrl('https://arxiv.org/abs/2401.12345').toString(),
    'https://arxiv.org/pdf/2401.12345.pdf'
  )
  assert.throws(() => urlImporter.normalizeUrl('file:///etc/passwd'))
  assert.equal(urlImporter.MAX_DOWNLOAD_BYTES, 100 * 1024 * 1024)
  for (const ip of [
    '127.0.0.1', '0.0.0.0', '10.0.0.8', '192.168.1.2', '169.254.10.20',
    '::1', '::', 'fc00::1234', 'fe80::1', 'febf::1',
    '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:c0a8:101'
  ]) {
    assert.equal(urlImporter.isForbiddenIp(ip), true, `SSRF guard should reject ${ip}`)
  }
  assert.equal(urlImporter.isForbiddenIp('8.8.8.8'), false)
  assert.equal(urlImporter.isForbiddenIp('2606:4700:4700::1111'), false)
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log('ALL SECURITY HARDENING SMOKE TESTS PASSED')
