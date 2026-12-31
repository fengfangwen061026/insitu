<script setup lang="ts">
import type { AppErrorCode } from '@shared/appErrors'
import type { AiProviderMode } from '@shared/commercial'
import { computed, ref } from 'vue'
import {
  DEFAULT_LLM_TIMEOUT_SEC,
  MAX_CUSTOM_PROMPT_CHARS,
  MAX_LLM_TIMEOUT_SEC,
  MAX_TRANSLATE_CONCURRENCY,
  MIN_LLM_TIMEOUT_SEC,
  MIN_TRANSLATE_CONCURRENCY,
  type AssistantMode,
  type TranslateStyle
} from '@shared/ipc'
import {
  LLM_PROVIDER_PRESETS,
  isLocalLlmBaseUrl,
  type KeyStorageCopy,
  type LlmProviderPreset
} from '@renderer/core/settings'
import { prefs } from '@renderer/stores/preferences'
import AppIcon from '@renderer/components/AppIcon.vue'
import MotionCollapse from '@renderer/components/common/MotionCollapse.vue'

export interface LlmStatusState {
  loaded: boolean
  keySet: boolean
  encryption: boolean
  keyNeedsReentry: boolean
  saving: boolean
  testing: boolean
  result: string
  errorCode?: AppErrorCode
}

const baseUrl = defineModel<string>('baseUrl', { required: true })
const model = defineModel<string>('model', { required: true })
const apiKey = defineModel<string>('apiKey', { required: true })
const translateConcurrency = defineModel<number>('translateConcurrency', { required: true })
const translateModel = defineModel<string>('translateModel', { required: true })
const assistantModel = defineModel<string>('assistantModel', { required: true })
const llmTimeoutSec = defineModel<number>('llmTimeoutSec', { required: true })
const translateCustomPrompt = defineModel<string>('translateCustomPrompt', { required: true })
const assistantCustomPrompt = defineModel<string>('assistantCustomPrompt', { required: true })

const props = defineProps<{
  aiMode?: AiProviderMode
  status: LlmStatusState
  keyStorageCopy: KeyStorageCopy
  translateStyle: TranslateStyle
  autoTranslateOnImport: boolean
}>()

const emit = defineEmits<{
  openAccount: []
  openRecharge: []
  saveConnection: []
  savePrompts: []
  'update:translateStyle': [value: TranslateStyle]
  'update:autoTranslateOnImport': [value: boolean]
  test: []
}>()

const CONCURRENCY_PRESETS: { value: number; label: string }[] = [
  { value: 2, label: '2 稳妥' },
  { value: 4, label: '4 推荐' },
  { value: 6, label: '6 高速' },
  { value: 8, label: '8 极速' }
]

const TRANSLATE_STYLE_OPTIONS: { value: TranslateStyle; label: string; desc: string }[] = [
  { value: 'academic', label: '学术严谨', desc: '教材/论文专业表达，术语准确' },
  { value: 'natural', label: '自然流畅', desc: '减少翻译腔，适合科普与书刊阅读' },
  { value: 'concise', label: '简洁直译', desc: '贴近英文原句结构，便于对照精读' }
]

const ASSISTANT_MODE_OPTIONS: { value: AssistantMode; label: string }[] = [
  { value: 'qa', label: '精准问答' },
  { value: 'tutor', label: '逐节导读' }
]

const showApiKey = ref(false)
const showAdvanced = ref(false)

const normalizedBaseUrl = computed(() => baseUrl.value.trim().replace(/\/+$/, '').toLowerCase())
const llmReady = computed(
  () => Boolean(baseUrl.value.trim() && model.value.trim() && (props.status.keySet || isLocalLlmBaseUrl(baseUrl.value)))
)
const hasCustomAdvanced = computed(
  () =>
    Boolean(
      translateModel.value.trim() ||
        assistantModel.value.trim() ||
        llmTimeoutSec.value !== DEFAULT_LLM_TIMEOUT_SEC
    )
)
const activeStyleDesc = computed(
  () => TRANSLATE_STYLE_OPTIONS.find((item) => item.value === props.translateStyle)?.desc ?? ''
)

function isPresetActive(preset: LlmProviderPreset): boolean {
  return normalizedBaseUrl.value === preset.baseUrl.toLowerCase()
}

function applyProviderPreset(preset: LlmProviderPreset): void {
  baseUrl.value = preset.baseUrl
  model.value = preset.model
}

