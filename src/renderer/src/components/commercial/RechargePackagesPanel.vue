<script setup lang="ts">
import { watch } from 'vue'
import { COMMERCIAL_LEGAL_LINKS, formatCredits } from '@renderer/core/commercial'
import { useCommercialRecharge } from '@renderer/composables/useCommercialRecharge'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    loggedIn: boolean
    variant?: 'modal' | 'popover'
    showLegal?: boolean
    closable?: boolean
  }>(),
  {
    variant: 'modal',
    showLegal: true,
    closable: true
  }
)

const emit = defineEmits<{
  paid: []
  done: []
}>()

const {
  packages,
  loadingPackages,
  packagesError,
  busy,
  purchasingSkuId,
  order,
  attempt,
  activePackage,
  message,
  messageTone,
  qrImage,
  externalPaymentUrl,
  expireAtLabel,
  checkedAtLabel,
  isPaid,
  isOrderActive,
  isVerifyingUnknown,
  loadPackages,
  purchase,
  checkNow,
  resetOrder,
  clearAll,
  stopPolling
} = useCommercialRecharge({
  isLoggedIn: () => props.loggedIn,
  onPaid: () => {
    emit('paid')
  }
})

watch(
  () => props.loggedIn,
  (logged) => {
    if (logged) {
      void loadPackages()
    } else {
      clearAll()
    }
  },
  { immediate: true }
)

defineExpose({
  resetOrder,
  stopPolling
})
</script>

