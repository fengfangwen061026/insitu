<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  CREDITS_MICRO,
  resolveDisplayName,
  type AiProviderMode,
  type CommercialAccountState,
  type CreditLedgerItem
} from '@shared/commercial'
import {
  COMMERCIAL_LEDGER_LABELS,
  COMMERCIAL_LEGAL_LINKS,
  formatBonusExpiry,
  formatCredits,
  formatSignedCredits,
  isLowCreditsBalance
} from '@renderer/core/commercial'
import { cleanIpcError, openAuthModal, refreshLlmReady } from '@renderer/stores/app'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountAvatar from '@renderer/components/commercial/AccountAvatar.vue'
import CommercialLoginForm from '@renderer/components/commercial/CommercialLoginForm.vue'
import RechargePackagesPanel from '@renderer/components/commercial/RechargePackagesPanel.vue'
import ConfirmDialog, { type ConfirmDialogPayload } from '@renderer/components/common/ConfirmDialog.vue'

const api = window.electronAPI
const state = ref<CommercialAccountState>()
const ledger = ref<CreditLedgerItem[]>([])
const address = ref('')
const message = ref('')
const messageTone = ref<'info' | 'error'>('info')
const busy = ref(false)
const confirmDelete = ref(false)
const now = ref(Date.now())
let active = true
let unsubscribe: (() => void) | undefined
let clock: ReturnType<typeof setInterval> | undefined

const deleteDialog = computed<ConfirmDialogPayload | null>(() =>
  confirmDelete.value
    ? {
        title: '注销原页账号',
        message: '账号与积分将被删除，此操作不可撤销。本机文档不会被删除。',
        confirmText: '注销账号',
        danger: true
      }
    : null
)

const displayName = computed(() =>
  resolveDisplayName(state.value?.nickname, state.value?.email, '原页读者')
)
const lowBalance = computed(() =>
  state.value
    ? isLowCreditsBalance(state.value.aiMode, state.value.loggedIn, state.value.availableCredits)
    : false
)
const bonusExpiry = computed(() =>
  state.value
    ? formatBonusExpiry(state.value.bonusCredits, state.value.bonusExpiresAt, now.value)
    : null
)

watch(
  () => state.value?.apiBaseUrl,
  (value) => {
    address.value = value ?? ''
  }
)

async function run(action: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  message.value = ''
  messageTone.value = 'info'
  try {
    await action()
  } catch (e) {
    message.value = cleanIpcError(e)
    messageTone.value = 'error'
  } finally {
    busy.value = false
  }
}

async function refresh(): Promise<void> {
  state.value = await api.commercialStatus()
  ledger.value = state.value.loggedIn ? await api.commercialLedger() : []
  await refreshLlmReady()
}

onMounted(() => {
  unsubscribe = api.onCommercialBalanceChanged((next) => {
    const emailChanged = state.value?.email !== next.email
    const balanceChanged = state.value?.availableCredits !== next.availableCredits
    if (emailChanged || !next.loggedIn) ledger.value = []
    state.value = next
    if (next.loggedIn && (emailChanged || balanceChanged)) {
      void api.commercialLedger().then((rows) => {
        if (active && state.value?.loggedIn && state.value.email === next.email) ledger.value = rows
      }).catch(() => {})
    }
  })
  clock = setInterval(() => {
    now.value = Date.now()
  }, 60_000)
  void run(refresh)
})

onBeforeUnmount(() => {
  active = false
  if (clock !== undefined) clearInterval(clock)
  unsubscribe?.()
})

function setMode(aiMode: AiProviderMode): void {
  void run(async () => {
    state.value = await api.commercialSetConfig({ aiMode })
    await refreshLlmReady()
  })
}

function saveAddress(nextAddress = address.value): void {
  const trimmed = nextAddress.trim()
  void run(async () => {
    const updated = await api.commercialSetConfig({ apiBaseUrl: trimmed })
    state.value = updated
    address.value = updated.apiBaseUrl
    await refresh()
    message.value = updated.apiBaseUrl ? '服务地址已保存' : '已恢复默认服务地址'
  })
}

