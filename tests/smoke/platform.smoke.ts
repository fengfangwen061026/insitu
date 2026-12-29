// 冒烟测试：macOS / Windows / Linux 三端适配（窗口壳、尺寸缩放、快捷键、文件名清洗、BOM 解析、存储权限与引导文案）
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createPlatformInfo,
  describeKeyStorageMechanism,
  formatPlatformLabel,
  formatReaderLookupHint,
  formatReaderPageJumpHint,
  formatReaderZoomHint,
  getTitleBarThemeColors,
  isPrimaryModifierEvent,
  isSafeExternalUrl,
  sanitizeExportFilename
} from '../../src/shared/platform.ts'
import { clipboard, ipcMain } from 'electron'
import { registerPlatformIpc } from '../../src/main/ipc/platform.ts'
import {
  buildApplicationMenuTemplate,
  buildBrowserWindowOptions,
  computeWindowBounds
} from '../../src/main/services/platformWindow.ts'
import { parseDocument } from '../../src/main/parsers/text.ts'
import * as docstore from '../../src/main/storage/docstore.ts'
import * as settingsStore from '../../src/main/storage/settings.ts'
import {
  buildOnboardingSteps,
  buildReaderTourSteps,
  buildShortcutGroups,
  buildWhatsNewItems
} from '../../src/renderer/src/core/onboarding.ts'
import { ROOT_FOLDER } from '../../src/shared/types.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

/* ============ 1. 平台元数据与主修饰键规则 ============ */
const mac = createPlatformInfo('darwin', 'arm64')
const win = createPlatformInfo('win32', 'x64')
const linux = createPlatformInfo('linux', 'x64')

assert(mac.os === 'darwin' && mac.arch === 'arm64', 'macOS platform metadata accurate')
assert(win.os === 'win32' && win.arch === 'x64', 'Windows platform metadata accurate')
assert(linux.os === 'linux' && linux.arch === 'x64', 'Linux platform metadata accurate')

assert(isPrimaryModifierEvent({ metaKey: true, ctrlKey: false }, 'darwin'), 'macOS treats Cmd as primary modifier')
assert(!isPrimaryModifierEvent({ metaKey: false, ctrlKey: true }, 'darwin'), 'macOS does not treat Ctrl as primary modifier')
assert(isPrimaryModifierEvent({ metaKey: false, ctrlKey: true }, 'win32'), 'Windows treats Ctrl as primary modifier')
assert(!isPrimaryModifierEvent({ metaKey: true, ctrlKey: false }, 'win32'), 'Windows does not treat Win key as primary modifier')
assert(isPrimaryModifierEvent({ metaKey: false, ctrlKey: true }, 'linux'), 'Linux treats Ctrl as primary modifier')

assert(formatPlatformLabel('darwin', 'arm64') === 'macOS · Apple Silicon', 'formats macOS arm64 platform label')
assert(formatPlatformLabel('darwin', 'x64') === 'macOS · Intel', 'formats macOS x64 platform label')
assert(formatPlatformLabel('win32', 'x64') === 'Windows (x64)', 'formats Windows platform label')
assert(formatPlatformLabel('linux', 'x64') === 'Linux (x64)', 'formats Linux platform label')

/* ============ 2. 窗口尺寸自适应（含 Windows 150% DPI 与小屏笔记本） ============ */
const desktop = computeWindowBounds({ width: 1920, height: 1040 })
assert(desktop.width === 1480 && desktop.height === 920 && desktop.minWidth === 960 && desktop.minHeight === 600, 'standard desktop uses 1480x920 with 960x600 min bounds')

const win150Laptop = computeWindowBounds({ width: 1280, height: 672 })
assert(win150Laptop.width <= 1280 && win150Laptop.height <= 672, `Windows 150% DPI laptop workArea respected (${win150Laptop.width}x${win150Laptop.height})`)
assert(win150Laptop.minHeight <= 672, 'minHeight never exceeds Windows 150% DPI workArea')

