// 冒烟测试：全局预设字体栈、OpenType 元数据解析、自定义字体导入/去重/安全校验与持久化
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCustomFontPreviewFamily,
  buildGlobalFontStack,
  DEFAULT_FONT_ID,
  formatFontSizeBytes,
  getCustomFontCssFamily,
  getPresetPreviewFontFamily,
  isCustomFontId,
  isValidCustomFontRawId,
  normalizeFontId,
  PRESET_FONTS,
  resolveFontDisplayName,
  toCustomFontId
} from '../../src/shared/fonts.ts'
import {
  deriveFallbackFontName,
  detectFontFormatFromBuffer,
  importCustomFonts,
  listCustomFonts,
  parseOpenTypeMetadata,
  readCustomFontData,
  removeCustomFont
} from '../../src/main/storage/fonts.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function encodeUtf16Be(text: string): Buffer {
  const buf = Buffer.alloc(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    buf.writeUInt16BE(text.charCodeAt(i), i * 2)
  }
  return buf
}

/** 构造用于单测的最小合法 TTF (sfnt) 二进制，包含自定义 name 表与可选 fvar 表 */
function buildSyntheticTtf(options: {
  magic?: number
  names?: Array<{ platformId: number; encodingId: number; languageId: number; nameId: number; text: string }>
  includeFvar?: boolean
  salt?: string
}): Buffer {
  const magic = options.magic ?? 0x00010000
  const names = options.names ?? []

  // 构造 name 表
  const strChunks: Buffer[] = []
  let strCursor = 0
  const recordBufs: Buffer[] = []

  for (const entry of names) {
    const encoded = entry.platformId === 1 ? Buffer.from(entry.text, 'latin1') : encodeUtf16Be(entry.text)
    const rec = Buffer.alloc(12)
    rec.writeUInt16BE(entry.platformId, 0)
    rec.writeUInt16BE(entry.encodingId, 2)
    rec.writeUInt16BE(entry.languageId, 4)
    rec.writeUInt16BE(entry.nameId, 6)
    rec.writeUInt16BE(encoded.length, 8)
    rec.writeUInt16BE(strCursor, 10)
    recordBufs.push(rec)
    strChunks.push(encoded)
    strCursor += encoded.length
  }

  const nameHeader = Buffer.alloc(6)
  nameHeader.writeUInt16BE(0, 0) // format
  nameHeader.writeUInt16BE(names.length, 2)
  nameHeader.writeUInt16BE(6 + names.length * 12, 4)
  const nameTable = Buffer.concat([nameHeader, ...recordBufs, ...strChunks])

  const tables: Array<{ tag: string; data: Buffer }> = [{ tag: 'name', data: nameTable }]
  if (options.includeFvar) {
    tables.push({ tag: 'fvar', data: Buffer.alloc(16, 1) })
  }
  if (options.salt) {
    tables.push({ tag: 'SALT', data: Buffer.from(options.salt, 'utf-8') })
  }

  const headerSize = 12 + tables.length * 16
  const header = Buffer.alloc(headerSize)
  header.writeUInt32BE(magic, 0)
  header.writeUInt16BE(tables.length, 4)

  let offset = headerSize
  for (let i = 0; i < tables.length; i++) {
    const recPos = 12 + i * 16
    header.write(tables[i].tag.padEnd(4, ' ').slice(0, 4), recPos, 4, 'ascii')
    header.writeUInt32BE(0, recPos + 4) // checksum
    header.writeUInt32BE(offset, recPos + 8)
    header.writeUInt32BE(tables[i].data.length, recPos + 12)
    offset += tables[i].data.length
  }

  return Buffer.concat([header, ...tables.map((t) => t.data)])
}

/* ============ 1. 共享预设字体与回落栈 ============ */

assert(PRESET_FONTS.length >= 5, `defines curated preset fonts (${PRESET_FONTS.length})`)
assert(PRESET_FONTS[0].id === DEFAULT_FONT_ID, 'first preset is system default')
assert(
  new Set(PRESET_FONTS.map((f) => f.id)).size === PRESET_FONTS.length,
  'preset font IDs are unique'
)
assert(buildGlobalFontStack('system') === null, 'system preset clears inline font overrides')

for (const preset of PRESET_FONTS) {
  assert(
    getPresetPreviewFontFamily(preset).trim().length > 0,
    `preset "${preset.id}" has non-empty preview font stack`
  )
  if (preset.id !== 'system') {
    const stack = buildGlobalFontStack(preset.id)
    assert(
      Boolean(stack && stack.ui && stack.display && stack.readerEn && stack.readerZh),
      `preset "${preset.id}" generates complete global font stack`
    )
  }
}

