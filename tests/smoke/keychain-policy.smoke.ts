// 冒烟测试：macOS 代码签名与钥匙串策略、use-mock-keychain 启动门控与 API Key 平滑迁移
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import {
  configureMacKeychainPolicy,
  evaluateSystemKeychainAllowed,
  isStableMacCodeSignOutput,
  resetKeychainPolicyCacheForTests,
  resolveMacAppBundlePath
} from '../../src/main/services/keychainPolicy.ts'
import { chat } from '../../src/main/services/llm.ts'
import { getSettings, loadLlmConfig, saveSettings } from '../../src/main/storage/settings.ts'
import { describeKeyStorageMechanism } from '../../src/shared/platform.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

/* ============ 1. macOS .app bundle 路径解析 ============ */
assert(
  resolveMacAppBundlePath('/Applications/原页.app/Contents/MacOS/原页') ===
    '/Applications/原页.app',
  'resolves packaged macOS .app bundle root from execPath'
)
assert(
  resolveMacAppBundlePath('/usr/local/bin/electron') === null,
  'returns null for non-bundle executable path'
)

/* ============ 2. codesign -dv 输出判定 ============ */
const adhocOutput = `
Executable=/Applications/原页.app/Contents/MacOS/原页
Identifier=com.insitu.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=512 flags=0x2(adhoc) hashes=7+7 location=embedded
Signature=adhoc
TeamIdentifier=not set
`
assert(!isStableMacCodeSignOutput(adhocOutput), 'rejects ad-hoc signed macOS bundle')

const unsignedOutput = '/Applications/原页.app: code object is not signed at all'
assert(!isStableMacCodeSignOutput(unsignedOutput), 'rejects unsigned macOS bundle')

const upstreamElectronOutput = `
Identifier=com.github.Electron
Authority=Developer ID Application: GitHub (VEKTX9H2N7)
TeamIdentifier=VEKTX9H2N7
`
assert(
  !isStableMacCodeSignOutput(upstreamElectronOutput),
  'rejects un-resigned upstream Electron bundle identifier'
)

const developerIdOutput = `
Executable=/Applications/原页.app/Contents/MacOS/原页
Identifier=com.insitu.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=600 flags=0x10000(runtime) hashes=8+7 location=embedded
Authority=Developer ID Application: Example Studio (ABCDE12345)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
TeamIdentifier=ABCDE12345
`
assert(isStableMacCodeSignOutput(developerIdOutput), 'accepts Apple Developer ID signed macOS bundle')

const localCertOutput = `
Identifier=com.insitu.app
CodeDirectory v=20400 size=512 flags=0x0(none) hashes=7+7 location=embedded
Authority=Insitu Local Sign
TeamIdentifier=not set
`
assert(isStableMacCodeSignOutput(localCertOutput), 'accepts stable certificate-signed macOS bundle')

/* ============ 3. 跨平台与启动开关策略 ============ */
assert(
  evaluateSystemKeychainAllowed({ platform: 'win32', isPackaged: false }),
  'Windows always allows system safeStorage'
)
assert(
  evaluateSystemKeychainAllowed({ platform: 'linux', isPackaged: false }),
  'Linux always allows system safeStorage'
)
assert(
  !evaluateSystemKeychainAllowed({
    platform: 'darwin',
    isPackaged: false,
    execPath: '/Applications/原页.app/Contents/MacOS/原页'
  }),
  'macOS unpackaged dev runtime disables Keychain to avoid password prompts'
)

const appendedSwitches: string[] = []
const originalAppendSwitch = app.commandLine.appendSwitch
app.commandLine.appendSwitch = (name: string) => {
  appendedSwitches.push(name)
}

