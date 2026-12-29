<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { AutoUpdateMode } from '@shared/ipc'
import { formatPlatformLabel, normalizePlatformOS } from '@shared/platform'
import {
  checkAppUpdate,
  downloadAppUpdate,
  initUpdater,
  installAppUpdate,
  openUpdateReleasePage,
  updaterState
} from '@renderer/stores/updater'
import { cleanIpcError } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'

const modeSaving = ref(false)

onMounted(() => {
  void initUpdater()
})

const isWebsiteChannel = computed(() => updaterState.build.channel === 'website')
const isSilentDownloading = computed(
  () => updaterState.status === 'downloading' && updaterState.downloadSource === 'silent'
)
const isManualDownloading = computed(
  () => updaterState.status === 'downloading' && updaterState.downloadSource !== 'silent'
)
const isCheckDisabled = computed(
  () =>
    updaterState.status === 'checking' ||
    updaterState.status === 'installing' ||
    isManualDownloading.value
)
const isPrimaryBusy = computed(
  () =>
    updaterState.status === 'checking' ||
    updaterState.status === 'installing' ||
    isManualDownloading.value ||
    (isSilentDownloading.value && !isWebsiteChannel.value)
)

const AUTO_UPDATE_OPTIONS: Array<{ value: AutoUpdateMode; label: string; hint: string }> = [
  {
    value: 'auto-install',
    label: '自动下载并更新',
    hint: '后台自动下载并校验新版本，退出应用时自动完成更新（也可随时手动立即重启更新）。'
  },
  {
    value: 'auto-download',
    label: '自动下载，手动更新',
    hint: '后台自动下载并校验新版本，下载完成后提醒你手动安装并重启。'
  },
  {
    value: 'manual',
    label: '仅手动更新',
    hint: '关闭后台自动检查与下载，仅在你主动点击更新时下载并安装。'
  }
]

const activeModeHint = computed(
  () =>
    AUTO_UPDATE_OPTIONS.find((item) => item.value === updaterState.autoUpdateMode)?.hint ?? ''
)

const checkedAtText = computed(() => {
  if (!updaterState.checkedAt) return '尚未检查'
  return new Date(updaterState.checkedAt).toLocaleString('zh-CN', { hour12: false })
})

const versionPillText = computed(() => `v${updaterState.build.version}`)

const platformSummary = computed(() =>
  updaterState.build.platform
    ? formatPlatformLabel(normalizePlatformOS(updaterState.build.platform), updaterState.build.arch || undefined)
    : ''
)

const channelSourceText = computed(() => {
  if (isWebsiteChannel.value) {
    return '官方渠道'
  }
  return updaterState.build.githubRepo ? 'GitHub 开源发行版' : '开源发行版'
})

const canOpenRelease = computed(() =>
  isWebsiteChannel.value
    ? Boolean(updaterState.build.websiteUrl || updaterState.release?.htmlUrl)
    : Boolean(updaterState.release?.htmlUrl || updaterState.build.githubRepo)
)