function onLoggedIn(next: CommercialAccountState): void {
  state.value = next
  void run(refresh)
}

function logout(): void {
  void run(async () => {
    await api.commercialLogout()
    await refresh()
    message.value = '已退出登录'
  })
}

function removeAccount(): void {
  void run(async () => {
    await api.commercialDeleteAccount()
    confirmDelete.value = false
    await refresh()
    message.value = '账号已注销'
  })
}
</script>

<template>
  <div class="settings-subpage">
    <!-- 1. 账号与积分总览 -->
    <section class="pref-card">
      <div class="pref-card-head">
        <span class="pref-head-title">
          <AppIcon name="user" :size="15" class="pref-icon" />
          <span>原页账号与积分</span>
        </span>
        <span
          v-if="state?.loggedIn"
          class="head-pill"
          :class="state.exportUnlocked ? 'ok' : lowBalance ? 'warn' : undefined"
        >
          {{ state.exportUnlocked ? '导出已解锁' : lowBalance ? '余额偏低' : '首充解锁导出' }}
        </span>
      </div>

      <div v-if="!state?.loggedIn" class="pref-card-body">
        <CommercialLoginForm :disabled="busy || !state" @logged-in="onLoggedIn" />
      </div>

      <div v-else class="pref-card-body">
        <div class="account-profile-row">
          <AccountAvatar :avatar="state.avatar" :display-name="displayName" :size="46" />
          <div class="account-profile-copy">
            <strong class="account-name">{{ displayName }}</strong>
            <span class="account-email">{{ state.email || '已登录' }} · 头像与昵称已云端同步</span>
          </div>
          <button class="btn btn-sm" type="button" @click="openAuthModal('profile')">
            <AppIcon name="edit" :size="12" />
            <span>编辑资料</span>
          </button>
        </div>

        <div class="wallet-panel" :class="{ 'is-low': lowBalance }" aria-label="积分余额">
          <div class="wallet-hero">
            <span class="wallet-label">可用积分</span>
            <div class="wallet-hero-val">
              <strong class="wallet-num">{{ formatCredits(state.availableCredits) }}</strong>
              <span class="wallet-unit">积分</span>
            </div>
          </div>
          <div class="wallet-stats">
            <div class="stat-box">
              <span class="stat-label">体验积分</span>
              <strong class="stat-val">{{ formatCredits(state.bonusCredits) }}</strong>
            </div>
            <div class="stat-box">
              <span class="stat-label">已购积分</span>
              <strong class="stat-val">{{ formatCredits(state.paidCredits) }}</strong>
            </div>
            <div v-if="state.reservedCredits > 0" class="stat-box">
              <span class="stat-label">任务占用中</span>
              <strong class="stat-val">{{ formatCredits(state.reservedCredits) }}</strong>
            </div>
          </div>
          <p v-if="bonusExpiry" class="bonus-banner" :class="{ soon: bonusExpiry.soon }">
            <AppIcon name="sparkle" :size="12" />
            <span>{{ bonusExpiry.text }}</span>
          </p>
        </div>

        <div class="actions">
          <button class="btn btn-sm" type="button" :disabled="busy" @click="run(refresh)">
            <AppIcon name="refresh" :size="12" />
            <span>刷新余额与流水</span>
          </button>
          <button class="btn btn-sm" type="button" :disabled="busy" @click="logout">退出登录</button>
          <button class="btn btn-ghost btn-sm danger-text" type="button" :disabled="busy" @click="confirmDelete = true">
            注销账号
          </button>
        </div>
      </div>
    </section>

    <!-- 2. 内嵌积分充值 -->
    <section class="pref-card">
      <div class="pref-card-head">
        <span class="pref-head-title">
          <AppIcon name="award" :size="15" class="pref-icon" />
          <span>积分充值</span>
        </span>
        <span class="head-pill">支付宝 · 自动到账</span>
      </div>
      <div class="pref-card-body">
        <RechargePackagesPanel
          v-if="state?.loggedIn"
          :logged-in="state.loggedIn"
          variant="modal"
          :show-legal="false"
          :closable="false"
          @paid="run(refresh)"
        />
        <p v-else class="desc">请先在上方完成邮箱登录，即可在此直接选购积分套餐并完成支付宝充值。</p>
      </div>
    </section>

    <!-- 3. 账单流水 -->
    <section v-if="state?.loggedIn" class="pref-card">
      <div class="pref-card-head">
        <span class="pref-head-title">
          <AppIcon name="layers" :size="15" class="pref-icon" />
          <span>最近账单流水</span>
        </span>
        <span class="head-pill">{{ ledger.length }} 条</span>
      </div>
      <div class="pref-card-body">
        <p v-if="!ledger.length" class="desc">暂无积分变动记录</p>
        <ul v-else class="ledger">
          <li v-for="item in ledger" :key="item.id">
            <span class="ledger-kind">{{ COMMERCIAL_LEDGER_LABELS[item.kind] ?? '积分变动' }}</span>
            <strong class="ledger-amount" :class="{ positive: item.amountMicro > 0 }">
              {{ formatSignedCredits(item.amountMicro / CREDITS_MICRO) }}
            </strong>
            <time>
              {{
                item.createdAt
                  ? new Date(item.createdAt < 1e12 ? item.createdAt * 1000 : item.createdAt).toLocaleString('zh-CN')
                  : ''
              }}
            </time>
          </li>
        </ul>
      </div>
    </section>

    <!-- 4. AI 模式 -->
    <section class="pref-card">
      <div class="pref-card-head">
        <span class="pref-head-title">
          <AppIcon name="sliders" :size="15" class="pref-icon" />
          <span>AI 服务模式</span>
        </span>
        <span class="head-pill">{{ state?.aiMode === 'byok' ? '自定义 API' : '原页积分' }}</span>
      </div>
      <div class="pref-card-body">
        <div class="seg-control inline" aria-label="AI 模式">
          <button
            v-for="mode in (['hosted', 'byok'] as const)"
            :key="mode"
            type="button"
            :class="{ active: state?.aiMode === mode }"
            :aria-pressed="state?.aiMode === mode"
            :disabled="busy || !state"
            @click="setMode(mode)"
          >
            {{ mode === 'hosted' ? '原页积分' : '自定义 API' }}
          </button>
        </div>
        <p class="desc">
          原页积分模式开箱即用，内置默认 AI 服务，按文档字数与任务量动态消耗积分；自定义 API 模式使用你在「AI 模型与翻译」中自行配置的接口，不消耗原页积分。
        </p>
        <details v-if="state" class="advanced">
          <summary>高级设置</summary>
          <form class="account-field" @submit.prevent="saveAddress()">
            <label class="account-field">
              自定义云端服务地址
              <input
                v-model.trim="address"
                class="ui-input"
                type="url"
                autocomplete="off"
                spellcheck="false"
                :placeholder="state.apiBaseUrlLocked ? '已由系统配置锁定' : '留空使用默认服务，输入 HTTPS 地址可替换'"
                :disabled="state.apiBaseUrlLocked"
              />
            </label>
            <p class="desc">
              {{
                state.apiBaseUrlLocked
                  ? '当前服务地址已由系统配置锁定。'
                  : state.apiBaseUrl
                    ? '当前已替换为自定义服务地址；清空保存或恢复默认即可切回内置服务，更改后将退出当前登录状态。'
                    : '默认使用内置云端服务；输入自定义 HTTPS 地址保存后将替换默认地址，并退出当前登录状态。'
              }}
            </p>
            <div class="actions">
              <button class="btn btn-sm" type="submit" :disabled="busy || state.apiBaseUrlLocked || address === state.apiBaseUrl">
                保存地址
              </button>
              <button
                v-if="state.apiBaseUrl && !state.apiBaseUrlLocked"
                class="btn btn-ghost btn-sm"
                type="button"
                :disabled="busy"
                @click="saveAddress('')"
              >
                恢复默认
              </button>
            </div>
          </form>
        </details>
      </div>
    </section>

    <!-- 5. 服务条款与售后 -->
    <section class="pref-card">
      <div class="pref-card-head">
        <span class="pref-head-title">
          <AppIcon name="help" :size="15" class="pref-icon" />
          <span>服务条款与售后</span>
        </span>
      </div>
      <div class="pref-card-body">
        <p class="desc">
          本机文档、译文、单词本与导读进度默认保存在本地，云端不会存储你的文档原文。充值后 7 天内未消耗付费积分支持凭支付宝订单号申请全额退款。
        </p>
        <div class="legal-links">
          <a :href="COMMERCIAL_LEGAL_LINKS.terms" target="_blank" rel="noopener noreferrer">用户服务协议</a>
          <a :href="COMMERCIAL_LEGAL_LINKS.privacy" target="_blank" rel="noopener noreferrer">隐私政策</a>
          <a :href="COMMERCIAL_LEGAL_LINKS.refund" target="_blank" rel="noopener noreferrer">积分与退款说明</a>
          <span class="legal-contact">
            客服邮箱：{{ COMMERCIAL_LEGAL_LINKS.supportEmail }} · 微信：{{ COMMERCIAL_LEGAL_LINKS.supportWechat }}
          </span>
        </div>
      </div>
    </section>

    <p v-if="message" class="status-banner" :class="messageTone" role="status">{{ message }}</p>
    <ConfirmDialog :dialog="deleteDialog" :busy="busy" @close="!busy && (confirmDelete = false)" @confirm="removeAccount" />
  </div>
