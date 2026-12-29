import { reactive } from 'vue'
import { DEFAULT_AUTO_UPDATE_MODE } from '@shared/ipc'
import type { UpdateStateSnapshot } from '@shared/updater'

/* ============ 自动更新状态（官网渠道 / GitHub Releases） ============ */
export const updaterState = reactive<UpdateStateSnapshot>({
  status: 'idle',
  autoUpdateMode: DEFAULT_AUTO_UPDATE_MODE,
  downloadSource: '',
  pendingInstallOnQuit: false,
  build: {
    version: '0.0.1',
    releaseTag: 'v0.0.1',
    commitSha: '',
    shortSha: 'dev',
    builtAtUtc: '',
    channel: 'github',
    githubRepo: '',
    websiteUrl: '',
    manualMirrorBaseUrl: '',
    silentMirrorBaseUrl: '',
    canSelfUpdate: false,
    platform: '',
    arch: ''
  },
  release: null,
  stage: '',
  progress: null,
  downloadedPath: '',
  message: '',
  checkedAt: null
})

function applyUpdaterState(next: UpdateStateSnapshot): void {
  updaterState.status = next.status
  updaterState.autoUpdateMode = next.autoUpdateMode
  updaterState.downloadSource = next.downloadSource
  updaterState.pendingInstallOnQuit = next.pendingInstallOnQuit
  updaterState.build = { ...next.build }
  updaterState.release = next.release
    ? { ...next.release, asset: next.release.asset ? { ...next.release.asset } : null }
    : null
  updaterState.stage = next.stage
  updaterState.progress = next.progress
  updaterState.downloadedPath = next.downloadedPath
  updaterState.message = next.message
  updaterState.checkedAt = next.checkedAt
}

let updaterUnsubscribe: (() => void) | null = null

export async function initUpdater(): Promise<void> {
  if (!updaterUnsubscribe) {
    updaterUnsubscribe = window.electronAPI.onUpdaterState((next) => {
      applyUpdaterState(next)
    })
  }
  const current = await window.electronAPI.updaterGetState()
  applyUpdaterState(current)
}

export async function checkAppUpdate(): Promise<UpdateStateSnapshot> {
  const next = await window.electronAPI.updaterCheck()
  applyUpdaterState(next)
  return next
}

export async function downloadAppUpdate(): Promise<UpdateStateSnapshot> {
  const next = await window.electronAPI.updaterDownload()
  applyUpdaterState(next)
  return next
}

export async function installAppUpdate(): Promise<UpdateStateSnapshot> {
  const next = await window.electronAPI.updaterInstall()
  applyUpdaterState(next)
  return next
}

export async function openUpdateReleasePage(): Promise<boolean> {
  return window.electronAPI.updaterOpenRelease()
}
