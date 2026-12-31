// 冒烟测试：旧版 bilingual-reader userData 与 localStorage 键无缝迁移到 insitu
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateLegacyUserData } from '../../src/main/services/userDataMigration.ts'
import * as docstore from '../../src/main/storage/docstore.ts'
import { readMigratedLocalStorage } from '../../src/renderer/src/utils/localStorage.ts'
import { resolveDocPdfPath } from '../../src/shared/formats.ts'
import { ROOT_FOLDER } from '../../src/shared/types.ts'

const root = mkdtempSync(join(tmpdir(), 'insitu-migration-smoke-'))
const prevTestUserData = process.env.READER_TEST_USER_DATA

try {
  // 1. 新目录尚不存在时原子整目录迁入，并重写文档中指向旧目录的路径与清理旧索引
  const case1 = join(root, 'case-clean')
  const legacy1 = join(case1, 'bilingual-reader')
  const current1 = join(case1, 'insitu')
  const externalSource = join(case1, 'external', 'report.docx')
  const siblingPrefixSource = join(case1, 'bilingual-reader-backup', 'keep.pdf')
  const legacyConvertedPdf = join(legacy1, 'data', 'converted', 'doc_conv.pdf')
  const legacyUrlPdf = join(legacy1, 'data', 'downloads', 'url-paper.pdf')
  const migratedConvertedPdf = join(current1, 'data', 'converted', 'doc_conv.pdf')
  const migratedUrlPdf = join(current1, 'data', 'downloads', 'url-paper.pdf')

  mkdirSync(join(legacy1, 'data', 'docs'), { recursive: true })
  mkdirSync(join(legacy1, 'data', 'converted'), { recursive: true })
  mkdirSync(join(legacy1, 'data', 'downloads'), { recursive: true })
  writeFileSync(join(legacy1, 'settings.json'), '{"model":"gpt-4o"}', 'utf-8')
  writeFileSync(join(legacy1, 'data', 'folders.json'), '[]', 'utf-8')
  writeFileSync(legacyConvertedPdf, '%PDF-converted', 'utf-8')
  writeFileSync(legacyUrlPdf, '%PDF-url', 'utf-8')

  const baseDoc = {
    folderId: ROOT_FOLDER,
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 0,
    lastParaIdx: 0,
    lastParaId: '',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 0,
    translatedCount: 0,
    translationStatus: 'done'
  }
  const convDoc = {
    ...baseDoc,
    id: 'doc_conv',
    title: 'Converted',
    name: 'report.docx',
    sourceFormat: 'docx',
    sourcePath: externalSource,
    convertedPdfPath: legacyConvertedPdf,
    pairs: []
  }
  const urlDoc = {
    ...baseDoc,
    id: 'doc_url',
    title: 'URL Paper',
    name: 'url-paper.pdf',
    sourceFormat: 'pdf',
    sourcePath: legacyUrlPdf,
    pairs: []
  }
  const siblingDoc = {
    ...baseDoc,
    id: 'doc_sibling',
    title: 'Sibling Prefix',
    name: 'keep.pdf',
    sourceFormat: 'pdf',
    sourcePath: siblingPrefixSource,
    pairs: []
  }
  writeFileSync(join(legacy1, 'data', 'docs', 'doc_conv.json'), JSON.stringify(convDoc), 'utf-8')
  writeFileSync(join(legacy1, 'data', 'docs', 'doc_url.json'), JSON.stringify(urlDoc), 'utf-8')
  writeFileSync(join(legacy1, 'data', 'docs', 'doc_sibling.json'), JSON.stringify(siblingDoc), 'utf-8')
  writeFileSync(
    join(legacy1, 'data', 'docs-index.json'),
    JSON.stringify([
      { ...baseDoc, id: 'doc_conv', title: 'Converted', name: 'report.docx', sourceFormat: 'docx', sourcePath: externalSource, convertedPdfPath: legacyConvertedPdf },
      { ...baseDoc, id: 'doc_url', title: 'URL Paper', name: 'url-paper.pdf', sourceFormat: 'pdf', sourcePath: legacyUrlPdf }
    ]),
    'utf-8'
  )

  assert.equal(migrateLegacyUserData(current1), 'migrated')
  assert.equal(existsSync(legacy1), false)
  assert.equal(readFileSync(join(current1, 'settings.json'), 'utf-8'), '{"model":"gpt-4o"}')
  assert.equal(readFileSync(join(current1, 'data', 'folders.json'), 'utf-8'), '[]')
  assert.equal(existsSync(join(current1, 'data', 'docs-index.json')), false)

  const migratedConvDoc = JSON.parse(readFileSync(join(current1, 'data', 'docs', 'doc_conv.json'), 'utf-8'))
  const migratedUrlDoc = JSON.parse(readFileSync(join(current1, 'data', 'docs', 'doc_url.json'), 'utf-8'))
  const migratedSiblingDoc = JSON.parse(readFileSync(join(current1, 'data', 'docs', 'doc_sibling.json'), 'utf-8'))
  assert.equal(migratedConvDoc.convertedPdfPath, migratedConvertedPdf)
  assert.equal(migratedConvDoc.sourcePath, externalSource)
  assert.equal(migratedUrlDoc.sourcePath, migratedUrlPdf)
  assert.equal(migratedSiblingDoc.sourcePath, siblingPrefixSource)

  process.env.READER_TEST_USER_DATA = current1
  const rebuiltMetas = docstore.listDocs()
  assert.equal(rebuiltMetas.find((m) => m.id === 'doc_conv')?.convertedPdfPath, migratedConvertedPdf)
  assert.equal(rebuiltMetas.find((m) => m.id === 'doc_url')?.sourcePath, migratedUrlPdf)
  assert.equal(existsSync(join(current1, 'data', 'docs-index.json')), true)
  const convLoaded = docstore.getDoc('doc_conv')
  const urlLoaded = docstore.getDoc('doc_url')
  assert.ok(convLoaded && urlLoaded)
  assert.equal(readFileSync(resolveDocPdfPath(convLoaded)!, 'utf-8'), '%PDF-converted')
  assert.equal(readFileSync(resolveDocPdfPath(urlLoaded)!, 'utf-8'), '%PDF-url')

  assert.equal(migrateLegacyUserData(current1), 'none')

  // 2. 新目录已被单实例锁预建空壳时逐项迁入、跳过锁文件并重写文档路径
  const case2 = join(root, 'case-lock-precreated')
  const legacy2 = join(case2, 'bilingual-reader')
  const current2 = join(case2, 'insitu')
  const legacy2Pdf = join(legacy2, 'data', 'converted', 'doc_lock.pdf')
  const migrated2Pdf = join(current2, 'data', 'converted', 'doc_lock.pdf')
  mkdirSync(join(legacy2, 'Local Storage'), { recursive: true })
  mkdirSync(join(legacy2, 'data', 'docs'), { recursive: true })
  mkdirSync(join(legacy2, 'data', 'converted'), { recursive: true })
  mkdirSync(current2, { recursive: true })
  writeFileSync(join(legacy2, 'commercial.json'), '{"deviceId":"dev-1"}', 'utf-8')
  writeFileSync(join(legacy2, 'SingletonLock'), 'old-lock', 'utf-8')
  writeFileSync(join(legacy2, 'Local Storage', 'marker.txt'), 'ok', 'utf-8')
  writeFileSync(legacy2Pdf, '%PDF-lock', 'utf-8')
  writeFileSync(
    join(legacy2, 'data', 'docs', 'doc_lock.json'),
    JSON.stringify({ ...baseDoc, id: 'doc_lock', title: 'Lock', name: 'a.docx', sourceFormat: 'docx', sourcePath: externalSource, convertedPdfPath: legacy2Pdf, pairs: [] }),
    'utf-8'
  )
  writeFileSync(join(legacy2, 'data', 'docs-index.json'), '[]', 'utf-8')
  writeFileSync(join(current2, 'SingletonLock'), 'live-lock', 'utf-8')

  assert.equal(migrateLegacyUserData(current2), 'migrated')
  assert.equal(readFileSync(join(current2, 'commercial.json'), 'utf-8'), '{"deviceId":"dev-1"}')
  assert.equal(readFileSync(join(current2, 'Local Storage', 'marker.txt'), 'utf-8'), 'ok')
  assert.equal(readFileSync(join(current2, 'SingletonLock'), 'utf-8'), 'live-lock')
  assert.equal(existsSync(join(current2, 'data', 'docs-index.json')), false)
  assert.equal(
    JSON.parse(readFileSync(join(current2, 'data', 'docs', 'doc_lock.json'), 'utf-8')).convertedPdfPath,
    migrated2Pdf
  )
  assert.equal(existsSync(migrated2Pdf), true)

  // 3. 新目录已有真实业务数据时跳过，绝不覆盖
  const case3 = join(root, 'case-existing-data')
  const legacy3 = join(case3, 'bilingual-reader')
  const current3 = join(case3, 'insitu')
  mkdirSync(legacy3, { recursive: true })
  mkdirSync(current3, { recursive: true })
  writeFileSync(join(legacy3, 'settings.json'), '{"model":"legacy"}', 'utf-8')
  writeFileSync(join(current3, 'settings.json'), '{"model":"current"}', 'utf-8')

  assert.equal(migrateLegacyUserData(current3), 'skipped')
  assert.equal(readFileSync(join(current3, 'settings.json'), 'utf-8'), '{"model":"current"}')

  // 4. 非 insitu 目录（如独立测试沙箱）不误迁
  assert.equal(migrateLegacyUserData(join(case3, 'custom-dir')), 'none')

  // 5. 渲染层 localStorage 键迁移（旧键自动迁至新键并移除旧键；新键优先不覆盖）
  const map = new Map<string, string>([['bilingual-reader:prefs:v1', '{"theme":"ink"}']])
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    }
  }
  assert.equal(
    readMigratedLocalStorage('insitu:prefs:v1', 'bilingual-reader:prefs:v1', storage),
    '{"theme":"ink"}'
  )
  assert.equal(map.get('insitu:prefs:v1'), '{"theme":"ink"}')
  assert.equal(map.has('bilingual-reader:prefs:v1'), false)

  map.set('bilingual-reader:prefs:v1', '{"theme":"paper"}')
  assert.equal(
    readMigratedLocalStorage('insitu:prefs:v1', 'bilingual-reader:prefs:v1', storage),
    '{"theme":"ink"}'
  )
} finally {
  if (prevTestUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevTestUserData
  rmSync(root, { recursive: true, force: true })
}

console.log('ALL USER DATA MIGRATION SMOKE TESTS PASSED')