</template>

<style scoped>
.account-field {
  display: grid;
  gap: 6px;
}

.account-profile-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.account-profile-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.account-name {
  font-size: var(--text-md);
  color: var(--ink-primary);
}

.account-email {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wallet-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.wallet-panel.is-low {
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.wallet-hero {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.wallet-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
}

.wallet-hero-val {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.wallet-num {
  font-family: var(--font-display);
  font-size: var(--text-2xl);
  font-weight: var(--weight-semibold);
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.wallet-panel.is-low .wallet-num {
  color: var(--amber);
}

.wallet-unit {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.wallet-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.stat-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stat-label {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.stat-val {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.bonus-banner {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  color: var(--ink-secondary);
}

.bonus-banner.soon {
  color: var(--amber);
  font-weight: var(--weight-semibold);
}

.danger-text {
  color: var(--danger);
}

.danger-text:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

.advanced summary {
  cursor: pointer;
  font-size: var(--text-xs);
  color: var(--ink-secondary);
}

.advanced form {
  margin-top: 10px;
}

.ledger {
  list-style: none;
  padding: 0;
  margin: 0;
}

.ledger li {
  display: grid;
  grid-template-columns: 1fr auto minmax(130px, auto);
  align-items: baseline;
  gap: 12px;
  padding: 9px 0;
  border-top: 1px solid var(--border-subtle);
  font-size: var(--text-sm);
}

.ledger li:first-child {
  border-top: none;
  padding-top: 2px;
}

.ledger-kind {
  color: var(--ink-primary);
}

.ledger-amount {
  font-variant-numeric: tabular-nums;
  color: var(--ink-secondary);
}

.ledger-amount.positive {
  color: var(--sage);
}

.ledger time {
  color: var(--ink-muted);
  text-align: right;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.legal-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: var(--text-xs);
}

.legal-links a {
  color: var(--accent-ink);
  text-decoration: none;
}

.legal-links a:hover {
  text-decoration: underline;
}

.legal-contact {
  color: var(--ink-muted);
}

.status-banner {
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  padding: 10px 13px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--sage-border);
  background: var(--sage-soft);
  color: var(--sage);
  word-break: break-word;
}

.status-banner.error {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}
</style>
