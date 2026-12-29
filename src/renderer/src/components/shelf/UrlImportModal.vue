<script setup lang="ts">
import { ref } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import { cleanShelfErrorMessage } from '@renderer/core/shelfHelpers'
import { toast } from '@renderer/utils/toast'

const props = defineProps<{ open: boolean; folderId?: string }>()
const emit = defineEmits<{ close: []; imported: [] }>()
const url = ref('')
const busy = ref(false)
const error = ref('')

async function submit(): Promise<void> {
  if (busy.value) return
  const value = url.value.trim()
  if (!value) { error.value = '请输入链接地址'; return }
  busy.value = true
  error.value = ''
  try {
    await window.electronAPI.docsImportUrl({ url: value, ...(props.folderId ? { folderId: props.folderId } : {}) })
    toast('已开始导入')
    url.value = ''
    emit('imported')
    emit('close')
  } catch (err) {
    error.value = cleanShelfErrorMessage(err, '链接导入失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="url-modal-backdrop" @click.self="emit('close')">
      <section class="url-modal" role="dialog" aria-modal="true" aria-label="链接导入">
        <header class="url-modal-head">
          <div>
            <h2>从链接导入</h2>
            <p>支持网页链接、PDF、Markdown 及 arXiv / DOI 学术论文链接</p>
          </div>
          <button class="icon-btn" type="button" title="关闭" @click="emit('close')"><AppIcon name="close" :size="15" /></button>
        </header>
        <input v-model="url" class="url-input" type="url" placeholder="粘贴网页、PDF 或论文链接，例如 https://..." :disabled="busy" @keydown.enter="submit" />
        <p v-if="error" class="url-error">{{ error }}</p>
        <footer class="url-modal-foot">
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="emit('close')">取消</button>
          <button type="button" class="btn btn-primary" :disabled="busy" @click="submit"><AppIcon name="download" :size="14" />{{ busy ? '导入中…' : '导入' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.url-modal-backdrop { position: fixed; inset: 0; z-index: 280; display: grid; place-items: center; background: rgba(17, 24, 39, .32); }
.url-modal { width: min(440px, calc(100vw - 32px)); background: var(--bg-surface); border: 1px solid var(--border-default); box-shadow: var(--shadow-lg); padding: 20px; border-radius: 8px; }
.url-modal-head, .url-modal-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.url-modal-head { margin-bottom: 18px; }
.url-modal-head h2 { margin: 0; font-size: var(--text-lg); color: var(--ink-primary); }
.url-modal-head p { margin: 5px 0 0; color: var(--ink-muted); font-size: var(--text-xs); }
.icon-btn { width: 28px; height: 28px; border: 0; background: transparent; color: var(--ink-muted); cursor: pointer; display: grid; place-items: center; }
.url-input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--border-default); border-radius: 6px; background: var(--bg-surface); color: var(--ink-primary); outline: none; }
.url-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-ring); }
.url-error { margin: 8px 0 0; color: var(--danger, #b42318); font-size: var(--text-xs); }
.url-modal-foot { justify-content: flex-end; margin-top: 18px; }
.btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border-default); border-radius: 6px; padding: 7px 11px; cursor: pointer; }
.btn-primary { background: var(--accent); color: var(--ink-inverse); border-color: var(--accent); }
.btn-ghost { background: transparent; color: var(--ink-secondary); }
</style>
