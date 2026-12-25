<template>
  <button
    v-if="!selectedNumber"
    type="button"
    class="vp-link"
    :disabled="disabled"
    @click="emit('insert', 'end')"
  >
    <Plus :size="13" aria-hidden="true" />添加片段
  </button>

  <AppMenu
    v-else
    v-model:open="open"
    placement="bottom-end"
    :min-width="196"
    :disabled="disabled"
  >
    <template #trigger>
      <button
        type="button"
        class="vp-link vp-add-segment-trigger"
        :disabled="disabled"
        aria-haspopup="menu"
        :aria-expanded="open"
      >
        <Plus :size="13" aria-hidden="true" />
        <span>添加片段</span>
        <ChevronDown :size="12" aria-hidden="true" />
      </button>
    </template>

    <AppMenuItem @click="choose('before')">
      <span class="vp-add-seg-item">
        <ArrowLeftToLine :size="12" aria-hidden="true" />
        <span>在前面添加</span>
      </span>
      <template #trailing>第 {{ paddedNumber }} 段前</template>
    </AppMenuItem>
    <AppMenuItem @click="choose('after')">
      <span class="vp-add-seg-item">
        <ArrowRightToLine :size="12" aria-hidden="true" />
        <span>在后面添加</span>
      </span>
      <template #trailing>第 {{ paddedNumber }} 段后</template>
    </AppMenuItem>
  </AppMenu>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowLeftToLine, ArrowRightToLine, ChevronDown, Plus } from 'lucide-vue-next'
import AppMenu from '~/components/AppMenu.vue'
import AppMenuItem from '~/components/AppMenuItem.vue'

const props = defineProps<{
  selectedNumber?: number
  disabled?: boolean
}>()

const emit = defineEmits<{
  insert: [direction: 'before' | 'after' | 'end']
}>()

const open = ref(false)
const paddedNumber = computed(() => (props.selectedNumber ? String(props.selectedNumber).padStart(2, '0') : ''))

function choose(direction: 'before' | 'after') {
  open.value = false
  emit('insert', direction)
}
</script>

<style scoped>
.vp-add-segment-trigger {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.vp-add-seg-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