const tinyScreen = computeWindowBounds({ width: 800, height: 540 })
assert(tinyScreen.width === 800 && tinyScreen.height === 540 && tinyScreen.minWidth === 800 && tinyScreen.minHeight === 540, 'tiny screen clamps both bounds and minimums safely')

/* ============ 3. 三端窗口壳选项与主题配色 ============ */
const macWinOpts = buildBrowserWindowOptions({ platform: 'darwin', preloadPath: '/p/index.js', theme: 'paper' })
assert(macWinOpts.titleBarStyle === 'hiddenInset' && Boolean(macWinOpts.trafficLightPosition), 'macOS uses hiddenInset with trafficLightPosition')
assert(macWinOpts.webPreferences?.sandbox === true, 'renderer runs in sandbox mode')
assert(macWinOpts.webPreferences?.contextIsolation === true, 'renderer context isolation is enabled')
assert(macWinOpts.webPreferences?.nodeIntegration === false, 'renderer Node integration is disabled')
assert(macWinOpts.webPreferences?.webSecurity === true, 'renderer web security is enabled')
assert(macWinOpts.webPreferences?.devTools === false, 'production renderer DevTools are disabled')
assert(!macWinOpts.autoHideMenuBar, 'macOS preserves system menu bar behavior')

const winWinOpts = buildBrowserWindowOptions({ platform: 'win32', preloadPath: 'C:\\p\\index.js', theme: 'ink' })
assert(winWinOpts.titleBarStyle === 'hidden' && Boolean(winWinOpts.titleBarOverlay) && winWinOpts.autoHideMenuBar === undefined, 'Windows uses hidden titlebar with native titleBarOverlay')
assert(winWinOpts.backgroundColor === getTitleBarThemeColors('ink').backgroundColor, 'Windows window background matches Ink dark theme')

const linuxWinOpts = buildBrowserWindowOptions({ platform: 'linux', preloadPath: '/p/index.js', theme: 'sepia' })
assert(linuxWinOpts.titleBarStyle === undefined && linuxWinOpts.titleBarOverlay === undefined && linuxWinOpts.autoHideMenuBar === undefined, 'Linux uses native window frame without auto-hiding the menu bar')

const macMenu = buildApplicationMenuTemplate('darwin', false)
const winMenu = buildApplicationMenuTemplate('win32', false)
const linuxMenu = buildApplicationMenuTemplate('linux', false)
assert(macMenu.length === 4 && macMenu[0].label === '原页', 'macOS application menu includes App/Edit/View/Window')
assert(winMenu.length === 3 && linuxMenu.length === 3, 'Windows/Linux application menus expose localized File/Edit/View shortcuts')
const macViewMenu = macMenu[2].submenu as Array<{ label?: string; accelerator?: string; click?: unknown }>
assert(
  macViewMenu.some((i) => i.label === '放大' && i.accelerator === 'CommandOrControl+=' && typeof i.click === 'function') &&
    macViewMenu.some((i) => i.label === '缩小' && i.accelerator === 'CommandOrControl+-' && typeof i.click === 'function') &&
    macViewMenu.some((i) => i.label === '实际大小' && i.accelerator === 'CommandOrControl+0' && typeof i.click === 'function'),
  'View menu routes zoom accelerators cleanly to renderer/window handler'
)

registerPlatformIpc()
const clipboardListeners = (ipcMain as unknown as { _listeners: Map<string, Array<(...args: unknown[]) => void>> })._listeners
  .get('window:writeClipboard') ?? []
assert(clipboardListeners.length === 1, 'registers clipboard IPC listener with platform IPC')
const clipboardTextBeforeInvalid = clipboard.readText()
clipboardListeners[0]?.({}, 42)
assert(clipboard.readText() === clipboardTextBeforeInvalid, 'ignores non-string clipboard IPC payload')
clipboardListeners[0]?.({}, 'copied text')
assert(clipboard.readText() === 'copied text', 'writes string clipboard IPC payload in main process')

