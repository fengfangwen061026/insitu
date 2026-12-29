<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    /** 关闭后是否卸载内部插槽（适合包含表单状态或自动清理逻辑的面板） */
    unmountOnClose?: boolean
  }>(),
  {
    unmountOnClose: false
  }
)

const rendered = ref(props.open || !props.unmountOnClose)
const expanded = ref(props.open)
let rafId = 0
let unmountTimer: ReturnType<typeof setTimeout> | null = null

function clearPending(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  if (unmountTimer) {
    clearTimeout(unmountTimer)
    unmountTimer = null
  }
}

watch(
  () => props.open,
  (isOpen) => {
    clearPending()
    if (isOpen) {
      rendered.value = true
      if (props.unmountOnClose) {
        // 先挂载 DOM，再在下一帧触发展开过渡
        rafId = requestAnimationFrame(() => {
          rafId = requestAnimationFrame(() => {
            expanded.value = true
          })
        })
      } else {
        expanded.value = true
      }
      return
    }

    expanded.value = false
    if (props.unmountOnClose) {
      unmountTimer = setTimeout(() => {
        if (!props.open) rendered.value = false
        unmountTimer = null
      }, 400)
    }
  },
  { flush: 'sync' }
)

function onTransitionEnd(e: TransitionEvent): void {
  if (e.target !== e.currentTarget || e.propertyName !== 'grid-template-rows') return
  if (!props.open && props.unmountOnClose) {
    clearPending()
    rendered.value = false
  }
}

onBeforeUnmount(clearPending)
</script>

<template>
  <div
    v-if="rendered"
    class="motion-collapse"
    :class="{ open: expanded }"
    :inert="!props.open"
    @transitionend="onTransitionEnd"
  >
    <div class="motion-collapse-inner">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.motion-collapse {
  display: grid;
  flex-shrink: 0;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.34s var(--ease-spring-gentle),
    opacity 0.22s var(--ease-decel);
}

.motion-collapse.open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.motion-collapse-inner {
  min-height: 0;
  overflow: hidden;
  transform: translateY(-4px);
  transition: transform 0.34s var(--ease-spring-gentle);
}

.motion-collapse.open > .motion-collapse-inner {
  transform: translateY(0);
}
</style>
