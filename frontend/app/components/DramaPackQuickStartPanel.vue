<template>
  <div class="dp-hub">
    <!-- 3-Stage Independent Pack Guide -->
    <section class="dp-stages-grid">
      <article class="card dp-stage-card">
        <div class="dp-stage-head">
          <span class="dp-stage-num">01</span>
          <strong>阶段 1 · 标准剧本包</strong>
        </div>
        <p>在外部工作区将小说拆章转化为过 9 重校验的 V6.4 标准剧本包（携带剧名与画风预设），在此一键创建项目。</p>
        <code>01_剧本包.drama-pack.json</code>
      </article>
      <article class="card dp-stage-card">
        <div class="dp-stage-head">
          <span class="dp-stage-num">02</span>
          <strong>阶段 2 · 资产数据包</strong>
        </div>
        <p>导入 0.618 黄金比例三视图生图词、群演与角色锁定音色描述（不覆盖原剧本），在站内抽图与配置角色配音。</p>
        <code>02_资产包.drama-pack.json</code>
      </article>
      <article class="card dp-stage-card">
        <div class="dp-stage-head">
          <span class="dp-stage-num">03</span>
          <strong>阶段 3 · 分镜导入包</strong>
        </div>
        <p>对齐项目定稿后的真实资产白名单并通过 12 重质检后，增量导入分镜卡（自动保留全部已生图片、配音与剧本）。</p>
        <code>03_分镜包.drama-pack.json</code>
      </article>
    </section>

    <!-- Main Import Card -->
    <section class="card dp-import-panel">
      <div class="dp-panel-top">
        <div>
          <h2>导入 Drama Pack 制作包（新建或增量合并）</h2>
          <p>支持任意阶段的 <code>.drama-pack.json</code> 或携带图片/音频的 <code>.zip</code> 制作包。</p>
        </div>
        <BaseSegmentedControl
          v-model="targetMode"
          :options="[
            { value: 'create', label: '新建短剧项目' },
            { value: 'existing', label: `增量导入既有项目 (${existingProjects.length})` },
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
        <Package :size="26" class="dp-drop-icon" aria-hidden="true" />
        <div class="dp-drop-text">
          <strong>{{ selectedFile ? selectedFile.name : '点击选择或拖入 .drama-pack.json / .zip 制作包' }}</strong>
          <span v-if="localInspection">{{ localInspection }}</span>
          <span v-else>自动识别 01 剧本包 / 02 资产包 / 03 分镜包，同名资产与已生素材无损保留</span>
        </div>
        <button type="button" class="btn btn-sm" :disabled="submitting">
          <Upload :size="13" /> {{ selectedFile ? '更换文件' : '选择制作包' }}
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
import { CheckCircle2, LoaderCircle, Package, Upload } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import { api } from '~/composables/useApi'
import { toastError } from '~/composables/useToast'
import { commitScriptVideoPack, createProjectFromScriptVideoPack } from '~/utils/scriptVideoPackImport'

interface ProjectSummaryItem {
  id: string
  title: string
  episodeCount?: number
  updatedAt?: string
}

const { interfaceLink } = useStudioInterface()

