<template>
  <Teleport to="body">
    <div v-if="isOpen" class="feedback-modal-backdrop" @click.self="close" @keydown.esc.stop="close">
      <section
        ref="panel"
        class="feedback-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-modal-title"
        tabindex="-1"
        @keydown.tab="trapFocus"
      >
        <header class="feedback-modal-header">
          <strong id="feedback-modal-title">问题反馈</strong>
          <button type="button" class="btn" @click="close">{{ t('common.close') }} ×</button>
        </header>
        <div class="feedback-modal-body">
          <FeedbackPanel hide-heading />
        </div>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import FeedbackPanel from '~/components/FeedbackPanel.vue'

const { t } = useI18n()
const { isOpen, close } = useFeedbackPanel()
const panel = ref<HTMLElement>()
let previousFocus: HTMLElement | null = null

watch(isOpen, async (open) => {
  if (open) {
    previousFocus = document.activeElement as HTMLElement
    await nextTick()
    panel.value?.focus()
  } else {
    previousFocus?.focus()
  }
})

function trapFocus(event: KeyboardEvent) {
  const items = Array.from(
    panel.value?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]') || [],
  ).filter(el => !el.hasAttribute('disabled') && el.getClientRects().length)
  const first = items[0]
  const last = items[items.length - 1]
  if (!first) {
    event.preventDefault()
    return
  }
  if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.value)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.value)) {
    event.preventDefault()
    first.focus()
  }
}
</script>

<style scoped>
.feedback-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 92;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--scrim, rgba(0, 0, 0, .5));
}
.feedback-modal {
  width: min(760px, 100%);
  max-height: min(840px, 90vh);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-base);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: 0 24px 80px rgba(0, 0, 0, .3);
  outline: none;
  overflow: hidden;
}
.feedback-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.feedback-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px 22px;
}
@media (max-width: 700px), (max-height: 500px) and (pointer: coarse) {
  .feedback-modal-backdrop { padding: 0; }
  .feedback-modal { width: 100%; height: 100dvh; max-height: 100dvh; border-radius: 0; }
  .feedback-modal-header { padding: 8px 12px; font-size: 13px; }
  .feedback-modal-body { padding: 14px 12px 18px; }
}
</style>
