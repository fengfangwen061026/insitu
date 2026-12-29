<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { DocSearchHit } from '@renderer/core/docSearch'
import AppIcon from '@renderer/components/AppIcon.vue'
const props = defineProps<{ open: boolean; query: string; hits: DocSearchHit[]; activeIndex: number }>()
const emit = defineEmits<{ 'update:query': [value: string]; close: []; next: [direction: number] }>()
const input = ref<HTMLInputElement | null>(null)
const count = computed(() => props.hits.length ? `${props.activeIndex + 1}/${props.hits.length}` : '0/0')
async function focus(): Promise<void> { await nextTick(); input.value?.focus(); input.value?.select() }
defineExpose({ focus })
</script>
<template><div v-if="open" class="find-bar"><AppIcon name="search" :size="14"/><input ref="input" :value="query" placeholder="搜索原文与译文" @input="emit('update:query', ($event.target as HTMLInputElement).value)" @keydown.enter.prevent="emit('next', $event.shiftKey ? -1 : 1)" @keydown.esc="emit('close')"/><span>{{ count }}</span><button class="btn btn-ghost btn-icon" title="上一个" @click="emit('next', -1)">↑</button><button class="btn btn-ghost btn-icon" title="下一个" @click="emit('next', 1)">↓</button><button class="btn btn-ghost btn-icon" title="关闭" @click="emit('close')"><AppIcon name="close" :size="13"/></button></div></template>
<style scoped>.find-bar{position:absolute;right:18px;top:12px;z-index:40;display:flex;align-items:center;gap:6px;padding:5px 8px;background:var(--bg-elevated);border:1px solid var(--border-default);border-radius:9px;box-shadow:var(--shadow-md)}input{width:210px;border:0;outline:0;background:transparent;color:var(--ink-primary);font-size:var(--text-sm)}.find-bar span{font-size:var(--text-xs);color:var(--ink-muted);min-width:34px;text-align:center}</style>