try {
  const adhocAllowed = configureMacKeychainPolicy({
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/原页.app/Contents/MacOS/原页',
    inspectCodeSign: () => ({ exitCode: 0, stdout: '', stderr: adhocOutput })
  })
  assert(!adhocAllowed, 'packaged ad-hoc macOS build disables Keychain')
  assert(
    appendedSwitches.length === 1 && appendedSwitches[0] === 'use-mock-keychain',
    'appends use-mock-keychain switch on ad-hoc macOS build'
  )

  const unsignedAllowed = configureMacKeychainPolicy({
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/原页.app/Contents/MacOS/原页',
    inspectCodeSign: () => ({ exitCode: 1, stdout: '', stderr: unsignedOutput })
  })
  assert(!unsignedAllowed, 'packaged unsigned macOS build disables Keychain')
  assert(appendedSwitches.length === 2, 'appends use-mock-keychain switch on unsigned macOS build')

  const signedAllowed = configureMacKeychainPolicy({
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/原页.app/Contents/MacOS/原页',
    inspectCodeSign: () => ({ exitCode: 0, stdout: '', stderr: developerIdOutput })
  })
  assert(signedAllowed, 'packaged Developer ID signed macOS build enables Keychain')
  assert(appendedSwitches.length === 2, 'does not append use-mock-keychain for signed macOS build')

  const winAllowed = configureMacKeychainPolicy({ platform: 'win32', isPackaged: true })
  assert(winAllowed && appendedSwitches.length === 2, 'Windows does not append use-mock-keychain')
} finally {
  app.commandLine.appendSwitch = originalAppendSwitch
  resetKeychainPolicyCacheForTests()
}

/* ============ 4. settings.ts 遗留密文提示与自动升级迁移 ============ */
const prevUserData = process.env.READER_TEST_USER_DATA
const tempUserData = mkdtempSync(join(tmpdir(), 'insitu-keychain-'))
process.env.READER_TEST_USER_DATA = tempUserData

const originalIsEncAvailable = safeStorage.isEncryptionAvailable
const originalEncryptString = safeStorage.encryptString
const originalDecryptString = safeStorage.decryptString
const originalFetch = globalThis.fetch

