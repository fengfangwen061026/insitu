<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { CommercialAccountState } from '@shared/commercial'
import { cleanIpcError } from '@renderer/stores/app'
import AppIcon from '@renderer/components/AppIcon.vue'

withDefaults(
  defineProps<{
    compact?: boolean
    perkText?: string
    submitLabel?: string
    disabled?: boolean
  }>(),
  {
    compact: false,
    perkText: '首次登录即赠 300 体验积分（约 3 万英文词，3 天有效）',
    submitLabel: '登录账号',
    disabled: false
  }
)

const emit = defineEmits<{
  'logged-in': [state: CommercialAccountState]
  'busy-change': [busy: boolean]
}>()

const api = window.electronAPI
const email = ref('')
const code = ref('')
const sending = ref(false)
const submitting = ref(false)
const cooldown = ref(0)
const notice = ref('')
const noticeTone = ref<'info' | 'error'>('info')

let cooldownTimer: ReturnType<typeof setInterval> | undefined

function startCooldown(): void {
  clearCooldown()
  cooldown.value = 60
  cooldownTimer = setInterval(() => {
    if (cooldown.value <= 1) {
      clearCooldown()
      return
    }
    cooldown.value -= 1
  }, 1000)
}

function clearCooldown(): void {
  if (cooldownTimer !== undefined) {
    clearInterval(cooldownTimer)
    cooldownTimer = undefined
  }
  cooldown.value = 0
}

async function onSendCode(): Promise<void> {
  if (sending.value || submitting.value || cooldown.value > 0 || !email.value) return
  sending.value = true
  notice.value = ''
  try {
    await api.commercialSendCode(email.value)
    notice.value = '验证码已发送至邮箱，5 分钟内有效'
    noticeTone.value = 'info'
    startCooldown()
  } catch (err) {
    notice.value = cleanIpcError(err)
    noticeTone.value = 'error'
  } finally {
    sending.value = false
  }
}

async function onSubmit(): Promise<void> {
  if (submitting.value || sending.value || !email.value || !code.value) return
  submitting.value = true
  notice.value = ''
  try {
    const next = await api.commercialLogin({ email: email.value, code: code.value })
    code.value = ''
    clearCooldown()
    emit('logged-in', next)
  } catch (err) {
    notice.value = cleanIpcError(err)
    noticeTone.value = 'error'
  } finally {
    submitting.value = false
  }
}

watch([sending, submitting], ([isSending, isSubmitting]) => {
  emit('busy-change', isSending || isSubmitting)
})

onBeforeUnmount(() => {
  clearCooldown()
})
</script>

<template>
  <form class="commercial-login-form" :class="{ compact }" @submit.prevent="onSubmit">
    <div v-if="perkText" class="login-perk">
      <AppIcon name="sparkle" :size="13" class="perk-icon" />
      <span>{{ perkText }}</span>
    </div>

    <label class="login-field">
      <span class="field-label">邮箱地址</span>
      <input
        v-model.trim="email"
        class="ui-input"
        type="email"
        placeholder="name@example.com"
        autocomplete="email"
        :disabled="disabled || submitting"
        required
      />
    </label>

    <label class="login-field">
      <span class="field-label">邮箱验证码</span>
      <div class="code-row">
        <input
          v-model.trim="code"
          class="ui-input code-input"
          inputmode="numeric"
          autocomplete="one-time-code"
          placeholder="6 位数字验证码"
          maxlength="6"
          :disabled="disabled || submitting"
          required
        />
        <button
          type="button"
          class="btn code-btn"
          :disabled="disabled || sending || submitting || cooldown > 0 || !email"
          @click="onSendCode"
        >
          {{ sending ? '发送中…' : cooldown > 0 ? `${cooldown}s` : '获取验证码' }}
        </button>
      </div>
    </label>

    <p v-if="notice" class="login-notice" :class="noticeTone" role="status">
      <AppIcon :name="noticeTone === 'error' ? 'alert' : 'check-circle'" :size="13" />
      <span>{{ notice }}</span>
    </p>

    <button
      type="submit"
      class="btn btn-primary submit-btn"
      :disabled="disabled || submitting || !email || code.length < 6"
    >
      <span>{{ submitting ? '登录中…' : submitLabel }}</span>
    </button>
  </form>
</template>

<style scoped>
.commercial-login-form {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.commercial-login-form.compact {
  gap: 9px;
}

.login-perk {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-ring);
  color: var(--accent-ink);
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
}

.perk-icon {
  margin-top: 1px;
  flex-shrink: 0;
}

.login-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.code-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 7px;
  align-items: stretch;
}

.code-input {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
}

.code-btn {
  min-width: 92px;
  padding: 0 11px;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.commercial-login-form.compact .ui-input {
  padding: 6px 10px;
  font-size: var(--text-xs);
}

.commercial-login-form.compact .code-btn {
  min-width: 84px;
  padding: 0 9px;
}

.login-notice {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
}

.login-notice.info {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

.login-notice.error {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.submit-btn {
  width: 100%;
  height: 35px;
  margin-top: 2px;
}

.commercial-login-form.compact .submit-btn {
  height: 32px;
  font-size: var(--text-xs);
}
</style>
