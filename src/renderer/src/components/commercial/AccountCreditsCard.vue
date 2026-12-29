<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { resolveDisplayName, type CommercialAccountState } from '@shared/commercial'
import {
  formatBonusExpiry,
  formatCredits,
  isLowCreditsBalance
} from '@renderer/core/commercial'
import {
  cleanIpcError,
  commercialState,
  openAuthModal,
  openSettingsPage,
  refreshLlmReady
} from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountAvatar from '@renderer/components/commercial/AccountAvatar.vue'
import CommercialLoginForm from '@renderer/components/commercial/CommercialLoginForm.vue'
import RechargePackagesPanel from '@renderer/components/commercial/RechargePackagesPanel.vue'

const props = defineProps<{
  open: boolean
  anchorEl: HTMLElement | null
}>()

const emit = defineEmits<{
  close: []
}>()

const api = window.electronAPI
const cardRef = ref<HTMLElement | null>(null)
const rechargePanelRef = ref<InstanceType<typeof RechargePackagesPanel> | null>(null)
const account = ref<CommercialAccountState | null>(null)
const refreshing = ref(false)
const actionBusy = ref(false)
const now = ref(Date.now())
const cardStyle = ref<Record<string, string>>({})

let active = true
let unsubscribe: (() => void) | undefined
let clock: ReturnType<typeof setInterval> | undefined

const CARD_WIDTH = 364
const VIEWPORT_MARGIN = 12
const ANCHOR_GAP = 10

const loggedIn = computed(() => account.value?.loggedIn ?? commercialState.loggedIn)
const aiMode = computed(() => account.value?.aiMode ?? commercialState.aiMode)
const email = computed(() => account.value?.email ?? commercialState.email)
const avatar = computed(() => account.value?.avatar ?? commercialState.avatar)
const availableCredits = computed(
  () => account.value?.availableCredits ?? commercialState.availableCredits
)
const displayName = computed(() =>
  resolveDisplayName(
    account.value?.nickname ?? commercialState.nickname,
    loggedIn.value ? email.value : '',
    loggedIn.value ? '原页读者' : '本地阅读者'
  )
)
const lowBalance = computed(() =>
  isLowCreditsBalance(aiMode.value, loggedIn.value, availableCredits.value)
)
const bonusExpiry = computed(() =>
  account.value
    ? formatBonusExpiry(account.value.bonusCredits, account.value.bonusExpiresAt, now.value)
    : null
)

function updatePosition(): void {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(CARD_WIDTH, vw - VIEWPORT_MARGIN * 2)
  const rect = props.anchorEl?.getBoundingClientRect()

  if (!rect) {
    cardStyle.value = {
      width: `${width}px`,
      left: `${VIEWPORT_MARGIN}px`,
      bottom: `${VIEWPORT_MARGIN + 64}px`,
      maxHeight: `${Math.max(320, vh - VIEWPORT_MARGIN * 2 - 64)}px`
    }
    return
  }

  const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, vw - width - VIEWPORT_MARGIN))
  const spaceAbove = rect.top - ANCHOR_GAP - VIEWPORT_MARGIN
  const maxHeight = Math.min(640, Math.max(300, spaceAbove))
  const bottom = Math.max(VIEWPORT_MARGIN, vh - rect.top + ANCHOR_GAP)
  cardStyle.value = {
    width: `${width}px`,
    left: `${Math.round(left)}px`,
    bottom: `${Math.round(bottom)}px`,
    maxHeight: `${Math.round(maxHeight)}px`
  }
}

async function refreshAccount(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  try {
    const next = await api.commercialStatus()
    if (active) {
      account.value = next
      now.value = Date.now()
    }
    await refreshLlmReady()
  } catch (err) {
    if (active) toast(cleanIpcError(err), { tone: 'error' })
  } finally {
    if (active) refreshing.value = false
  }
}

function onLoggedIn(next: CommercialAccountState): void {
  account.value = next
  now.value = Date.now()
  void refreshLlmReady()
  toast('已登录原页账号')
}

function onPaid(): void {
  void refreshAccount()
  toast('充值已到账，积分已更新')
}

async function switchToHostedMode(): Promise<void> {
  if (actionBusy.value) return
  actionBusy.value = true
  try {
    const next = await api.commercialSetConfig({ aiMode: 'hosted' })
    if (active) account.value = next
    await refreshLlmReady()
    toast('已切换为原页积分模式')
  } catch (err) {
    toast(cleanIpcError(err), { tone: 'error' })
  } finally {
    if (active) actionBusy.value = false
  }
}

async function onLogout(): Promise<void> {
  if (actionBusy.value) return
  actionBusy.value = true
  try {
    await api.commercialLogout()
    rechargePanelRef.value?.resetOrder()
    await refreshAccount()
    emit('close')
    toast('已退出当前账号')
  } catch (err) {
    toast(cleanIpcError(err), { tone: 'error' })
  } finally {
    if (active) actionBusy.value = false
  }
}

function runAndClose(action: () => void): void {
  emit('close')
  action()
}

