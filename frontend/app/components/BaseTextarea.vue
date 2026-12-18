<template>
  <div class="base-field" :class="{ 'is-disabled': disabled, 'has-error': Boolean(error) }">
    <div v-if="label || hint || showCount" class="base-field-head">
      <label v-if="label" :for="fieldId" class="base-field-label">{{ label }}</label>
      <div class="base-field-meta">
        <span v-if="hint" class="base-field-hint">{{ hint }}</span>
        <span v-if="showCount" class="base-field-count">
          {{ modelValue.length.toLocaleString() }}<template v-if="maxlength"> / {{ maxlength.toLocaleString() }}</template> 字
        </span>
      </div>
    </div>
    <div class="base-textarea-shell" :class="{ 'is-focused': focused }">
      <textarea
        :id="fieldId"
        :value="modelValue"
        :rows="rows"
        :placeholder="placeholder"
        :disabled="disabled"
        :readonly="readonly"
        :maxlength="maxlength || undefined"
        :aria-label="ariaLabel || label || undefined"
        class="base-textarea-control"
        :class="{ 'is-mono': mono }"
        @focus="focused = true"
        @blur="focused = false"
        @input="onInput"
      />
    </div>
    <p v-if="error" class="base-field-error" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref, useId } from 'vue'

withDefaults(defineProps<{
  modelValue?: string
  label?: string
  hint?: string
  placeholder?: string
  error?: string
  rows?: number
  disabled?: boolean
  readonly?: boolean
  mono?: boolean
  showCount?: boolean
  maxlength?: number
  ariaLabel?: string
}>(), {
  modelValue: '',
  rows: 6,
  disabled: false,
  readonly: false,
  mono: false,
  showCount: false,
})

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const fieldId = useId()
const focused = ref(false)

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}
</script>

<style scoped>
.base-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.base-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.base-field-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.base-field-meta { display: flex; align-items: center; gap: 10px; font-size: 11px; color: var(--text-3); }
.base-field-count { font-variant-numeric: tabular-nums; }
.base-textarea-shell {
  border-radius: var(--button-radius, 10px);
  border: 1px solid var(--border);
  background: var(--surface-input, var(--bg-0));
  transition: border-color .16s ease, box-shadow .16s ease;
  overflow: hidden;
}
.base-textarea-shell:hover { border-color: var(--border-hover, var(--border-strong)); }
.base-textarea-shell.is-focused {
  border-color: var(--border-focus, var(--accent));
  box-shadow: 0 0 0 3px var(--button-focus, var(--accent-bg));
}
.has-error .base-textarea-shell { border-color: var(--action-danger, #ef4444); }
.is-disabled .base-textarea-shell { opacity: .6; }
.base-textarea-control {
  display: block; width: 100%; border: 0; outline: 0; resize: vertical; background: transparent;
  color: var(--text-0, var(--text-1)); font-size: 13px; line-height: 1.6; padding: 10px 12px;
  font-family: inherit;
}
.base-textarea-control.is-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}
.base-textarea-control::placeholder { color: var(--text-3); opacity: .75; }
.base-field-error { margin: 0; font-size: 12px; color: var(--action-danger, #ef4444); }
</style>
