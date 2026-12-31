// 冒烟测试：设置页多子页面注册表、前端偏好规范化、主进程设置持久化与服务联动
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmpRoot = mkdtempSync(join(tmpdir(), 'reader-settings-smoke-'))
process.env.READER_TEST_USER_DATA = join(tmpRoot, 'userdata')

import { nativeTheme } from 'electron'
import { ICON_REGISTRY } from '../../src/renderer/src/components/icons/index.ts'
import {
  DEFAULT_AUTO_UPDATE_MODE,
  DEFAULT_LLM_TIMEOUT_SEC,
  DEFAULT_OCR_MODE,
  DEFAULT_PHONETIC_PREFERENCE,
  DEFAULT_TRANSLATE_CONCURRENCY,
  DEFAULT_TRANSLATE_STYLE,
  MAX_CUSTOM_PROMPT_CHARS,
  normalizeAutoUpdateMode,
  normalizeCustomPrompt,
  normalizeLlmTimeoutSec,
  normalizeOcrMode,
  normalizePhoneticPreference,
  normalizeTranslateStyle
} from '../../src/shared/ipc.ts'
import { buildSelectionAskMessages, resolveSelectionContext } from '../../src/shared/selectionAsk.ts'
import { EMPTY_PROFILE, type DocData } from '../../src/shared/types.ts'
import {
  DEFAULT_SETTINGS_PAGE,
  getGroupedSettingsPages,
  getLlmNavBadge,
  getNextSettingsPageId,
  isLocalLlmBaseUrl,
  getSettingsPageMeta,
  getUpdaterNavBadge,
  LLM_PROVIDER_PRESETS,
  SETTINGS_GROUPS,
  SETTINGS_PAGES
} from '../../src/renderer/src/core/settings.ts'
import {
  normalizePreferences,
  PREFERENCE_DEFAULTS,
  resolveEffectiveTheme,
  resolveInitialPdfViewMode
} from '../../src/renderer/src/core/preferences.ts'
import {
  getAssistantBehavior,
  getAutoUpdateMode,
  getOcrMode,
  getPhoneticPreference,
  getSettings,
  getTranslationBehavior,
  loadLlmConfig,
  saveSettings
} from '../../src/main/storage/settings.ts'
import * as docstore from '../../src/main/storage/docstore.ts'
import { selectPagesForOcr } from '../../src/main/parsers/pdf.ts'
import { applyWindowTheme } from '../../src/main/services/platformWindow.ts'
import { buildSystemPrompt } from '../../src/main/services/assistant/protocol.ts'
import { chat, resolveTranslationStyleInstruction, translateParagraph } from '../../src/main/services/llm.ts'
import { lookupWord } from '../../src/main/services/lookup.ts'
import { continueTranslation, importFile } from '../../src/main/services/importer.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    rmSync(tmpRoot, { recursive: true, force: true })
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const origFetch = globalThis.fetch