<template>
  <div class="recharge-panel" :class="`is-${variant}`">
    <!-- 状态 1：充值已到账 -->
    <div v-if="isPaid" class="paid-card">
      <div class="paid-icon">
        <AppIcon name="check-circle" :size="20" />
      </div>
      <div class="paid-copy">
        <div class="paid-title">充值已到账</div>
        <p class="paid-desc">
          {{ activePackage ? `${activePackage.name}（${formatCredits(activePackage.credits)} 积分）已入账，` : '' }}文档导出已永久解锁。
        </p>
      </div>
      <div class="paid-actions">
        <button type="button" class="btn btn-sm" @click="resetOrder">继续充值</button>
        <button v-if="closable" type="button" class="btn btn-primary btn-sm" @click="emit('done')">完成</button>
      </div>
    </div>

    <!-- 状态 2：已下单等待支付宝付款 / 核验 -->
    <div v-else-if="isOrderActive" class="order-stage">
      <div class="order-head">
        <div class="order-status-badge" :class="{ warn: isVerifyingUnknown }">
          <span class="breath-dots" aria-hidden="true"><span /><span /><span /></span>
          <span>{{ isVerifyingUnknown ? '正在确认支付结果' : '等待支付宝付款' }}</span>
        </div>
        <button type="button" class="mini-btn" :disabled="busy" @click="resetOrder">更换套餐</button>
      </div>

      <div v-if="activePackage" class="order-sku-summary">
        <div class="order-sku-left">
          <span class="order-sku-name">{{ activePackage.name || '积分包' }}</span>
          <span class="order-sku-credits">{{ formatCredits(activePackage.credits) }} 积分</span>
        </div>
        <strong class="order-sku-price">¥{{ (activePackage.priceFen / 100).toFixed(2) }}</strong>
      </div>

      <div v-if="qrImage" class="qr-stage">
        <div class="qr-frame">
          <img :src="qrImage" class="qr-img" alt="支付宝充值二维码" />
        </div>
        <span class="qr-caption">打开支付宝扫一扫完成付款</span>
      </div>

      <p v-if="message" class="stage-message" :class="messageTone" role="status">
        {{ message }}
      </p>

      <div class="order-meta-row">
        <span>支付完成后将自动刷新到账状态</span>
        <span v-if="expireAtLabel" class="checked-time">有效期至：{{ expireAtLabel }}</span>
        <span v-if="checkedAtLabel" class="checked-time">上次查询：{{ checkedAtLabel }}</span>
      </div>

      <div class="order-actions">
        <a
          v-if="externalPaymentUrl"
          class="btn btn-primary btn-sm order-primary-btn"
          :href="externalPaymentUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ order?.paymentOpened ? '重新打开支付页面' : '在浏览器中打开二维码' }}
        </a>
        <button
          v-else-if="!order || !qrImage"
          type="button"
          class="btn btn-primary btn-sm order-primary-btn"
          :disabled="busy"
          @click="attempt && purchase(attempt.skuId)"
        >
          <AppIcon name="refresh" :size="12" />
          <span>{{ busy ? '处理中…' : order ? '重新获取付款链接' : '重新发起支付' }}</span>
        </button>
        <button
          v-if="order"
          type="button"
          class="btn btn-sm order-primary-btn"
          :disabled="busy"
          @click="checkNow"
        >
          <AppIcon name="refresh" :size="12" />
          <span>{{ busy ? '查询中…' : '刷新到账状态' }}</span>
        </button>
      </div>
    </div>

    <!-- 状态 3：选择积分套餐 -->
    <div v-else class="packages-stage">
      <div class="packages-head">
        <span class="packages-heading">积分充值</span>
        <span class="packages-channel">支付宝 · 永不过期</span>
      </div>

      <div v-if="loadingPackages && packages.length === 0" class="packages-skeleton" aria-label="加载套餐中">
        <div v-for="i in 3" :key="i" class="skeleton-card" />
      </div>

      <div v-else-if="packagesError && packages.length === 0" class="packages-error">
        <div class="error-copy">
          <AppIcon name="alert" :size="14" />
          <span>{{ packagesError }}</span>
        </div>
        <button type="button" class="btn btn-sm" :disabled="loadingPackages" @click="loadPackages(true)">
          <AppIcon name="refresh" :size="12" />
          <span>重新加载</span>
        </button>
      </div>

      <div v-else-if="packages.length > 0" class="packages-list">
        <button
          v-for="item in packages"
          :key="item.skuId"
          type="button"
          class="package-card"
          :class="{
            recommended: item.credits === 6500,
            purchasing: purchasingSkuId === item.skuId
          }"
          :disabled="busy"
          @click="purchase(item.skuId)"
        >
          <div class="pkg-top">
            <div class="pkg-title-group">
              <strong class="pkg-name">{{ item.name || '积分包' }}</strong>
              <span v-if="item.credits === 6500" class="pkg-rec">推荐</span>
            </div>
            <strong class="pkg-price">
              <span class="pkg-currency">¥</span>{{ (item.priceFen / 100).toFixed(2) }}
            </strong>
          </div>
          <div class="pkg-bottom">
            <span class="pkg-credits">
              <b>{{ formatCredits(item.credits) }}</b> 积分 · 约 {{ formatCredits(item.credits / 100) }} 万词
            </span>
            <span class="pkg-cta">
              {{ purchasingSkuId === item.skuId ? '下单中…' : '充值 →' }}
            </span>
          </div>
        </button>
      </div>

      <div v-else class="packages-empty">
        <p class="empty-copy">暂未获取到可用积分套餐</p>
        <button type="button" class="btn btn-sm" :disabled="loadingPackages" @click="loadPackages(true)">
          {{ loadingPackages ? '加载中…' : '重新加载套餐' }}
        </button>
      </div>

      <p v-if="message" class="stage-message" :class="messageTone" role="status">
        {{ message }}
      </p>

      <p class="packages-note">
        <template v-if="variant === 'popover'">
          首充永久解锁多格式导出；词量为纯正文翻译参考值，查词与导读同步计费。
        </template>
        <template v-else>
          付费积分永不过期，任意首充永久解锁多格式文档导出。词量为常规英文正文纯翻译参考值，复杂图表、语境查词、划词问 AI 与导读功能将同步消耗积分。
        </template>
      </p>
    </div>

    <div v-if="showLegal" class="recharge-legal">
      <span>充值即同意</span>
      <a :href="COMMERCIAL_LEGAL_LINKS.terms" target="_blank" rel="noopener noreferrer">服务协议</a>
      <span class="dot">·</span>
      <a :href="COMMERCIAL_LEGAL_LINKS.privacy" target="_blank" rel="noopener noreferrer">隐私政策</a>
      <span class="dot">·</span>
      <a :href="COMMERCIAL_LEGAL_LINKS.refund" target="_blank" rel="noopener noreferrer">7 天未消耗退款</a>
      <span class="dot">·</span>
      <span>售后 {{ COMMERCIAL_LEGAL_LINKS.supportEmail }}</span>
    </div>
  </div>