assert(isValidCustomFontRawId('f1234abcd'), 'accepts clean custom font id')
assert(!isValidCustomFontRawId('../etc/passwd'), 'rejects path traversal font id')
assert(!isValidCustomFontRawId('a/b'), 'rejects slash in font id')
assert(!isCustomFontId('custom:../evil'), 'isCustomFontId rejects traversal payload')
assert(normalizeFontId('custom:f1234abcd') === 'custom:f1234abcd', 'normalizes valid custom font id')
assert(normalizeFontId('unknown-font') === DEFAULT_FONT_ID, 'falls back to system for unknown font id')

const customStack = buildGlobalFontStack(toCustomFontId('f1234abcd'))
assert(
  Boolean(
    customStack &&
      customStack.ui.startsWith(`'${getCustomFontCssFamily('f1234abcd')}',`) &&
      customStack.display.startsWith(`'${getCustomFontCssFamily('f1234abcd')}',`) &&
      customStack.readerEn.startsWith(`'${getCustomFontCssFamily('f1234abcd')}',`) &&
      customStack.readerZh.startsWith(`'${getCustomFontCssFamily('f1234abcd')}',`) &&
      customStack.display.includes("'Microsoft YaHei UI'") &&
      !customStack.display.includes("'SimSun'")
  ),
  'custom font stack prepends safe custom family and avoids SimSun fallback on Windows'
)
const songStack = buildGlobalFontStack('song')
assert(
  Boolean(
    songStack &&
      songStack.readerZh.includes("'Microsoft YaHei UI'") &&
      !songStack.readerZh.includes("'SimSun'")
  ),
  'song preset falls back cleanly to Microsoft YaHei on stock Windows without SimSun'
)
assert(
  buildCustomFontPreviewFamily('f1234abcd').includes('BilingualReaderCustom-f1234abcd'),
  'preview family uses deterministic custom font CSS family name'
)
assert(
  resolveFontDisplayName(toCustomFontId('f1234abcd'), [
    {
      id: 'f1234abcd',
      name: '霞鹜文楷',
      format: 'ttf',
      sizeBytes: 1024,
      isVariable: false,
      createdAt: 1
    }
  ]) === '霞鹜文楷',
  'resolves custom font display name from loaded list'
)
assert(
  resolveFontDisplayName(toCustomFontId('missing99'), []) === '系统默认',
  'falls back to default display name when custom font is missing'
)
assert(formatFontSizeBytes(512) === '512 B', 'formats bytes cleanly')
assert(formatFontSizeBytes(12 * 1024) === '12 KB', 'formats kilobytes cleanly')
assert(formatFontSizeBytes(3.5 * 1024 * 1024) === '3.5 MB', 'formats megabytes cleanly')

/* ============ 2. 魔数校验与 OpenType 元数据解析 ============ */

const zhTtf = buildSyntheticTtf({
  names: [
    { platformId: 3, encodingId: 1, languageId: 0x0409, nameId: 1, text: 'LXGW WenKai' },
    { platformId: 3, encodingId: 1, languageId: 0x0804, nameId: 16, text: '霞鹜文楷' },
    { platformId: 3, encodingId: 1, languageId: 0x0409, nameId: 2, text: 'Regular' }
  ]
})
const boldTtf = buildSyntheticTtf({
  names: [
    { platformId: 3, encodingId: 1, languageId: 0x0804, nameId: 16, text: '霞鹜文楷' },
    { platformId: 3, encodingId: 1, languageId: 0x0409, nameId: 2, text: 'Bold' }
  ],
  includeFvar: true,
  salt: 'bold-variant'
})
const otfBuf = buildSyntheticTtf({
  magic: 0x4f54544f, // OTTO
  names: [{ platformId: 1, encodingId: 0, languageId: 0, nameId: 1, text: 'Source Han Serif' }]
})
const woffBuf = Buffer.concat([Buffer.from('wOFF', 'ascii'), Buffer.alloc(32, 0)])
const woff2Buf = Buffer.concat([Buffer.from('wOF2', 'ascii'), Buffer.alloc(32, 0)])

assert(detectFontFormatFromBuffer(zhTtf) === 'ttf', 'detects TrueType header')
assert(detectFontFormatFromBuffer(otfBuf) === 'otf', 'detects OpenType CFF header')
assert(detectFontFormatFromBuffer(woffBuf) === 'woff', 'detects WOFF header')
assert(detectFontFormatFromBuffer(woff2Buf) === 'woff2', 'detects WOFF2 header')
assert(detectFontFormatFromBuffer(Buffer.from('not a font file')) === null, 'rejects plain text header')
assert(detectFontFormatFromBuffer(Buffer.alloc(4)) === null, 'rejects truncated buffer')

const zhMeta = parseOpenTypeMetadata(zhTtf)
assert(zhMeta.familyName === '霞鹜文楷', 'prefers zh-CN typographic family name over en-US')
assert(zhMeta.isVariable === false, 'marks static TTF as non-variable')

const boldMeta = parseOpenTypeMetadata(boldTtf)
assert(boldMeta.familyName === '霞鹜文楷' && boldMeta.subfamilyName === 'Bold', 'extracts subfamily name')
assert(boldMeta.isVariable === true, 'detects variable font via fvar table')

