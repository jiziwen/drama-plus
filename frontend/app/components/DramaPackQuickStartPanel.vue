<template>
  <div class="dp-hub">
    <section v-if="localPacks.length" class="dp-detected">
      <div class="dp-detected-title">本机刚产出的制作包（点一下直接无损导入项目）：</div>
      <div class="dp-detected-list">
        <button
          v-for="pack in localPacks"
          :key="pack.relPath"
          type="button"
          class="dp-detected-btn"
          :disabled="submitting"
          @click="importLocalPack(pack)"
        >
          <Zap :size="14" class="dp-zap" />
          <span class="dp-detected-name">{{ pack.dramaTitle }} · {{ pack.stageLabel }}</span>
          <span class="dp-detected-file">{{ pack.fileName }}</span>
        </button>
      </div>
    </section>

    <section class="dp-import-panel">
      <div class="dp-panel-top">
        <span class="dp-label">或手动拖入外部 .drama-pack.json / .zip 文件</span>
        <BaseSegmentedControl
          v-model="targetMode"
          :options="[
            { value: 'create', label: '新建项目' },
            { value: 'existing', label: `合并至既有项目 (${existingProjects.length})` },
          ]"
          aria-label="制作包导入目标"
        />
      </div>

      <div
        class="dp-dropzone"
        :class="{ 'is-dragging': dragging, 'has-file': !!selectedFile }"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
        @click="fileInput?.click()"
      >
        <input
          ref="fileInput"
          type="file"
          accept=".json,.zip,application/json,application/zip"
          class="dp-hidden-input"
          @change="onFileChange"
        />
        <Package :size="24" class="dp-drop-icon" aria-hidden="true" />
        <div class="dp-drop-text">
          <strong>{{ selectedFile ? selectedFile.name : '点击选择或拖入 .drama-pack.json / .zip 制作包' }}</strong>
          <span v-if="localInspection">{{ localInspection }}</span>
          <span v-else>自动识别 01 剧本包 / 02 资产包 / 03 分镜包，同名资产与已生素材无损保留</span>
        </div>
        <button type="button" class="btn btn-sm" :disabled="submitting">
          <Upload :size="13" /> {{ selectedFile ? '更换' : '选择文件' }}
        </button>
      </div>

      <div class="dp-form-row">
        <div v-if="targetMode === 'create'" class="dp-field">
          <label class="dp-label">新项目名称</label>
          <input
            v-model="newProjectTitle"
            type="text"
            class="input"
            maxlength="120"
            placeholder="选包后自动提取剧名，也可手动修改"
            :disabled="submitting"
          />
        </div>
        <div v-else class="dp-field">
          <label class="dp-label">选择目标项目（无损合并剧本 / 资产 / 分镜）</label>
          <BaseSelect
            v-model="targetProjectId"
            :options="projectOptions"
            placeholder="请选择要增量导入的既有项目"
            :disabled="submitting || loadingProjects"
          />
        </div>
      </div>

      <div class="dp-actions">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!canSubmit || submitting"
          @click="submitPack"
        >
          <LoaderCircle v-if="submitting" :size="15" class="dp-spin" />
          <CheckCircle2 v-else :size="15" />
          {{ submitLabel }}
        </button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { CheckCircle2, LoaderCircle, Package, Upload, Zap } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import { api } from '~/composables/useApi'
import { toastError } from '~/composables/useToast'
import { importDetectedLocalPackApi, type DetectedLocalPack } from '~/utils/dramaSkills'
import { commitScriptVideoPack, createProjectFromScriptVideoPack } from '~/utils/scriptVideoPackImport'

interface ProjectSummaryItem {
  id: string
  title: string
  episodeCount?: number
}

withDefaults(defineProps<{
  localPacks?: DetectedLocalPack[]
}>(), {
  localPacks: () => [],
})

const emit = defineEmits<{ imported: [] }>()

const { interfaceLink } = useStudioInterface()

const targetMode = ref<'create' | 'existing'>('create')
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const dragging = ref(false)
const localInspection = ref('')
const newProjectTitle = ref('')
const existingProjects = ref<ProjectSummaryItem[]>([])
const targetProjectId = ref('')
const loadingProjects = ref(false)
const submitting = ref(false)

const projectOptions = computed(() =>
  existingProjects.value.map(p => ({
    value: p.id,
    label: `${p.title}${p.episodeCount ? `（${p.episodeCount} 集）` : ''}`,
  })),
)

const canSubmit = computed(() => {
  if (!selectedFile.value) return false
  if (targetMode.value === 'create') return Boolean(newProjectTitle.value.trim())
  return Boolean(targetProjectId.value)
})

const submitLabel = computed(() => {
  if (submitting.value) return '正在导入制作包…'
  return targetMode.value === 'create' ? '创建新项目并导入 →' : '增量导入到所选项目 →'
})

async function loadExistingProjects() {
  loadingProjects.value = true
  try {
    const list = await api.get<ProjectSummaryItem[]>('/script-video/projects')
    existingProjects.value = Array.isArray(list) ? list : []
    if (!targetProjectId.value && existingProjects.value[0]) {
      targetProjectId.value = existingProjects.value[0].id
    }
  } catch {
    existingProjects.value = []
  } finally {
    loadingProjects.value = false
  }
}

function cleanTitleFromFilename(fileName: string): string {
  return fileName
    .replace(/\.drama-pack\.json$/iu, '')
    .replace(/\.(?:json|zip)$/iu, '')
    .replace(/(?:[_-]?(?:0[123]|阶段[123]|剧本包|资产包|资产数据包|分镜包|分镜导入包|制作包))+$/iu, '')
    .trim()
}

