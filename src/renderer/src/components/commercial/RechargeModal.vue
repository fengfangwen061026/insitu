<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { resolveDisplayName, type CommercialAccountState } from '@shared/commercial'
import {
  formatBonusExpiry,
  formatCredits,
  isLowCreditsBalance
} from '@renderer/core/commercial'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountAvatar from '@renderer/components/commercial/AccountAvatar.vue'
import CommercialLoginForm from '@renderer/components/commercial/CommercialLoginForm.vue'
import RechargePackagesPanel from '@renderer/components/commercial/RechargePackagesPanel.vue'

const emit = defineEmits<{ close: []; paid: [] }>()

const api = window.electronAPI
const account = ref<CommercialAccountState | null>(null)
const loading = ref(true)
let active = true
let unsubscribe: (() => void) | undefined

const displayName = computed(() =>
  resolveDisplayName(account.value?.nickname, account.value?.email, '原页读者')
)
const lowBalance = computed(() =>
  account.value
    ? isLowCreditsBalance(account.value.aiMode, account.value.loggedIn, account.value.availableCredits)
    : false
)
const bonusExpiry = computed(() =>
  account.value ? formatBonusExpiry(account.value.bonusCredits, account.value.bonusExpiresAt) : null
)

async function refreshAccount(): Promise<void> {
  try {
    const next = await api.commercialStatus()
    if (active) account.value = next
  } finally {
    if (active) loading.value = false
  }
}

function onPaid(): void {
  void refreshAccount()
  emit('paid')
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopImmediatePropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  unsubscribe = api.onCommercialBalanceChanged((next) => {
    if (active) account.value = next
  })
  void refreshAccount()
})

onBeforeUnmount(() => {
  active = false
  window.removeEventListener('keydown', onKeydown, true)
  unsubscribe?.()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-spring" appear>
      <div class="modal-backdrop" @click.self="emit('close')">
        <section
          class="modal-surface recharge-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recharge-modal-title"
        >
          <header class="modal-head">
            <div class="head-copy">
              <h2 id="recharge-modal-title" class="modal-title">
                {{ account?.loggedIn ? '积分充值' : '登录并充值积分' }}
              </h2>
              <p class="modal-sub">
                {{ account?.loggedIn ? '选择积分套餐，支付宝付款后自动到账' : '邮箱一键登录后即可选购积分套餐并解锁文档导出' }}
              </p>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-icon modal-close"
              title="关闭"
              aria-label="关闭"
              @click="emit('close')"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <div class="modal-body">
            <div v-if="account?.loggedIn" class="wallet-summary" :class="{ 'is-low': lowBalance }">
              <div class="wallet-user">
                <AccountAvatar
                  :avatar="account.avatar"
                  :display-name="displayName"
                  :size="36"
                />
                <div class="user-copy">
                  <div class="user-name-row">
                    <span class="user-name">{{ displayName }}</span>
                    <span class="export-pill" :class="{ unlocked: account.exportUnlocked }">
                      {{ account.exportUnlocked ? '导出已解锁' : '首充解锁导出' }}
                    </span>
                  </div>
                  <span v-if="account.email" class="user-email">{{ account.email }}</span>
                </div>
              </div>

              <div class="wallet-balance">
                <span class="balance-label">当前可用</span>
                <div class="balance-value-row">
                  <strong class="balance-num">{{ formatCredits(account.availableCredits) }}</strong>
                  <span class="balance-unit">积分</span>
                </div>
              </div>

              <div class="wallet-breakdown">
                <span>体验 {{ formatCredits(account.bonusCredits) }}</span>
                <span class="sep">·</span>
                <span>已购 {{ formatCredits(account.paidCredits) }}</span>
                <template v-if="account.reservedCredits > 0">
                  <span class="sep">·</span>
                  <span>占用中 {{ formatCredits(account.reservedCredits) }}</span>
                </template>
                <span v-if="bonusExpiry" class="expiry-note" :class="{ soon: bonusExpiry.soon }">
                  {{ bonusExpiry.text }}
                </span>
              </div>
            </div>

            <div v-if="loading" class="modal-loading">
              <span class="breath-dots" aria-hidden="true"><span /><span /><span /></span>
              <span>正在读取账号与积分信息…</span>
            </div>

            <CommercialLoginForm
              v-else-if="!account?.loggedIn"
              submit-label="登录并查看套餐"
              @logged-in="account = $event"
            />

            <RechargePackagesPanel
              v-else
              :logged-in="account.loggedIn"
              variant="modal"
              @paid="onPaid"
              @done="emit('close')"
            />
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.recharge-modal {
  width: min(468px, 100%);
  max-height: 88vh;
}

.modal-head {
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.head-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.modal-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  color: var(--ink-primary);
}

.modal-sub {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  line-height: var(--leading-snug);
}

.modal-close {
  flex-shrink: 0;
  margin-top: -2px;
}

.modal-body {
  padding: 16px 20px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wallet-summary {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 10px 12px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.wallet-summary.is-low {
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.wallet-user {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.user-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.user-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.user-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.export-pill {
  font-size: 10px;
  font-weight: var(--weight-medium);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-muted);
  flex-shrink: 0;
}

.export-pill.unlocked {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

.user-email {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wallet-balance {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 2px;
  flex-shrink: 0;
}

.balance-label {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.balance-value-row {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
}

.balance-num {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-semibold);
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.wallet-summary.is-low .balance-num {
  color: var(--amber);
}

.balance-unit {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.wallet-breakdown {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

.wallet-breakdown .sep {
  color: var(--ink-faint);
}

.expiry-note {
  margin-left: auto;
  color: var(--ink-secondary);
}

.expiry-note.soon {
  color: var(--amber);
  font-weight: var(--weight-semibold);
}

.modal-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 0;
  font-size: var(--text-xs);
  color: var(--ink-muted);
}
</style>
