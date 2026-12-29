// 冒烟测试：双渠道（官网 / GitHub Releases）更新隔离、静默源分流、三档自动更新模式与三平台安装脚本安全校验
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildLinuxAppImageSwapScript,
  buildMacDmgSwapScript,
  buildWindowsNsisArgs,
  checkForUpdates,
  cleanupInstalledUpdateDirs,
  compareSemver,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  isNewerVersion,
  isSafeGitHubUrl,
  isSafeMirrorUrl,
  normalizeMirrorBaseUrl,
  parseGitHubRelease,
  parseGitHubRepo,
  parseMirrorManifest,
  parseSha256Manifest,
  resolveManualMirrors,
  resolveSilentMirrors,
  resolveUpdateChannel,
  resolveWindowsInstallScope,
  sanitizeError,
  sanitizeFileName,
  selectReleaseAsset,
  syncAutoUpdateMode
} from '../../src/main/services/updater.ts'
import { saveSettings } from '../../src/main/storage/settings.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

// 1. GitHub 仓库标识解析
assert(parseGitHubRepo('alice/bilingual-reader') === 'alice/bilingual-reader', 'parses owner/repo slug')
assert(
  parseGitHubRepo('https://github.com/alice/bilingual-reader.git') === 'alice/bilingual-reader',
  'parses HTTPS GitHub repo URL'
)
assert(
  parseGitHubRepo('git+https://github.com/alice/bilingual-reader/releases') === 'alice/bilingual-reader',
  'parses git+https URL with extra path'
)
assert(
  parseGitHubRepo('git@github.com:alice/bilingual-reader.git') === 'alice/bilingual-reader',
  'parses SSH GitHub URL'
)
assert(parseGitHubRepo('https://example.com/alice/bilingual-reader') === null, 'rejects non-GitHub host')
assert(parseGitHubRepo('../evil/repo') === null, 'rejects path traversal repo')
assert(parseGitHubRepo('') === null, 'rejects empty repo')

// 2. 渠道解析与源分流
const mirrorBaseUrl = 'https://downloads.example.com/insitu/releases'
const fallbackMirrorBaseUrl = 'https://fallback-mirror.example.com/downloads/insitu'
const silentMirrorBaseUrl = 'https://fallback-mirror.example.com/downloads/insitu/silent'
const websiteUrl = 'https://fallback-mirror.example.com/products/insitu/'

assert(resolveUpdateChannel('website', {}) === 'website', 'explicit website channel wins')
assert(resolveUpdateChannel('github', { primary: mirrorBaseUrl }) === 'github', 'explicit github channel wins')
assert(resolveUpdateChannel('', { silent: silentMirrorBaseUrl }) === 'website', 'infers website channel from silent mirror')
assert(resolveUpdateChannel('', {}) === 'github', 'defaults to github channel without mirrors')

assert(
  resolveSilentMirrors(silentMirrorBaseUrl, fallbackMirrorBaseUrl).join(',') === silentMirrorBaseUrl,
  'silent update strictly targets throttled silent mirror'
)
assert(
  resolveSilentMirrors('', fallbackMirrorBaseUrl).join(',') === fallbackMirrorBaseUrl,
  'silent update falls back to fallback mirror only when silent URL is unset'
)
assert(
  resolveManualMirrors(mirrorBaseUrl, fallbackMirrorBaseUrl, silentMirrorBaseUrl).join(',') ===
    `${mirrorBaseUrl},${fallbackMirrorBaseUrl}`,
  'manual update prefers primary mirror then fallback mirror without using silent endpoint'
)

// 3. URL 安全白名单校验
assert(
  isSafeGitHubUrl('https://github.com/alice/bilingual-reader/releases/tag/v0.2.0'),
  'allows github.com HTTPS release URL'
)
assert(
  isSafeGitHubUrl('https://objects.githubusercontent.com/github-production-release-asset/123'),
  'allows githubusercontent.com HTTPS asset redirect URL'
)
assert(!isSafeGitHubUrl('http://github.com/alice/bilingual-reader/releases/tag/v0.2.0'), 'rejects non-HTTPS URL')
assert(!isSafeGitHubUrl('https://evil.example.com/app.dmg'), 'rejects third-party host')
assert(!isSafeGitHubUrl('https://user:pass@github.com/alice/bilingual-reader'), 'rejects embedded credentials')

