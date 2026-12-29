<script setup lang="ts">
import { computed } from 'vue'
import { openSettingsPage } from '@renderer/stores/app'
import { downloadAppUpdate, installAppUpdate, updaterState } from '@renderer/stores/updater'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'

const isSilentDownloading = computed(
  () => updaterState.status === 'downloading' && updaterState.downloadSource === 'silent'
)

const showUpdateButton = computed(() => {
  if (!updaterState.release) return false
  return (
    updaterState.status === 'available' ||
    updaterState.status === 'downloading' ||
    updaterState.status === 'downloaded' ||
    updaterState.status === 'installing' ||
    updaterState.status === 'failed'
  )
})

const isBusy = computed(
  () =>
    updaterState.status === 'installing' ||
    (updaterState.status === 'downloading' && !isSilentDownloading.value)
)

const updateButtonLabel = computed(() => {
  switch (updaterState.status) {
    case 'available':
      return '发现新版'
    case 'downloading':
      return isSilentDownloading.value ? '后台下载中' : updaterState.stage || '下载中…'
    case 'downloaded':
      return updaterState.build.canSelfUpdate ? '重启更新' : '安装新版'
    case 'installing':
      return '正在更新…'
    case 'failed':
      return '更新失败'
    default:
      return ''
  }
})

const updateButtonTitle = computed(() => {
  const local = `v${updaterState.build.version}`
  const target = updaterState.release?.tagName ?? ''
  switch (updaterState.status) {
    case 'available': {
      const actionHint = updaterState.release?.asset
        ? '点击下载新版本安装包'
        : updaterState.build.channel === 'website'
          ? '点击前往官网下载'
          : '点击前往发布页下载'
      return `发现新版本 ${target}（当前 ${local}）· ${actionHint}`
    }
    case 'downloading':
      return isSilentDownloading.value
        ? `${updaterState.stage || '正在后台下载更新…'} · 点击打开设置页查看进度`
        : `正在下载新版本安装包：${updaterState.stage || '处理中…'}`
    case 'downloaded':
      return updaterState.build.canSelfUpdate
        ? updaterState.pendingInstallOnQuit
          ? `新版本 ${target} 已就绪（退出应用时自动更新）· 点击立即重启并更新`
          : `新版本 ${target} 已下载就绪 · 点击立即安装并重启`
        : `${updaterState.message || '安装包已下载完成'} · 点击打开安装`
    case 'installing':
      return `正在安装 ${target} 并准备重启…`
    case 'failed':
      return `${updaterState.message || '更新失败'}\n点击打开设置页查看详情或重试`
    default:
      return ''
  }
})

async function onUpdateButtonClick(): Promise<void> {
  if (isBusy.value) return
  if (isSilentDownloading.value || updaterState.status === 'failed') {
    openSettingsPage('updates')
    return
  }
  if (updaterState.status === 'downloaded') {
    const result = await installAppUpdate()
    if (result.message) toast(result.message)
    return
  }
  if (updaterState.status === 'available') {
    toast(
      updaterState.release?.asset
        ? `正在下载新版本 ${updaterState.release.tagName}…`
        : `正在打开 ${updaterState.release?.tagName ?? '最新'} 下载页…`
    )
    const result = await downloadAppUpdate()
    if (result.message) toast(result.message)
  }
}
</script>

<template>
  <button
    v-if="showUpdateButton"
    class="update-btn"
    :class="{
      available: updaterState.status === 'available',
      downloading: updaterState.status === 'downloading' || updaterState.status === 'installing',
      downloaded: updaterState.status === 'downloaded',
      failed: updaterState.status === 'failed'
    }"
    :disabled="isBusy"
    :title="updateButtonTitle"
    @click="onUpdateButtonClick"
  >
    <span
      v-if="updaterState.status === 'downloading' || updaterState.status === 'installing'"
      class="update-spinner"
      aria-hidden="true"
    />
    <AppIcon v-else-if="updaterState.status === 'available'" name="download" :size="13" />
    <AppIcon
      v-else-if="updaterState.status === 'downloaded'"
      :name="updaterState.build.canSelfUpdate ? 'refresh' : 'folder-open'"
      :size="13"
    />
    <AppIcon v-else-if="updaterState.status === 'failed'" name="alert" :size="13" />
    <span>{{ updateButtonLabel }}</span>
    <span
      v-if="updaterState.status === 'available' || updaterState.status === 'downloaded' || updaterState.status === 'failed'"
      class="update-dot"
      aria-hidden="true"
    />
  </button>
</template>