/* ============ 4. 跨平台导出文件名清洗与外链安全校验 ============ */
assert(sanitizeExportFilename('AI: Papers/2026?*<>"|') === 'AI- Papers-2026-', 'replaces Windows/POSIX illegal filename characters')
assert(sanitizeExportFilename('CON') === 'CON_', 'guards Windows reserved device name CON')
assert(sanitizeExportFilename('nul') === 'nul_', 'guards Windows reserved device name nul (case-insensitive)')
assert(sanitizeExportFilename('com1') === 'com1_', 'guards Windows reserved device name COM1')
assert(sanitizeExportFilename('notes...   ') === 'notes', 'strips trailing dots and spaces disallowed on Windows')
assert(sanitizeExportFilename('   ', '全部单词') === '全部单词', 'falls back when filename is blank')

assert(isSafeExternalUrl('https://github.com/example/repo'), 'allows https external links')
assert(isSafeExternalUrl('http://localhost:3000'), 'allows http external links')
assert(!isSafeExternalUrl('file:///etc/passwd'), 'blocks file:// external links')
assert(!isSafeExternalUrl('javascript:alert(1)'), 'blocks javascript: external links')
assert(!isSafeExternalUrl('ms-msdt:/id'), 'blocks custom OS protocol schemes')

/* ============ 5. 平台差异化文案（不向 Windows/Linux 泄漏 macOS 专属术语） ============ */
assert(describeKeyStorageMechanism('darwin').secureLabel.includes('钥匙串'), 'macOS key storage copy mentions system keychain')
assert(describeKeyStorageMechanism('win32').secureLabel.includes('Windows 系统凭据'), 'Windows key storage copy mentions Windows credential storage')
assert(describeKeyStorageMechanism('linux').secureLabel.includes('密钥环'), 'Linux key storage copy mentions keyring')

assert(formatReaderLookupHint('darwin').includes('Force Click'), 'macOS lookup hint includes Force Click')
assert(!formatReaderLookupHint('win32').includes('Force Click') && formatReaderLookupHint('win32').includes('Alt+单击'), 'Windows lookup hint uses Alt+Click without Force Click')
assert(!formatReaderLookupHint('linux').includes('Force Click') && formatReaderLookupHint('linux').includes('Alt+单击'), 'Linux lookup hint uses Alt+Click without Force Click')
assert(formatReaderZoomHint('darwin').includes('⌘') && formatReaderZoomHint('darwin').includes('双指捏合'), 'macOS zoom hint mentions Cmd and trackpad pinch')
assert(!formatReaderZoomHint('win32').includes('⌘') && formatReaderZoomHint('win32').includes('Ctrl'), 'Windows zoom hint uses Ctrl without macOS symbols')
assert(!formatReaderZoomHint('linux').includes('⌘') && formatReaderZoomHint('linux').includes('Ctrl'), 'Linux zoom hint uses Ctrl without macOS symbols')
assert(formatReaderPageJumpHint('darwin') === '⌘G', 'macOS page jump hint uses ⌘G')
assert(formatReaderPageJumpHint('win32') === 'Ctrl+G', 'Windows page jump hint uses Ctrl+G')
assert(formatReaderPageJumpHint('linux') === 'Ctrl+G', 'Linux page jump hint uses Ctrl+G')

const winCopyJson = JSON.stringify([
  buildOnboardingSteps('win32'),
  buildReaderTourSteps('win32'),
  buildWhatsNewItems('win32'),
  buildShortcutGroups('win32')
])
const linuxCopyJson = JSON.stringify([
  buildOnboardingSteps('linux'),
  buildReaderTourSteps('linux'),
  buildWhatsNewItems('linux'),
  buildShortcutGroups('linux')
])
assert(
  !winCopyJson.includes('Force Click') &&
    !winCopyJson.includes('Keychain') &&
    !winCopyJson.includes('Cmd') &&
    !winCopyJson.includes('⌘'),
  'Windows onboarding, reader tour, whats-new, and shortcut copy contain zero macOS-only terms'
)
assert(
  !linuxCopyJson.includes('Force Click') &&
    !linuxCopyJson.includes('Keychain') &&
    !linuxCopyJson.includes('Cmd') &&
    !linuxCopyJson.includes('⌘'),
  'Linux onboarding, reader tour, whats-new, and shortcut copy contain zero macOS-only terms'
)
assert(winCopyJson.includes('Ctrl') && winCopyJson.includes('Windows 系统凭据'), 'Windows onboarding copy uses Windows terms')
assert(linuxCopyJson.includes('Ctrl') && linuxCopyJson.includes('密钥环'), 'Linux onboarding copy uses Linux terms')