assert(normalizeMirrorBaseUrl(` ${mirrorBaseUrl}/// `) === mirrorBaseUrl, 'normalizes mirror URL and trailing slashes')
assert(normalizeMirrorBaseUrl('https://downloads.example.com/') === 'https://downloads.example.com', 'allows origin root')
for (const invalidBase of [
  '',
  'http://downloads.example.com',
  'https://user:pass@downloads.example.com',
  `${mirrorBaseUrl}?query=test`,
  `${mirrorBaseUrl}#fragment`,
  `${mirrorBaseUrl}/%2e%2e/releases`
]) {
  assert(normalizeMirrorBaseUrl(invalidBase) === '', `rejects invalid mirror base: ${invalidBase}`)
}
assert(isSafeMirrorUrl(`${mirrorBaseUrl}/v0.2.0/app.dmg`, mirrorBaseUrl), 'allows mirror version path')
assert(
  !isSafeMirrorUrl('https://raw.githubusercontent.com/attacker/evil/main/app.dmg', mirrorBaseUrl),
  'mirror trust check rejects cross-origin GitHub URL'
)
assert(isSafeMirrorUrl(`${fallbackMirrorBaseUrl}/v0.2.0/app.dmg`, fallbackMirrorBaseUrl), 'allows fallback mirror version path')
for (const invalidUrl of [
  `${mirrorBaseUrl}-other/app.dmg`,
  'https://downloads.example.com:8443/insitu/releases/app.dmg',
  'https://cdn.example.com/insitu/releases/app.dmg',
  'https://user:pass@downloads.example.com/insitu/releases/app.dmg',
  'http://downloads.example.com/insitu/releases/app.dmg',
  `${mirrorBaseUrl}/v0.2.0/../app.dmg`,
  `${mirrorBaseUrl}/v0.2.0/%2e%2e/app.dmg`,
  `${mirrorBaseUrl}/v0.2.0%2f..%2fapp.dmg`,
  `${mirrorBaseUrl}/v0.2.0/%252e%252e/app.dmg`
]) {
  assert(!isSafeMirrorUrl(invalidUrl, mirrorBaseUrl), `rejects unsafe mirror URL: ${invalidUrl}`)
}

// 4. SemVer 版本号比对与平台资产匹配
assert(compareSemver('v0.10.0', '0.2.0') > 0, 'compares multi-digit minor version numerically')
assert(compareSemver('1.0.0', '0.9.9') > 0, 'compares major version bump')
assert(compareSemver('v0.2.0', '0.2.0') === 0, 'ignores leading v prefix')
assert(compareSemver('0.2.0', '0.2.0-beta.1') > 0, 'stable release beats prerelease')
assert(isNewerVersion('v0.1.0', '0.0.1'), 'detects newer version')
assert(!isNewerVersion('v0.0.1', '0.0.1'), 'same version is not newer')
assert(!isNewerVersion('not-a-semver', '0.1.0'), 'invalid remote version returns false')

const sampleAssets = [
  {
    name: 'insitu-0.2.0-mac-arm64.dmg.blockmap',
    browser_download_url: 'https://github.com/alice/bilingual-reader/releases/download/v0.2.0/insitu-0.2.0-mac-arm64.dmg.blockmap',
    size: 1024
  },
  {
    name: 'insitu-0.2.0-mac-arm64.dmg',
    browser_download_url: 'https://github.com/alice/bilingual-reader/releases/download/v0.2.0/insitu-0.2.0-mac-arm64.dmg',
    size: 98_000_000
  },
  {
    name: 'insitu-0.2.0-mac-x64.dmg',
    browser_download_url: 'https://github.com/alice/bilingual-reader/releases/download/v0.2.0/insitu-0.2.0-mac-x64.dmg',
    size: 102_000_000
  },
  {
    name: 'insitu-0.2.0-win-x64.exe',
    browser_download_url: 'https://github.com/alice/bilingual-reader/releases/download/v0.2.0/insitu-0.2.0-win-x64.exe',
    size: 85_000_000
  },
  {
    name: 'insitu-0.2.0-linux-x86_64.AppImage',
    browser_download_url: 'https://github.com/alice/bilingual-reader/releases/download/v0.2.0/insitu-0.2.0-linux-x86_64.AppImage',
    size: 95_000_000
  }
]
assert(selectReleaseAsset(sampleAssets, 'darwin', 'arm64')?.name === 'insitu-0.2.0-mac-arm64.dmg', 'selects macOS arm64 dmg')
assert(selectReleaseAsset(sampleAssets, 'darwin', 'x64')?.name === 'insitu-0.2.0-mac-x64.dmg', 'selects macOS x64 dmg')
assert(selectReleaseAsset(sampleAssets, 'win32', 'x64')?.name === 'insitu-0.2.0-win-x64.exe', 'selects Windows x64 installer')
assert(selectReleaseAsset(sampleAssets, 'linux', 'x64')?.name === 'insitu-0.2.0-linux-x86_64.AppImage', 'selects Linux x86_64 AppImage')
assert(selectReleaseAsset(sampleAssets, 'linux', 'arm64') === null, 'does not mismatch x64 AppImage onto linux arm64')