try {
  /* ============ 1. 子页面、分组与服务商预设完整性 ============ */

  assert(SETTINGS_GROUPS.length >= 2, 'defines grouped navigation sections')
  assert(SETTINGS_PAGES.length >= 6, 'defines dedicated settings subpages including reading')

  const groupIds = new Set(SETTINGS_GROUPS.map((g) => g.id))
  assert(groupIds.size === SETTINGS_GROUPS.length, 'group IDs are unique')

  const pageIds = new Set(SETTINGS_PAGES.map((p) => p.id))
  assert(pageIds.size === SETTINGS_PAGES.length, 'page IDs are unique')
  assert(pageIds.has(DEFAULT_SETTINGS_PAGE), 'default settings page is registered')
  assert(pageIds.has('reading'), 'reading settings subpage is registered')

  assert(LLM_PROVIDER_PRESETS.length === 9, 'defines 9 quick LLM provider presets')
  const presetIds = new Set(LLM_PROVIDER_PRESETS.map((p) => p.id))
  assert(
    presetIds.size === LLM_PROVIDER_PRESETS.length &&
      presetIds.has('kimi') &&
      presetIds.has('qwen') &&
      presetIds.has('lmstudio'),
    'provider presets include unique kimi, qwen and lmstudio entries'
  )
  for (const preset of LLM_PROVIDER_PRESETS) {
    assert(
      preset.label.trim().length > 0 &&
        /^https?:\/\//.test(preset.baseUrl) &&
        preset.model.trim().length > 0,
      `provider preset "${preset.id}" has valid label, baseUrl and model`
    )
  }

  for (const page of SETTINGS_PAGES) {
    assert(groupIds.has(page.group), `page "${page.id}" belongs to a known group`)
    assert(
      page.navLabel.trim().length > 0 &&
        page.title.trim().length > 0 &&
        page.subtitle.trim().length > 0 &&
        page.description.trim().length > 0,
      `page "${page.id}" has non-empty labels and copy`
    )
    assert(
      page.icon in ICON_REGISTRY,
      `page "${page.id}" icon "${page.icon}" exists in ICON_REGISTRY`
    )
    assert(getSettingsPageMeta(page.id).id === page.id, `getSettingsPageMeta resolves "${page.id}"`)
  }

  /* ============ 2. 分组聚合、键盘循环切换与徽标 ============ */

  const grouped = getGroupedSettingsPages()
  const flattenedFromGroups = grouped.flatMap((entry) => entry.pages.map((p) => p.id))
  assert(
    flattenedFromGroups.length === SETTINGS_PAGES.length &&
      new Set(flattenedFromGroups).size === SETTINGS_PAGES.length,
    'grouped pages cover every registered subpage exactly once'
  )

  const firstId = SETTINGS_PAGES[0].id
  const lastId = SETTINGS_PAGES[SETTINGS_PAGES.length - 1].id
  assert(
    getNextSettingsPageId(firstId, 1) === SETTINGS_PAGES[1].id,
    'getNextSettingsPageId advances forward'
  )
  assert(
    getNextSettingsPageId(lastId, 1) === firstId,
    'getNextSettingsPageId wraps from last to first'
  )
  assert(
    getNextSettingsPageId(firstId, -1) === lastId,
    'getNextSettingsPageId wraps from first to last'
  )

  assert(getLlmNavBadge(null).tone === 'neutral', 'LLM badge is neutral while loading')
  assert(
    getLlmNavBadge({ baseUrl: '', model: '', keySet: false }).text === '待配置',
    'LLM badge reports unconfigured state'
  )
  assert(
    getLlmNavBadge({ baseUrl: 'https://api.example.com/v1', model: '', keySet: true }).text === '待完善',
    'LLM badge reports partial configuration'
  )
  const readyBadge = getLlmNavBadge({
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    keySet: true
  })
  assert(readyBadge.text === '已就绪' && readyBadge.tone === 'ok', 'LLM badge reports ready state')
  assert(isLocalLlmBaseUrl('http://localhost:11434/v1'), 'localhost LLM endpoint is local')
  assert(isLocalLlmBaseUrl('http://127.0.0.1:11434/v1'), 'IPv4 loopback LLM endpoint is local')
  assert(isLocalLlmBaseUrl('http://127.0.0.1:1234/v1') === true, 'LM Studio local endpoint is local')
  assert(isLocalLlmBaseUrl('http://[::1]:11434/v1'), 'IPv6 loopback LLM endpoint is local')
  assert(!isLocalLlmBaseUrl('https://api.example.com/v1'), 'remote LLM endpoint is not local')
  assert(
    getLlmNavBadge({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keySet: false }).text === '已就绪',
    'LLM badge reports local endpoint ready without an API key'
  )

  assert(getUpdaterNavBadge('available', '0.0.1').tone === 'accent', 'updater badge highlights available release')
  assert(getUpdaterNavBadge('updating', '0.0.1').text === '更新中', 'updater badge supports in-app updating status')
  assert(getUpdaterNavBadge('downloading', '0.0.1').text === '更新中', 'updater badge supports downloading status')
  assert(getUpdaterNavBadge('installing', '0.0.1').text === '安装中', 'updater badge supports installing status')
  assert(getUpdaterNavBadge('downloaded', '0.0.1').tone === 'ok', 'updater badge supports downloaded status')
  assert(getUpdaterNavBadge('failed', '0.0.1').tone === 'danger', 'updater badge highlights failure')
  assert(getUpdaterNavBadge('idle', '0.0.1').text === 'v0.0.1', 'updater badge shows version when idle')
  assert(getUpdaterNavBadge('up-to-date', '').text === '最新', 'updater badge falls back cleanly without version')

  /* ============ 3. 模板渲染与深链接接线静态校验 ============ */

  const settingsViewSource = readFileSync(
    join(process.cwd(), 'src', 'renderer', 'src', 'views', 'SettingsView.vue'),
    'utf-8'
  )
  for (const page of SETTINGS_PAGES) {
    assert(
      settingsViewSource.includes(`activePage === '${page.id}'`),
      `SettingsView.vue renders subpage branch for "${page.id}"`
    )
  }
  assert(
    settingsViewSource.includes('<UpdaterSettingsCard'),
    'SettingsView.vue mounts UpdaterSettingsCard inside updates subpage'
  )
  const deepLinkFiles = [
    join(process.cwd(), 'src', 'renderer', 'src', 'components', 'assistant', 'AssistantPanel.vue'),
    join(process.cwd(), 'src', 'renderer', 'src', 'views', 'ReaderView.vue'),
    join(process.cwd(), 'src', 'renderer', 'src', 'components', 'UpdaterHeaderButton.vue'),
    join(process.cwd(), 'src', 'renderer', 'src', 'stores', 'onboarding.ts')
  ]

  for (const filePath of deepLinkFiles) {
    const source = readFileSync(filePath, 'utf-8')
    const targets = [...source.matchAll(/openSettingsPage\((?:[^?)\n]+ \? )?'([^']+)'(?: : '([^']+)')?\)/g)]
      .flatMap(([, first, second]) => second ? [first, second] : [first])
    assert(targets.length > 0, `${filePath.split('/').pop()} deep-links into a settings subpage`)
    for (const target of targets) {
      assert(
        pageIds.has(target as (typeof SETTINGS_PAGES)[number]['id']),
        `deep-link target "${target}" in ${filePath.split('/').pop()} is a valid page id`
      )
    }
  }

  /* ============ 4. 渲染端偏好规范化与解析（主题随系统 / PDF 视图） ============ */

  const normalizedEmpty = normalizePreferences(null)
  assert(
    normalizedEmpty.theme === PREFERENCE_DEFAULTS.theme &&
      normalizedEmpty.followSystemTheme === false &&
      normalizedEmpty.pdfDarkMode === 'off' &&
      normalizedEmpty.readerWidth === 'normal' &&
      normalizedEmpty.defaultPdfViewMode === 'dual' &&
      normalizedEmpty.dualSyncScroll === true &&
      normalizedEmpty.dualSyncZoom === true &&
      normalizedEmpty.autoAddVocab === true &&
      normalizedEmpty.lookupStrategy === 'local-first' &&
      normalizedEmpty.dblClickLookup === true &&
      normalizedEmpty.selectionBarEnabled === true &&
      normalizedEmpty.defaultAssistantMode === 'qa' &&
      normalizedEmpty.tutorThinking === false,
    'normalizePreferences returns clean defaults on null input'
  )

  const normalizedCustom = normalizePreferences({
    theme: 'sepia',
    followSystemTheme: true,
    systemLightTheme: 'sepia',
    pdfDarkMode: 'invert',
    readerWidth: 'wide',
    defaultPdfViewMode: 'last',
    lastPdfViewMode: 'inplace',
    dualSyncScroll: false,
    dualSyncZoom: false,
    autoAddVocab: false,
    lookupStrategy: 'llm-first',
    dblClickLookup: false,
    selectionBarEnabled: false,
    defaultAssistantMode: 'tutor',
    tutorThinking: true
  })
  assert(
    normalizedCustom.followSystemTheme === true &&
      normalizedCustom.pdfDarkMode === 'invert' &&
      normalizedCustom.readerWidth === 'wide' &&
      normalizedCustom.defaultPdfViewMode === 'last' &&
      normalizedCustom.lastPdfViewMode === 'inplace' &&
      normalizedCustom.dualSyncScroll === false &&
      normalizedCustom.dualSyncZoom === false &&
      normalizedCustom.autoAddVocab === false &&
      normalizedCustom.lookupStrategy === 'llm-first' &&
      normalizedCustom.dblClickLookup === false &&
      normalizedCustom.selectionBarEnabled === false &&
      normalizedCustom.defaultAssistantMode === 'tutor' &&
      normalizedCustom.tutorThinking === true,
    'normalizePreferences preserves valid custom preference values'
  )

  assert(
    resolveEffectiveTheme('paper', false, 'paper', true) === 'paper',
    'manual theme ignores system dark mode when followSystemTheme is false'
  )
  assert(
    resolveEffectiveTheme('paper', true, 'sepia', false) === 'sepia',
    'followSystemTheme uses chosen light paper when system is light'
  )
  assert(
    resolveEffectiveTheme('paper', true, 'sepia', true) === 'ink',
    'followSystemTheme switches to ink when system is dark'
  )

  assert(
    resolveInitialPdfViewMode('inplace', 'orig') === 'inplace',
    'explicit defaultPdfViewMode overrides lastPdfViewMode'
  )
  assert(
    resolveInitialPdfViewMode('last', 'orig') === 'orig',
    'defaultPdfViewMode "last" restores lastPdfViewMode'
  )

  applyWindowTheme('ink', true)
  assert(nativeTheme.themeSource === 'system', 'applyWindowTheme sets nativeTheme to system when followSystem is true')
  applyWindowTheme('ink', false)
  assert(nativeTheme.themeSource === 'dark', 'applyWindowTheme locks nativeTheme to dark when followSystem is false')

  /* ============ 5. 主进程设置规范化、持久化与保留密钥重置 ============ */

  assert(
    normalizeLlmTimeoutSec(undefined) === DEFAULT_LLM_TIMEOUT_SEC &&
      normalizeLlmTimeoutSec(5) === 30 &&
      normalizeLlmTimeoutSec(999) === 300,
    'normalizeLlmTimeoutSec clamps bounds to [30, 300]'
  )
  assert(
    normalizeTranslateStyle('natural') === 'natural' &&
      normalizeTranslateStyle('concise') === 'concise' &&
      normalizeTranslateStyle('unknown') === DEFAULT_TRANSLATE_STYLE,
    'normalizeTranslateStyle validates enum cleanly'
  )
  assert(
    normalizePhoneticPreference('uk') === 'uk' &&
      normalizePhoneticPreference('other') === DEFAULT_PHONETIC_PREFERENCE,
    'normalizePhoneticPreference validates enum cleanly'
  )
  assert(
    normalizeOcrMode('scanned-only') === 'scanned-only' &&
      normalizeOcrMode('off') === 'off' &&
      normalizeOcrMode('bad') === DEFAULT_OCR_MODE,
    'normalizeOcrMode validates enum cleanly'
  )
  assert(
    normalizeAutoUpdateMode('auto-install') === 'auto-install' &&
      normalizeAutoUpdateMode('auto-download') === 'auto-download' &&
      normalizeAutoUpdateMode('manual') === 'manual' &&
      normalizeAutoUpdateMode('invalid') === DEFAULT_AUTO_UPDATE_MODE,
    'normalizeAutoUpdateMode validates enum cleanly'
  )
  assert(
    normalizeCustomPrompt('  hello  ') === 'hello' &&
      normalizeCustomPrompt('x'.repeat(MAX_CUSTOM_PROMPT_CHARS + 50)).length === MAX_CUSTOM_PROMPT_CHARS,
    'normalizeCustomPrompt trims and caps length'
  )

  const initialSettings = getSettings()
  assert(
    initialSettings.translateStyle === DEFAULT_TRANSLATE_STYLE &&
      initialSettings.llmTimeoutSec === DEFAULT_LLM_TIMEOUT_SEC &&
      initialSettings.autoTranslateOnImport === true &&
      initialSettings.phoneticPreference === DEFAULT_PHONETIC_PREFERENCE &&
      initialSettings.ocrMode === DEFAULT_OCR_MODE &&
      initialSettings.autoUpdateMode === DEFAULT_AUTO_UPDATE_MODE,
    'getSettings returns expected defaults for all new fields'
  )

  saveSettings({
    baseUrl: 'https://api.example.com/v1',
    model: 'main-model',
    key: 'sk-test-secret',
    translateConcurrency: 6,
    translateModel: 'fast-translate-model',
    assistantModel: 'strong-assistant-model',
    llmTimeoutSec: 180,
    translateStyle: 'natural',
    translateCustomPrompt: '保留 API 与 SDK 英文原词',
    autoTranslateOnImport: false,
    phoneticPreference: 'uk',
    assistantCustomPrompt: '回答先给结论再展开',
    ocrMode: 'scanned-only',
    autoUpdateMode: 'auto-install'
  })

  const customSaved = getSettings()
  assert(
    customSaved.translateModel === 'fast-translate-model' &&
      customSaved.assistantModel === 'strong-assistant-model' &&
      customSaved.llmTimeoutSec === 180 &&
      customSaved.translateStyle === 'natural' &&
      customSaved.translateCustomPrompt === '保留 API 与 SDK 英文原词' &&
      customSaved.autoTranslateOnImport === false &&
      customSaved.phoneticPreference === 'uk' &&
      customSaved.assistantCustomPrompt === '回答先给结论再展开' &&
      customSaved.ocrMode === 'scanned-only' &&
      customSaved.autoUpdateMode === 'auto-install' &&
      loadLlmConfig().timeoutMs === 180_000 &&
      getTranslationBehavior().model === 'fast-translate-model' &&
      getAssistantBehavior().model === 'strong-assistant-model' &&
      getPhoneticPreference() === 'uk' &&
      getOcrMode() === 'scanned-only' &&
      getAutoUpdateMode() === 'auto-install',
    'all new main-process settings persist and hydrate service accessors'
  )

  /* ============ 6. 业务服务联动验证（翻译风格/专用模型、音标、伴读指令、OCR 策略、关闭自动翻译） ============ */

  const academicRule = resolveTranslationStyleInstruction('academic')
  const naturalRule = resolveTranslationStyleInstruction('natural')
  const conciseRule = resolveTranslationStyleInstruction('concise')
  assert(
    academicRule !== naturalRule && naturalRule !== conciseRule && academicRule !== conciseRule,
    'each translateStyle produces a distinct prompt instruction'
  )

  let lastPayload: { model?: string; messages?: { role: string; content: string }[] } | null = null
  let lastAuthorization: string | null = null
  globalThis.fetch = (async (_url, init) => {
    lastAuthorization = new Headers(init?.headers).get('authorization')
    lastPayload = JSON.parse(String(init?.body ?? '{}')) as {
      model?: string
      messages?: { role: string; content: string }[]
    }
    const sys = lastPayload.messages?.[0]?.content ?? ''
    if (sys.includes('学术词典助手')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ phon: '/ˈkɜː.nəl/', pos: 'n.', def: '核心；内核', eg: 'The kernel manages memory.' }) } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '测试译文。' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch

  await translateParagraph('The API manages SDK lifecycle cleanly.', EMPTY_PROFILE)
  const translateReq = lastPayload as { model?: string; messages?: { role: string; content: string }[] } | null
  assert(
    translateReq?.model === 'fast-translate-model',
    'translateParagraph applies translateModel override'
  )
  assert(
    (translateReq?.messages?.[0]?.content ?? '').includes(naturalRule) &&
      (translateReq?.messages?.[0]?.content ?? '').includes('保留 API 与 SDK 英文原词'),
    'translateParagraph injects configured translateStyle and translateCustomPrompt'
  )

  await lookupWord('kernel', { docTitle: 'OS Notes', domain: '计算机', terms: [], sentence: 'The kernel manages memory.' })
  const lookupReq = lastPayload as { model?: string; messages?: { role: string; content: string }[] } | null
  assert(
    lookupReq?.model === 'main-model' &&
      (lookupReq?.messages?.[0]?.content ?? '').includes('英式音标'),
    'lookupWord uses main model and configured UK phonetic preference'
  )

  saveSettings({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', key: '' })
  await chat({ messages: [{ role: 'user', content: 'hello' }] })
  assert(lastAuthorization === null, 'local LLM request omits Authorization without an API key')
  saveSettings({ baseUrl: 'https://api.example.com/v1', model: 'main-model', key: 'sk-test-secret' })

  const assistantSys = buildSystemPrompt({ type: 'all' }, 'qa', 'CTX', '', '回答先给结论再展开')
  assert(
    assistantSys.includes('【用户补充要求】') && assistantSys.includes('回答先给结论再展开'),
    'assistant system prompt appends assistantCustomPrompt'
  )

  const sampleDoc: DocData = {
    id: 'doc_prompt_test',
    title: 'Sample',
    name: 'sample.md',
    sourcePath: '/tmp/sample.md',
    folderId: 'root',
    sourceFormat: 'md',
    direction: 'en-zh',
    createdAt: 1,
    updatedAt: 1,
    pct: 0,
    lastParaIdx: 0,
    lastParaId: 'p0',
    offsetRatio: 0,
    readMask: [],
    profile: EMPTY_PROFILE,
    pairsCount: 1,
    translatedCount: 1,
    translationStatus: 'done',
    pairs: [{ id: 'p0', en: 'Hello world.', zh: '你好世界。', zhStatus: 'done' }]
  }
  const selCtx = resolveSelectionContext(sampleDoc, { selectedText: 'Hello', paraIdx: 0 })
  const selMsgs = buildSelectionAskMessages(selCtx, [{ role: 'user', content: '解释' }], '多举代码例子')
  assert(
    selMsgs[0].content.includes('【用户补充要求】') && selMsgs[0].content.includes('多举代码例子'),
    'selectionAsk system prompt appends assistantCustomPrompt'
  )

  // OCR 策略过滤
  const mockPages = [
    { page: 1, frags: [{ text: 'hello' }], hasImage: false },
    { page: 2, frags: [{ text: 'diagram title' }], hasImage: true },
    { page: 3, frags: [], hasImage: true }
  ]
  assert(
    selectPagesForOcr(mockPages, 'auto').map((p) => p.page).join(',') === '2,3',
    'ocrMode "auto" selects scanned and image-bearing pages'
  )
  assert(
    selectPagesForOcr(mockPages, 'scanned-only').map((p) => p.page).join(',') === '3',
    'ocrMode "scanned-only" selects only pages without text layer'
  )
  assert(
    selectPagesForOcr(mockPages, 'off').length === 0,
    'ocrMode "off" skips all pages'
  )

  // 关闭“导入时自动开始翻译”：导入阶段 0 次 LLM 调用，后续手动续翻再自动补齐定位与译文
  const skipFile = join(tmpRoot, 'skip-auto-translate.md')
  writeFileSync(
    skipFile,
    'First paragraph for manual translation trigger.\n\nSecond paragraph for manual translation trigger.',
    'utf-8'
  )
  let llmCalls = 0
  globalThis.fetch = (async (_url, init) => {
    llmCalls++
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages?: { role: string; content: string }[]
    }
    const sys = body.messages?.[0]?.content ?? ''
    if (sys.includes('文档分析助手')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ title: 'Manual', domain: '测试', summary: '简介', audience: '读者', style: '文档', keyTerms: [], outline: [] }) } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ paragraphs: [{ id: 1, sentences: ['第一段译文。'] }, { id: 2, sentences: ['第二段译文。'] }] }) } }]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch

  const importedMeta = await importFile(skipFile, 'root', { background: true })
  assert(
    importedMeta.translationStatus === 'pending' && importedMeta.translatedCount === 0 && llmCalls === 0,
    'autoTranslateOnImport=false imports document as pending without invoking LLM'
  )

  await continueTranslation(importedMeta.id)
  const afterManual = docstore.getDoc(importedMeta.id)!
  assert(
    afterManual.translationStatus === 'done' &&
      afterManual.translatedCount === 2 &&
      afterManual.profile?.domain === '测试',
    'manual continueTranslation generates missing profile and translates pending doc'
  )

  // 恢复默认偏好（保留 baseUrl / model / key）
  const resetSaved = saveSettings({
    translateConcurrency: DEFAULT_TRANSLATE_CONCURRENCY,
    translateModel: '',
    assistantModel: '',
    llmTimeoutSec: DEFAULT_LLM_TIMEOUT_SEC,
    translateStyle: DEFAULT_TRANSLATE_STYLE,
    translateCustomPrompt: '',
    autoTranslateOnImport: true,
    phoneticPreference: DEFAULT_PHONETIC_PREFERENCE,
    assistantCustomPrompt: '',
    ocrMode: DEFAULT_OCR_MODE
  })
  assert(
    resetSaved.baseUrl === 'https://api.example.com/v1' &&
      resetSaved.model === 'main-model' &&
      resetSaved.keySet === true &&
      loadLlmConfig().key === 'sk-test-secret' &&
      resetSaved.translateStyle === DEFAULT_TRANSLATE_STYLE &&
      resetSaved.ocrMode === DEFAULT_OCR_MODE &&
      resetSaved.autoTranslateOnImport === true,
    'resetting preference settings preserves baseUrl, model and API key'
  )

  console.log('\nALL SETTINGS SMOKE TESTS PASSED')
} finally {
  globalThis.fetch = origFetch
  rmSync(tmpRoot, { recursive: true, force: true })
}