</template>

<style scoped>
.recharge-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.packages-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.packages-heading {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-wide);
  color: var(--ink-secondary);
}

.packages-channel {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.packages-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.package-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 11px 13px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--ink-primary);
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.18s var(--ease-decel),
    border-color 0.18s var(--ease-decel),
    box-shadow 0.2s var(--ease-decel),
    transform var(--dur-spring) var(--ease-spring-snappy);
}

.is-popover .package-card {
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  gap: 4px;
}

.package-card:hover:not(:disabled) {
  background: var(--bg-elevated);
  border-color: var(--accent);
  box-shadow: 0 3px 10px var(--accent-soft);
  transform: translateY(-1px);
}

.package-card:active:not(:disabled) {
  transform: scale(0.985);
  transition-duration: var(--dur-press);
}

.package-card:disabled {
  opacity: 0.62;
  cursor: wait;
}

.package-card.recommended {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
}

.package-card.recommended:hover:not(:disabled) {
  background: var(--accent-soft-strong);
  border-color: var(--accent);
}

.pkg-top,
.pkg-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pkg-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pkg-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.is-popover .pkg-name {
  font-size: var(--text-xs);
}

.pkg-rec {
  font-size: 10px;
  font-weight: var(--weight-semibold);
  line-height: 1.2;
  padding: 1.5px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--ink-inverse);
}

.pkg-price {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  color: var(--ink-primary);
}

.is-popover .pkg-price {
  font-size: var(--text-md);
}

.pkg-currency {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  margin-right: 1px;
}

.pkg-credits {
  font-size: var(--text-xs);
  color: var(--ink-secondary);
  font-variant-numeric: tabular-nums;
}

.is-popover .pkg-credits {
  font-size: var(--text-2xs);
}

.pkg-credits b {
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
}

.pkg-cta {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  color: var(--accent-ink);
  flex-shrink: 0;
}

.packages-skeleton {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.skeleton-card {
  height: 54px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  animation: motion-breath-fade 1.6s var(--ease-breath) infinite;
}

.is-popover .skeleton-card {
  height: 46px;
}

.packages-error,
.packages-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  font-size: var(--text-xs);
  color: var(--ink-secondary);
}

.error-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--danger);
  min-width: 0;
}

.empty-copy {
  color: var(--ink-muted);
}

.packages-note {
  margin-top: 8px;
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

/* Active Payment Stage */
.order-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-default);
}

.order-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.order-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--accent-ink);
}

.order-status-badge.warn {
  color: var(--amber);
}

.order-sku-summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
}

.order-sku-left {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}

.order-sku-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.order-sku-credits {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

.order-sku-price {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
}

.qr-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 4px 0;
}

.qr-frame {
  padding: 10px;
  border-radius: var(--radius-md);
  background: #ffffff;
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-xs);
}

.qr-img {
  display: block;
  width: 148px;
  height: 148px;
  object-fit: contain;
}

.is-popover .qr-img {
  width: 132px;
  height: 132px;
}

.qr-caption {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
}

.order-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

.order-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.order-actions a.btn {
  text-decoration: none;
}

.order-primary-btn {
  flex: 1;
}

/* Status Message */
.stage-message {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
}

.stage-message.info {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}

.stage-message.warn {
  background: var(--amber-soft);
  border-color: var(--amber-border);
  color: var(--amber);
}

.stage-message.error {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.stage-message.success {
  background: var(--sage-soft);
  border-color: var(--sage-border);
  color: var(--sage);
}

/* Paid Success Card */
.paid-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 16px 14px;
  border-radius: var(--radius-md);
  background: var(--sage-soft);
  border: 1px solid var(--sage-border);
}

.paid-icon {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--bg-elevated);
  color: var(--sage);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-xs);
}

.paid-title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.paid-desc {
  margin-top: 3px;
  font-size: var(--text-xs);
  color: var(--ink-secondary);
  line-height: var(--leading-snug);
}

.paid-actions {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}

/* Legal Footer */
.recharge-legal {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
  color: var(--ink-muted);
}

.recharge-legal a {
  color: var(--accent-ink);
  text-decoration: none;
}

.recharge-legal a:hover {
  text-decoration: underline;
}

.recharge-legal .dot {
  color: var(--ink-faint);
}
</style>
