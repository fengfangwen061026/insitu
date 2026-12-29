<script setup lang="ts">
import { computed, ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { filterOutlineItems, type DocOutlineItem } from '@renderer/core/docOutline'

const props = defineProps<{
  outline: DocOutlineItem[]
  profileOutline: DocOutlineItem[]
  docSummary?: string
  activeOutlineId: string
  isPdf: boolean
  hasPageOverviews: boolean
}>()

const emit = defineEmits<{
  jump: [target: { paraIdx: number; pageNumber?: number }]
  'switch-to-pages': []
}>()

const outlineFilter = ref('')
const summaryExpanded = ref(false)

const outlineSourceLabel = computed(() => {
  const source = props.outline[0]?.source
  return source === 'pdf'
    ? 'PDF 内置目录'
    : source === 'title'
      ? '智能识别章节'
      : source === 'profile'
        ? 'AI 全文脉络'
        : ''
})

const showCollapsibleProfile = computed(
  () => props.outline[0]?.source !== 'profile' && Boolean(props.docSummary?.trim() || props.profileOutline.length > 0)
)

const filteredOutline = computed(() => filterOutlineItems(props.outline, outlineFilter.value))

function onOutlineClick(item: DocOutlineItem): void {
  if (item.paraIdx < 0 && !item.page) return
  emit('jump', { paraIdx: item.paraIdx, pageNumber: item.page })
}
</script>

<template>
  <div class="drawer-body">
    <section v-if="showCollapsibleProfile" class="profile-overview">
      <button type="button" class="overview-toggle" :aria-expanded="summaryExpanded" @click="summaryExpanded = !summaryExpanded">
        <AppIcon name="sparkle" :size="13" class="overview-icon" />
        <span>AI 文档概览与脉络</span>
        <span v-if="profileOutline.length" class="overview-count">{{ profileOutline.length }} 条</span>
        <AppIcon name="chevron-down" :size="13" class="overview-chevron" :class="{ open: summaryExpanded }" />
      </button>
      <div v-if="summaryExpanded" class="overview-content">
        <p v-if="docSummary?.trim()" class="overview-summary">{{ docSummary.trim() }}</p>
        <div v-if="profileOutline.length" class="overview-list">
          <button
            v-for="(item, idx) in profileOutline"
            :key="item.id"
            type="button"
            class="overview-item"
            :class="{ clickable: item.paraIdx >= 0 || Boolean(item.page) }"
            :disabled="item.paraIdx < 0 && !item.page"
            @click="onOutlineClick(item)"
          >
            <span class="overview-idx">{{ idx + 1 }}</span>
            <span class="overview-gist">{{ item.title }}</span>
            <span v-if="item.page" class="loc-badge approx">约 P{{ item.page }}</span>
            <span v-else-if="item.paraIdx >= 0" class="loc-badge approx">约 §{{ item.paraIdx + 1 }}</span>
          </button>
        </div>
      </div>
    </section>

    <div v-if="outline.length > 8" class="filter-box">
      <AppIcon name="search" :size="13" class="filter-icon" />
      <input v-model="outlineFilter" type="text" placeholder="筛选目录（支持中/英文）" aria-label="筛选目录" />
      <button v-if="outlineFilter" type="button" class="filter-clear" title="清空筛选" @click="outlineFilter = ''">
        <AppIcon name="close" :size="12" />
      </button>
    </div>

    <div v-if="outline.length > 0" class="list-meta-bar">
      <span>{{ outlineSourceLabel }}</span>
      <span>{{ filteredOutline.length }} 项</span>
    </div>

    <div v-if="filteredOutline.length > 0" class="nav-list">
      <button
        v-for="item in filteredOutline"
        :key="item.id"
        type="button"
        class="nav-item outline-item"
        :class="[`level-${item.level}`, { active: item.id === activeOutlineId, static: item.paraIdx < 0 && !item.page }]"
        :disabled="item.paraIdx < 0 && !item.page"
        :title="item.subtitle ? `${item.title}\n${item.subtitle}` : item.title"
        @click="onOutlineClick(item)"
      >
        <span class="outline-text">
          <span class="outline-title">{{ item.title }}</span>
          <span v-if="item.subtitle" class="outline-sub">{{ item.subtitle }}</span>
        </span>
        <span v-if="item.page" class="loc-badge" :class="{ approx: item.approximate }">
          {{ item.approximate ? `约 P${item.page}` : `P${item.page}` }}
        </span>
        <span v-else-if="item.paraIdx >= 0" class="loc-badge" :class="{ approx: item.approximate }">
          {{ item.approximate ? `约 §${item.paraIdx + 1}` : `§${item.paraIdx + 1}` }}
        </span>
        <span v-else class="loc-badge muted">概览</span>
      </button>
    </div>

    <div v-else-if="outline.length > 0" class="empty-state">
      <p>没有匹配「{{ outlineFilter }}」的目录项</p>
    </div>

    <div v-else class="empty-state">
      <AppIcon name="list" :size="22" class="empty-icon" />
      <p class="empty-title">未检测到明确的章节标题</p>
      <p class="empty-desc">
        {{ isPdf ? '可通过顶部页码栏跳页，或切换到「页面」按页预览每页摘要。' : '可通过顶部段落栏快速定位，或收藏常用段落为书签。' }}
      </p>
      <button v-if="isPdf && hasPageOverviews" type="button" class="btn btn-sm btn-primary" @click="emit('switch-to-pages')">
        查看按页速览
      </button>
    </div>
  </div>
</template>

<style scoped>
.drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.profile-overview {
  border: 1px solid var(--border-subtle);
  border-radius: 9px;
  background: var(--bg-subtle);
  overflow: hidden;
  flex-shrink: 0;
}

.overview-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border: none;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  text-align: left;
}

