<script setup lang="ts">
import { computed } from 'vue'
import type { AssistantScope } from '@shared/ipc'
import type { DocMeta } from '@shared/types'
import AppIcon, { type IconName } from '@renderer/components/AppIcon.vue'

const props = defineProps<{
  scopeType: AssistantScope['type']
  boundDoc: DocMeta | null
  totalDocsCount: number
  scopeDocsCount: number
}>()

const welcomeIcon = computed<IconName>(() => {
  if (props.totalDocsCount === 0) return 'book-open'
  if (props.scopeType === 'doc' && props.boundDoc) return 'doc'
  if (props.scopeType === 'folder') return 'folder-open'
  return 'layers'
})
</script>

<template>
  <!-- 空状态引导卡片（不进入对话历史，不会污染 LLM 上下文） -->
  <div class="welcome-card">
    <div class="wc-head">
      <span class="wc-emblem" aria-hidden="true">
        <AppIcon :name="welcomeIcon" :size="17" :stroke-width="1.5" />
      </span>
      <div class="wc-heading">
        <template v-if="totalDocsCount === 0">
          <div class="wc-title">知识库还是空的</div>
          <div class="wc-kicker">导入文档后即可检索与导读</div>
        </template>
        <template v-else-if="scopeType === 'doc' && boundDoc">
          <div class="wc-title" :title="boundDoc.name">{{ boundDoc.name }}</div>
          <span v-if="boundDoc.profile?.domain" class="wc-domain">
            <AppIcon name="compass" :size="11" />
            <span>{{ boundDoc.profile.domain }}</span>
          </span>
        </template>
        <template v-else>
          <div class="wc-title">
            {{ scopeType === 'folder' ? '文件夹知识库' : '全部知识库' }}
          </div>
          <div class="wc-kicker">当前覆盖 {{ scopeDocsCount }} 篇文档</div>
        </template>
      </div>
    </div>

    <template v-if="totalDocsCount === 0">
      <p class="wc-desc">
        先在书架导入 PDF、Word、PPT、EPUB、Markdown 等文档，我就可以结合全文内容为你跨文档检索、答疑或逐节导读。
      </p>
    </template>
    <template v-else-if="scopeType === 'doc' && boundDoc">
      <p class="wc-desc">
        <template v-if="boundDoc.profile">
          {{ boundDoc.profile.summary || '已整理好文档概览，可结合全文与当前阅读位置为你答疑或导读。' }}
        </template>
        <template v-else>
          暂未生成文档概览，将直接结合原文与译文为你作答（已读 {{ boundDoc.pct }}%）。
        </template>
      </p>
      <div class="wc-chips">
        <span class="wc-chip">共 {{ boundDoc.pairsCount }} 段</span>
        <span class="wc-chip">已读 {{ boundDoc.pct }}%</span>
        <span v-if="boundDoc.profile?.keyTerms?.length" class="wc-chip">
          术语 {{ boundDoc.profile.keyTerms.length }} 个
        </span>
      </div>
    </template>
    <template v-else>
      <p class="wc-desc">
        你可以跨文档搜索知识点、对比多篇文档观点、汇总核心术语，或在上方切换任意单篇文档开启<b>逐节导读</b>模式。
      </p>
    </template>
  </div>
</template>

<style scoped>
.welcome-card {
  background: var(--bg-surface);
  border: 1px dashed var(--border-default);
  border-radius: var(--radius-md);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wc-head {
  display: flex;
  align-items: flex-start;
  gap: 11px;
}

.wc-emblem {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: var(--shadow-xs);
  animation: motion-breath-float var(--dur-breath-slow) var(--ease-breath) infinite;
}

.wc-heading {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.wc-title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  color: var(--ink-primary);
  line-height: var(--leading-snug);
  word-break: break-word;
}

.wc-kicker {
  font-size: var(--text-xs);
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}

.wc-domain {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--accent-ink);
  background: var(--accent-soft);
  padding: 1px 8px;
  border-radius: 999px;
}

.wc-desc {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--ink-secondary);
}

.wc-desc b {
  color: var(--ink-primary);
  font-weight: var(--weight-semibold);
}

.wc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.wc-chip {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  background: var(--bg-elevated);
  border: 1px solid var(--border-subtle);
  color: var(--ink-secondary);
  padding: 2px 8px;
  border-radius: 999px;
}
</style>
