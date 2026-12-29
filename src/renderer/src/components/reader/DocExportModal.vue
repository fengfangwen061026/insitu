<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '@renderer/components/AppIcon.vue'
import RechargeModal from '@renderer/components/commercial/RechargeModal.vue'
import { isSampleDocId } from '@renderer/core/sampleReaderSandbox'
import { cleanIpcError } from '@renderer/stores/app'
import type { DocData } from '@shared/types'
import type { ExportFormat, ExportHistoryEntry } from '@shared/export'
import type { CommercialAccountState, ExportCompleteInput } from '@shared/commercial'

const props = defineProps<{ open: boolean; doc: DocData }>()
const emit = defineEmits<{ close: [] }>()
const isSampleDoc = computed(() => isSampleDocId(props.doc.id))
const api = window.electronAPI
const format = ref<ExportFormat>('pdf-bilingual')
const includeProfile = ref(true)
const includeAnnotations = ref(true)
const includeWatermark = ref(false)
const account = ref<CommercialAccountState>()
const history = ref<ExportHistoryEntry[]>([])
const loading = ref(false)
const message = ref('')
const exporting = ref(false)
const recharge = ref(false)
const pending = ref<ExportCompleteInput & { fileName: string }>()
let sequence = 0
let unsubscribe: (() => void) | undefined
onMounted(() => { unsubscribe = api.onCommercialBalanceChanged(state => { account.value = state }) })
onBeforeUnmount(() => unsubscribe?.())

const formats: Array<{ value: ExportFormat; label: string }> = [
  { value: 'pdf-bilingual', label: '双语 PDF' },
  { value: 'pdf-inplace', label: '原位译文 PDF' },
  { value: 'pdf-zh', label: '纯译文 PDF' },
  { value: 'docx-bilingual', label: '双语 Word (.docx)' },
  { value: 'md-bilingual', label: '双语 Markdown' },
  { value: 'md-zh', label: '纯译文 Markdown' }
]

async function refresh(): Promise<void> {
  if (isSampleDoc.value) {
    history.value = []
    loading.value = false
    return
  }
  const request = ++sequence
  const docId = props.doc.id
  loading.value = true
  const [state, entries] = await Promise.allSettled([api.commercialStatus(), api.exportHistory(50)])
  if (request !== sequence) return
  if (state.status === 'fulfilled') account.value = state.value
  else if (!message.value) message.value = '暂时无法读取账号状态'
  if (entries.status === 'fulfilled') history.value = entries.value.filter(item => item.docId === docId).slice(0, 8)
  loading.value = false
}

watch(() => [props.open, props.doc.id] as const, ([open]) => {
  if (open) {
    message.value = ''
    void refresh()
  } else {
    sequence++
    recharge.value = false
  }
}, { immediate: true })

async function complete(): Promise<void> {
  const receipt = pending.value
  if (!receipt) return
  const { fileName, ...input } = receipt
  try {
    await api.commercialCompleteExport(input)
    pending.value = undefined
    message.value = `已导出：${fileName}`
  } catch {
    message.value = `文件已保存：${fileName}，但导出记录同步失败。请点击「重新同步」完成记录，无需重新导出。`
  }
}