async function inspectSelectedFile(file: File) {
  selectedFile.value = file
  localInspection.value = ''
  const fallbackTitle = cleanTitleFromFilename(file.name)

  if (file.name.toLowerCase().endsWith('.json') && file.size <= 32 * 1024 * 1024) {
    try {
      const parsed = JSON.parse(await file.text()) as {
        project?: { title?: string; stylePreset?: string | { name?: string } }
        assets?: unknown[]
        episodes?: Array<{ segments?: unknown[] }>
      }
      const packTitle = parsed.project?.title?.trim() || fallbackTitle
      if (packTitle && !newProjectTitle.value.trim()) newProjectTitle.value = packTitle
      const matchExisting = packTitle ? existingProjects.value.find(p => p.title === packTitle) : undefined
      if (matchExisting) {
        targetProjectId.value = matchExisting.id
        targetMode.value = 'existing'
      }

      const assetCount = Array.isArray(parsed.assets) ? parsed.assets.length : 0
      const eps = Array.isArray(parsed.episodes) ? parsed.episodes : []
      const segCount = eps.reduce((s, e) => s + (Array.isArray(e?.segments) ? e.segments.length : 0), 0)
      if (assetCount > 0 && eps.length === 0) {
        localInspection.value = `识别为【02 资产包】· 共 ${assetCount} 项资产`
      } else if (segCount === 0 && eps.length > 0 && assetCount === 0) {
        localInspection.value = `识别为【01 剧本包】· 共 ${eps.length} 集标准剧本`
      } else if (segCount > 0 && assetCount === 0) {
        localInspection.value = `识别为【03 分镜包】· 共 ${eps.length} 集 / ${segCount} 段分镜`
      } else {
        localInspection.value = `识别为【综合制作包】· ${eps.length} 集 / ${assetCount} 项资产 / ${segCount} 段分镜`
      }
      return
    } catch {
      // fall back to filename
    }
  }
  if (fallbackTitle && !newProjectTitle.value.trim()) newProjectTitle.value = fallbackTitle
  localInspection.value = `已选择文件（${(file.size / 1024).toFixed(1)} KB）`
}

function onFileChange(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (f) void inspectSelectedFile(f)
}

function onDrop(ev: DragEvent) {
  dragging.value = false
  const f = ev.dataTransfer?.files?.[0]
  if (f) void inspectSelectedFile(f)
}

async function importLocalPack(pack: DetectedLocalPack) {
  submitting.value = true
  try {
    const res = await importDetectedLocalPackApi(pack.relPath)
    toast.success(`${res.createdNew ? '已创建并导入' : '已无损合并至'}「${res.projectTitle}」`)
    emit('imported')
    await navigateTo(interfaceLink(`/script-to-video?project=${encodeURIComponent(res.projectId)}`))
  } catch (err) {
    toastError(err, '导入本机制作包失败')
  } finally {
    submitting.value = false
  }
}

async function submitPack() {
  if (!selectedFile.value || !canSubmit.value) return
  submitting.value = true
  try {
    if (targetMode.value === 'create') {
      const res = await createProjectFromScriptVideoPack(selectedFile.value, {
        projectTitle: newProjectTitle.value.trim(),
      })
      toast.success(`已创建项目「${res.project.title}」`)
      emit('imported')
      await navigateTo(interfaceLink(`/script-to-video?project=${encodeURIComponent(res.project.id)}`))
    } else {
      const res = await commitScriptVideoPack(targetProjectId.value, selectedFile.value, 'update', false)
      const s = res.summary
      toast.success(`增量导入完成：分集 ${s.createdEpisodes + s.updatedEpisodes}、资产 +${s.createdAssets}、分镜 ${s.importedSegments} 段`)
      emit('imported')
      await navigateTo(interfaceLink(`/script-to-video?project=${encodeURIComponent(targetProjectId.value)}`))
    }
  } catch (err) {
    toastError(err, '导入制作包失败')
  } finally {
    submitting.value = false
  }
}

onMounted(loadExistingProjects)
</script>

<style scoped>
.dp-hub { display: flex; flex-direction: column; gap: 14px; }
.dp-detected { display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
.dp-detected-title { font-size: 12px; font-weight: 600; color: var(--text-2); }
.dp-detected-list { display: flex; flex-direction: column; gap: 7px; }
.dp-detected-btn { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-0); font-size: 12.5px; text-align: left; cursor: pointer; transition: border-color .15s ease; }
.dp-detected-btn:hover { border-color: var(--accent); }
.dp-zap { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.dp-detected-name { font-weight: 600; }
.dp-detected-file { margin-left: auto; font-size: 11px; color: var(--text-3); }
.dp-import-panel { display: flex; flex-direction: column; gap: 13px; }
.dp-panel-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dp-dropzone { display: flex; align-items: center; gap: 12px; padding: 15px; border-radius: 12px; border: 1.5px dashed var(--border-strong, var(--border)); background: var(--surface-soft, var(--bg-1)); cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.dp-dropzone.is-dragging, .dp-dropzone.has-file { border-color: var(--accent); background: var(--accent-bg); }
.dp-hidden-input { display: none; }
.dp-drop-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.dp-drop-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dp-drop-text strong { font-size: 13px; color: var(--text-0, var(--text-1)); word-break: break-all; }
.dp-drop-text span { font-size: 12px; color: var(--text-3); }
.dp-form-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.dp-field { display: flex; flex-direction: column; gap: 6px; }
.dp-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.dp-actions { display: flex; justify-content: flex-end; }
.dp-spin { animation: dpSpin 1s linear infinite; }
@keyframes dpSpin { to { transform: rotate(360deg); } }
</style>