const primaryButtonLabel = computed(() => {
  if (updaterState.status === 'installing') {
    return updaterState.stage || '正在安装并重启…'
  }
  if (isSilentDownloading.value) {
    return isWebsiteChannel.value ? '立即下载' : updaterState.stage || '后台下载中…'
  }
  if (isManualDownloading.value) {
    return updaterState.stage || '下载中…'
  }
  if (updaterState.status === 'downloaded') {
    return updaterState.build.canSelfUpdate ? '立即安装并重启' : '打开安装包'
  }
  if (updaterState.status === 'available') {
    if (!updaterState.release?.asset) {
      return isWebsiteChannel.value ? '前往官网下载' : '前往发布页下载'
    }
    return updaterState.build.canSelfUpdate ? '立即下载并更新' : '下载新版本安装包'
  }
  return updaterState.build.canSelfUpdate ? '检查并更新' : '检查并下载'
})

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${bytes} B`
}

async function handleSelectMode(mode: AutoUpdateMode): Promise<void> {
  if (modeSaving.value || updaterState.autoUpdateMode === mode) return
  const prev = updaterState.autoUpdateMode
  updaterState.autoUpdateMode = mode
  modeSaving.value = true
  try {
    await window.electronAPI.saveSettings({ autoUpdateMode: mode })
  } catch (err) {
    updaterState.autoUpdateMode = prev
    toast(cleanIpcError(err, '保存更新策略失败'))
  } finally {
    modeSaving.value = false
  }
}

async function handleCheckUpdate(): Promise<void> {
  const res = await checkAppUpdate()
  if (res.status === 'available') {
    toast(`发现新版本 ${res.release?.tagName ?? ''}`)
  } else if (res.status === 'up-to-date') {
    toast(res.message || '当前已是最新版本')
  } else if (res.status === 'failed' && res.message) {
    toast(res.message)
  }
}

async function handlePrimaryAction(): Promise<void> {
  if (isSilentDownloading.value && isWebsiteChannel.value) {
    toast('正在立即下载新版本…')
    const res = await downloadAppUpdate()
    if (res.message) toast(res.message)
    return
  }
  if (updaterState.status === 'downloaded') {
    const res = await installAppUpdate()
    if (res.message) toast(res.message)
    return
  }
  if (updaterState.status === 'available' && !updaterState.release?.asset) {
    await handleOpenRelease()
    return
  }
  if (updaterState.build.canSelfUpdate) {
    toast(`正在下载 ${updaterState.release?.tagName ?? '最新'} 更新包…`)
    const res = await installAppUpdate()
    if (res.message) toast(res.message)
    return
  }
  if (updaterState.status === 'available' && updaterState.release?.asset) {
    toast(`正在下载新版本 ${updaterState.release.tagName}…`)
  }
  const res = await downloadAppUpdate()
  if (res.message) toast(res.message)
}

async function handleOpenRelease(): Promise<void> {
  const opened = await openUpdateReleasePage()
  if (!opened) {
    toast('暂未配置发布页地址')
  }
}
</script>

<template>
  <section class="pref-card">
    <div class="pref-card-head">
      <div class="pref-head-title">
        <AppIcon name="download" :size="15" class="pref-icon" />
        <span>客户端更新</span>
      </div>
      <span class="ver-pill">{{ versionPillText }}</span>
    </div>

    <div class="pref-card-body">
      <p class="desc">
        <template v-if="isWebsiteChannel">
          自动检测客户端新版本并支持后台准备更新，安装包下载完成后将自动完成安全校验。
        </template>
        <template v-else>
          自动检测客户端新版本，安装包下载完成后将自动完成安全校验，也可前往发布页查看更新说明。
        </template>
      </p>

      <div class="setting-list">
        <div class="setting-row stack">
          <div class="setting-copy">
            <span class="setting-label">自动更新策略</span>
            <span class="setting-hint">{{ activeModeHint }}</span>
          </div>
          <div class="seg-control">
            <button
              v-for="opt in AUTO_UPDATE_OPTIONS"
              :key="opt.value"
              type="button"
              :disabled="modeSaving"
              :class="{ active: updaterState.autoUpdateMode === opt.value }"
              @click="handleSelectMode(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <div class="meta-grid">
        <div class="meta-row">
          <span class="meta-key">当前版本</span>
          <span class="meta-val">
            v{{ updaterState.build.version }}<template v-if="platformSummary">（{{ platformSummary }}）</template>
          </span>
        </div>
        <div class="meta-row">
          <span class="meta-key">更新渠道</span>
          <span class="meta-val">
            {{ channelSourceText }}
          </span>
        </div>
        <div class="meta-row">
          <span class="meta-key">上次检查</span>
          <span class="meta-val">{{ checkedAtText }}</span>
        </div>
      </div>

      <div v-if="updaterState.status === 'available' && updaterState.release" class="result ok">
        发现新版本：<b>{{ updaterState.release.tagName }}</b>
        <template v-if="updaterState.release.asset">
          <template v-if="updaterState.release.asset.size">
            （{{ formatBytes(updaterState.release.asset.size) }}）
          </template>
        </template>
        <template v-else>· 当前系统暂无直接安装包，请前往下载页手动下载</template>
      </div>
      <div v-else-if="updaterState.status === 'downloading'" class="result info">
        <template v-if="isSilentDownloading">
          后台下载中：{{ updaterState.stage || '处理中…' }}
        </template>
        <template v-else>
          正在下载新版本：{{ updaterState.stage || '处理中…' }}
        </template>
      </div>
      <div v-else-if="updaterState.status === 'installing'" class="result info">
        {{ updaterState.message || updaterState.stage || '正在安装更新并准备重启…' }}
      </div>
      <div v-else-if="updaterState.status === 'downloaded' && updaterState.message" class="result ok">
        ✓ {{ updaterState.message }}
      </div>
      <div v-else-if="updaterState.status === 'up-to-date' && updaterState.message" class="result ok">
        ✓ {{ updaterState.message }}
      </div>
      <div v-else-if="updaterState.status === 'failed' && updaterState.message" class="result">
        ✗ {{ updaterState.message }}
      </div>

      <div class="actions">
        <button type="button" class="btn" :disabled="isCheckDisabled" @click="handleCheckUpdate">
          <AppIcon name="refresh" :size="13" :class="{ spinning: updaterState.status === 'checking' }" />
          <span>{{ updaterState.status === 'checking' ? '检查中…' : '检查更新' }}</span>
        </button>
        <button type="button" class="btn btn-primary" :disabled="isPrimaryBusy" @click="handlePrimaryAction">
          <AppIcon
            :name="
              updaterState.status === 'downloaded'
                ? updaterState.build.canSelfUpdate
                  ? 'refresh'
                  : 'folder-open'
                : 'download'
            "
            :size="13"
          />
          <span>{{ primaryButtonLabel }}</span>
        </button>
        <button v-if="canOpenRelease" type="button" class="btn" @click="handleOpenRelease">
          <AppIcon name="arrow-right" :size="13" />
          <span>{{ isWebsiteChannel ? '访问官网' : '打开发布页' }}</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ver-pill {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-muted);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 2px 9px;
  border-radius: 999px;
}

.desc code {
  font-family: var(--font-mono);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  padding: 1px 6px;
  border-radius: 5px;
  font-size: var(--text-xs);
  color: var(--ink-primary);
}

.result.info {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent-ink);
}
</style>