function onOutsideMouseDown(e: MouseEvent): void {
  if (!props.open) return
  const target = e.target as Node | null
  if (!target) return
  if (cardRef.value?.contains(target)) return
  if (props.anchorEl?.contains(target)) return
  emit('close')
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.open) {
    e.stopImmediatePropagation()
    emit('close')
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      updatePosition()
      window.addEventListener('mousedown', onOutsideMouseDown, true)
      window.addEventListener('keydown', onKeydown, true)
      window.addEventListener('resize', updatePosition)
      await refreshAccount()
      if (!active || !props.open) return
      await nextTick()
      updatePosition()
    } else {
      window.removeEventListener('mousedown', onOutsideMouseDown, true)
      window.removeEventListener('keydown', onKeydown, true)
      window.removeEventListener('resize', updatePosition)
      rechargePanelRef.value?.stopPolling()
    }
  },
  { immediate: true }
)

onMounted(() => {
  unsubscribe = api.onCommercialBalanceChanged((next) => {
    if (active) {
      account.value = next
      now.value = Date.now()
    }
  })
  clock = setInterval(() => {
    now.value = Date.now()
  }, 60_000)
})

onBeforeUnmount(() => {
  active = false
  window.removeEventListener('mousedown', onOutsideMouseDown, true)
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', updatePosition)
  if (clock !== undefined) clearInterval(clock)
  unsubscribe?.()
})
</script>

<template>
  <Teleport to="body">
    <Transition name="card-pop-up">
      <section
        v-if="open"
        ref="cardRef"
        class="account-credits-card"
        :style="cardStyle"
        role="dialog"
        aria-label="账号、积分与充值"
      >
        <!-- ① 账号信息 -->
        <header class="card-account-head">
          <div class="account-identity">
            <AccountAvatar
              :guest="!loggedIn && aiMode === 'hosted'"
              :avatar="avatar"
              :display-name="displayName"
              :size="36"
            />
            <div class="account-copy">
              <div class="account-name-row">
                <strong class="account-name" :title="displayName">
                  {{ loggedIn || aiMode === 'byok' ? displayName : '未登录原页账号' }}
                </strong>
                <span class="mode-pill" :class="{ byok: aiMode === 'byok' }">
                  {{ aiMode === 'byok' ? '自定义 API' : '原页积分' }}
                </span>
              </div>
              <div class="account-sub" :title="email || '自定义 API 模式'">
                {{ loggedIn ? (email || '已登录原页账号') : aiMode === 'byok' ? '本地阅读者 · 自定义 API 模式' : '邮箱一键登录 · 跨设备同步' }}
              </div>
            </div>
          </div>

          <div class="head-tools">
            <button
              type="button"
              class="btn btn-ghost btn-icon tool-btn"
              title="编辑头像与昵称"
              aria-label="编辑头像与昵称"
              @click="runAndClose(() => openAuthModal('profile'))"
            >
              <AppIcon name="edit" :size="13" />
            </button>
            <button
              v-if="loggedIn"
              type="button"
              class="btn btn-ghost btn-icon tool-btn"
              :class="{ spinning: refreshing }"
              title="刷新积分余额"
              aria-label="刷新积分余额"
              :disabled="refreshing"
              @click="refreshAccount"
            >
              <AppIcon name="refresh" :size="13" />
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-icon tool-btn"
              title="关闭"
              aria-label="关闭"
              @click="emit('close')"
            >
              <AppIcon name="close" :size="13" />
            </button>
          </div>
        </header>

        <div class="card-scroll-body">
          <!-- ② 积分数量 -->
          <div class="credits-hero" :class="{ 'is-low': lowBalance }">
            <div class="credits-main">
              <span class="credits-label">可用积分</span>
              <div class="credits-value-row">
                <strong class="credits-num">
                  {{ loggedIn ? formatCredits(availableCredits) : '0' }}
                </strong>
                <span class="credits-unit">积分</span>
                <span v-if="lowBalance" class="status-chip warn">余额偏低</span>
                <span v-else-if="account?.loggedIn && account.exportUnlocked" class="status-chip ok">
                  导出已解锁
                </span>
                <span v-else-if="loggedIn" class="status-chip">首充解锁导出</span>
              </div>
            </div>

            <div v-if="account?.loggedIn" class="credits-breakdown">
              <div class="bk-item">
                <span class="bk-label">体验积分</span>
                <strong class="bk-val">{{ formatCredits(account.bonusCredits) }}</strong>
              </div>
              <div class="bk-item">
                <span class="bk-label">已购积分</span>
                <strong class="bk-val">{{ formatCredits(account.paidCredits) }}</strong>
              </div>
              <div v-if="account.reservedCredits > 0" class="bk-item">
                <span class="bk-label">任务占用中</span>
                <strong class="bk-val">{{ formatCredits(account.reservedCredits) }}</strong>
              </div>
            </div>

            <div v-if="bonusExpiry" class="bonus-expiry-row" :class="{ soon: bonusExpiry.soon }">
              <AppIcon name="sparkle" :size="11" />
              <span>{{ bonusExpiry.text }}</span>
            </div>

            <div v-if="loggedIn && aiMode === 'byok'" class="byok-mode-bar">
              <span>当前使用自定义 API，不会消耗原页积分</span>
              <button
                type="button"
                class="mini-btn"
                :disabled="actionBusy"
                @click="switchToHostedMode"
              >
                切回原页积分
              </button>
            </div>
          </div>

          <!-- ③ 积分充值（已登录直接内嵌套餐与下单；未登录内嵌登录领取 300 积分） -->
          <div class="card-recharge-section">
            <RechargePackagesPanel
              v-if="loggedIn"
              ref="rechargePanelRef"
              :logged-in="loggedIn"
              variant="popover"
              @paid="onPaid"
              @done="emit('close')"
            />

            <CommercialLoginForm
              v-else
              compact
              submit-label="登录并领取 300 体验积分"
              @logged-in="onLoggedIn"
            />
          </div>
        </div>

        <!-- 底部快捷管理 -->
        <footer class="card-footer">
          <div class="footer-left">
            <button type="button" class="foot-link" @click="runAndClose(() => openSettingsPage('account'))">
              <AppIcon name="user" :size="12" />
              <span>{{ loggedIn ? '账号与账单' : '账号设置' }}</span>
            </button>
            <button
              type="button"
              class="foot-link"
              @click="
                runAndClose(() =>
                  aiMode === 'hosted' ? openAuthModal('byok') : openSettingsPage('llm')
                )
              "
            >
              <AppIcon name="sliders" :size="12" />
              <span>{{ aiMode === 'hosted' ? '自定义 API' : '模型设置' }}</span>
            </button>
          </div>
          <button
            v-if="loggedIn"
            type="button"
            class="foot-link danger"
            :disabled="actionBusy"
            @click="onLogout"
          >
            退出登录
          </button>
        </footer>
      </section>
    </Transition>
  </Teleport>
