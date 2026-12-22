<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @click.self="emit('close')">
      <form
        class="dialog ds-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="`新增 ${stageTitle} Skill`"
        @submit.prevent="submit"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head ds-head">
          <div>
            <div class="dialog-title">新增 · {{ stageTitle }}</div>
            <div class="dialog-sub">导入后后台会自动识别简介并绑定三段打包格式，无需手写适配脚本。</div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" :disabled="submitting" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body ds-body">
          <BaseSegmentedControl
            v-model="way"
            :options="wayOptions"
            aria-label="新增 Skill 方式"
          />

          <div
            v-if="way === 'zip'"
            class="ds-dropzone"
            :class="{ 'is-dragging': dragging, 'has-file': !!pickedFile }"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
            @click="fileInput?.click()"
          >
            <input
              ref="fileInput"
              type="file"
              accept=".zip,.md,application/zip,text/markdown"
              class="ds-hidden-input"
              @change="onFilePick"
            />
            <Upload :size="20" class="ds-drop-icon" />
            <div class="ds-drop-copy">
              <strong>{{ pickedFile ? pickedFile.name : '点击或拖入 Skill 压缩包 (.zip) 或规范文档 (.md)' }}</strong>
              <span>支持多文件目录包或单篇 Markdown 规范</span>
            </div>
          </div>

          <div v-else-if="way === 'copy'" class="field">
            <span class="field-label">基于哪个现有 Skill 复制</span>
            <BaseSelect
              v-model="copySourceId"
              :options="sourceOptions"
              :searchable="sourceOptions.length > 6"
              placeholder="请选择母本 Skill"
              @update:model-value="onSourcePick"
            />
          </div>

          <label class="field">
            <span class="field-label">名称（导入时自动提取，也可顺手修改）</span>
            <input
              v-model="displayName"
              type="text"
              class="input"
              maxlength="80"
              placeholder="例如：悬疑快节奏剧本 / 实拍冷调分镜"
              :disabled="submitting"
            />
          </label>
        </div>

        <div class="dialog-foot ds-foot">
          <button type="button" class="btn" :disabled="submitting" @click="emit('close')">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="!canSubmit || submitting">
            <LoaderCircle v-if="submitting" :size="14" class="animate-spin" />
            <Plus v-else :size="14" />
            {{ submitting ? '正在添加…' : '完成添加' }}
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LoaderCircle, Plus, Upload, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import { toastError } from '~/composables/useToast'
import {
  createDramaSkillApi,
  dramaSkillStageLabel,
  uploadDramaSkillFileApi,
  type DramaSkillItem,
  type DramaSkillStage,
} from '~/utils/dramaSkills'

const props = defineProps<{
  open: boolean
  stage: DramaSkillStage
  sameStageSkills: DramaSkillItem[]
}>()

const emit = defineEmits<{
  close: []
  created: [item: DramaSkillItem]
}>()

const way = ref<'zip' | 'copy' | 'blank'>('zip')
const fileInput = ref<HTMLInputElement | null>(null)
const pickedFile = ref<File | null>(null)
const dragging = ref(false)
const copySourceId = ref('')
const displayName = ref('')
const submitting = ref(false)

const stageTitle = computed(() => dramaSkillStageLabel(props.stage))

const wayOptions = computed(() => [
  { value: 'zip', label: '导入 .zip / .md' },
  ...(props.sameStageSkills.length ? [{ value: 'copy', label: '复制现有来改' }] : []),
  { value: 'blank', label: '空白新建' },
])

const sourceOptions = computed(() =>
  props.sameStageSkills.map(s => ({ value: s.id, label: `${s.displayName} (${s.id})` })),
)

const canSubmit = computed(() => {
  if (way.value === 'zip') return Boolean(pickedFile.value)
  if (way.value === 'copy') return Boolean(copySourceId.value && displayName.value.trim())
  return Boolean(displayName.value.trim())
})

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  way.value = 'zip'
  pickedFile.value = null
  displayName.value = ''
  copySourceId.value = props.sameStageSkills[0]?.id || ''
})

watch(way, (nextWay) => {
  if (nextWay === 'copy') onSourcePick(copySourceId.value)
  else if (nextWay === 'blank') displayName.value = ''
})

function onSourcePick(id: string | number) {
  const hit = props.sameStageSkills.find(s => s.id === String(id))
  if (hit) displayName.value = `${hit.displayName}（定制版）`
}

function applyPickedFile(file: File) {
  pickedFile.value = file
  if (!displayName.value.trim()) {
    displayName.value = file.name.replace(/\.(?:zip|md)$/iu, '').trim()
  }
}

function onFilePick(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (f) applyPickedFile(f)
}

function onDrop(ev: DragEvent) {
  dragging.value = false
  const f = ev.dataTransfer?.files?.[0]
  if (f) applyPickedFile(f)
}

async function submit() {
  if (!canSubmit.value || submitting.value) return
  submitting.value = true
  try {
    let created: DramaSkillItem
    if (way.value === 'zip' && pickedFile.value) {
      created = await uploadDramaSkillFileApi(props.stage, pickedFile.value, displayName.value)
    } else {
      created = await createDramaSkillApi({
        mode: way.value === 'copy' ? 'copy' : 'blank',
        stage: props.stage,
        displayName: displayName.value.trim(),
        ...(way.value === 'copy' ? { sourceId: copySourceId.value } : {}),
      })
    }
    toast.success(`已添加「${created.displayName}」`)
    emit('created', created)
    emit('close')
  } catch (err) {
    toastError(err, '添加 Skill 失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.ds-modal { width: 470px; max-width: calc(100vw - 32px); }
.ds-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.ds-body { display: flex; flex-direction: column; gap: 14px; }
.ds-foot { display: flex; justify-content: flex-end; gap: 10px; padding-top: 8px; }
.ds-hidden-input { display: none; }
.ds-dropzone {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  border-radius: 12px;
  border: 1.5px dashed var(--border-strong, var(--border));
  background: var(--surface-soft, var(--bg-1));
  cursor: pointer;
  transition: border-color .15s ease, background .15s ease;
}
.ds-dropzone.is-dragging,
.ds-dropzone.has-file {
  border-color: var(--accent);
  background: var(--accent-bg);
}
.ds-drop-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.ds-drop-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ds-drop-copy strong { font-size: 13px; color: var(--text-0); word-break: break-all; }
.ds-drop-copy span { font-size: 12px; color: var(--text-3); }
</style>