const otfMeta = parseOpenTypeMetadata(otfBuf)
assert(otfMeta.familyName === 'Source Han Serif', 'parses Mac Roman name record in OTF')
assert(deriveFallbackFontName('/tmp/LXGW_WenKai-Screen.woff2') === 'LXGW WenKai Screen', 'derives clean fallback name')

/* ============ 3. 主进程自定义字体导入、去重、读取与删除 ============ */

const tempRoot = mkdtempSync(join(tmpdir(), 'bilingual-reader-fonts-smoke-'))
const prevUserData = process.env.READER_TEST_USER_DATA
process.env.READER_TEST_USER_DATA = join(tempRoot, 'userData')

try {
  const ttfPath = join(tempRoot, 'wenkai.ttf')
  const boldPath = join(tempRoot, 'wenkai-bold.ttf')
  const woff2Path = join(tempRoot, 'HarmonyOS_Sans.woff2')
  const fakeTtfPath = join(tempRoot, 'fake.ttf')
  const mismatchPath = join(tempRoot, 'wrong-ext.ttf')
  const txtPath = join(tempRoot, 'readme.txt')
  const emptyPath = join(tempRoot, 'empty.otf')

  writeFileSync(ttfPath, zhTtf)
  writeFileSync(boldPath, boldTtf)
  writeFileSync(woff2Path, woff2Buf)
  writeFileSync(fakeTtfPath, 'hello world not a font')
  writeFileSync(mismatchPath, woff2Buf)
  writeFileSync(txtPath, 'plain text')
  writeFileSync(emptyPath, Buffer.alloc(0))

  assert(listCustomFonts().length === 0, 'starts with empty custom fonts list')

  const firstImport = importCustomFonts([ttfPath, woff2Path])
  assert(firstImport.imported.length === 2 && firstImport.errors.length === 0, 'imports valid TTF and WOFF2 fonts')
  assert(firstImport.imported[0].name === '霞鹜文楷', 'uses parsed Chinese font name for TTF')
  assert(firstImport.imported[1].name === 'HarmonyOS Sans', 'uses fallback filename for WOFF2')

  const dupImport = importCustomFonts([ttfPath])
  assert(
    dupImport.imported.length === 0 &&
      dupImport.duplicateIds.length === 1 &&
      dupImport.duplicateIds[0] === firstImport.imported[0].id,
    'deduplicates identical font content by sha256'
  )

  const boldImport = importCustomFonts([boldPath])
  assert(
    boldImport.imported.length === 1 && boldImport.imported[0].name === '霞鹜文楷 Bold',
    'disambiguates colliding family name using subfamily'
  )

  const invalidImport = importCustomFonts([
    fakeTtfPath,
    mismatchPath,
    txtPath,
    emptyPath,
    join(tempRoot, 'missing.ttf')
  ])
  assert(
    invalidImport.imported.length === 0 && invalidImport.errors.length === 5,
    'rejects invalid, mismatched, unsupported, empty, and missing font files'
  )

  const storedBytes = readCustomFontData(firstImport.imported[0].id)
  assert(
    Boolean(storedBytes && Buffer.from(storedBytes).equals(zhTtf)),
    'reads back exact font binary bytes from userData/fonts'
  )
  assert(readCustomFontData('../manifest') === null, 'blocks path traversal on readCustomFontData')

  // 模拟外部手动删除字体文件，确认 listCustomFonts 自动清理孤立清单项
  const woffId = firstImport.imported[1].id
  rmSync(join(process.env.READER_TEST_USER_DATA, 'fonts', `${woffId}.woff2`), { force: true })
  const afterOrphanCleanup = listCustomFonts()
  assert(
    afterOrphanCleanup.length === 2 && !afterOrphanCleanup.some((f) => f.id === woffId),
    'prunes orphaned manifest entries when disk file is missing'
  )

  const remaining = removeCustomFont(firstImport.imported[0].id)
  assert(remaining.length === 1, 'removes custom font from manifest')
  assert(
    readCustomFontData(firstImport.imported[0].id) === null,
    'deleted font data is no longer readable'
  )
} finally {
  if (prevUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserData
  rmSync(tempRoot, { recursive: true, force: true })
}

/* ============ 4. 外观页与启动接线静态检查 ============ */

const appearanceSrc = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'components', 'settings', 'SettingsAppearancePage.vue'),
  'utf-8'
)
const appVueSrc = readFileSync(
  join(process.cwd(), 'src', 'renderer', 'src', 'App.vue'),
  'utf-8'
)
assert(appearanceSrc.includes('<SettingsFontCard'), 'SettingsAppearancePage mounts SettingsFontCard')
assert(appVueSrc.includes('initCustomFonts'), 'App.vue initializes custom fonts on startup')

console.log('\nALL FONT SMOKE TESTS PASSED')
