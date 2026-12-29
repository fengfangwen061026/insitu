import { computed, onScopeDispose, ref } from 'vue'
import { parseIpcError } from '@shared/appErrors'
import {
  COMMERCIAL_POLL_INTERVAL_MS,
  type CarbonOrder,
  type CreditPackage
} from '@shared/commercial'
import { isSafeExternalUrl } from '@shared/platform'
import {
  formatOrderCheckedAt,
  isSafeQrDataUrl,
  isTerminalOrderStatus
} from '@renderer/core/commercial'
import { cleanIpcError } from '@renderer/stores/app'

export type RechargeMessageTone = 'info' | 'success' | 'warn' | 'error'

export interface UseCommercialRechargeOptions {
  isLoggedIn: () => boolean
  onPaid?: () => void | Promise<void>
}

export function useCommercialRecharge(options: UseCommercialRechargeOptions) {
  const api = window.electronAPI
  const packages = ref<CreditPackage[]>([])
  const loadingPackages = ref(false)
  const packagesError = ref('')
  const busy = ref(false)
  const purchasingSkuId = ref<string | null>(null)
  const order = ref<CarbonOrder | null>(null)
  const attempt = ref<{ skuId: string; idempotencyKey: string } | null>(null)
  const message = ref('')
  const messageTone = ref<RechargeMessageTone>('info')

  let active = true
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let packagesSeq = 0

  const qrImage = computed(() => {
    const raw = order.value?.qrCode
    return isSafeQrDataUrl(raw) ? raw : undefined
  })

  const externalPaymentUrl = computed(() => {
    const raw = order.value?.externalPaymentUrl ?? ''
    return isSafeExternalUrl(raw) ? raw : undefined
  })

  const expireAtLabel = computed(() => formatOrderCheckedAt(order.value?.expireTime))

  const checkedAtLabel = computed(() => formatOrderCheckedAt(order.value?.checkedAt))

  const isPaid = computed(() => order.value?.status.toUpperCase() === 'PAID')

  const isOrderActive = computed(() => Boolean(attempt.value) && !isPaid.value)

  const isVerifyingUnknown = computed(() => order.value?.providerStatus === 'UNKNOWN')

  const activePackage = computed(() => {
    const skuId = attempt.value?.skuId
    if (!skuId) return null
    return packages.value.find((item) => item.skuId === skuId) ?? null
  })

  function stopPolling(): void {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer)
      pollTimer = undefined
    }
  }

  function resetOrder(): void {
    stopPolling()
    attempt.value = null
    order.value = null
    purchasingSkuId.value = null
    message.value = ''
    messageTone.value = 'info'
  }

  function clearAll(): void {
    resetOrder()
    packages.value = []
    packagesError.value = ''
  }

  async function loadPackages(force = false): Promise<void> {
    if (!options.isLoggedIn()) {
      clearAll()
      return
    }
    if (loadingPackages.value && !force) return
    const seq = ++packagesSeq
    loadingPackages.value = true
    packagesError.value = ''
    try {
      const list = await api.commercialPackages()
      if (!active || seq !== packagesSeq) return
      packages.value = list
    } catch (err) {
      if (!active || seq !== packagesSeq) return
      packagesError.value = cleanIpcError(err)
    } finally {
      if (active && seq === packagesSeq) {
        loadingPackages.value = false
      }
    }
  }

  function schedulePoll(): void {
    stopPolling()
    if (!active) return
    pollTimer = setTimeout(() => {
      void pollOrder()
    }, COMMERCIAL_POLL_INTERVAL_MS)
  }

  async function pollOrder(): Promise<void> {
    const key = order.value?.idempotencyKey
    if (!key || !active) return
    stopPolling()
    try {
      const result = await api.commercialPollOrder(key)
      if (!active || order.value?.idempotencyKey !== key) return
      order.value = { ...order.value, ...result }
      if (result.status.toUpperCase() === 'PAID') {
        stopPolling()
        message.value = '充值已到账，积分已入账并永久解锁文档导出。'
        messageTone.value = 'success'
        await options.onPaid?.()
        return
      }
      if (isTerminalOrderStatus(result.status)) {
        stopPolling()
        attempt.value = null
        order.value = null
        message.value = '订单已结束，可重新选择套餐下单。'
        messageTone.value = 'warn'
        return
      }
      if (result.providerStatus === 'UNKNOWN') {
        message.value = '正在确认支付结果，请勿重复付款，到账后会自动更新。'
        messageTone.value = 'warn'
      } else {
        message.value = '等待支付宝付款完成，支付后将自动确认到账。'
        messageTone.value = 'info'
      }
    } catch {
      if (!active || order.value?.idempotencyKey !== key) return
      message.value = '暂未确认到账，系统将继续自动检查，如已付款请稍候片刻。'
      messageTone.value = 'warn'
    }
    schedulePoll()
  }

  async function checkNow(): Promise<void> {
    if (busy.value || !order.value) return
    busy.value = true
    try {
      await pollOrder()
    } finally {
      if (active) busy.value = false
    }
  }

  async function purchase(skuId: string): Promise<void> {
    if (busy.value || !skuId) return
    busy.value = true
    purchasingSkuId.value = skuId
    message.value = ''
    messageTone.value = 'info'
    try {
      let nextAttempt = attempt.value
      if (!nextAttempt || nextAttempt.skuId !== skuId) {
        stopPolling()
        order.value = null
        nextAttempt = { skuId, idempotencyKey: crypto.randomUUID() }
        attempt.value = nextAttempt
      }
      const result = await api.commercialCreateOrder({ ...nextAttempt })
      if (!active) return
      order.value = result
      if (result.status.toUpperCase() === 'PAID') {
        stopPolling()
        message.value = '充值已到账，积分已入账并永久解锁文档导出。'
        messageTone.value = 'success'
        await options.onPaid?.()
        return
      }
      if (isTerminalOrderStatus(result.status)) {
        stopPolling()
        attempt.value = null
        order.value = null
        message.value =
          result.status.toUpperCase() === 'EXPIRED'
            ? '付款链接已过期，请重新选择套餐。'
            : '订单已关闭，请重新选择套餐。'
        messageTone.value = 'warn'
        return
      }
      const hasQr = Boolean(qrImage.value)
      message.value = result.paymentOpened
        ? hasQr
          ? '已在浏览器打开支付宝付款页面，也可直接用手机支付宝扫码付款，支付完成后会自动到账。'
          : '已在浏览器打开支付宝付款页面，支付完成后会自动到账。'
        : hasQr
          ? '请使用手机支付宝「扫一扫」扫描下方二维码完成付款，支付完成后会自动到账。'
          : '未能生成付款信息，请点击下方按钮重试。'
      messageTone.value = result.paymentOpened || hasQr ? 'info' : 'warn'
      schedulePoll()
    } catch (err) {
      if (!active) return
      const { code, message: errMsg } = parseIpcError(err)
      if (code !== 'ORDER_RETRYABLE') {
        stopPolling()
        attempt.value = null
        order.value = null
      }
      message.value = errMsg
      messageTone.value = 'error'
    } finally {
      if (active) {
        busy.value = false
        purchasingSkuId.value = null
      }
    }
  }

  onScopeDispose(() => {
    active = false
    stopPolling()
  })

  return {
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
  }
}