async function startExport(): Promise<void> {
  if (exporting.value || isSampleDoc.value) return
  exporting.value = true
  message.value = ''
  try {
    if (pending.value) { await complete(); return }
    if (!account.value?.loggedIn || !account.value.exportUnlocked) { recharge.value = true; return }
    const request = { docId: props.doc.id, format: format.value }
    const ticket = await api.commercialAuthorizeExport(request)
    if (!ticket.ok) { recharge.value = true; return }
    const result = await api.exportDocument({
      ...request,
      capabilityToken: ticket.capabilityToken,
      options: {
        includeProfile: includeProfile.value,
        includeAnnotations: includeAnnotations.value,
        includeWatermark: includeWatermark.value
      }
    })
    if (result.ok) {
      pending.value = { jti: ticket.jti, docHash: ticket.docHash, format: request.format, fileName: result.fileName ?? '文件' }
      await complete()
      await refresh()
    } else if (!result.canceled) message.value = result.error?.message ?? '导出失败'
  } catch (e) {
    message.value = cleanIpcError(e, '导出失败，请稍后重试')
  } finally { exporting.value = false }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-spring">
      <div v-if="open" class="export-modal-backdrop" @click.self="!exporting && emit('close')">
        <section class="export-modal" role="dialog" aria-modal="true" aria-label="文档导出">
          <header class="export-head">
            <div>
              <p class="export-kicker">多格式导出</p>
              <h2>导出文档</h2>
              <p class="export-doc-name" :title="doc.name">{{ doc.name }}</p>
            </div>
            <button class="btn btn-icon btn-ghost" title="关闭" :disabled="exporting" @click="emit('close')">
              <AppIcon name="close" :size="15" />
            </button>
          </header>

          <div class="export-modal-body">
            <div class="export-fields">
              <label class="export-field">
                <span>导出格式</span>
                <select v-model="format">
                  <option v-for="item in formats" :key="item.value" :value="item.value">{{ item.label }}</option>
                </select>
              </label>
              <label class="export-check"><input v-model="includeProfile" type="checkbox" /> <span>附带文档简介与术语表</span></label>
              <label class="export-check">
                <input v-model="includeAnnotations" type="checkbox" />
                <span>附带我的精读笔记与高亮{{ doc.annotationCount ? `（${doc.annotationCount} 条）` : '' }}</span>
              </label>
              <label class="export-check"><input v-model="includeWatermark" type="checkbox" /> <span>附带轻水印</span></label>
            </div>

            <div v-if="isSampleDoc" class="export-paywall">
              <AppIcon name="book-open" :size="20" />
              <div>
                <strong>当前为内置案例演示</strong>
                <p>导入你自己的文档后，即可按所选格式导出双语 PDF、原位译文 PDF、Word 与 Markdown 文件。</p>
              </div>
              <button class="btn btn-sm" type="button" @click="emit('close')">
                <span>我知道了</span>
              </button>
            </div>

            <div v-else-if="!account?.exportUnlocked && !pending" class="export-paywall">
              <AppIcon name="award" :size="21" />
              <div>
                <strong>文档导出为付费用户专享</strong>
                <p>解锁后可导出双语 PDF、Word 与 Markdown 文件。</p>
              </div>
              <button class="btn btn-primary btn-sm" :disabled="loading" @click="recharge = true">
                <AppIcon name="award" :size="13" />
                <span>前往充值解锁</span>
              </button>
            </div>

            <div v-else class="export-actions">
              <span class="export-authorized"><AppIcon name="check-circle" :size="14" /> 已解锁导出功能</span>
              <button class="btn btn-primary" :disabled="exporting || loading" @click="startExport">
                <AppIcon name="download" :size="14" />
                <span>{{ exporting ? '正在处理…' : pending ? '重新同步' : '选择位置并导出' }}</span>
              </button>
            </div>

            <p v-if="message" class="export-message">{{ message }}</p>

            <div class="export-history">
              <div class="history-title"><span>最近导出</span><span>{{ loading ? '读取中…' : `${history.length} 条` }}</span></div>
              <div v-if="history.length === 0" class="history-empty">暂无当前文档的导出记录</div>
              <div v-for="item in history" :key="item.id" class="history-row">
                <AppIcon name="check-circle" :size="13" />
                <span>{{ item.fileName }}</span>
                <time>{{ new Date(item.exportedAt).toLocaleDateString('zh-CN') }}</time>
              </div>
            </div>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
  <RechargeModal v-if="recharge && open" @close="recharge = false" @paid="refresh" />
</template>

<style scoped>
.export-modal-backdrop { position: fixed; inset: 0; z-index: 280; display: grid; place-items: center; padding: 20px; background: rgba(20, 18, 16, .42); }
.export-modal { width: min(560px, 100%); max-height: min(720px, calc(100vh - 40px)); overflow: auto; background: var(--bg-surface); border: 1px solid var(--border-default); box-shadow: 0 22px 70px rgba(22, 18, 14, .22); border-radius: 8px; color: var(--ink-primary); }
.export-head { display: flex; justify-content: space-between; gap: 18px; padding: 22px 24px 16px; border-bottom: 1px solid var(--border-subtle); }
.export-kicker { margin: 0 0 5px; color: var(--ink-tertiary); font-size: 10px; letter-spacing: 1.2px; }
.export-head h2 { margin: 0; font-size: 20px; }
.export-doc-name { max-width: 420px; margin: 6px 0 0; overflow: hidden; color: var(--ink-secondary); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.export-modal-body { padding: 20px 24px 24px; }
.export-fields { display: grid; gap: 13px; }
.export-field { display: grid; gap: 6px; color: var(--ink-secondary); font-size: 12px; }
.export-field select { width: 100%; min-height: 36px; padding: 0 10px; border: 1px solid var(--border-default); border-radius: 5px; background: var(--bg-reader); color: var(--ink-primary); }
.export-check { display: flex; align-items: center; gap: 8px; color: var(--ink-secondary); font-size: 13px; }
.export-check input { accent-color: var(--accent); }
.export-paywall { display: grid; grid-template-columns: auto 1fr; gap: 10px; align-items: start; margin-top: 20px; padding: 14px; border: 1px solid var(--amber-border); background: var(--amber-soft); color: var(--ink-primary); }
.export-paywall > .app-icon { color: var(--amber); }
.export-paywall strong { font-size: 13px; }
.export-paywall p { margin: 4px 0 12px; color: var(--ink-secondary); font-size: 12px; }
.export-paywall .btn { grid-column: 2; justify-self: start; }
.export-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 20px; }
.export-authorized { display: inline-flex; align-items: center; gap: 5px; color: var(--green, #4a7c59); font-size: 12px; }
.export-message { margin: 12px 0 0; color: var(--ink-secondary); font-size: 12px; }
.export-history { margin-top: 22px; border-top: 1px solid var(--border-subtle); }
.history-title { display: flex; justify-content: space-between; padding: 13px 0 8px; color: var(--ink-secondary); font-size: 12px; }
.history-title span:last-child { color: var(--ink-tertiary); }
.history-row { display: grid; grid-template-columns: auto 1fr auto; gap: 8px; align-items: center; min-height: 30px; color: var(--ink-secondary); font-size: 12px; }
.history-row .app-icon { color: var(--green, #4a7c59); }
.history-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-row time { color: var(--ink-tertiary); font-size: 11px; }
.history-empty { padding: 10px 0; color: var(--ink-tertiary); font-size: 12px; }
</style>
