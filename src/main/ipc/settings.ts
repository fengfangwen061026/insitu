import { ipcMain } from 'electron'
import {
  MAX_CUSTOM_PROMPT_CHARS,
  MAX_LLM_TIMEOUT_SEC,
  MAX_TRANSLATE_CONCURRENCY,
  MIN_LLM_TIMEOUT_SEC,
  MIN_TRANSLATE_CONCURRENCY,
  type SettingsInput
} from '@shared/ipc'
import { chat } from '../services/llm'
import { syncAutoUpdateMode } from '../services/updater'
import { getSettings, saveSettings } from '../storage/settings'
import { handleIpcWithErrorCode, requireIndex, requireRecord, requireString } from './validators'

/** 注册设置与 LLM 连通性测试 IPC handlers */
export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', (_event, input: SettingsInput) => {
    requireRecord(input, '设置参数')
    for (const [field, label, max] of [
      ['baseUrl', '接口地址', 4096], ['model', '模型名称', 4096], ['key', 'API 密钥', 4096],
      ['translateModel', '翻译模型', 4096], ['assistantModel', '助手模型', 4096],
      ['translateCustomPrompt', '翻译提示词', MAX_CUSTOM_PROMPT_CHARS],
      ['assistantCustomPrompt', '助手提示词', MAX_CUSTOM_PROMPT_CHARS]
    ] as const) {
      if (input[field] !== undefined) requireString(input[field], label, max, true)
    }
    if (input.translateConcurrency !== undefined) {
      requireIndex(input.translateConcurrency, '翻译并发数', MAX_TRANSLATE_CONCURRENCY, MIN_TRANSLATE_CONCURRENCY)
    }
    if (input.llmTimeoutSec !== undefined) {
      requireIndex(input.llmTimeoutSec, '请求超时秒数', MAX_LLM_TIMEOUT_SEC, MIN_LLM_TIMEOUT_SEC)
    }
    if (input.autoTranslateOnImport !== undefined && typeof input.autoTranslateOnImport !== 'boolean') {
      throw new Error('自动翻译设置必须是布尔值')
    }
    if (input.translateStyle !== undefined && !['academic', 'natural', 'concise'].includes(input.translateStyle)) {
      throw new Error('翻译风格无效')
    }
    if (input.phoneticPreference !== undefined && !['us', 'uk'].includes(input.phoneticPreference)) {
      throw new Error('音标偏好无效')
    }
    if (input.ocrMode !== undefined && !['auto', 'scanned-only', 'off'].includes(input.ocrMode)) {
      throw new Error('OCR 模式无效')
    }
    if (
      input.autoUpdateMode !== undefined &&
      !['auto-install', 'auto-download', 'manual'].includes(input.autoUpdateMode)
    ) {
      throw new Error('自动更新模式无效')
    }
    const saved = saveSettings(input)
    if (input.autoUpdateMode !== undefined) {
      syncAutoUpdateMode(saved.autoUpdateMode)
    }
    return saved
  })
  handleIpcWithErrorCode('llm:test', async () => {
    return chat({
      messages: [{ role: 'user', content: '请只回复一句话：连接正常。' }],
      feature: 'chat',
      maxTokens: 64,
      temperature: 0
    })
  })
}
