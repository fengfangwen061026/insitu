<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  AVATAR_PRESET_IDS,
  MAX_AVATAR_DATA_URL_BYTES,
  MAX_NICKNAME_LENGTH,
  isAvatarDataUrl,
  normalizeNickname,
  resolveAvatarInitial,
  resolveAvatarPreset,
  resolveDisplayName,
  type AvatarPresetId
} from '@shared/commercial'
import { formatCredits } from '@renderer/core/commercial'
import { cleanIpcError, commercialState, refreshLlmReady } from '@renderer/stores/app'
import { toast } from '@renderer/utils/toast'
import AppIcon from '@renderer/components/AppIcon.vue'
import AccountAvatar from '@renderer/components/commercial/AccountAvatar.vue'

const props = defineProps<{
  busy: boolean
}>()

const emit = defineEmits<{
  'update:busy': [value: boolean]
  close: []
  saved: []
}>()

const AVATAR_PRESET_LABELS: Record<AvatarPresetId, string> = {
  indigo: '靛蓝',
  sage: '松绿',
  amber: '琥珀',
  plum: '梅紫',
  rose: '玫红',
  slate: '岩灰'
}

const profileNickname = ref(commercialState.nickname)
const profileAvatar = ref(commercialState.avatar)
const avatarInputRef = ref<HTMLInputElement | null>(null)
const errorText = ref('')

const previewName = computed(() =>
  resolveDisplayName(
    profileNickname.value,
    commercialState.loggedIn ? commercialState.email : '',
    commercialState.loggedIn ? '原页读者' : '本地阅读者'
  )
)
const previewInitial = computed(() => resolveAvatarInitial(previewName.value))
const activePreset = computed<AvatarPresetId | null>(() =>
  isAvatarDataUrl(profileAvatar.value) ? null : resolveAvatarPreset(profileAvatar.value)
)

function selectPresetAvatar(id: AvatarPresetId): void {
  profileAvatar.value = `preset:${id}`
  errorText.value = ''
}

async function encodeCroppedAvatar(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const sx = Math.floor((bitmap.width - side) / 2)
    const sy = Math.floor((bitmap.height - side) / 2)
    const size = 160
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('图片处理失败，请重试')
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size)
    for (const [mime, quality] of [
      ['image/webp', 0.86],
      ['image/jpeg', 0.84],
      ['image/jpeg', 0.65]
    ] as const) {
      const encoded = canvas.toDataURL(mime, quality)
      if (encoded.startsWith(`data:${mime};base64,`) && encoded.length <= MAX_AVATAR_DATA_URL_BYTES) {
        return encoded
      }
    }
    throw new Error('图片体积过大，请选择更小的图片')
  } finally {
    bitmap.close()
  }
}

async function onAvatarFileChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
    errorText.value = '仅支持 PNG、JPG 或 WebP 图片'
    return
  }
  errorText.value = ''
  try {
    profileAvatar.value = await encodeCroppedAvatar(file)
  } catch (err) {
    errorText.value = cleanIpcError(err)
  }
}

async function onSubmit(): Promise<void> {
  if (props.busy) return
  emit('update:busy', true)
  errorText.value = ''
  try {
    const nickname = normalizeNickname(profileNickname.value)
    await window.electronAPI.commercialUpdateProfile({
      nickname,
      avatar: profileAvatar.value
    })
    await refreshLlmReady()
    toast(commercialState.loggedIn ? '头像与昵称已同步至云端账号' : '头像与昵称已保存')
    emit('saved')
  } catch (err) {
    errorText.value = cleanIpcError(err)
  } finally {
    emit('update:busy', false)
  }
}
</script>

