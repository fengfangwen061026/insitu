import { computed, ref } from 'vue'
import {
  DEFAULT_FONT_ID,
  extractCustomFontRawId,
  getCustomFontCssFamily,
  isPresetFontId,
  resolveFontDisplayName,
  toCustomFontId,
  type CustomFontMeta,
  type GlobalFontId
} from '@shared/fonts'
import { bumpFontRevision, prefs } from './preferences'

export interface ImportCustomFontsOutcome {
  appliedFont: CustomFontMeta | null
  importedCount: number
  duplicateCount: number
  errors: string[]
}

export const customFonts = ref<CustomFontMeta[]>([])
export const importingFonts = ref(false)

const loadedFaces = new Map<string, FontFace>()
const pendingLoads = new Map<string, Promise<boolean>>()
let initPromise: Promise<void> | null = null
let selectionToken = 0

export const currentFontName = computed(() =>
  resolveFontDisplayName(prefs.fontId, customFonts.value)
)

/** 将自定义字体二进制加载并注册到 document.fonts，支持并发去重 */
async function ensureCustomFontLoaded(font: CustomFontMeta): Promise<boolean> {
  if (loadedFaces.has(font.id)) return true
  const inFlight = pendingLoads.get(font.id)
  if (inFlight) return inFlight

  const task = (async (): Promise<boolean> => {
    try {
      const bytes = await window.electronAPI.fontsReadData(font.id)
      if (!bytes || bytes.byteLength === 0) return false

      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      const descriptors: FontFaceDescriptors | undefined = font.isVariable
        ? { weight: '100 900' }
        : undefined
      const face = new FontFace(getCustomFontCssFamily(font.id), copy, descriptors)
      const loaded = await face.load()
      document.fonts.add(loaded)
      loadedFaces.set(font.id, loaded)

      if (prefs.fontId === toCustomFontId(font.id)) {
        bumpFontRevision()
      }
      return true
    } catch (err) {
      console.warn('[fonts] 加载自定义字体失败:', font.name, err)
      return false
    } finally {
      pendingLoads.delete(font.id)
    }
  })()

  pendingLoads.set(font.id, task)
  return task
}

/** 启动时拉取自定义字体清单，并在当前激活为自定义字体时自动加载生效 */
export function initCustomFonts(): Promise<void> {
  if (initPromise) return initPromise

  initPromise = (async () => {
    const initialFontId = prefs.fontId
    try {
      const list = await window.electronAPI.fontsList()
      customFonts.value = list
      const activeRawId = extractCustomFontRawId(initialFontId)
      if (activeRawId) {
        const matched = list.find((item) => item.id === activeRawId)
        const ok = matched ? await ensureCustomFontLoaded(matched) : false
        if (!ok && prefs.fontId === initialFontId) {
          prefs.fontId = DEFAULT_FONT_ID
        }
      }
    } catch (err) {
      console.warn('[fonts] 初始化自定义字体列表失败:', err)
      if (extractCustomFontRawId(initialFontId) && prefs.fontId === initialFontId) {
        prefs.fontId = DEFAULT_FONT_ID
      }
    }
  })()

  return initPromise
}

/** 外观页打开时按需预加载所有自定义字体，便于每张卡片以真实字形预览 */
export async function preloadCustomFontsForPreview(): Promise<void> {
  await initCustomFonts()
  const unloaded = customFonts.value.filter((item) => !loadedFaces.has(item.id))
  if (unloaded.length === 0) return
  await Promise.allSettled(unloaded.map((item) => ensureCustomFontLoaded(item)))
}

/** 选择并全局应用字体（自定义字体会先确保解码成功再切换，防并发乱序覆盖） */
export async function selectGlobalFont(fontId: GlobalFontId): Promise<boolean> {
  const token = ++selectionToken
  if (isPresetFontId(fontId)) {
    prefs.fontId = fontId
    return true
  }
  const rawId = extractCustomFontRawId(fontId)
  if (!rawId) return false
  const meta = customFonts.value.find((item) => item.id === rawId)
  if (!meta) return false
  const ok = await ensureCustomFontLoaded(meta)
  if (!ok) return false
  if (token === selectionToken) {
    prefs.fontId = fontId
  }
  return true
}

/** 导入指定路径的字体文件，通过 Chromium FontFace 验证后自动应用首个有效字体 */
export async function importCustomFontPaths(paths: string[]): Promise<ImportCustomFontsOutcome> {
  if (importingFonts.value || paths.length === 0) {
    return { appliedFont: null, importedCount: 0, duplicateCount: 0, errors: [] }
  }
  importingFonts.value = true
  try {
    await initCustomFonts()
    const res = await window.electronAPI.fontsImport(paths)
    const errors = [...res.errors]
    const validImported: CustomFontMeta[] = []

    for (const item of res.imported) {
      const ok = await ensureCustomFontLoaded(item)
      if (ok) {
        validImported.push(item)
      } else {
        // 清理魔数通过但字形表损坏无法被浏览器引擎渲染的文件
        await window.electronAPI.fontsRemove(item.id).catch(() => undefined)
        errors.push(`${item.name}：字体文件已损坏或暂不支持此格式`)
      }
    }

    customFonts.value = await window.electronAPI.fontsList()

    let appliedFont: CustomFontMeta | null = null
    if (validImported.length > 0) {
      appliedFont = validImported[0]
      selectionToken++
      prefs.fontId = toCustomFontId(appliedFont.id)
    } else if (res.duplicateIds.length > 0) {
      const existing = customFonts.value.find((item) => item.id === res.duplicateIds[0])
      if (existing && (await ensureCustomFontLoaded(existing))) {
        appliedFont = existing
        selectionToken++
        prefs.fontId = toCustomFontId(existing.id)
      }
    }

    return {
      appliedFont,
      importedCount: validImported.length,
      duplicateCount: res.duplicateIds.length,
      errors
    }
  } finally {
    importingFonts.value = false
  }
}

/** 打开系统文件选择器导入自定义字体 */
export async function pickAndImportCustomFonts(): Promise<ImportCustomFontsOutcome | null> {
  if (importingFonts.value) return null
  const paths = await window.electronAPI.pickFontFiles()
  if (!paths.length) return null
  return importCustomFontPaths(paths)
}

/** 移除已导入的自定义字体；若当前正在使用则自动恢复系统默认 */
export async function deleteCustomFont(
  rawId: string
): Promise<{ removedName: string; wasActive: boolean }> {
  const existing = customFonts.value.find((item) => item.id === rawId)
  const removedName = existing?.name ?? '自定义字体'
  const wasActive = prefs.fontId === toCustomFontId(rawId)

  if (wasActive) {
    selectionToken++
    prefs.fontId = DEFAULT_FONT_ID
  }

  customFonts.value = await window.electronAPI.fontsRemove(rawId)

  const face = loadedFaces.get(rawId)
  if (face) {
    document.fonts.delete(face)
    loadedFaces.delete(rawId)
  }

  return { removedName, wasActive }
}
