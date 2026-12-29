<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'

export interface ConfirmDialogPayload {
  title: string
  message: string
  confirmText: string
  danger?: boolean
}

const props = defineProps<{
  dialog: ConfirmDialogPayload | null
  busy: boolean
}>()

const emit = defineEmits<{
  close: []
  confirm: []
}>()

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.dialog) {
    e.stopImmediatePropagation()
    if (!props.busy) emit('close')
  }
}

watch(
  () => Boolean(props.dialog),
  (open) => {
    if (open) {
      window.addEventListener('keydown', onKeydown, true)
    } else {
      window.removeEventListener('keydown', onKeydown, true)
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-spring">
      <div v-if="dialog" class="modal-backdrop" @click.self="emit('close')">
        <div class="modal-surface modal-sm" role="dialog" aria-modal="true" :aria-label="dialog.title">
          <div class="dialog-body">
            <h3 class="dialog-title">{{ dialog.title }}</h3>
            <p class="dialog-message">{{ dialog.message }}</p>
          </div>
          <div class="dialog-actions">
            <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
            <button
              type="button"
              class="btn"
              :class="dialog.danger ? 'btn-danger' : 'btn-primary'"
              :disabled="busy"
              @click="emit('confirm')"
            >
              {{ busy ? '处理中…' : dialog.confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dialog-body {
  padding: 22px 22px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dialog-title {
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-snug);
  color: var(--ink-primary);
}

.dialog-message {
  font-size: var(--text-base);
  line-height: var(--leading-relaxed);
  color: var(--ink-secondary);
}

.dialog-actions {
  padding: 12px 22px 18px;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