/* ============ 6. Windows UTF-8 BOM + CRLF 文本解析 & 反斜杠路径格式识别 ============ */
const bomDoc = parseDocument(
  '\uFEFF# Windows Notes\r\n\r\nFirst paragraph from Notepad with UTF-8 BOM and CRLF line endings.\r\n\r\nSecond independent paragraph long enough to stay separate after parsing.',
  'C:\\Users\\alice.smith\\Documents\\notes.md'
)
assert(bomDoc.title === 'Windows Notes', `parses heading title cleanly after UTF-8 BOM (got: ${bomDoc.title})`)
assert(bomDoc.paragraphs.length === 3 && bomDoc.paragraphs[0] === '# Windows Notes', 'preserves paragraphs cleanly with BOM and CRLF')

const prevUserData = process.env.READER_TEST_USER_DATA
const freshRoot = mkdtempSync(join(tmpdir(), 'bilingual-reader-platform-'))
const nestedUserData = join(freshRoot, 'nested-user-data')
process.env.READER_TEST_USER_DATA = nestedUserData

try {
  // 首次在不存在的 userData 目录保存设置时自动创建父目录并限制 POSIX 权限为 0600
  const saved = settingsStore.saveSettings({ baseUrl: 'https://api.example.com/v1', model: 'gpt-4o-mini', key: 'sk-test-secret' })
  assert(saved.keySet && saved.baseUrl === 'https://api.example.com/v1', 'saveSettings auto-creates missing userData directory')
  if (process.platform !== 'win32') {
    const mode = statSync(join(nestedUserData, 'settings.json')).mode & 0o777
    assert(mode === 0o600, `settings.json restricted to 0600 on POSIX (got 0o${mode.toString(8)})`)
  }

  // Windows 反斜杠路径且父目录带点号时不会误判文件扩展名
  docstore.saveDoc({
    id: 'doc_win_path',
    title: 'README',
    name: 'README',
    sourcePath: 'C:\\Users\\alice.smith\\Papers\\README',
    folderId: ROOT_FOLDER,
    sourceFormat: undefined as unknown as 'txt',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: '',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 0,
    translatedCount: 0,
    translationStatus: 'done',
    pairs: []
  })
  const loadedNoExt = docstore.getDoc('doc_win_path')
  assert(loadedNoExt?.sourceFormat === 'txt', `Windows extensionless path under dotted folder falls back to txt (got ${loadedNoExt?.sourceFormat})`)

  docstore.saveDoc({
    id: 'doc_win_pdf',
    title: 'Paper',
    name: 'paper.pdf',
    sourcePath: 'D:\\Research.2026\\paper.PDF',
    folderId: ROOT_FOLDER,
    sourceFormat: undefined as unknown as 'pdf',
    direction: 'en-zh',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pct: 0,
    lastParaIdx: 0,
    lastParaId: '',
    offsetRatio: 0,
    readMask: [],
    profile: null,
    pairsCount: 0,
    translatedCount: 0,
    translationStatus: 'done',
    pairs: []
  })
  const loadedPdf = docstore.getDoc('doc_win_pdf')
  assert(loadedPdf?.sourceFormat === 'pdf', `Windows backslash uppercase .PDF path normalized to pdf (got ${loadedPdf?.sourceFormat})`)
} finally {
  if (prevUserData === undefined) delete process.env.READER_TEST_USER_DATA
  else process.env.READER_TEST_USER_DATA = prevUserData
  rmSync(freshRoot, { recursive: true, force: true })
}

console.log('\nALL PLATFORM SMOKE TESTS PASSED')
