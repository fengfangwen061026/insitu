<script setup lang="ts">
import { computed } from 'vue'
import { ICON_REGISTRY, type IconName, type SvgPrimitive } from './icons'

export type { IconName }

const props = withDefaults(
  defineProps<{
    name: IconName
    size?: number
    strokeWidth?: number
  }>(),
  {
    size: 16,
    strokeWidth: 1.65
  }
)

const shapes = computed<readonly SvgPrimitive[]>(() => ICON_REGISTRY[props.name])
</script>

<template>
  <svg
    class="app-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-for="(shape, idx) in shapes" :key="idx">
      <path
        v-if="shape.tag === 'path'"
        :d="shape.d"
        :fill="shape.fill"
        :stroke="shape.stroke"
      />
      <circle
        v-else-if="shape.tag === 'circle'"
        :cx="shape.cx"
        :cy="shape.cy"
        :r="shape.r"
        :fill="shape.fill"
        :stroke="shape.stroke"
      />
      <rect
        v-else-if="shape.tag === 'rect'"
        :x="shape.x"
        :y="shape.y"
        :width="shape.width"
        :height="shape.height"
        :rx="shape.rx"
        :fill="shape.fill"
        :stroke="shape.stroke"
      />
      <polygon
        v-else
        :points="shape.points"
        :fill="shape.fill"
        :stroke="shape.stroke"
      />
    </template>
  </svg>
</template>

<style scoped>
.app-icon {
  display: inline-block;
  flex-shrink: 0;
  vertical-align: middle;
}
</style>