const targetMode = ref<'create' | 'existing'>('create')
const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const dragging = ref(false)
const localInspection = ref('')
const detectedStage = ref<'stage1' | 'stage2' | 'stage3' | 'full' | ''>('')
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
  return targetMode.value === 'create' ? '创建新项目并导入制作包 →' : '增量导入到所选项目 →'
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
  detectedStage.value = ''
  const fallbackTitle = cleanTitleFromFilename(file.name)

  if (file.name.toLowerCase().endsWith('.json') && file.size <= 32 * 1024 * 1024) {
    try {
      const parsed = JSON.parse(await file.text()) as {
        project?: { title?: string; stylePreset?: string | { name?: string } }
        assets?: unknown[]
        episodes?: Array<{ segments?: unknown[]; script?: string }>
      }
      const packTitle = parsed.project?.title?.trim() || fallbackTitle
      if (packTitle && !newProjectTitle.value.trim()) newProjectTitle.value = packTitle
      const matchExisting = packTitle ? existingProjects.value.find(p => p.title === packTitle) : undefined
      if (matchExisting) targetProjectId.value = matchExisting.id

      const assetCount = Array.isArray(parsed.assets) ? parsed.assets.length : 0
      const eps = Array.isArray(parsed.episodes) ? parsed.episodes : []
      const segCount = eps.reduce((s, e) => s + (Array.isArray(e?.segments) ? e.segments.length : 0), 0)
      const styleName = typeof parsed.project?.stylePreset === 'string'
        ? parsed.project.stylePreset
        : parsed.project?.stylePreset?.name || ''

      if (assetCount > 0 && eps.length === 0) {
        detectedStage.value = 'stage2'
        if (existingProjects.value.length > 0) targetMode.value = 'existing'
        localInspection.value = `识别为【02 资产包】· 共 ${assetCount} 项资产${styleName ? ` · 画风「${styleName}」` : ''}`
      } else if (segCount === 0 && eps.length > 0 && assetCount === 0) {
        detectedStage.value = 'stage1'
        localInspection.value = `识别为【01 剧本包】· 共 ${eps.length} 集标准剧本${styleName ? ` · 画风「${styleName}」` : ''}`
      } else if (segCount > 0 && assetCount === 0) {
        detectedStage.value = 'stage3'
        if (existingProjects.value.length > 0) targetMode.value = 'existing'
        localInspection.value = `识别为【03 分镜包】· 共 ${eps.length} 集 / ${segCount} 段分镜`
      } else {
        detectedStage.value = 'full'
        localInspection.value = `识别为【综合制作包】· ${eps.length} 集 / ${assetCount} 项资产 / ${segCount} 段分镜${styleName ? ` · 画风「${styleName}」` : ''}`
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

async function submitPack() {
  if (!selectedFile.value || !canSubmit.value) return
  submitting.value = true
  try {
    if (targetMode.value === 'create') {
      const res = await createProjectFromScriptVideoPack(selectedFile.value, {
        projectTitle: newProjectTitle.value.trim(),
      })
      toast.success(`已创建项目「${res.project.title}」（${res.summary.createdEpisodes} 集 / ${res.summary.createdAssets} 项资产 / ${res.summary.importedSegments} 段分镜）`)
      await navigateTo(interfaceLink(`/script-to-video?project=${encodeURIComponent(res.project.id)}`))
    } else {
      const res = await commitScriptVideoPack(targetProjectId.value, selectedFile.value, 'update', false)
      const s = res.summary
      toast.success(`增量导入完成：新增/更新 ${s.createdEpisodes + s.updatedEpisodes} 集、资产 +${s.createdAssets}（复用 ${s.reusedAssets}）、分镜 ${s.importedSegments} 段`)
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
.dp-hub { display: flex; flex-direction: column; gap: 16px; }
.dp-stages-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
@media (max-width: 920px) { .dp-stages-grid { grid-template-columns: 1fr; } }
.dp-stage-card { padding: 15px 16px; display: flex; flex-direction: column; gap: 8px; }
.dp-stage-head { display: flex; align-items: center; gap: 9px; font-size: 14px; color: var(--text-0, var(--text-1)); }
.dp-stage-num { font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 999px; background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); }
.dp-stage-card p { margin: 0; font-size: 12px; color: var(--text-3); line-height: 1.55; flex: 1; }
.dp-stage-card code { align-self: flex-start; font-size: 11px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-2, var(--text-1)); }
.dp-import-panel { padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; }
.dp-panel-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dp-panel-top h2 { margin: 0; font-size: 15px; font-weight: 700; color: var(--text-0, var(--text-1)); }
.dp-panel-top p { margin: 4px 0 0; font-size: 12px; color: var(--text-3); }
.dp-dropzone { display: flex; align-items: center; gap: 14px; padding: 18px 18px; border-radius: 12px; border: 1.5px dashed var(--border-strong, var(--border)); background: var(--surface-soft, var(--bg-1)); cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.dp-dropzone.is-dragging, .dp-dropzone.has-file { border-color: var(--accent); background: var(--accent-bg); }
.dp-hidden-input { display: none; }
.dp-drop-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.dp-drop-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.dp-drop-text strong { font-size: 13.5px; color: var(--text-0, var(--text-1)); word-break: break-all; }
.dp-drop-text span { font-size: 12px; color: var(--text-3); }
.dp-form-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.dp-field { display: flex; flex-direction: column; gap: 6px; }
.dp-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.dp-actions { display: flex; justify-content: flex-end; }
.dp-spin { animation: dpSpin 1s linear infinite; }
@keyframes dpSpin { to { transform: rotate(360deg); } }
</style>