function handleSaveConnection(): void {
  showApiKey.value = false
  emit('saveConnection')
}

function handleSavePrompts(): void {
  emit('savePrompts')
}

function selectTranslateStyle(style: TranslateStyle): void {
  if (style === props.translateStyle) return
  emit('update:translateStyle', style)
}

function toggleAutoTranslate(): void {
  emit('update:autoTranslateOnImport', !props.autoTranslateOnImport)
}
</script>

<template>
  <div class="settings-subpage">
    <section class="pref-card">
      <div class="pref-card-head"><div class="pref-head-title">当前 AI 模式</div></div>
      <div class="pref-card-body">
        <p class="desc" v-if="props.aiMode === 'hosted'">原页积分模式开箱即用，无需手动配置接口。文档分析、翻译、语境查词、划词问 AI 与阅读助手均按实际用量消耗积分。</p>
        <p class="desc" v-else-if="props.aiMode === 'byok'">自定义 API 模式使用你在下方自行配置的 OpenAI 兼容接口，不消耗原页积分。</p>
        <p class="desc" v-else>正在读取模式…</p>
        <div class="actions">
          <button class="btn" type="button" @click="emit('openAccount')">管理账号与切换模式</button>
          <button v-if="props.aiMode === 'hosted'" class="btn" type="button" :disabled="props.status.testing" @click="emit('test')">{{ props.status.testing ? '测试中…' : '测试连接（消耗少量积分）' }}</button>
          <button v-if="props.aiMode === 'hosted' && props.status.errorCode === 'CREDITS_EXHAUSTED'" class="btn btn-primary" type="button" @click="emit('openRecharge')">充值积分</button>
        </div>
        <p v-if="props.aiMode === 'hosted' && props.status.result" class="result">{{ props.status.result }}</p>
      </div>
    </section>
    <section v-if="props.aiMode === 'byok'" class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sparkle" :size="15" class="pref-icon" />
          <span>OpenAI 兼容接口</span>
        </div>
        <span
          class="head-pill"
          :class="{
            ok: llmReady,
            warn: props.status.loaded && !llmReady
          }"
        >
          {{ props.status.loaded ? (llmReady ? (props.status.keySet ? '密钥已配置' : '本地接口已就绪') : '待配置') : '加载中…' }}
        </span>
      </div>

      <form class="pref-card-body" @submit.prevent="handleSaveConnection">
        <p class="desc">
          翻译、语境查词与阅读助手共用同一份 <b>OpenAI 兼容接口</b>配置。
          API Key 仅保存在本机并优先启用{{ props.keyStorageCopy.secureLabel }}，网络访问自动遵循系统代理设置。
        </p>

        <div class="preset-bar">
          <span class="preset-bar-label">快捷预设</span>
          <div class="preset-chip-list">
            <button
              v-for="preset in LLM_PROVIDER_PRESETS"
              :key="preset.id"
              type="button"
              class="preset-chip"
              :class="{ active: isPresetActive(preset) }"
              :title="`${preset.baseUrl} · ${preset.model}`"
              @click="applyProviderPreset(preset)"
            >
              {{ preset.label }}
            </button>
          </div>
        </div>

        <div class="field-stack">
          <label class="field">
            <span>接口地址（Base URL）</span>
            <input
              v-model="baseUrl"
              class="ui-input"
              placeholder="例如 https://api.example.com/v1"
            />
          </label>

          <label class="field">
            <span>主模型（Model）</span>
            <input
              v-model="model"
              class="ui-input"
              placeholder="例如 deepseek-chat / gpt-4o-mini / claude-..."
            />
          </label>

          <label class="field">
            <span>API Key</span>
            <div class="secret-input-wrap">
              <input
                v-model="apiKey"
                class="ui-input secret-input"
                :type="showApiKey ? 'text' : 'password'"
                :placeholder="props.status.keySet ? (props.status.encryption ? '已加密保存（留空则保持不变）' : '已保存在本机文件（未加密，留空则保持不变）') : 'sk-...'"
              />
              <button
                type="button"
                class="secret-toggle"
                :title="showApiKey ? '隐藏密钥' : '显示密钥'"
                @click="showApiKey = !showApiKey"
              >
                <AppIcon :name="showApiKey ? 'eye-off' : 'eye'" :size="14" />
              </button>
            </div>
          </label>
        </div>

        <div class="field concurrency-field">
          <div class="concurrency-head">
            <span>翻译并发数</span>
            <div class="concurrency-presets">
              <button
                v-for="preset in CONCURRENCY_PRESETS"
                :key="preset.value"
                type="button"
                class="preset-chip"
                :class="{ active: translateConcurrency === preset.value }"
                @click="translateConcurrency = preset.value"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>
          <div class="size-row">
            <input
              v-model.number="translateConcurrency"
              type="range"
              :min="MIN_TRANSLATE_CONCURRENCY"
              :max="MAX_TRANSLATE_CONCURRENCY"
              step="1"
              aria-label="翻译并发数"
            />
            <span class="size-val concurrency-val">{{ translateConcurrency }} 路</span>
          </div>
          <p class="field-hint">
            并发越高导入与翻译越快（高速接口可调至 6–8 路，限流严格时建议 1–2 路）；若遇到服务频率限制，会自动放慢速度并重试。
          </p>
        </div>

        <div class="advanced-box">
          <button
            type="button"
            class="advanced-toggle"
            :aria-expanded="showAdvanced"
            @click="showAdvanced = !showAdvanced"
          >
            <span class="advanced-toggle-copy">
              <span>高级选项（分场景模型与超时）</span>
              <span v-if="hasCustomAdvanced" class="advanced-tag">已自定义</span>
            </span>
            <AppIcon
              name="chevron-down"
              :size="14"
              class="advanced-chevron"
              :class="{ open: showAdvanced }"
            />
          </button>

          <MotionCollapse :open="showAdvanced">
            <div class="advanced-body">
              <div class="advanced-models-grid">
                <label class="field">
                  <span>翻译专用模型（可选）</span>
                  <input
                    v-model="translateModel"
                    class="ui-input"
                    placeholder="留空沿用主模型（如高速低价模型）"
                  />
                </label>

                <label class="field">
                  <span>伴读 / 划词模型（可选）</span>
                  <input
                    v-model="assistantModel"
                    class="ui-input"
                    placeholder="留空沿用主模型（如强推理模型）"
                  />
                </label>
              </div>

              <div class="field">
                <div class="concurrency-head">
                  <span>单次请求超时</span>
                  <span class="size-val">{{ llmTimeoutSec }} 秒</span>
                </div>
                <div class="size-row">
                  <input
                    v-model.number="llmTimeoutSec"
                    type="range"
                    :min="MIN_LLM_TIMEOUT_SEC"
                    :max="MAX_LLM_TIMEOUT_SEC"
                    step="15"
                    aria-label="单次请求超时"
                  />
                </div>
                <p class="field-hint">
                  使用较慢的推理模型或本地 Ollama / LM Studio 时可调高至 180–300 秒，避免长段生成中途超时。
                </p>
              </div>
            </div>
          </MotionCollapse>
        </div>

        <div class="actions">
          <button type="submit" class="btn btn-primary" :disabled="props.status.saving || !props.status.loaded">
            {{ props.status.saving ? '保存中…' : '保存配置' }}
          </button>
          <button type="button" class="btn" :disabled="props.status.testing" @click="emit('test')">
            <AppIcon name="refresh" :size="13" :class="{ spinning: props.status.testing }" />
            <span>{{ props.status.testing ? '测试连接中…' : '测试连接' }}</span>
          </button>
        </div>

        <MotionCollapse :open="Boolean(props.status.result)" unmount-on-close>
          <div class="result" :class="{ ok: props.status.result.startsWith('✓') }">
            {{ props.status.result }}
          </div>
        </MotionCollapse>

        <div
          v-if="props.status.loaded && props.status.keyNeedsReentry && !isLocalLlmBaseUrl(baseUrl)"
          class="warn"
        >
          <AppIcon name="alert" :size="14" />
          <span>{{ props.keyStorageCopy.keyReentryNotice }}</span>
        </div>

        <div v-else-if="props.status.loaded && !props.status.encryption" class="warn">
          <AppIcon name="alert" :size="14" />
          <span>{{ props.keyStorageCopy.fallbackWarning }}</span>
        </div>
      </form>
    </section>

    <section class="pref-card">
      <div class="pref-card-head">
        <div class="pref-head-title">
          <AppIcon name="sliders" :size="15" class="pref-icon" />
          <span>翻译与伴读偏好</span>
        </div>
      </div>

      <form class="pref-card-body" @submit.prevent="handleSavePrompts">
        <div class="setting-list">
          <div class="setting-row stack">
            <div class="setting-copy">
              <span class="setting-label">译文风格</span>
              <span class="setting-hint">{{ activeStyleDesc }}</span>
            </div>
            <div class="seg-control">
              <button
                v-for="opt in TRANSLATE_STYLE_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: props.translateStyle === opt.value }"
                @click="selectTranslateStyle(opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="setting-row stack">
            <div class="setting-copy">
              <span class="setting-label">补充翻译要求（可选）</span>
              <span class="setting-hint">作为额外翻译要求生效，仅影响后续新翻译或手动重译的段落</span>
            </div>
            <textarea
              v-model="translateCustomPrompt"
              class="ui-textarea"
              :maxlength="MAX_CUSTOM_PROMPT_CHARS"
              rows="2"
              placeholder="例如：保留常见计算机术语英文（如 Token、Pipeline）；专有名词首次出现时括号附英文原文"
            />
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">导入文档时自动开始翻译</span>
              <span class="setting-hint">关闭后导入文档仅解析原文、不立即消耗额度，可在书架或阅读器随时点击「继续翻译」</span>
            </div>
            <button
              type="button"
              role="switch"
              class="toggle-switch"
              :aria-checked="props.autoTranslateOnImport"
              aria-label="导入文档时自动开始翻译"
              @click="toggleAutoTranslate"
            />
          </div>

          <div class="setting-row">
            <div class="setting-copy">
              <span class="setting-label">单文档助手默认模式</span>
              <span class="setting-hint">在单篇文档中使用 AI 助手时的默认对话模式</span>
            </div>
            <div class="seg-control inline">
              <button
                v-for="opt in ASSISTANT_MODE_OPTIONS"
                :key="opt.value"
                type="button"
                :class="{ active: prefs.defaultAssistantMode === opt.value }"
                @click="prefs.defaultAssistantMode = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>

          <div class="setting-row stack">
            <div class="setting-copy">
              <span class="setting-label">补充伴读 / 划词要求（可选）</span>
              <span class="setting-hint">将同时应用于阅读助手与「划词问 AI」的回答风格</span>
            </div>
            <textarea
              v-model="assistantCustomPrompt"
              class="ui-textarea"
              :maxlength="MAX_CUSTOM_PROMPT_CHARS"
              rows="2"
              placeholder="例如：回答尽量精炼、分点输出；涉及抽象概念时多给工程或生活类比"
            />
          </div>
        </div>

        <div class="actions">
          <button type="submit" class="btn btn-primary" :disabled="props.status.saving || !props.status.loaded">
            {{ props.status.saving ? '保存中…' : '保存补充要求' }}
          </button>
        </div>
      </form>
    </section>
  </div>