const mirrorPayload = {
  version: '0.2.0',
  tagName: 'v0.2.0',
  htmlUrl: websiteUrl,
  assets: [
    { name: 'insitu-0.2.0-mac-arm64.dmg', path: '../other/app.dmg', size: 10 },
    { name: 'insitu-0.2.0-mac-arm64.dmg', path: 'v0.2.0/insitu-0.2.0-mac-arm64.dmg', size: 98_000_000 }
  ]
}
const macMirror = parseMirrorManifest(mirrorPayload, mirrorBaseUrl, 'darwin', 'arm64', websiteUrl)
assert(macMirror?.htmlUrl === websiteUrl, 'mirror release retains trusted website URL')
assert(
  macMirror?.asset?.downloadUrl === `${mirrorBaseUrl}/v0.2.0/insitu-0.2.0-mac-arm64.dmg`,
  'mirror release resolves safe object path'
)
assert(parseGitHubRelease({ tag_name: 'v0.2.0', html_url: 'https://github.com/a/b/releases/tag/v0.2.0', draft: true }) === null, 'skips draft release')

// 5. 文件名清洗、错误截断与三平台安装脚本校验
assert(sanitizeFileName('../../evil/app.dmg') === 'app.dmg', 'strips path traversal from filename')
assert(sanitizeError('   ') === '未知错误', 'blank error falls back cleanly')
assert(sanitizeError('l1\nl2\nl3\nl4\nl5') === 'l3 | l4 | l5', 'keeps last 3 lines joined')
assert(sanitizeError('x'.repeat(400)).endsWith('…'), 'truncates overly long errors')
assert(parseSha256Manifest(`${'a'.repeat(64)}  setup.exe\n`, 'setup.exe') === 'a'.repeat(64), 'parses matching SHA-256 entry')
assert(parseSha256Manifest(`${'a'.repeat(64)}  other.exe\n`, 'setup.exe') === null, 'rejects missing SHA-256 entry')

const macScript = buildMacDmgSwapScript()
assert(
  macScript.startsWith('#!/bin/bash\n') &&
    macScript.includes('hdiutil attach -nobrowse') &&
    macScript.includes('shasum -a 256') &&
    macScript.includes('BACKUP_APP'),
  'macOS DMG swap script includes silent mount, SHA-256 verification and rollback'
)
const linuxScript = buildLinuxAppImageSwapScript()
assert(
  linuxScript.startsWith('#!/bin/bash\n') &&
    linuxScript.includes('sha256sum') &&
    linuxScript.includes('mv -f "$INCOMING" "$TARGET_APPIMAGE"'),
  'Linux AppImage swap script includes SHA-256 verification and atomic rename'
)
const winEnv = {
  LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)'
}
assert(
  resolveWindowsInstallScope('C:\\Users\\Alice\\AppData\\Local\\Programs\\bilingual-reader\\原页.exe', winEnv) ===
    '/currentuser',
  'detects per-user Windows install under LOCALAPPDATA'
)
assert(
  resolveWindowsInstallScope('C:\\Program Files\\bilingual-reader\\原页.exe', winEnv) === '/allusers',
  'detects per-machine Windows install under Program Files'
)
assert(
  resolveWindowsInstallScope('D:\\Apps\\bilingual-reader\\原页.exe', winEnv) === '',
  'leaves custom-drive Windows install scope for NSIS registry detection'
)
assert(
  buildWindowsNsisArgs(true, '/currentuser').join(' ') === '--updated /S /currentuser --force-run',
  'builds Windows NSIS silent relaunch args with --updated and scope'
)
assert(
  buildWindowsNsisArgs(false, '/allusers').join(' ') === '--updated /S /allusers',
  'builds Windows NSIS quit-install args without --force-run'
)
assert(
  buildWindowsNsisArgs(true).join(' ') === '--updated /S --force-run',
  'builds Windows NSIS args without explicit scope when unspecified'
)
if (process.platform !== 'win32') {
  assert(spawnSync('bash', ['-n'], { input: macScript, encoding: 'utf-8' }).status === 0, 'macOS swap script passes bash -n')
  assert(spawnSync('bash', ['-n'], { input: linuxScript, encoding: 'utf-8' }).status === 0, 'Linux swap script passes bash -n')
}