.overview-toggle:hover { background: var(--bg-hover); }
.overview-icon { color: var(--accent); }
.overview-count { margin-left: auto; font-size: var(--text-2xs); color: var(--ink-muted); }
.overview-chevron { color: var(--ink-muted); transition: transform 0.18s var(--ease-out); }
.overview-chevron.open { transform: rotate(180deg); }

.overview-content {
  padding: 0 10px 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.overview-summary {
  margin: 8px 0 0;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--ink-secondary);
}

.overview-list { display: flex; flex-direction: column; gap: 3px; }

.overview-item {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 5px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  text-align: left;
  cursor: default;
}

.overview-item.clickable { cursor: pointer; }
.overview-item.clickable:hover { background: var(--bg-hover); }

.overview-idx {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-family: var(--font-mono);
  font-size: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

.overview-gist { flex: 1; min-width: 0; }

.filter-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  height: 30px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
}

.filter-box:focus-within { border-color: var(--accent); background: var(--bg-elevated); }
.filter-icon { color: var(--ink-muted); flex-shrink: 0; }

.filter-box input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--ink-primary);
  font-size: var(--text-xs);
  outline: none;
}

.filter-clear {
  border: none;
  background: transparent;
  color: var(--ink-muted);
  padding: 2px;
  cursor: pointer;
  display: inline-flex;
}

.filter-clear:hover { color: var(--ink-primary); }

.list-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  font-size: var(--text-2xs);
  color: var(--ink-faint);
  flex-shrink: 0;
}

.nav-list { display: flex; flex-direction: column; gap: 2px; }

.nav-item {
  position: relative;
  border-radius: 8px;
  transition: background-color 0.14s var(--ease-decel);
}

.nav-item.active { background: var(--bg-active); }

.nav-item.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 6px;
  bottom: 6px;
  width: 2.5px;
  border-radius: 2px;
  background: var(--accent);
}

.outline-item {
  width: 100%;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  border: none;
  background: transparent;
  padding: 7px 10px;
  text-align: left;
  cursor: pointer;
  color: var(--ink-primary);
}

.outline-item:hover:not(:disabled) { background: var(--bg-hover); }
.outline-item.active:hover:not(:disabled) { background: var(--bg-active); }
.outline-item.static { cursor: default; opacity: 0.86; }

.outline-item.level-1 { padding-left: 10px; }
.outline-item.level-1 .outline-title { font-weight: var(--weight-semibold); }
.outline-item.level-2 { padding-left: 22px; }
.outline-item.level-2 .outline-title { font-weight: var(--weight-medium); }
.outline-item.level-3 { padding-left: 34px; }
.outline-item.level-3 .outline-title { font-weight: var(--weight-regular); color: var(--ink-secondary); }

.outline-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.outline-title {
  font-size: var(--text-sm);
  line-height: var(--leading-snug);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.outline-sub {
  font-size: var(--text-2xs);
  line-height: var(--leading-tight);
  color: var(--ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.loc-badge {
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ink-muted);
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--bg-subtle);
  flex-shrink: 0;
  margin-top: 1px;
}

.loc-badge.approx { color: var(--accent-ink); background: var(--accent-soft); }
.loc-badge.muted { color: var(--ink-faint); }

.empty-state {
  padding: 36px 18px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--ink-muted);
}

.empty-icon { color: var(--ink-faint); }
.empty-title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--ink-secondary); }
.empty-desc { margin: 0; font-size: var(--text-xs); line-height: var(--leading-normal); max-width: 240px; }
</style>