</template>

<style scoped>
.account-credits-card {
  position: fixed;
  z-index: 260;
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  color: var(--ink-primary);
  overflow: hidden;
  transform-origin: bottom left;
}

.card-pop-up-enter-active {
  transition:
    opacity 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.card-pop-up-leave-active {
  transition:
    opacity 0.14s var(--ease-accel),
    transform 0.15s var(--ease-accel);
}

.card-pop-up-enter-from {
  opacity: 0;
  transform: translateY(8px) scale(0.95);
}

.card-pop-up-leave-to {
  opacity: 0;
  transform: translateY(5px) scale(0.97);
}

.card-account-head {
  padding: 13px 14px 11px;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.account-identity {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.account-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.account-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.account-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mode-pill {
  font-size: 10px;
  font-weight: var(--weight-medium);
  line-height: 1.25;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  border: 1px solid var(--accent-ring);
  flex-shrink: 0;
}

.mode-pill.byok {
  background: var(--bg-subtle);
  color: var(--ink-muted);
  border-color: var(--border-subtle);
}

.account-sub {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.head-tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.tool-btn {
  width: 26px;
  height: 26px;
}

.tool-btn.spinning svg {
  animation: spin 0.75s linear infinite;
}

.card-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.credits-hero {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px 13px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.credits-hero.is-low {
  background: var(--amber-soft);
  border-color: var(--amber-border);
}

.credits-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.credits-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
}

.credits-value-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px;
}

.credits-num {
  font-family: var(--font-display);
  font-size: var(--text-2xl);
  font-weight: var(--weight-semibold);
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.credits-hero.is-low .credits-num {
  color: var(--amber);
}

.credits-unit {
  font-size: var(--text-xs);
  color: var(--ink-muted);
}

.status-chip {
  margin-left: 2px;
  font-size: 10px;
  font-weight: var(--weight-medium);
  padding: 1.5px 7px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-muted);
}

.status-chip.ok {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

.status-chip.warn {
  background: var(--bg-elevated);
  border-color: var(--amber-border);
  color: var(--amber);
  font-weight: var(--weight-semibold);
}

.credits-breakdown {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.bk-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.bk-label {
  font-size: 10.5px;
  color: var(--ink-muted);
}

.bk-val {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.bonus-expiry-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--text-2xs);
  color: var(--ink-secondary);
}

.bonus-expiry-row.soon {
  color: var(--amber);
  font-weight: var(--weight-semibold);
}

.byok-mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-xs);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.card-recharge-section {
  display: flex;
  flex-direction: column;
}

.card-footer {
  padding: 9px 14px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.footer-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.foot-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 3px 5px;
  border-radius: var(--radius-xs);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
  cursor: pointer;
  transition: background-color 0.15s var(--ease-decel), color 0.15s var(--ease-decel);
}

.foot-link:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.foot-link.danger {
  color: var(--ink-muted);
}

.foot-link.danger:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
}

.foot-link:disabled {
  opacity: 0.5;
  cursor: wait;
}
</style>