try {
  // 场景 A：系统加密不可用时遇到旧版 Keychain encryptedKey
  let decryptCalls = 0
  safeStorage.isEncryptionAvailable = () => false
  safeStorage.decryptString = () => {
    decryptCalls++
    throw new Error('should not invoke decryptString when encryption is disabled')
  }

  const settingsFile = join(tempUserData, 'settings.json')
  writeFileSync(
    settingsFile,
    JSON.stringify({
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      encryptedKey: Buffer.from('legacy-keychain-ciphertext').toString('base64')
    }),
    'utf-8'
  )

  const legacyPublic = getSettings()
  assert(
    !legacyPublic.encryptionAvailable && !legacyPublic.keySet && legacyPublic.keyNeedsReentry === true,
    'flags legacy encryptedKey as needing reentry when Keychain/encryption is disabled'
  )

  const legacyLoaded = loadLlmConfig()
  assert(
    legacyLoaded.key === '' && legacyLoaded.keyNeedsReentry === true && decryptCalls === 0,
    'loadLlmConfig reports keyNeedsReentry without calling safeStorage.decryptString'
  )

  // 用户仅改模型不填 key 时，保留原状继续提示需要重填
  const modelOnlySaved = saveSettings({ model: 'deepseek-chat' })
  assert(
    !modelOnlySaved.keySet && modelOnlySaved.keyNeedsReentry === true,
    'updating non-key fields preserves keyNeedsReentry until user enters a new key'
  )

  // 遗留加密密钥存在且加密不可用时：远端接口要求重填密钥，但本地回环接口（如 Ollama）免密钥放行且 UI 不误弹重填警告
  let remoteReentryErr = ''
  try {
    await chat({ messages: [{ role: 'user', content: 'ping' }] })
  } catch (err) {
    remoteReentryErr = err instanceof Error ? err.message : String(err)
  }
  assert(
    remoteReentryErr.includes('AI 模型未配置') && remoteReentryErr.includes('API Key'),
    'remote endpoint throws key reentry error when legacy encryptedKey cannot be decrypted'
  )

  let localAuthHeader: string | null = 'sentinel'
  globalThis.fetch = (async (_url, init) => {
    localAuthHeader = new Headers(init?.headers).get('authorization')
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'ollama-ok' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch

  saveSettings({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' })
  const localReply = await chat({ messages: [{ role: 'user', content: 'ping' }] })
  assert(
    localReply === 'ollama-ok' && localAuthHeader === null,
    'local loopback endpoint succeeds without Authorization even when legacy keyNeedsReentry is true'
  )
  saveSettings({ baseUrl: 'https://api.example.com/v1', model: 'deepseek-chat' })

  // 用户重新填写一次 API Key 后写入 0600 plainKey 并清理旧 encryptedKey
  const reentered = saveSettings({ key: 'sk-local-0600-key' })
  assert(
    reentered.keySet && !reentered.keyNeedsReentry && !reentered.encryptionAvailable,
    'saving new key in fallback mode clears keyNeedsReentry and marks keySet'
  )
  const storedAfterReentry = JSON.parse(readFileSync(settingsFile, 'utf-8')) as Record<string, unknown>
  assert(
    storedAfterReentry.plainKey === 'sk-local-0600-key' && storedAfterReentry.encryptedKey === undefined,
    'persists plainKey and removes stale encryptedKey after reentry'
  )
  if (process.platform !== 'win32') {
    const mode = statSync(settingsFile).mode & 0o777
    assert(mode === 0o600, `settings.json keeps 0600 permission (got 0o${mode.toString(8)})`)
  }
  const plainLoaded = loadLlmConfig()
  assert(
    plainLoaded.key === 'sk-local-0600-key' && !plainLoaded.keyNeedsReentry,
    'loadLlmConfig reads plainKey cleanly in fallback mode'
  )

  // 场景 B：未来升级到正式签名版（或系统加密可用），自动平滑把 plainKey 升级加密为 encryptedKey
  if (process.platform !== 'darwin') {
    safeStorage.isEncryptionAvailable = () => true
    safeStorage.encryptString = (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8')
    safeStorage.decryptString = (buf: Buffer) => {
      const text = buf.toString('utf-8')
      if (!text.startsWith('enc:')) throw new Error('invalid cipher')
      return text.slice(4)
    }

    const upgraded = loadLlmConfig()
    assert(upgraded.key === 'sk-local-0600-key' && !upgraded.keyNeedsReentry, 'returns key seamlessly during encryption upgrade')
    const storedAfterUpgrade = JSON.parse(readFileSync(settingsFile, 'utf-8')) as Record<string, unknown>
    assert(
      typeof storedAfterUpgrade.encryptedKey === 'string' && storedAfterUpgrade.plainKey === undefined,
      'auto-upgrades plainKey to encryptedKey once system encryption becomes available'
    )
    const decryptedAfterUpgrade = loadLlmConfig()
    assert(
      decryptedAfterUpgrade.key === 'sk-local-0600-key',
      'subsequent loadLlmConfig decrypts upgraded encryptedKey cleanly'
    )
  }

  /* ============ 5. 三端文案隔离 ============ */
  const macCopy = describeKeyStorageMechanism('darwin')
  const winCopy = describeKeyStorageMechanism('win32')
  const linuxCopy = describeKeyStorageMechanism('linux')
  assert(
    macCopy.keyReentryNotice.includes('存储方式已更新') &&
      macCopy.fallbackWarning.includes('仅当前用户可读') &&
      !macCopy.fallbackWarning.includes('安全文件') &&
      macCopy.fallbackWarning.includes('明文'),
    'macOS copy explains plaintext 0600 local fallback and key reentry cleanly'
  )
  assert(
    winCopy.fallbackWarning.includes('明文') &&
      !winCopy.keyReentryNotice.includes('macOS') &&
      !winCopy.keyReentryNotice.includes('钥匙串'),
    'Windows fallback copy states plaintext storage and reentry notice avoids macOS terms'
  )
  assert(
    linuxCopy.fallbackWarning.includes('明文') &&
      !linuxCopy.keyReentryNotice.includes('macOS') &&
      !linuxCopy.keyReentryNotice.includes('Keychain'),
    'Linux fallback copy states plaintext storage and reentry notice avoids macOS terms'
  )
} finally {
  globalThis.fetch = originalFetch
  safeStorage.isEncryptionAvailable = originalIsEncAvailable
  safeStorage.encryptString = originalEncryptString
  safeStorage.decryptString = originalDecryptString
  resetKeychainPolicyCacheForTests()
  if (prevUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserData
  rmSync(tempUserData, { recursive: true, force: true })
}

console.log('\nALL KEYCHAIN POLICY SMOKE TESTS PASSED')
