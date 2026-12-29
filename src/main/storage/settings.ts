import { app, safeStorage } from 'electron'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  normalizeAutoUpdateMode,
  normalizeCustomPrompt,
  normalizeLlmTimeoutSec,
  normalizeOcrMode,
  normalizePhoneticPreference,
  normalizeTranslateConcurrency,
  normalizeTranslateStyle,
  type AutoUpdateMode,
  type OcrMode,
  type PhoneticPreference,
  type PublicSettings,
  type SettingsInput,
  type TranslateStyle
} from '@shared/ipc'
import { shouldUseSystemKeychain } from '../services/keychainPolicy'

interface StoredSettings {
  baseUrl: string
  model: string
  encryptedKey?: string // base64，safeStorage 加密
  plainKey?: string // 受限本地文件兜底（0600；未正式签名 macOS 或无密钥环 Linux 时启用）
  translateConcurrency?: number
  translateModel?: string
  assistantModel?: string
  llmTimeoutSec?: number
  translateStyle?: TranslateStyle
  translateCustomPrompt?: string
  autoTranslateOnImport?: boolean
  phoneticPreference?: PhoneticPreference
  assistantCustomPrompt?: string
  ocrMode?: OcrMode
  autoUpdateMode?: AutoUpdateMode
}

const empty: StoredSettings = { baseUrl: '', model: '' }

