import type { AutoUpdateMode } from './ipc'

export type UpdateChannel = 'website' | 'github'
export type UpdateDownloadSource = 'silent' | 'manual' | ''

export interface UpdateAssetInfo {
  name: string
  downloadUrl: string
  size: number
}

export interface UpdateReleaseInfo {
  version: string
  tagName: string
  name: string
  publishedAt: string
  htmlUrl: string
  notes: string
  asset: UpdateAssetInfo | null
}

export interface UpdateBuildInfo {
  version: string
  releaseTag: string
  commitSha: string
  shortSha: string
  builtAtUtc: string
  channel: UpdateChannel
  githubRepo: string
  websiteUrl: string
  manualMirrorBaseUrl: string
  silentMirrorBaseUrl: string
  canSelfUpdate: boolean
  platform: string
  arch: string
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'failed'

export interface UpdateStateSnapshot {
  status: UpdateStatus
  autoUpdateMode: AutoUpdateMode
  downloadSource: UpdateDownloadSource
  pendingInstallOnQuit: boolean
  build: UpdateBuildInfo
  release: UpdateReleaseInfo | null
  stage: string
  progress: number | null
  downloadedPath: string
  message: string
  checkedAt: number | null
}
