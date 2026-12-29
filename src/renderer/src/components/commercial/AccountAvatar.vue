<script setup lang="ts">
import { computed } from 'vue'
import { isAvatarDataUrl, resolveAvatarInitial, resolveAvatarPreset } from '@shared/commercial'
import AppIcon from '@renderer/components/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    avatar?: string
    displayName?: string
    size?: number
    guest?: boolean
  }>(),
  {
    avatar: '',
    displayName: '',
    size: 32,
    guest: false
  }
)

const hasImage = computed(() => !props.guest && isAvatarDataUrl(props.avatar))
const preset = computed(() => resolveAvatarPreset(props.avatar))
const initial = computed(() => resolveAvatarInitial(props.displayName || ''))
const boxStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  fontSize: `${Math.max(11, Math.round(props.size * 0.38))}px`
}))
</script>

<template>
  <span
    class="account-avatar"
    :class="props.guest ? 'is-guest' : hasImage ? 'is-image' : `preset-${preset}`"
    :style="boxStyle"
  >
    <AppIcon v-if="props.guest" name="user" :size="Math.round(props.size * 0.48)" />
    <img v-else-if="hasImage" :src="props.avatar" :alt="props.displayName || '用户头像'" class="avatar-img" />
    <span v-else>{{ initial }}</span>
  </span>
</template>

<style scoped>
.account-avatar {
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: var(--weight-semibold);
  line-height: 1;
  overflow: hidden;
  user-select: none;
}

.account-avatar.is-guest {
  background: var(--bg-elevated);
  color: var(--accent-ink);
  border: 1px solid var(--accent-ring);
}

.account-avatar.is-image {
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.preset-indigo {
  background: linear-gradient(135deg, #2b4c7e 0%, #4b74b2 100%);
  color: #fcfbf8;
}

.preset-sage {
  background: linear-gradient(135deg, #2d6a4f 0%, #529471 100%);
  color: #fcfbf8;
}

.preset-amber {
  background: linear-gradient(135deg, #8b4a2b 0%, #c07a49 100%);
  color: #faf4e8;
}

.preset-plum {
  background: linear-gradient(135deg, #5d4375 0%, #8a6aa6 100%);
  color: #faf8fc;
}

.preset-rose {
  background: linear-gradient(135deg, #9a454d 0%, #c86d75 100%);
  color: #fff8f8;
}

.preset-slate {
  background: linear-gradient(135deg, #434952 0%, #6c7480 100%);
  color: #f4f5f7;
}
</style>