function isKeyEncryptionEnabled(): boolean {
  return shouldUseSystemKeychain() && safeStorage.isEncryptionAvailable()
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function readStored(): StoredSettings {
  try {
    if (existsSync(settingsPath())) {
      return { ...empty, ...JSON.parse(readFileSync(settingsPath(), 'utf-8')) }
    }
  } catch (err) {
    console.error('[store] 读取设置失败:', err)
  }
  return { ...empty }
}

function writeStored(s: StoredSettings): void {
  const filePath = settingsPath()
  mkdirSync(dirname(filePath), { recursive: true })
  const payload = JSON.stringify(s, null, 2)
  if (process.platform === 'win32') {
    writeFileSync(filePath, payload, 'utf-8')
  } else {
    writeFileSync(filePath, payload, { encoding: 'utf-8', mode: 0o600 })
    try {
      chmodSync(filePath, 0o600)
    } catch {
      // 忽略文件系统不支持 POSIX 权限位的情况
    }
  }
}

export function getSettings(): PublicSettings {
  const s = readStored()
  const encryptionAvailable = isKeyEncryptionEnabled()
  const keyNeedsReentry = Boolean(!encryptionAvailable && !s.plainKey && s.encryptedKey)
  return {
    baseUrl: s.baseUrl,
    model: s.model,
    keySet: Boolean(s.plainKey || (encryptionAvailable && s.encryptedKey)),
    encryptionAvailable,
    keyNeedsReentry,
    translateConcurrency: normalizeTranslateConcurrency(s.translateConcurrency),
    translateModel: typeof s.translateModel === 'string' ? s.translateModel.trim() : '',
    assistantModel: typeof s.assistantModel === 'string' ? s.assistantModel.trim() : '',
    llmTimeoutSec: normalizeLlmTimeoutSec(s.llmTimeoutSec),
    translateStyle: normalizeTranslateStyle(s.translateStyle),
    translateCustomPrompt: normalizeCustomPrompt(s.translateCustomPrompt),
    autoTranslateOnImport: s.autoTranslateOnImport !== false,
    phoneticPreference: normalizePhoneticPreference(s.phoneticPreference),
    assistantCustomPrompt: normalizeCustomPrompt(s.assistantCustomPrompt),
    ocrMode: normalizeOcrMode(s.ocrMode),
    autoUpdateMode: normalizeAutoUpdateMode(s.autoUpdateMode)
  }
}

export function getTranslateConcurrency(): number {
  return normalizeTranslateConcurrency(readStored().translateConcurrency)
}

export function getTranslationBehavior(): {
  model: string
  style: TranslateStyle
  customPrompt: string
  autoTranslateOnImport: boolean
} {
  const s = readStored()
  return {
    model: typeof s.translateModel === 'string' ? s.translateModel.trim() : '',
    style: normalizeTranslateStyle(s.translateStyle),
    customPrompt: normalizeCustomPrompt(s.translateCustomPrompt),
    autoTranslateOnImport: s.autoTranslateOnImport !== false
  }
}

export function getAssistantBehavior(): {
  model: string
  customPrompt: string
} {
  const s = readStored()
  return {
    model: typeof s.assistantModel === 'string' ? s.assistantModel.trim() : '',
    customPrompt: normalizeCustomPrompt(s.assistantCustomPrompt)
  }
}

export function getPhoneticPreference(): PhoneticPreference {
  return normalizePhoneticPreference(readStored().phoneticPreference)
}

export function getOcrMode(): OcrMode {
  return normalizeOcrMode(readStored().ocrMode)
}

export function getAutoUpdateMode(): AutoUpdateMode {
  return normalizeAutoUpdateMode(readStored().autoUpdateMode)
}

export function saveSettings(input: SettingsInput): PublicSettings {
  const s = readStored()
  const encryptionAvailable = isKeyEncryptionEnabled()
  if (input.baseUrl !== undefined) s.baseUrl = input.baseUrl.trim()
  if (input.model !== undefined) s.model = input.model.trim()
  if (input.translateConcurrency !== undefined) {
    s.translateConcurrency = normalizeTranslateConcurrency(input.translateConcurrency)
  }
  if (input.translateModel !== undefined) s.translateModel = input.translateModel.trim()
  if (input.assistantModel !== undefined) s.assistantModel = input.assistantModel.trim()
  if (input.llmTimeoutSec !== undefined) {
    s.llmTimeoutSec = normalizeLlmTimeoutSec(input.llmTimeoutSec)
  }
  if (input.translateStyle !== undefined) {
    s.translateStyle = normalizeTranslateStyle(input.translateStyle)
  }
  if (input.translateCustomPrompt !== undefined) {
    s.translateCustomPrompt = normalizeCustomPrompt(input.translateCustomPrompt)
  }
  if (input.autoTranslateOnImport !== undefined) {
    s.autoTranslateOnImport = Boolean(input.autoTranslateOnImport)
  }
  if (input.phoneticPreference !== undefined) {
    s.phoneticPreference = normalizePhoneticPreference(input.phoneticPreference)
  }
  if (input.assistantCustomPrompt !== undefined) {
    s.assistantCustomPrompt = normalizeCustomPrompt(input.assistantCustomPrompt)
  }
  if (input.ocrMode !== undefined) {
    s.ocrMode = normalizeOcrMode(input.ocrMode)
  }
  if (input.autoUpdateMode !== undefined) {
    s.autoUpdateMode = normalizeAutoUpdateMode(input.autoUpdateMode)
  }
  if (input.key !== undefined) {
    const key = input.key.trim()
    if (!key) {
      delete s.encryptedKey
      delete s.plainKey
    } else if (encryptionAvailable) {
      s.encryptedKey = safeStorage.encryptString(key).toString('base64')
      delete s.plainKey
    } else {
      // 系统密钥加密不可用（如未正式签名 macOS 或未启用密钥环的 Linux）时回落本地 0600 受限文件
      s.plainKey = key
      delete s.encryptedKey
    }
  } else if (encryptionAvailable && !s.encryptedKey && s.plainKey) {
    // 从未签名版升级至正式签名版（或系统加密恢复可用）时，保存配置顺带平滑升级为加密存储
    try {
      s.encryptedKey = safeStorage.encryptString(s.plainKey).toString('base64')
      delete s.plainKey
    } catch (err) {
      console.error('[store] 迁移加密 key 失败，保留本地受限存储:', err)
    }
  }
  writeStored(s)
  return getSettings()
}

/** 读取 LLM 完整配置（baseUrl / model / key / timeoutMs），供主进程内部使用 */
export function loadLlmConfig(): {
  baseUrl: string
  model: string
  key: string
  timeoutMs: number
  keyNeedsReentry: boolean
} {
  const s = readStored()
  const encryptionAvailable = isKeyEncryptionEnabled()
  let key = ''
  let keyNeedsReentry = false
  if (s.encryptedKey && encryptionAvailable) {
    try {
      key = safeStorage.decryptString(Buffer.from(s.encryptedKey, 'base64'))
    } catch (err) {
      console.error('[store] 解密 key 失败:', err)
    }
  } else if (s.plainKey) {
    key = s.plainKey
    if (encryptionAvailable) {
      try {
        s.encryptedKey = safeStorage.encryptString(key).toString('base64')
        delete s.plainKey
        writeStored(s)
      } catch (err) {
        console.error('[store] 自动升级加密 key 失败，继续使用本地受限存储:', err)
      }
    }
  } else if (s.encryptedKey && !encryptionAvailable) {
    keyNeedsReentry = true
  }
  return {
    baseUrl: s.baseUrl,
    model: s.model,
    key,
    timeoutMs: normalizeLlmTimeoutSec(s.llmTimeoutSec) * 1000,
    keyNeedsReentry
  }
}
