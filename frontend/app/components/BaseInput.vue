<template>
  <div class="base-field" :class="{ 'is-disabled': disabled, 'has-error': Boolean(error) }">
    <div v-if="label || hint" class="base-field-head">
      <label v-if="label" :for="fieldId" class="base-field-label">{{ label }}</label>
      <span v-if="hint" class="base-field-hint">{{ hint }}</span>
    </div>
    <div class="base-input-shell" :class="{ 'is-focused': focused }">
      <slot name="prefix" />
      <input
        :id="fieldId"
        :type="type"
        :value="modelValue"
        :placeholder="placeholder"
        :disabled="disabled"
        :maxlength="maxlength || undefined"
        :aria-label="ariaLabel || label || undefined"
        class="base-input-control"
        @focus="focused = true"
        @blur="focused = false"
        @input="onInput"
      />
      <button
        v-if="clearable && modelValue && !disabled"
        type="button"
        class="base-input-clear"
        aria-label="清空输入"
        @click="$emit('update:modelValue', '')"
      >
        <X :size="13" />
      </button>
      <slot name="suffix" />
    </div>
    <p v-if="error" class="base-field-error" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref, useId } from 'vue'
import { X } from 'lucide-vue-next'

withDefaults(defineProps<{
  modelValue?: string
  label?: string
  hint?: string
  placeholder?: string
  error?: string
  type?: 'text' | 'search' | 'url'
  disabled?: boolean
  clearable?: boolean
  maxlength?: number
  ariaLabel?: string
}>(), {
  modelValue: '',
  type: 'text',
  disabled: false,
  clearable: false,
})

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const fieldId = useId()
const focused = ref(false)

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}
</script>

<style scoped>
.base-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.base-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.base-field-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.base-field-hint { font-size: 11px; color: var(--text-3); }
.base-input-shell {
  display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 11px;
  border-radius: var(--button-radius, 10px);
  border: 1px solid var(--border);
  background: var(--surface-input, var(--bg-0));
  transition: border-color .16s ease, box-shadow .16s ease;
}
.base-input-shell:hover { border-color: var(--border-hover, var(--border-strong)); }
.base-input-shell.is-focused {
  border-color: var(--border-focus, var(--accent));
  box-shadow: 0 0 0 3px var(--button-focus, var(--accent-bg));
}
.has-error .base-input-shell { border-color: var(--action-danger, #ef4444); }
.is-disabled .base-input-shell { opacity: .6; cursor: not-allowed; }
.base-input-control {
  flex: 1; min-width: 0; width: 100%; border: 0; outline: 0; background: transparent;
  color: var(--text-0, var(--text-1)); font-size: 13px; line-height: 1.4; padding: 7px 0;
}
.base-input-control::placeholder { color: var(--text-3); opacity: .75; }
.base-input-clear {
  display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px;
  border-radius: 999px; border: 0; background: var(--bg-hover); color: var(--text-3); cursor: pointer;
}
.base-input-clear:hover { color: var(--text-0); }
.base-field-error { margin: 0; font-size: 12px; color: var(--action-danger, #ef4444); }
</style>
