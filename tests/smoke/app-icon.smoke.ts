// 冒烟测试：全平台 App 图标二进制资产与打包配置完整性校验
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const appDir = process.cwd()
const resourcesDir = join(appDir, 'resources')

// 1. 校验 1024x1024 主图标 PNG
const pngBuf = readFileSync(join(resourcesDir, 'icon.png'))
const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
assert(pngBuf.subarray(0, 8).equals(pngMagic), 'icon.png has valid PNG signature')
const pngWidth = pngBuf.readUInt32BE(16)
const pngHeight = pngBuf.readUInt32BE(20)
assert(pngWidth === 1024 && pngHeight === 1024, `icon.png is 1024x1024 (got ${pngWidth}x${pngHeight})`)

// 2. 校验 macOS icon.icns 结构与高分辨率切片
const icnsBuf = readFileSync(join(resourcesDir, 'icon.icns'))
assert(icnsBuf.subarray(0, 4).toString('ascii') === 'icns', 'icon.icns has valid icns magic')
const icnsLength = icnsBuf.readUInt32BE(4)
assert(icnsLength === icnsBuf.length, 'icon.icns header length matches file size')
const icnsTypes = new Set<string>()
let offset = 8
while (offset + 8 <= icnsBuf.length) {
  const chunkType = icnsBuf.subarray(offset, offset + 4).toString('ascii')
  const chunkLen = icnsBuf.readUInt32BE(offset + 4)
  assert(chunkLen >= 8 && offset + chunkLen <= icnsBuf.length, `icon.icns chunk ${chunkType} has valid bounds`)
  icnsTypes.add(chunkType)
  offset += chunkLen
}
assert(icnsTypes.has('ic10') && icnsTypes.has('ic09') && icnsTypes.has('ic08'), 'icon.icns includes 1024/512/256 chunks')
assert(icnsTypes.has('ic04') && icnsTypes.has('ic05'), 'icon.icns includes iconutil 16/32 ARGB chunks (ic04/ic05)')
assert(!icnsTypes.has('icp4') && !icnsTypes.has('icp5'), 'icon.icns omits non-standard icp4/icp5 chunks')

// 3. 校验 Windows icon.ico 多尺寸条目
const icoBuf = readFileSync(join(resourcesDir, 'icon.ico'))
assert(icoBuf.readUInt16LE(0) === 0 && icoBuf.readUInt16LE(2) === 1, 'icon.ico has valid ICO header')
const icoCount = icoBuf.readUInt16LE(4)
const icoSizes = new Set<number>()
for (let i = 0; i < icoCount; i++) {
  const entryOff = 6 + i * 16
  const w = icoBuf.readUInt8(entryOff)
  const h = icoBuf.readUInt8(entryOff + 1)
  const dim = w === 0 ? 256 : w
  assert(w === h, `icon.ico entry #${i} is square (${dim}px)`)
  const bytesInRes = icoBuf.readUInt32LE(entryOff + 8)
  const imageOffset = icoBuf.readUInt32LE(entryOff + 12)
  assert(bytesInRes > 0 && imageOffset + bytesInRes <= icoBuf.length, `icon.ico entry #${i} bounds valid`)
  icoSizes.add(dim)
}
for (const required of [16, 32, 48, 256]) {
  assert(icoSizes.has(required), `icon.ico includes ${required}x${required} icon`)
}

// 4. 校验 electron-builder.yml 中声明的各平台图标路径全部真实存在
const builderYml = readFileSync(join(appDir, 'electron-builder.yml'), 'utf-8')
const iconRefs = [...builderYml.matchAll(/^\s+icon:\s*([^\s#]+)/gm)].map((m) => m[1])
assert(iconRefs.length >= 3, `electron-builder.yml declares mac/win/linux icons (found ${iconRefs.length})`)
for (const relPath of iconRefs) {
  assert(existsSync(join(appDir, relPath)), `configured icon exists: ${relPath}`)
}

const startupIconSource = readFileSync(join(appDir, 'src/main/services/appIcon.ts'), 'utf-8')
assert(!/killall|com\.apple\.dock\.iconcache|lsregister/.test(startupIconSource), 'app icon startup never restarts Dock or mutates system caches')
assert(startupIconSource.includes('app.dock.setIcon(img)'), 'app icon startup keeps runtime Dock icon')

const rendererIndexHtml = readFileSync(join(appDir, 'src/renderer/index.html'), 'utf-8')
assert(!rendererIndexHtml.includes('%23315892') && !rendererIndexHtml.includes('%23193055'), 'renderer index.html favicon no longer uses legacy blue palette')
assert(rendererIndexHtml.includes('%239c5b3b') && rendererIndexHtml.includes('%236d3b22'), 'renderer index.html favicon uses Insitu sepia palette')

const brandPngBuf = readFileSync(join(appDir, 'src/renderer/src/assets/app-icon.png'))
assert(brandPngBuf.subarray(0, 8).equals(pngMagic), 'renderer app-icon.png has valid PNG signature')
const brandW = brandPngBuf.readUInt32BE(16)
const brandH = brandPngBuf.readUInt32BE(20)
assert(brandW === 128 && brandH === 128, `renderer app-icon.png is 128x128 (got ${brandW}x${brandH})`)

const appVueSource = readFileSync(join(appDir, 'src/renderer/src/App.vue'), 'utf-8')
assert(appVueSource.includes("'@renderer/assets/app-icon.png'"), 'App.vue header brand uses unified app-icon.png')
assert(!appVueSource.includes('name="logo"'), 'App.vue header brand no longer uses legacy vector book logo')

console.log('\nALL APP ICON SMOKE TESTS PASSED')
