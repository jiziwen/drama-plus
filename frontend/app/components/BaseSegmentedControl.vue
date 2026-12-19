<template>
  <div class="base-segmented" :class="{ 'is-block': block, 'is-disabled': disabled }" role="radiogroup" :aria-label="ariaLabel || undefined">
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      type="button"
      role="radio"
      :aria-checked="modelValue === opt.value"
      :disabled="disabled || opt.disabled"
      class="base-seg-item"
      :class="{ 'is-active': modelValue === opt.value }"
      @click="select(opt.value)"
    >
      <span class="base-seg-title">{{ opt.label }}</span>
      <span v-if="opt.description" class="base-seg-desc">{{ opt.description }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
export interface SegmentedOption {
  value: string | number
  label: string
  description?: string
  disabled?: boolean
}

const props = withDefaults(defineProps<{
  modelValue: string | number
  options: SegmentedOption[]
  block?: boolean
  disabled?: boolean
  ariaLabel?: string
}>(), {
  block: false,
  disabled: false,
})

const emit = defineEmits<{ 'update:modelValue': [value: string | number] }>()

function select(val: string | number) {
  if (props.disabled) return
  emit('update:modelValue', val)
}
</script>

<style scoped>
.base-segmented {
  display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 3px;
  border-radius: var(--button-radius, 10px);
  border: 1px solid var(--border);
  background: var(--surface-input, var(--bg-0));
}
.base-segmented.is-block { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; width: 100%; }
.base-segmented.is-disabled { opacity: .6; pointer-events: none; }
.base-seg-item {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  padding: 6px 12px; border: 1px solid transparent; border-radius: calc(var(--button-radius, 10px) - 3px);
  background: transparent; color: var(--text-3); font-size: 12px; font-weight: 500;
  cursor: pointer; transition: all .16s ease; text-align: center;
}
.base-segmented:not(.is-disabled) .base-seg-item:disabled { opacity: .45; cursor: not-allowed; }
.base-seg-item:hover:not(:disabled):not(.is-active) {
  color: var(--text-1); background: var(--bg-hover);
}
.base-seg-item.is-active {
  background: var(--surface-raised, var(--bg-2));
  border-color: var(--border-strong, var(--border));
  color: var(--accent-text, var(--text-0));
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(0, 0, 0, .14);
}
.base-seg-title { line-height: 1.3; }
.base-seg-desc { font-size: 11px; font-weight: 400; color: var(--text-3); }
</style>
