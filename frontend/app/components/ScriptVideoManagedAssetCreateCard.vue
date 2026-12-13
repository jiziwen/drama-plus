<template>
  <section
    class="vp-managed-asset-package vp-managed-asset-create-card"
    :class="{ 'has-error': Boolean(activeErrorMessage) }"
    aria-label="新增主资产占位"
    @keydown.esc.stop.prevent="emit('cancel')"
  >
    <form class="vp-create-asset-inner" @submit.prevent="handleSubmit">
      <span class="vp-create-asset-cover" aria-hidden="true">
        <component :is="kindIcons[draftKind]" :size="20" :stroke-width="1.75" />
        <small>{{ selectedKindLabel }}</small>
      </span>
      <div class="vp-create-asset-body">
        <div class="vp-create-asset-row">
          <BaseSelect
            :model-value="draftKind"
            :options="kindSelectOptions"
            :searchable="false"
            :disabled="disabled"
            aria-label="选择新增主资产类型"
            menu-class="vp-workspace-menu"
            class="vp-create-asset-kind"
            @update:model-value="onKindChange"
          />
          <input
            ref="nameInput"
            v-model="draftName"
            class="input vp-create-asset-name"
            :class="{ 'is-invalid': Boolean(activeErrorMessage) }"
            :aria-invalid="Boolean(activeErrorMessage) || undefined"
            :placeholder="`输入${selectedKindLabel}主资产名称`"
            :aria-label="`新增${selectedKindLabel}主资产名称`"
            maxlength="180"
            :disabled="disabled"
            @input="submittedEmpty = false"
          />
        </div>
        <div class="vp-create-asset-footer">
          <span v-if="activeErrorMessage" class="vp-create-asset-error" role="alert">
            {{ activeErrorMessage }}
          </span>
          <span v-else class="vp-create-asset-hint">
            作为独立主资产新建，进入{{ selectedKindLabel }}详情补充{{ draftKind === 'audio' ? '音频文件' : '提示词或资产图' }}
          </span>
          <div class="vp-create-asset-actions">
            <button type="button" class="btn btn-ghost btn-sm" :disabled="disabled" @click="emit('cancel')">
              取消
            </button>
            <button type="submit" class="btn btn-primary btn-sm" :disabled="disabled">
              <Plus :size="13" />新建
            </button>
          </div>
        </div>
      </div>
    </form>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Box, Headphones, MapPin, PawPrint, Plus, UserRound } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import {
  CREATABLE_MANAGED_ASSET_OPTIONS,
  creatableManagedAssetLabel,
  findDuplicateManagedAsset,
  formatDuplicateManagedAssetMessage,
  isCreatableManagedAssetKind,
  resolveInitialManagedAssetKind,
  validateManagedAssetCreate,
  type CreatableManagedAssetKind,
  type ExistingManagedAssetLike,
} from '~/utils/scriptVideoManagedAssetCreate'

const props = withDefaults(defineProps<{
  initialKind?: string
  disabled?: boolean
  existingAssets?: readonly ExistingManagedAssetLike[]
  primaryAssetIds?: ReadonlySet<string>
}>(), {
  initialKind: 'character',
  disabled: false,
  existingAssets: () => [],
  primaryAssetIds: undefined,
})

const emit = defineEmits<{
  create: [payload: { kind: CreatableManagedAssetKind; name: string }]
  cancel: []
}>()

const kindIcons: Record<CreatableManagedAssetKind, unknown> = {
  character: UserRound,
  crowd: UserRound,
  scene: MapPin,
  prop: Box,
  creature: PawPrint,
  audio: Headphones,
}

const kindSelectOptions = CREATABLE_MANAGED_ASSET_OPTIONS.map(option => ({
  value: option.value,
  label: option.label,
}))

const draftKind = ref<CreatableManagedAssetKind>(resolveInitialManagedAssetKind(props.initialKind))
const draftName = ref('')
const userPickedKind = ref(false)
const submittedEmpty = ref(false)
const nameInput = ref<HTMLInputElement>()

