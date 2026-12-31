<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { LLM_PROVIDER_PRESETS, isLocalLlmBaseUrl, type LlmProviderPreset } from '@renderer/core/settings'
import { cleanIpcError, refreshLlmReady } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  busy: boolean
}>()

const emit = defineEmits<{
  'update:busy': [value: boolean]
  'switch-login': []
  saved: []
}>()

const byokBaseUrl = ref('')
const byokModel = ref('')
const byokApiKey = ref('')
const byokKeySet = ref(false)
const byokEncryptionAvailable = ref(false)
const showByokKey = ref(false)
const errorText = ref('')

const normalizedByokUrl = computed(() => byokBaseUrl.value.trim().replace(/\/+$/, '').toLowerCase())

onMounted(async () => {
  try {
    const s = await window.electronAPI.getSettings()
    byokBaseUrl.value = s.baseUrl || LLM_PROVIDER_PRESETS[0].baseUrl
    byokModel.value = s.model || LLM_PROVIDER_PRESETS[0].model
    byokApiKey.value = ''
    byokKeySet.value = s.keySet
    byokEncryptionAvailable.value = s.encryptionAvailable
  } catch {
    byokBaseUrl.value = byokBaseUrl.value || LLM_PROVIDER_PRESETS[0].baseUrl
    byokModel.value = byokModel.value || LLM_PROVIDER_PRESETS[0].model
  }
})

function applyPreset(preset: LlmProviderPreset): void {
  byokBaseUrl.value = preset.baseUrl
  byokModel.value = preset.model
}

async function onSubmit(): Promise<void> {
  if (props.busy) return
  const url = byokBaseUrl.value.trim()
  const modelName = byokModel.value.trim()
  const key = byokApiKey.value.trim()
  if (!url || !modelName) {
    errorText.value = '请填写接口地址和模型名称'
    return
  }
  if (!key && !byokKeySet.value && !isLocalLlmBaseUrl(url)) {
    errorText.value = '请填写 API Key'
    return
  }
  emit('update:busy', true)
  errorText.value = ''
  try {
    await window.electronAPI.saveSettings({
      baseUrl: url,
      model: modelName,
      key: key || undefined
    })
    await window.electronAPI.commercialSetConfig({ aiMode: 'byok' })
    await refreshLlmReady()
    toast('已保存并启用自定义 API 模式')
    emit('saved')
  } catch (err) {
    errorText.value = cleanIpcError(err)
  } finally {
    emit('update:busy', false)
  }
}
</script>

<template>
  <form class="auth-body" @submit.prevent="onSubmit">
    <div>
      <h2 id="auth-modal-title-byok" class="auth-title">配置自定义 API</h2>
      <p class="auth-sub">连接 OpenAI 兼容接口或本地 Ollama / LM Studio，密钥仅保存在本机，不消耗原页积分</p>
    </div>

    <div class="preset-row">
      <button
        v-for="preset in LLM_PROVIDER_PRESETS"
        :key="preset.id"
        type="button"
        class="preset-chip"
        :class="{ active: normalizedByokUrl === preset.baseUrl.toLowerCase() }"
        @click="applyPreset(preset)"
      >
        {{ preset.label }}
      </button>
    </div>

    <label class="auth-field">
      <span>接口地址（Base URL）</span>
      <input
        v-model="byokBaseUrl"
        class="ui-input"
        placeholder="例如 https://api.deepseek.com/v1"
        required
      />
    </label>

    <label class="auth-field">
      <span>模型（Model）</span>
      <input
        v-model="byokModel"
        class="ui-input"
        placeholder="例如 deepseek-chat / gpt-4o-mini"
        required
      />
    </label>

    <label class="auth-field">
      <span>API Key</span>
      <div class="secret-wrap">
        <input
          v-model="byokApiKey"
          class="ui-input secret-input"
          :type="showByokKey ? 'text' : 'password'"
          :placeholder="byokKeySet ? (byokEncryptionAvailable ? '已在本机加密保存（留空则保持不变）' : '已保存在本机文件（未加密，留空则保持不变）') : 'sk-...'"
        />
        <button
          type="button"
          class="secret-eye"
          :title="showByokKey ? '隐藏密钥' : '显示密钥'"
          @click="showByokKey = !showByokKey"
        >
          <AppIcon :name="showByokKey ? 'eye-off' : 'eye'" :size="14" />
        </button>
      </div>
    </label>

    <p v-if="errorText" class="auth-feedback is-error" role="alert">{{ errorText }}</p>

    <button type="submit" class="btn btn-primary auth-submit" :disabled="busy">
      {{ busy ? '保存中…' : '保存并启用自定义 API' }}
    </button>
  </form>

  <footer class="auth-byok-foot">
    <button type="button" class="byok-gray-link" :disabled="busy" @click="emit('switch-login')">
      ← 返回登录原页账号（领 300 体验积分）
    </button>
  </footer>
</template>

<style scoped>
.auth-body {
  padding: 14px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 13px;
  overflow-y: auto;
}

.auth-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  letter-spacing: var(--tracking-snug);
  color: var(--ink-primary);
}

.auth-sub {
  margin-top: 4px;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
}

.auth-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.auth-field > span {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.ui-input {
  width: 100%;
  height: 36px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: var(--text-sm);
  outline: none;
  transition: border-color 0.16s, box-shadow 0.16s, background 0.16s;
}

.ui-input:focus {
  border-color: var(--accent);
  background: var(--bg-elevated);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.auth-submit {
  width: 100%;
  height: 38px;
  font-size: var(--text-sm);
}

.auth-feedback.is-error {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  color: var(--danger);
  background: var(--danger-soft);
  border: 1px solid var(--danger-border);
}

.auth-byok-foot {
  padding: 11px 20px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.byok-gray-link {
  border: none;
  background: transparent;
  color: var(--ink-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: var(--border-default);
  transition: color 0.15s, text-decoration-color 0.15s;
}

.byok-gray-link:hover:not(:disabled) {
  color: var(--ink-secondary);
  text-decoration-color: var(--ink-secondary);
}

.preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preset-chip {
  border: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  color: var(--ink-secondary);
  font-size: var(--text-xs);
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
}

.preset-chip:hover {
  border-color: var(--border-strong);
  color: var(--ink-primary);
}

.preset-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
}

.secret-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.secret-input {
  padding-right: 36px;
}

.secret-eye {
  position: absolute;
  right: 5px;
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

.secret-eye:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}
</style>