// 6. 端到端渠道隔离、静默下载走静默源、手动下载走官网主源、防篡改复核
const tempDir = mkdtempSync(join(tmpdir(), 'reader-updater-smoke-'))
const prevFetch = globalThis.fetch
const prevChannelEnv = process.env.READER_UPDATE_CHANNEL
const prevRepoEnv = process.env.READER_GITHUB_REPO
const prevMirrorEnv = process.env.READER_UPDATE_MIRROR_URL
const prevFallbackMirrorEnv = process.env.READER_UPDATE_FALLBACK_MIRROR_URL
const prevSilentMirrorEnv = process.env.READER_UPDATE_SILENT_MIRROR_URL
const prevWebsiteEnv = process.env.READER_WEBSITE_URL
const prevUserDataEnv = process.env.READER_TEST_USER_DATA
const prevResourcesPath = process.resourcesPath

async function waitForStatus(targetStatus: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (getUpdateState().status === targetStatus) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`Timed out waiting for status=${targetStatus}, got ${getUpdateState().status}`)
}

try {
  process.env.READER_TEST_USER_DATA = tempDir
  process.resourcesPath = tempDir
  const buildInfoPath = join(tempDir, 'build-info.json')

  const payloadBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03, 0x04])
  const validDigest = createHash('sha256').update(payloadBytes).digest('hex')
  const currentAssetName =
    process.platform === 'darwin'
      ? `insitu-9.9.9-mac-${process.arch}.dmg`
      : process.platform === 'win32'
        ? `insitu-9.9.9-win-${process.arch}.exe`
        : `insitu-9.9.9-linux-${process.arch}.AppImage`
  const websiteAssetName = currentAssetName.replace('9.9.9', '9.10.0')

  const githubApiUrl = 'https://api.github.com/repos/alice/bilingual-reader/releases/latest'
  const githubAssetUrl = `https://github.com/alice/bilingual-reader/releases/download/v9.9.9/${currentAssetName}`

  const mirrorManifestUrl = `${mirrorBaseUrl}/latest.json`
  const mirrorAssetUrl = `${mirrorBaseUrl}/v9.10.0/${websiteAssetName}`
  const mirrorChecksumUrl = `${mirrorBaseUrl}/v9.10.0/SHA256SUMS.txt`

  const fallbackManifestUrl = `${fallbackMirrorBaseUrl}/latest.json`
  const fallbackAssetUrl = `${fallbackMirrorBaseUrl}/v9.10.0/${websiteAssetName}`
  const fallbackChecksumUrl = `${fallbackMirrorBaseUrl}/v9.10.0/SHA256SUMS.txt`

  const silentManifestUrl = `${silentMirrorBaseUrl}/latest.json`
  const silentAssetUrl = `${silentMirrorBaseUrl}/v9.10.0/${websiteAssetName}`
  const silentChecksumUrl = `${silentMirrorBaseUrl}/v9.10.0/SHA256SUMS.txt`

  const requests: string[] = []
  let githubMode: 'up-to-date' | 'fail' | 'newer' = 'up-to-date'
  let mirrorMode: 'ok' | 'http-error' = 'ok'
  let fallbackMirrorMode: 'ok' | 'http-error' = 'ok'
  let silentMirrorMode: 'ok' | 'http-error' | 'stale' | 'intermediate' = 'ok'
  let mirrorDownloadMode: 'ok' | 'missing-checksum' | 'checksum-redirect' | 'asset-redirect' | 'asset-http-error' = 'ok'
  let tamperDownload = false
  let stallSilentDownload = false

  const redirected = (response: Response, url: string): Response => Object.defineProperty(response, 'url', { value: url })

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    requests.push(url)

    const makeManifestResponse = (mode: 'ok' | 'http-error' | 'stale' | 'intermediate') => {
      if (mode === 'http-error') return new Response(null, { status: 503 })
      const ver = mode === 'stale' ? '0.0.1' : mode === 'intermediate' ? '9.9.0' : '9.10.0'
      const tag = `v${ver}`
      const name = currentAssetName.replace('9.9.9', ver)
      return Response.json({
        version: ver,
        tagName: tag,
        htmlUrl: websiteUrl,
        assets: [{ name, path: `${tag}/${name}`, size: payloadBytes.byteLength }]
      })
    }

    if (url === mirrorManifestUrl) return makeManifestResponse(mirrorMode)
    if (url === fallbackManifestUrl) return makeManifestResponse(fallbackMirrorMode)
    if (url === silentManifestUrl) return makeManifestResponse(silentMirrorMode)

    if (url === githubApiUrl) {
      if (githubMode === 'fail') return new Response('service unavailable', { status: 503 })
      if (githubMode === 'up-to-date') {
        return Response.json({
          tag_name: 'v0.0.1',
          name: '原页 v0.0.1',
          html_url: 'https://github.com/alice/bilingual-reader/releases/tag/v0.0.1',
          published_at: '2026-12-19T00:00:00Z',
          body: 'Current release',
          draft: false,
          prerelease: false,
          assets: []
        })
      }
      return Response.json({
        tag_name: 'v9.9.9',
        name: '原页 v9.9.9',
        html_url: 'https://github.com/alice/bilingual-reader/releases/tag/v9.9.9',
        published_at: '2026-12-19T00:00:00Z',
        body: 'GitHub release',
        draft: false,
        prerelease: false,
        assets: [{ name: currentAssetName, browser_download_url: githubAssetUrl, size: payloadBytes.byteLength }]
      })
    }

    if (url.endsWith('/SHA256SUMS.txt')) {
      if (url === mirrorChecksumUrl && mirrorDownloadMode === 'missing-checksum') {
        return new Response(null, { status: 404 })
      }
      const fileName = url.includes('/v9.10.0/') ? websiteAssetName : currentAssetName
      const resp = new Response(`${validDigest}  ${fileName}\n`, { status: 200 })
      return url === mirrorChecksumUrl && mirrorDownloadMode === 'checksum-redirect'
        ? redirected(resp, 'https://cdn.example.com/SHA256SUMS.txt')
        : resp
    }

    if (url === silentAssetUrl && stallSilentDownload) {
      const signal = init?.signal
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(payloadBytes.subarray(0, 2))
          const onAbort = () => {
            try {
              ctrl.error(new Error('ABORTED'))
            } catch {}
          }
          if (signal?.aborted) onAbort()
          else signal?.addEventListener('abort', onAbort, { once: true })
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(payloadBytes.byteLength) }
      })
    }

    if (url === githubAssetUrl || url === mirrorAssetUrl || url === fallbackAssetUrl || url === silentAssetUrl) {
      if (url === mirrorAssetUrl && mirrorDownloadMode === 'asset-http-error') {
        return new Response(null, { status: 503 })
      }
      const bytes = payloadBytes.slice()
      if (tamperDownload) bytes[0] ^= 0xff
      const resp = new Response(bytes, {
        status: 200,
        headers: { 'content-length': String(bytes.byteLength) }
      })
      return url === mirrorAssetUrl
        ? redirected(
            resp,
            mirrorDownloadMode === 'asset-redirect' ? `${mirrorBaseUrl}-other/app` : mirrorAssetUrl
          )
        : resp
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  // === 6A. GitHub Release 渠道测试（仅走 GitHub，不连官网或备用镜像） ===
  delete process.env.READER_UPDATE_MIRROR_URL
  delete process.env.READER_UPDATE_FALLBACK_MIRROR_URL
  delete process.env.READER_UPDATE_SILENT_MIRROR_URL
  delete process.env.READER_WEBSITE_URL
  process.env.READER_UPDATE_CHANNEL = 'github'
  process.env.READER_GITHUB_REPO = 'alice/bilingual-reader'
  writeFileSync(buildInfoPath, JSON.stringify({ version: '0.0.1', updateChannel: 'github', githubRepo: 'alice/bilingual-reader' }))
  saveSettings({ autoUpdateMode: 'manual' })
  syncAutoUpdateMode('manual')

  const ghUpToDate = await checkForUpdates(true)
  assert(ghUpToDate.status === 'up-to-date' && ghUpToDate.build.channel === 'github', 'GitHub channel checks GitHub API')

  githubMode = 'newer'
  requests.length = 0
  const ghChecked = await checkForUpdates(true)
  assert(
    ghChecked.status === 'available' &&
      ghChecked.release?.asset?.name === currentAssetName &&
      requests.every((u) => u.includes('github.com')),
    'GitHub channel never contacts website or fallback mirrors'
  )

  tamperDownload = true
  const ghTampered = await downloadUpdate()
  assert(ghTampered.status === 'failed' && ghTampered.message.includes('完整性校验未通过'), 'rejects tampered GitHub installer')

  tamperDownload = false
  const ghDownloaded = await downloadUpdate()
  assert(
    ghDownloaded.status === 'downloaded' &&
      existsSync(ghDownloaded.downloadedPath) &&
      readFileSync(ghDownloaded.downloadedPath).equals(Buffer.from(payloadBytes)),
    'downloads and verifies GitHub installer cleanly'
  )

  // 落盘后磁盘文件被篡改时，installUpdate 必须拦截并清理
  writeFileSync(ghDownloaded.downloadedPath, new Uint8Array([0x00, 0x01, 0x02]))
  const tamperedBeforeInstall = await installUpdate()
  assert(
    tamperedBeforeInstall.status === 'failed' &&
      tamperedBeforeInstall.message.includes('完整性校验未通过') &&
      !existsSync(ghDownloaded.downloadedPath),
    'installUpdate re-verifies SHA-256 before launching installer and removes tampered file'
  )

  // === 6B. 官网渠道测试（静默走静默源、手动走官网主源、绝不连 GitHub） ===
  delete process.env.READER_UPDATE_CHANNEL
  delete process.env.READER_GITHUB_REPO
  writeFileSync(
    buildInfoPath,
    JSON.stringify({
      version: '0.0.1',
      updateChannel: 'website',
      mirrorBaseUrl,
      fallbackMirrorBaseUrl,
      silentMirrorBaseUrl,
      websiteUrl,
      githubRepo: 'alice/bilingual-reader' // 即使存在也不得使用
    })
  )

  // 1) 后台静默更新：只访问静默更新源，自动静默下载并完成 SHA-256 校验，绝不访问主源或 GitHub
  saveSettings({ autoUpdateMode: 'auto-download' })
  syncAutoUpdateMode('auto-download')
  requests.length = 0
  await checkForUpdates(false)
  await waitForStatus('downloaded')
  assert(
    requests.join(',') === `${silentManifestUrl},${silentChecksumUrl},${silentAssetUrl}`,
    `website silent check+download strictly uses silent mirror (got: ${requests.join(',')})`
  )
  assert(!requests.some((u) => u.includes('github.com') || u.startsWith(mirrorBaseUrl)), 'website silent update never touches GitHub or CDN')
  assert(
    getUpdateState().build.channel === 'website' &&
      getUpdateState().build.githubRepo === '' &&
      readFileSync(getUpdateState().downloadedPath).equals(Buffer.from(payloadBytes)),
    'website silent download saves verified installer without exposing GitHub repo'
  )

  // 2) 仅手动更新模式：后台检查不自动下载；手动检查+手动下载走官网主源，失败切备用源，绝不切 GitHub
  rmSync(getUpdateState().downloadedPath, { force: true })
  saveSettings({ autoUpdateMode: 'manual' })
  syncAutoUpdateMode('manual')
  requests.length = 0
  const manualChecked = await checkForUpdates(true)
  assert(
    manualChecked.status === 'available' && requests.join(',') === mirrorManifestUrl,
    'website manual check hits primary website mirror first'
  )

  // 主源和备用源都 503 时，官网渠道必须直接失败，严禁回落 GitHub！
  mirrorMode = 'http-error'
  fallbackMirrorMode = 'http-error'
  requests.length = 0
  const websiteNoGithubFallback = await checkForUpdates(true)
  assert(
    websiteNoGithubFallback.status === 'failed' &&
      requests.join(',') === `${mirrorManifestUrl},${fallbackManifestUrl}` &&
      !requests.some((u) => u.includes('github.com')),
    'website channel NEVER falls back to GitHub when both website mirrors fail'
  )

  // 单源官网渠道下校验不安全下载场景拦截（缺失校验文件、校验文件跨站重定向、安装包跨站重定向）
  writeFileSync(
    buildInfoPath,
    JSON.stringify({
      version: '0.0.1',
      updateChannel: 'website',
      mirrorBaseUrl,
      websiteUrl
    })
  )
  mirrorMode = 'ok'
  await checkForUpdates(true)
  for (const mode of ['missing-checksum', 'checksum-redirect', 'asset-redirect'] as const) {
    mirrorDownloadMode = mode
    requests.length = 0
    const failed = await downloadUpdate()
    const expectedMsg = mode === 'missing-checksum' ? '安全校验信息' : '跳转异常'
    assert(failed.status === 'failed' && failed.message.includes(expectedMsg), `rejects unsafe website download: ${mode}`)
  }

  // 恢复完整官网双源（主源 + 备用镜像源 + 静默更新源），主源下载 503 → 自动切备用镜像源并校验 SHA-256
  writeFileSync(
    buildInfoPath,
    JSON.stringify({
      version: '0.0.1',
      updateChannel: 'website',
      mirrorBaseUrl,
      fallbackMirrorBaseUrl,
      silentMirrorBaseUrl,
      websiteUrl,
      githubRepo: 'alice/bilingual-reader'
    })
  )
  mirrorMode = 'ok'
  fallbackMirrorMode = 'ok'
  await checkForUpdates(true)
  mirrorDownloadMode = 'asset-http-error'
  requests.length = 0
  const manualFailover = await downloadUpdate()
  assert(
    manualFailover.status === 'downloaded' &&
      requests.join(',') === `${mirrorChecksumUrl},${mirrorAssetUrl},${fallbackChecksumUrl},${fallbackAssetUrl}`,
    'website manual download fails over from primary mirror to fallback mirror with SHA-256 verification'
  )

  // 3) 静默下载进行中，用户手动点击下载 → 中止静默下载并立即切官网主源完成
  rmSync(manualFailover.downloadedPath, { force: true })
  mirrorDownloadMode = 'ok'
  saveSettings({ autoUpdateMode: 'auto-download' })
  syncAutoUpdateMode('auto-download')
  stallSilentDownload = true
  requests.length = 0
  await checkForUpdates(false)
  const silentDeadline = Date.now() + 4000
  while (!requests.includes(silentAssetUrl) && Date.now() < silentDeadline) {
    await new Promise((r) => setTimeout(r, 20))
  }
  assert(
    getUpdateState().status === 'downloading' && getUpdateState().downloadSource === 'silent',
    'silent background download marks downloadSource=silent'
  )
  const preempted = await downloadUpdate()
  stallSilentDownload = false
  assert(
    preempted.status === 'downloaded' &&
      requests.includes(silentAssetUrl) &&
      requests.slice(-2).join(',') === `${mirrorChecksumUrl},${mirrorAssetUrl}`,
    'manual download preempts in-flight silent download and switches to primary website CDN'
  )

  // 4) 后台静默源短暂落后于主源时（含等于当前版本或中间旧版本），后台定时检查不得覆盖或删掉已下载就绪的新版本
  for (const laggingMode of ['stale', 'intermediate'] as const) {
    silentMirrorMode = laggingMode
    requests.length = 0
    const preserved = await checkForUpdates(false)
    assert(
      preserved.status === 'downloaded' &&
        preserved.release?.tagName === 'v9.10.0' &&
        preserved.downloadedPath === preempted.downloadedPath &&
        existsSync(preempted.downloadedPath) &&
        requests.join(',') === silentManifestUrl,
      `background check against lagging silent mirror (${laggingMode}) preserves already-downloaded newer release`
    )
  }
  silentMirrorMode = 'ok'

  // 5) 本地缓存复用与启动后旧安装包清理：同名完整缓存通过 SHA-256 校验后跳过重复下载；损坏缓存则重下
  const cachedInstallerPath = preempted.downloadedPath
  saveSettings({ autoUpdateMode: 'manual' })
  syncAutoUpdateMode('manual')
  mirrorMode = 'http-error'
  fallbackMirrorMode = 'http-error'
  await checkForUpdates(true) // 重置内存状态（不删除磁盘文件）
  mirrorMode = 'ok'
  fallbackMirrorMode = 'ok'
  await checkForUpdates(true)
  requests.length = 0
  const reused = await downloadUpdate()
  assert(
    reused.status === 'downloaded' &&
      reused.downloadedPath === cachedInstallerPath &&
      requests.join(',') === mirrorChecksumUrl,
    `reuses verified on-disk installer without re-downloading binary (got: ${requests.join(',')})`
  )

  // 磁盘缓存被损坏时，不复用并重新下载完整安装包
  writeFileSync(cachedInstallerPath, new Uint8Array([0xde, 0xad, 0xbe, 0xef]))
  mirrorMode = 'http-error'
  fallbackMirrorMode = 'http-error'
  await checkForUpdates(true)
  mirrorMode = 'ok'
  fallbackMirrorMode = 'ok'
  await checkForUpdates(true)
  requests.length = 0
  const redownloaded = await downloadUpdate()
  assert(
    redownloaded.status === 'downloaded' &&
      requests.join(',') === `${mirrorChecksumUrl},${mirrorAssetUrl}` &&
      readFileSync(cachedInstallerPath).equals(Buffer.from(payloadBytes)),
    're-downloads installer when cached file fails SHA-256 verification'
  )

  const updatesCacheRoot = join(tempDir, 'updates-cleanup-test')
  mkdirSync(join(updatesCacheRoot, 'v1.0.0'), { recursive: true })
  mkdirSync(join(updatesCacheRoot, 'v1.0.2'), { recursive: true })
  mkdirSync(join(updatesCacheRoot, 'v1.0.3'), { recursive: true })
  cleanupInstalledUpdateDirs('1.0.2', updatesCacheRoot)
  assert(
    !existsSync(join(updatesCacheRoot, 'v1.0.0')) &&
      !existsSync(join(updatesCacheRoot, 'v1.0.2')) &&
      existsSync(join(updatesCacheRoot, 'v1.0.3')),
    'cleanupInstalledUpdateDirs removes <= currentVersion caches and preserves newer pending installers'
  )
} finally {
  globalThis.fetch = prevFetch
  if (prevChannelEnv === undefined) delete process.env.READER_UPDATE_CHANNEL
  else process.env.READER_UPDATE_CHANNEL = prevChannelEnv
  if (prevRepoEnv === undefined) delete process.env.READER_GITHUB_REPO
  else process.env.READER_GITHUB_REPO = prevRepoEnv
  if (prevMirrorEnv === undefined) delete process.env.READER_UPDATE_MIRROR_URL
  else process.env.READER_UPDATE_MIRROR_URL = prevMirrorEnv
  if (prevFallbackMirrorEnv === undefined) delete process.env.READER_UPDATE_FALLBACK_MIRROR_URL
  else process.env.READER_UPDATE_FALLBACK_MIRROR_URL = prevFallbackMirrorEnv
  if (prevSilentMirrorEnv === undefined) delete process.env.READER_UPDATE_SILENT_MIRROR_URL
  else process.env.READER_UPDATE_SILENT_MIRROR_URL = prevSilentMirrorEnv
  if (prevWebsiteEnv === undefined) delete process.env.READER_WEBSITE_URL
  else process.env.READER_WEBSITE_URL = prevWebsiteEnv
  if (prevUserDataEnv === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserDataEnv
  if (prevResourcesPath === undefined) Reflect.deleteProperty(process, 'resourcesPath')
  else process.resourcesPath = prevResourcesPath
  rmSync(tempDir, { recursive: true, force: true })
}

console.log('\nALL UPDATER SMOKE TESTS PASSED')
