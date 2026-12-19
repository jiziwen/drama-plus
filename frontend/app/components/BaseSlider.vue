<template>
  <div class="base-slider" :class="{ 'is-disabled': disabled }">
    <div class="base-slider-head">
      <span v-if="label" class="base-slider-label">{{ label }}</span>
      <span class="base-slider-value">{{ modelValue }}{{ unit }}</span>
    </div>
    <div class="base-slider-bar" role="slider" :aria-label="label || '滑块'" :aria-valuemin="min" :aria-valuemax="max" :aria-valuenow="modelValue">
      <div class="base-slider-track">
        <div class="base-slider-fill" :style="{ width: `${percent}%` }" />
      </div>
      <div class="base-slider-steps">
        <button
          v-for="tick in ticks"
          :key="tick"
          type="button"
          :disabled="disabled"
          class="base-slider-tick"
          :class="{ 'is-active': tick === modelValue, 'is-passed': tick < modelValue }"
          @click="setVal(tick)"
        >
          <span class="base-slider-dot" />
          <span class="base-slider-num">{{ tick }}</span>
        </button>
      </div>
    </div>
    <p v-if="hint" class="base-slider-hint">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  modelValue: number
  min?: number
  max?: number
  step?: number
  label?: string
  unit?: string
  hint?: string
  disabled?: boolean
}>(), {
  min: 1,
  max: 8,
  step: 1,
  unit: '',
  disabled: false,
})

const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const ticks = computed(() => {
  const out: number[] = []
  for (let v = props.min; v <= props.max; v += props.step) out.push(v)
  return out
})

const percent = computed(() => {
  if (props.max <= props.min) return 0
  return Math.max(0, Math.min(100, ((props.modelValue - props.min) / (props.max - props.min)) * 100))
})

function setVal(val: number) {
  if (props.disabled) return
  emit('update:modelValue', val)
}
</script>

<style scoped>
.base-slider { display: flex; flex-direction: column; gap: 6px; }
.base-slider.is-disabled { opacity: .6; pointer-events: none; }
.base-slider-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
.base-slider-label { font-weight: 600; color: var(--text-2, var(--text-1)); }
.base-slider-value { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--accent-text, var(--accent)); }
.base-slider-bar { position: relative; padding: 6px 2px 2px; }
.base-slider-track {
  position: absolute; left: 10px; right: 10px; top: 12px; height: 4px; border-radius: 999px;
  background: var(--border); overflow: hidden;
}
.base-slider-fill { height: 100%; background: var(--accent); transition: width .16s ease; }
.base-slider-steps { position: relative; display: flex; justify-content: space-between; align-items: flex-start; }
.base-slider-tick {
  display: flex; flex-direction: column; align-items: center; gap: 4px;
  border: 0; background: transparent; padding: 0 3px; cursor: pointer; color: var(--text-3);
}
.base-slider-dot {
  width: 12px; height: 12px; border-radius: 999px;
  border: 2px solid var(--border-strong, var(--border));
  background: var(--surface-raised, var(--bg-1));
  transition: transform .15s ease, border-color .15s ease, background .15s ease;
}
.base-slider-tick.is-passed .base-slider-dot { border-color: var(--accent); background: var(--accent); }
.base-slider-tick.is-active .base-slider-dot {
  border-color: var(--accent); background: var(--accent); transform: scale(1.25);
  box-shadow: 0 0 0 4px var(--button-focus, var(--accent-bg));
}
.base-slider-tick.is-active .base-slider-num { color: var(--accent-text, var(--text-0)); font-weight: 700; }
.base-slider-num { font-size: 11px; font-variant-numeric: tabular-nums; }
.base-slider-hint { margin: 0; font-size: 11px; color: var(--text-3); }
</style>
