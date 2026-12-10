<template>
  <form class="vp-managed-asset-copy-form" @submit.prevent="handleSubmit">
    <p class="vp-modal-description">
      副本将保留当前提示词、关联底图与声音配置，并清空原图进入待生图状态，确认后可直接修改提示词重新生成。
    </p>

    <label class="vp-copy-field">
      <span>副本资产名称</span>
      <input
        ref="nameInput"
        v-model="draftName"
        class="input"
        :class="{ 'is-invalid': Boolean(nameErrorMessage) }"
        :aria-invalid="Boolean(nameErrorMessage) || undefined"
        maxlength="180"
        placeholder="输入副本资产名称"
        :disabled="disabled"
        @input="submittedInvalid = false"
      />
      <small v-if="nameErrorMessage" class="vp-copy-error" role="alert">{{ nameErrorMessage }}</small>
    </label>

    <fieldset v-if="sourceAsset.kind !== 'audio'" class="vp-copy-roles" :disabled="disabled">
      <legend>副本归属方式</legend>
      <label class="vp-copy-role-option">
        <input v-model="draftRole" type="radio" value="primary" />
        <span>
          <strong>作为独立主资产{{ isSourcePrimary ? '（推荐）' : '' }}</strong>
          <small>出现在资产库顶层并拥有独立主体，后续可单独添加子资产，且不与原资产互相影响。</small>
        </span>
      </label>
      <label class="vp-copy-role-option">
        <input v-model="draftRole" type="radio" value="child" />
        <span>
          <strong>复制为「{{ subjectName }}」的子资产{{ !isSourcePrimary ? '（推荐）' : '' }}</strong>
          <small>归入当前主资产下方作为新形态{{ isVoiceKind ? '，并自动继承主资产声音配置' : '' }}。</small>
        </span>
      </label>
    </fieldset>

    <label v-if="sourceAsset.kind !== 'audio' && draftRole === 'child'" class="vp-copy-field">
      <span>子资产版本名称</span>
      <input
        ref="versionInput"
        v-model="draftVersionLabel"
        class="input"
        :class="{ 'is-invalid': Boolean(versionErrorMessage) }"
        :aria-invalid="Boolean(versionErrorMessage) || undefined"
        maxlength="180"
        placeholder="例如：战损2、夜景、新造型…"
        :disabled="disabled"
        @input="submittedInvalid = false"
      />
      <small v-if="versionErrorMessage" class="vp-copy-error" role="alert">{{ versionErrorMessage }}</small>
    </label>

    <div class="vp-copy-actions">
      <button type="button" class="btn btn-sm" :disabled="disabled" @click="emit('cancel')">
        取消
      </button>
      <button type="submit" class="btn btn-primary btn-sm" :disabled="disabled">
        <Copy :size="13" />确认复制并编辑提示词
      </button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { Copy } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import type { PreviewAsset } from '~/utils/scriptVideoPreview'
import {
  findDuplicateManagedAsset,
  formatDuplicateManagedAssetMessage,
  type ExistingManagedAssetLike,
} from '~/utils/scriptVideoManagedAssetCreate'
import {
  validateManagedAssetCopy,
  type ManagedAssetCopyRole,
} from '~/utils/scriptVideoManagedAssetCopy'

const props = withDefaults(defineProps<{
  sourceAsset: PreviewAsset
  isSourcePrimary: boolean
  subjectName: string
  defaultName: string
  defaultVersionLabel: string
  existingAssets: readonly ExistingManagedAssetLike[]
  primaryAssetIds?: ReadonlySet<string>
  disabled?: boolean
}>(), {
  primaryAssetIds: undefined,
  disabled: false,
})

const emit = defineEmits<{
  submit: [payload: { name: string; role: ManagedAssetCopyRole; versionLabel: string }]
  cancel: []
}>()

const draftName = ref(props.defaultName)
const draftRole = ref<ManagedAssetCopyRole>(
  props.sourceAsset.kind === 'audio' ? 'primary' : (props.isSourcePrimary ? 'primary' : 'child'),
)
const draftVersionLabel = ref(props.defaultVersionLabel)
const submittedInvalid = ref(false)
const nameInput = ref<HTMLInputElement>()
const versionInput = ref<HTMLInputElement>()

const isVoiceKind = computed(() => props.sourceAsset.kind === 'character' || props.sourceAsset.kind === 'creature')

const duplicateMessage = computed(() => {
  if (!draftName.value.trim()) return ''
  const conflict = findDuplicateManagedAsset(draftName.value, props.sourceAsset.kind, props.existingAssets)
  return conflict ? formatDuplicateManagedAssetMessage(conflict, props.primaryAssetIds) : ''
})

const nameErrorMessage = computed(() => {
  if (duplicateMessage.value) return duplicateMessage.value
  if (submittedInvalid.value && !draftName.value.trim()) return '请输入资产名称'
  return ''
})

const versionErrorMessage = computed(() => {
  if (props.sourceAsset.kind !== 'audio' && draftRole.value === 'child' && submittedInvalid.value && !draftVersionLabel.value.trim()) {
    return '请填写子资产版本名称'
  }
  return ''
})

function focusName(selectAll = true) {
  void nextTick(() => {
    nameInput.value?.focus()
    if (selectAll) nameInput.value?.select()
  })
}

function handleSubmit() {
  if (props.disabled) return
  const check = validateManagedAssetCopy({
    rawName: draftName.value,
    kind: props.sourceAsset.kind,
    role: draftRole.value,
    versionLabel: draftVersionLabel.value,
    existingAssets: props.existingAssets,
    primaryAssetIds: props.primaryAssetIds,
  })
  if (!check.ok) {
    submittedInvalid.value = true
    toast.error(check.message)
    if (check.reason === 'empty_version') {
      void nextTick(() => versionInput.value?.focus())
    } else {
      focusName(check.reason === 'duplicate')
    }
    return
  }
  submittedInvalid.value = false
  emit('submit', {
    name: draftName.value,
    role: props.sourceAsset.kind === 'audio' ? 'primary' : draftRole.value,
    versionLabel: draftVersionLabel.value,
  })
}

onMounted(() => {
  focusName(true)
})

defineExpose({
  focusName,
})
</script>

<style scoped>
.vp-managed-asset-copy-form {
  display: grid;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-copy-field {
  display: grid;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
}
.vp-copy-field .input {
  width: 100%;
}
.vp-copy-field .input.is-invalid {
  border-color: var(--error, #d58484);
}
.vp-copy-error {
  color: var(--error, #d58484);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.vp-copy-roles {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
}
.vp-copy-roles legend {
  padding: 0 4px;
  font-size: 11px;
  color: var(--text-3);
}
.vp-copy-role-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
}
.vp-copy-role-option input {
  margin-top: 3px;
  flex: none;
}
.vp-copy-role-option span {
  display: grid;
  gap: 2px;
}
.vp-copy-role-option small {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.45;
}
.vp-copy-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
</style>
