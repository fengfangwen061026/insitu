<script setup lang="ts">
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  replayTour: []
  exit: []
}>()
</script>

<template>
  <Transition name="sample-banner-drop">
    <div v-if="show" class="sample-banner" role="status" aria-label="内置双语精读演示提示">
      <div class="sample-banner-left">
        <span class="sample-pill">
          <AppIcon name="book-open" :size="12" />
          <span>内置案例演示</span>
        </span>
        <span class="sample-copy">
          当前正在体验《3D 高斯泼溅》双语论文（免登录、不消耗积分，查词与荧光笔笔记仅本次体验生效）
        </span>
      </div>
      <div class="sample-banner-actions">
        <button type="button" class="mini-btn" @click="emit('replayTour')">
          <AppIcon name="compass" :size="12" />
          <span>重看阅读演示</span>
        </button>
        <button type="button" class="mini-btn sample-primary" @click="emit('exit')">
          <AppIcon name="arrow-left" :size="12" />
          <span>结束演示并返回书架</span>
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.sample-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 16px;
  background: var(--accent-soft);
  border-bottom: 1px solid var(--accent-ring);
  color: var(--ink-primary);
  font-size: var(--text-xs);
  flex-shrink: 0;
}

.sample-banner-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.sample-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-elevated);
  border: 1px solid var(--accent-ring);
  color: var(--accent-ink);
  font-weight: var(--weight-semibold);
  white-space: nowrap;
  flex-shrink: 0;
}

.sample-copy {
  color: var(--ink-secondary);
  line-height: var(--leading-snug);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sample-banner-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.sample-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--ink-inverse);
}

.sample-primary:hover {
  filter: brightness(1.06);
}

.sample-banner-drop-enter-active,
.sample-banner-drop-leave-active {
  transition: opacity 0.2s var(--ease-decel), transform 0.22s var(--ease-decel);
}

.sample-banner-drop-enter-from,
.sample-banner-drop-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@media (max-width: 960px) {
  .sample-banner {
    flex-wrap: wrap;
    padding: 8px 12px;
  }

  .sample-copy {
    white-space: normal;
  }
}
</style>