const selectedKindLabel = computed(() => creatableManagedAssetLabel(draftKind.value))

const duplicateMessage = computed(() => {
  if (!draftName.value.trim()) return ''
  const conflict = findDuplicateManagedAsset(draftName.value, draftKind.value, props.existingAssets)
  return conflict ? formatDuplicateManagedAssetMessage(conflict, props.primaryAssetIds) : ''
})

const activeErrorMessage = computed(() => {
  if (duplicateMessage.value) return duplicateMessage.value
  if (submittedEmpty.value && !draftName.value.trim()) return '请输入资产名称'
  return ''
})

watch(() => props.initialKind, (nextKind) => {
  if (!userPickedKind.value && !draftName.value.trim()) {
    draftKind.value = resolveInitialManagedAssetKind(nextKind)
  }
})

function onKindChange(nextKind: string | number) {
  if (isCreatableManagedAssetKind(nextKind)) {
    draftKind.value = nextKind
    userPickedKind.value = true
  }
}

function focusInput(selectAll = false) {
  void nextTick(() => {
    nameInput.value?.focus()
    if (selectAll) nameInput.value?.select()
  })
}

function syncKindIfPristine(nextKind?: string) {
  if (!userPickedKind.value && !draftName.value.trim()) {
    draftKind.value = resolveInitialManagedAssetKind(nextKind ?? props.initialKind)
  }
  focusInput()
}

function reset(nextKind?: string) {
  draftKind.value = resolveInitialManagedAssetKind(nextKind ?? props.initialKind)
  draftName.value = ''
  userPickedKind.value = false
  submittedEmpty.value = false
  focusInput()
}

function handleSubmit() {
  if (props.disabled) return
  const validation = validateManagedAssetCreate({
    rawName: draftName.value,
    kind: draftKind.value,
    existingAssets: props.existingAssets,
    primaryAssetIds: props.primaryAssetIds,
  })
  if (!validation.ok) {
    if (validation.reason === 'empty') submittedEmpty.value = true
    toast.error(validation.message)
    focusInput(validation.reason === 'duplicate')
    return
  }
  submittedEmpty.value = false
  emit('create', {
    kind: draftKind.value,
    name: draftName.value,
  })
}

onMounted(() => {
  focusInput()
})

defineExpose({
  focusInput,
  reset,
  syncKindIfPristine,
})
</script>

<style scoped>
.vp-managed-asset-create-card {
  padding: 8px 10px;
  border: 1px dashed var(--accent-border, var(--accent));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
  background: color-mix(in srgb, var(--accent-bg) 36%, var(--surface-input));
}
.vp-managed-asset-create-card.has-error {
  border-color: var(--error, #d58484);
}
.vp-create-asset-inner {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.vp-create-asset-cover {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  flex-shrink: 0;
  width: 72px;
  height: 54px;
  border: 1px dashed var(--accent-border, var(--accent));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  color: var(--accent-text);
}
.vp-create-asset-cover small {
  font-size: 10px;
  line-height: 1;
  opacity: 0.9;
}
.vp-create-asset-body {
  display: grid;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}
.vp-create-asset-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.vp-create-asset-kind {
  flex: 0 0 96px;
  width: 96px;
}
.vp-create-asset-kind :deep(.base-select-trigger) {
  min-height: 32px;
  height: 32px;
  padding-block: 0;
  font-size: 12px;
}
.vp-create-asset-name {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  min-height: 32px;
  padding: 4px 10px;
  font-size: 12px;
}
.vp-create-asset-name.is-invalid {
  border-color: var(--error, #d58484);
}
.vp-create-asset-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
}
.vp-create-asset-hint {
  min-width: 0;
  font-size: 11px;
  color: var(--text-2);
}
.vp-create-asset-error {
  min-width: 0;
  font-size: 11px;
  color: var(--error, #d58484);
  overflow-wrap: anywhere;
}
.vp-create-asset-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
</style>