<template>
  <form class="auth-body" @submit.prevent="onSubmit">
    <div>
      <h2 id="auth-modal-title-profile" class="auth-title">设置头像与昵称</h2>
      <p class="auth-sub">
        {{
          commercialState.loggedIn
            ? `与邮箱 ${commercialState.email} 绑定，自动云端同步至你的所有设备`
            : '将显示在左下角账号卡片中，登录邮箱账号后支持云端同步'
        }}
      </p>
    </div>

    <div class="profile-avatar-stage">
      <AccountAvatar
        :avatar="profileAvatar"
        :display-name="previewName"
        :size="54"
      />
      <div class="profile-avatar-controls">
        <div class="profile-avatar-head">
          <span>选择预设或上传头像</span>
          <div class="profile-upload-actions">
            <button type="button" class="mini-upload-btn" @click="avatarInputRef?.click()">
              <AppIcon name="upload" :size="11" />
              <span>上传图片</span>
            </button>
            <button
              v-if="isAvatarDataUrl(profileAvatar)"
              type="button"
              class="mini-reset-btn"
              @click="selectPresetAvatar('amber')"
            >
              恢复预设
            </button>
          </div>
        </div>
        <input
          ref="avatarInputRef"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          @change="onAvatarFileChange"
        />
        <div class="avatar-preset-row">
          <button
            v-for="presetId in AVATAR_PRESET_IDS"
            :key="presetId"
            type="button"
            class="avatar-preset-btn"
            :class="[`preset-${presetId}`, { active: activePreset === presetId }]"
            :title="`预设色 · ${AVATAR_PRESET_LABELS[presetId]}`"
            @click="selectPresetAvatar(presetId)"
          >
            {{ previewInitial }}
          </button>
        </div>
      </div>
    </div>

    <label class="auth-field">
      <span>显示昵称</span>
      <input
        v-model="profileNickname"
        class="ui-input"
        :maxlength="MAX_NICKNAME_LENGTH"
        placeholder="输入显示昵称（留空则显示邮箱前缀）"
      />
    </label>

    <div class="profile-preview-bar">
      <div class="profile-preview-left">
        <AccountAvatar
          :avatar="profileAvatar"
          :display-name="previewName"
          :size="28"
        />
        <div class="profile-preview-text">
          <strong>{{ previewName }}</strong>
          <span v-if="commercialState.loggedIn">
            ✦ {{ formatCredits(commercialState.availableCredits) }} 积分
          </span>
          <span v-else>自定义 API</span>
        </div>
      </div>
      <span class="profile-preview-tag">左下角效果</span>
    </div>

    <p v-if="errorText" class="auth-feedback is-error" role="alert">{{ errorText }}</p>

    <div class="profile-actions">
      <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">
        稍后再说
      </button>
      <button type="submit" class="btn btn-primary auth-submit-inline" :disabled="busy">
        {{ busy ? '同步保存中…' : '保存并开始使用' }}
      </button>
    </div>
  </form>
</template>

<style scoped>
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

.auth-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.auth-field > span {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--ink-secondary);
}

.ui-input {
  width: 100%;
  height: 36px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--ink-primary);
  font-size: var(--text-sm);
  outline: none;
  transition: border-color 0.16s, box-shadow 0.16s, background 0.16s;
}

.ui-input:focus {
  border-color: var(--accent);
  background: var(--bg-elevated);
  box-shadow: 0 0 0 3px var(--accent-ring);
}

.auth-feedback.is-error {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  color: var(--danger);
  background: var(--danger-soft);
  border: 1px solid var(--danger-border);
}

.profile-avatar-stage {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 13px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.profile-avatar-controls {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.profile-avatar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
}

.profile-upload-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mini-upload-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--accent-ring);
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.mini-upload-btn:hover {
  background: var(--accent-soft-strong);
}

.mini-reset-btn {
  border: none;
  background: transparent;
  color: var(--ink-muted);
  font-size: var(--text-2xs);
  cursor: pointer;
  padding: 2px 4px;
}

.mini-reset-btn:hover {
  color: var(--ink-primary);
}

.avatar-preset-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.avatar-preset-btn {
  width: 25px;
  height: 25px;
  border-radius: 50%;
  border: none;
  color: #fcfbf8;
  font-size: 11px;
  font-weight: var(--weight-semibold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.14s var(--ease-out), box-shadow 0.14s;
}

.avatar-preset-btn:hover {
  transform: scale(1.08);
}

.avatar-preset-btn.active {
  box-shadow: 0 0 0 2px var(--bg-subtle), 0 0 0 4px var(--accent);
}

.avatar-preset-btn.preset-indigo { background: linear-gradient(135deg, #2b4c7e 0%, #4b74b2 100%); }
.avatar-preset-btn.preset-sage { background: linear-gradient(135deg, #2d6a4f 0%, #529471 100%); }
.avatar-preset-btn.preset-amber { background: linear-gradient(135deg, #8b4a2b 0%, #c07a49 100%); }
.avatar-preset-btn.preset-plum { background: linear-gradient(135deg, #5d4375 0%, #8a6aa6 100%); }
.avatar-preset-btn.preset-rose { background: linear-gradient(135deg, #9a454d 0%, #c86d75 100%); }
.avatar-preset-btn.preset-slate { background: linear-gradient(135deg, #434952 0%, #6c7480 100%); }

.profile-preview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px dashed var(--border-default);
}

.profile-preview-left {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.profile-preview-text {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.profile-preview-text strong {
  font-size: var(--text-sm);
  color: var(--ink-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-preview-text span {
  font-size: var(--text-2xs);
  color: var(--accent-ink);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.profile-preview-tag {
  font-size: var(--text-2xs);
  color: var(--ink-muted);
  flex-shrink: 0;
}

.profile-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.auth-submit-inline {
  flex: 1;
  height: 36px;
}
</style>