</template>

<style scoped>
.preset-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.preset-bar-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  flex-shrink: 0;
}

.preset-chip-list {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.field-stack {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field > span {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.secret-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.secret-input {
  width: 100%;
  padding-right: 38px;
}

.secret-toggle {
  position: absolute;
  right: 6px;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.secret-toggle:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.concurrency-field {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  gap: 8px;
}

.concurrency-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.concurrency-head > span {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.concurrency-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.preset-chip {
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    color 0.18s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.preset-chip:hover {
  border-color: var(--border-strong);
  color: var(--ink-primary);
  transform: translateY(-0.5px);
}

.preset-chip:active {
  transform: scale(0.94);
  transition-duration: var(--dur-press);
}

.preset-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-medium);
}

.size-val.concurrency-val {
  min-width: 44px;
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.field-hint {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  line-height: var(--leading-normal);
}

.advanced-box {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  overflow: hidden;
}

.advanced-toggle {
  width: 100%;
  border: none;
  background: transparent;
  padding: 11px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.advanced-toggle:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.advanced-toggle-copy {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.advanced-tag {
  font-size: var(--text-2xs);
  color: var(--accent-ink);
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  border-radius: 999px;
  padding: 1px 7px;
}

.advanced-chevron {
  color: var(--ink-muted);
  transition: transform var(--dur-spring) var(--ease-spring-snappy);
}

.advanced-chevron.open {
  transform: rotate(180deg);
}

.advanced-body {
  padding: 12px 14px 14px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.advanced-models-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

@media (max-width: 600px) {
  .advanced-models-grid {
    grid-template-columns: 1fr;
  }
}
</style>
