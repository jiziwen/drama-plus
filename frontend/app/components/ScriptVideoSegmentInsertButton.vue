<template>
  <AppMenu
    v-model:open="open"
    placement="bottom-end"
    :min-width="144"
    :disabled="disabled"
  >
    <template #trigger>
      <button
        type="button"
        class="vp-segment-insert"
        :disabled="disabled"
        :aria-label="`在第 ${number} 段前后插入片段`"
        :title="`在第 ${paddedNumber} 段前/后插入片段`"
        aria-haspopup="menu"
        :aria-expanded="open"
      >
        <Plus :size="12" aria-hidden="true" />
      </button>
    </template>

    <AppMenuItem @click="choose('before')">
      <span class="vp-seg-insert-item">
        <ArrowLeftToLine :size="12" aria-hidden="true" />
        <span>在前面插入</span>
      </span>
    </AppMenuItem>
    <AppMenuItem @click="choose('after')">
      <span class="vp-seg-insert-item">
        <ArrowRightToLine :size="12" aria-hidden="true" />
        <span>在后面插入</span>
      </span>
    </AppMenuItem>
  </AppMenu>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowLeftToLine, ArrowRightToLine, Plus } from 'lucide-vue-next'
import AppMenu from '~/components/AppMenu.vue'
import AppMenuItem from '~/components/AppMenuItem.vue'

const props = defineProps<{
  number: number
  disabled?: boolean
}>()

const emit = defineEmits<{
  insert: [direction: 'before' | 'after']
}>()

const open = ref(false)
const paddedNumber = computed(() => String(props.number).padStart(2, '0'))

function choose(direction: 'before' | 'after') {
  open.value = false
  emit('insert', direction)
}
</script>

<style scoped>
.vp-seg-insert-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
