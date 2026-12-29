<script setup lang="ts">
import type { Wordbook } from '@shared/types'
import { platform } from '@renderer/utils/platform'
import AppIcon from '@renderer/components/AppIcon.vue'

defineProps<{
  isEmptyLexicon: boolean
  activeWordbook: Wordbook | null
  hasCurrentDoc: boolean
}>()

const emit = defineEmits<{
  addWord: []
  goRead: []
  resetFilters: []
}>()
</script>

<template>
  <!-- 空态 1：当前词库无词条 -->
  <div v-if="isEmptyLexicon" class="empty-stage">
    <div class="empty-emblem">
      <AppIcon name="vocab" :size="26" :stroke-width="1.35" />
    </div>
    <h2 class="empty-title">
      {{ activeWordbook ? `「${activeWordbook.name}」暂无词汇` : '单词本还是空的' }}
    </h2>
    <p class="empty-desc">
      <template v-if="activeWordbook">
        在所选文件夹及其子目录的文档中查词后会自动归入此处，也可手动录入新词。
      </template>
      <template v-else>
        在阅读页双击{{ platform.os === 'darwin' ? '或触控板重按' : '' }}英文单词（或在 PDF 中点击段落取词），即可查看语境释义并自动收录。
      </template>
    </p>
    <div class="empty-actions">
      <button type="button" class="btn btn-primary" @click="emit('addWord')">
        <AppIcon name="plus" :size="14" />
        <span>手动添加单词</span>
      </button>
      <button type="button" class="btn" @click="emit('goRead')">
        <span>{{ hasCurrentDoc ? '回到阅读' : '去书架打开文档' }}</span>
        <AppIcon name="arrow-right" :size="13" />
      </button>
    </div>
  </div>

  <!-- 空态 2：筛选条件无匹配 -->
  <div v-else class="empty-stage compact">
    <div class="empty-emblem small">
      <AppIcon name="search" :size="20" />
    </div>
    <h2 class="empty-title">没有匹配的词条</h2>
    <p class="empty-desc">尝试调整搜索关键词或状态筛选条件。</p>
    <button type="button" class="btn" @click="emit('resetFilters')">重置筛选条件</button>
  </div>
</template>

<style scoped>
.empty-stage {
  margin: 56px auto 40px;
  max-width: 410px;
  padding: 36px 28px;
  border-radius: var(--radius-lg);
  border: 1px dashed var(--border-default);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
}

.empty-stage.compact {
  margin-top: 44px;
  padding: 28px 24px;
}

.empty-emblem {
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-xs);
  animation: motion-breath-float var(--dur-breath-slow) var(--ease-breath) infinite;
}

.empty-emblem.small {
  width: 44px;
  height: 44px;
  border-radius: 12px;
}

.empty-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.empty-desc {
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-muted);
}

.empty-actions {
  margin-top: 4px;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
