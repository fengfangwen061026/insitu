<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { resolveDisplayName, type CommercialAccountState } from '@shared/commercial'
import {
  cleanIpcError,
  closeAuthModal,
  refreshLlmReady,
  ui
} from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import appIconUrl from '@renderer/assets/app-icon.png'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountByokForm from '@renderer/components/commercial/AccountByokForm.vue'
import AccountProfileForm from '@renderer/components/commercial/AccountProfileForm.vue'
import CommercialLoginForm from '@renderer/components/commercial/CommercialLoginForm.vue'

const mode = computed(() => ui.authModalMode)
const busy = ref(false)
const loginFormBusy = ref(false)
const isBusy = computed(() => busy.value || loginFormBusy.value)

watch(mode, () => {
  busy.value = false
  loginFormBusy.value = false
})

function handleClose(): void {
  if (isBusy.value) return
  closeAuthModal()
}

function switchMode(next: 'login' | 'byok' | 'profile'): void {
  if (isBusy.value) return
  ui.authModalMode = next
}

async function onLoggedIn(loggedInAccount: CommercialAccountState): Promise<void> {
  busy.value = true
  try {
    let account = loggedInAccount
    if (account.aiMode !== 'hosted') {
      account = await window.electronAPI.commercialSetConfig({ aiMode: 'hosted' })
    }
    await refreshLlmReady()
    if (!account.nickname && !account.avatar) {
      ui.authModalMode = 'profile'
      toast('登录成功，可设置头像与昵称')
    } else {
      const name = resolveDisplayName(account.nickname, account.email)
      closeAuthModal()
      toast(`欢迎回来，${name}`)
    }
  } catch (err) {
    toast(cleanIpcError(err), { tone: 'error' })
  } finally {
    busy.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && mode.value) {
    e.preventDefault()
    e.stopPropagation()
    handleClose()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay-fade">
      <div v-if="mode" class="auth-backdrop" @click.self="handleClose">
        <section
          class="auth-modal"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="`auth-modal-title-${mode}`"
        >
          <header class="auth-top">
            <div class="auth-kicker">
              <span class="auth-mark">
                <img :src="appIconUrl" alt="" width="24" height="24" draggable="false" class="auth-mark-img" />
              </span>
              <span v-if="mode === 'login'">
                {{ ui.authModalFromOnboarding ? '使用引导完成 · 开始精读' : '原页 · Insitu 账号' }}
              </span>
              <span v-else-if="mode === 'byok'">自定义 API</span>
              <span v-else>个人资料设置</span>
            </div>

            <button
              type="button"
              class="btn btn-ghost btn-icon auth-close"
              title="关闭（Esc）"
              aria-label="关闭浮窗"
              :disabled="isBusy"
              @click="handleClose"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <!-- Mode 1: Primary Account Login (reusing CommercialLoginForm) -->
          <template v-if="mode === 'login'">
            <div class="auth-body">
              <div>
                <h2 id="auth-modal-title-login" class="auth-title">登录原页账号</h2>
                <p class="auth-sub">邮箱验证码一键登录，免配置启用双语翻译、语境查词与知识库伴读</p>
              </div>

              <CommercialLoginForm
                :disabled="busy"
                perk-text="首次登录即赠 300 体验积分（约 3 万英文词，3 天有效）"
                submit-label="登录账号"
                @busy-change="loginFormBusy = $event"
                @logged-in="onLoggedIn"
              />
            </div>

            <footer class="auth-byok-foot">
              <span>更习惯自有模型？</span>
              <button type="button" class="byok-gray-link" :disabled="isBusy" @click="switchMode('byok')">
                使用自定义 API →
              </button>
            </footer>
          </template>

          <!-- Mode 2: Provide Own API Key -->
          <AccountByokForm
            v-else-if="mode === 'byok'"
            v-model:busy="busy"
            @switch-login="switchMode('login')"
            @saved="closeAuthModal()"
          />

          <!-- Mode 3: Set Avatar & Nickname -->
          <AccountProfileForm
            v-else-if="mode === 'profile'"
            v-model:busy="busy"
            @close="handleClose"
            @saved="closeAuthModal()"
          />
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.auth-backdrop {
  position: fixed;
  inset: 0;
  z-index: 360;
  background: var(--bg-backdrop);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
  -webkit-app-region: no-drag;
}

.auth-modal {
  width: min(442px, 100%);
  max-height: calc(100vh - 40px);
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  animation: modal-pop 0.24s var(--ease-out);
}

.auth-top {
  padding: 15px 16px 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.auth-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-muted);
}

.auth-mark {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.auth-mark-img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}

.auth-close {
  color: var(--ink-muted);
}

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
</style>
