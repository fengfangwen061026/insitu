<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { cleanIpcError } from '@renderer/stores/app'

interface Term { en: string; zh: string; note?: string }
interface Pair { en: string }
const props = defineProps<{ open: boolean; docId: string; keyTerms: Term[]; pairs: Pair[]; readOnly?: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const terms = ref<Term[]>([])
const retranslate = ref(true)
const busy = ref(false)
const error = ref('')
watch(() => props.open, (open) => {
  if (open) {
    error.value = ''
    terms.value = props.keyTerms.map((term) => ({ ...term }))
  }
}, { immediate: true })
const affectedCount = computed(() => terms.value.filter((term) => term.en.trim()).reduce((count, term) => count + props.pairs.filter((pair) => pair.en.toLocaleLowerCase().includes(term.en.trim().toLocaleLowerCase())).length, 0))
function add(): void { terms.value.push({ en: '', zh: '', note: '' }) }
function remove(index: number): void { terms.value.splice(index, 1) }
async function save(): Promise<void> {
  if (busy.value || props.readOnly) return
  busy.value = true; error.value = ''
  try {
    const keyTerms = terms.value
      .map((term) => ({ en: term.en.trim(), zh: term.zh.trim(), note: (term.note ?? '').trim() }))
      .filter((term) => term.en && term.zh)
    await window.electronAPI.docsUpdateGlossary({ id: props.docId, keyTerms, retranslateAffected: retranslate.value })
    emit('saved'); emit('close')
  } catch (err) { error.value = cleanIpcError(err) } finally { busy.value = false }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="glossary-backdrop" @click.self="emit('close')">
      <section class="glossary-modal" role="dialog" aria-modal="true" aria-label="术语表编辑">
        <header><div><h2>术语表</h2><p>{{ affectedCount }} 个正文段落包含当前术语</p></div><button class="icon-btn" type="button" title="关闭" @click="emit('close')"><AppIcon name="close" :size="15" /></button></header>
        <div class="term-list">
          <div v-for="(term, index) in terms" :key="index" class="term-row">
            <input v-model="term.en" :disabled="readOnly" placeholder="英文术语" />
            <input v-model="term.zh" :disabled="readOnly" placeholder="中文译法" />
            <input v-model="term.note" :disabled="readOnly" placeholder="备注（可选）" />
            <button v-if="!readOnly" class="icon-btn" type="button" title="删除术语" @click="remove(index)"><AppIcon name="trash" :size="13" /></button>
          </div>
        </div>
        <template v-if="!readOnly">
          <button class="add-term" type="button" @click="add"><AppIcon name="plus" :size="13" />添加术语</button>
          <label class="retranslate"><input v-model="retranslate" type="checkbox" />仅重译包含这些术语的段落</label>
        </template>
        <p v-else class="readonly-hint">内置案例术语表仅供浏览；导入你的文档后可自由编辑术语并仅重译受影响段落。</p>
        <p v-if="error" class="error">{{ error }}</p>
        <footer>
          <button class="btn ghost" type="button" :disabled="busy" @click="emit('close')">{{ readOnly ? '关闭' : '取消' }}</button>
          <button v-if="!readOnly" class="btn primary" type="button" :disabled="busy" @click="save">保存并应用</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.glossary-backdrop { position: fixed; inset: 0; z-index: 280; display: grid; place-items: center; background: rgba(17, 24, 39, .32); }.glossary-modal { width: min(720px, calc(100vw - 32px)); max-height: min(680px, calc(100vh - 32px)); overflow: auto; padding: 20px; border: 1px solid var(--border-default); border-radius: 8px; background: var(--bg-surface); box-shadow: var(--shadow-lg); }.glossary-modal header, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }.glossary-modal h2 { margin: 0; color: var(--ink-primary); font-size: var(--text-lg); }.glossary-modal p { margin: 5px 0 0; color: var(--ink-muted); font-size: var(--text-xs); }.icon-btn { width: 28px; height: 28px; display: grid; place-items: center; border: 0; background: transparent; color: var(--ink-muted); cursor: pointer; }.term-list { display: grid; gap: 7px; margin-top: 18px; }.term-row { display: grid; grid-template-columns: 1fr 1fr 1fr 30px; gap: 6px; }.term-row input { min-width: 0; padding: 8px; border: 1px solid var(--border-default); border-radius: 5px; background: var(--bg-surface); color: var(--ink-primary); }.add-term { display: inline-flex; align-items: center; gap: 5px; margin-top: 12px; border: 0; background: transparent; color: var(--accent-ink); cursor: pointer; }.retranslate { display: flex; align-items: center; gap: 7px; margin: 18px 0; color: var(--ink-secondary); font-size: var(--text-sm); }.readonly-hint { margin: 16px 0; color: var(--ink-muted); font-size: var(--text-xs); }.error { color: var(--danger, #b42318) !important; }.glossary-modal footer { justify-content: flex-end; }.btn { border: 1px solid var(--border-default); border-radius: 5px; padding: 8px 12px; cursor: pointer; }.ghost { background: transparent; color: var(--ink-secondary); }.primary { background: var(--accent); color: var(--ink-inverse); border-color: var(--accent); }
@media (max-width: 620px) { .term-row { grid-template-columns: 1fr 1fr 30px; }.term-row input:nth-child(3) { grid-column: 1 / -1; } }
</style>
