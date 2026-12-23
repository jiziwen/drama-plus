<template>
  <section v-if="skill" class="card dsi-panel" aria-label="规则内容与修改对比">
    <header class="dsi-header">
      <div class="dsi-breadcrumb">
        <strong class="dsi-skill-name">{{ skill.displayName }}</strong>
        <span class="dsi-sep">/</span>
        <span class="dsi-chapter-name">{{ friendlySkillFileLabel(selectedFile) }}</span>
      </div>

      <div class="dsi-actions">
        <BaseSegmentedControl
          v-if="isCurrentFileModified && viewMode !== 'edit'"
          :model-value="viewMode"
          :options="[
            { value: 'diff', label: '看改了哪' },
            { value: 'view', label: '看原文' },
          ]"
          aria-label="切换改动对比与原文"
          @update:model-value="val => viewMode = (val as 'view' | 'diff')"
        />

        <button
          v-if="skill.hasUndo && viewMode !== 'edit'"
          type="button"
          class="btn btn-sm"
          :disabled="busy"
          @click="handleUndo"
        >
          <RotateCcw :size="13" /> 撤回修改
        </button>

        <template v-if="viewMode === 'edit'">
          <button type="button" class="btn btn-sm btn-ghost" :disabled="busy" @click="viewMode = isCurrentFileModified ? 'diff' : 'view'">
            取消
          </button>
          <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="saveEditedText">
            <Save :size="13" /> 保存
          </button>
        </template>

        <button
          v-else-if="selectedFile !== 'TUNING.md'"
          type="button"
          class="btn btn-sm"
          :disabled="busy || fileLoading"
          @click="viewMode = 'edit'"
        >
          <Pencil :size="13" /> 编辑
        </button>

        <AppMenu v-model:open="moreMenuOpen" placement="bottom-end" :min-width="190">
          <template #trigger>
            <button type="button" class="btn btn-sm btn-ghost" aria-label="更多规则操作">
              <MoreHorizontal :size="15" />
            </button>
          </template>
          <AppMenuItem @click="moreMenuOpen = false; emit('run-single', skill)">
            只单独运行这一步
          </AppMenuItem>
          <AppMenuItem @click="moreMenuOpen = false; exportZip()">
            导出备份包 (.zip)
          </AppMenuItem>
          <AppMenuItem v-if="skill.hasBaselineDiff" @click="moreMenuOpen = false; confirmResetOpen = true">
            恢复为出厂初始原版
          </AppMenuItem>
          <AppMenuItem
            v-if="canDelete"
            danger
            @click="moreMenuOpen = false; emit('delete-skill', skill)"
          >
            删除这份规则
          </AppMenuItem>
        </AppMenu>
      </div>
    </header>

    <div
      ref="bodyEl"
      class="dsi-body"
      :class="{ 'is-fill-flex': viewMode === 'edit' || (fileLoading && !fileDetail) }"
    >
      <div v-if="fileLoading && !fileDetail" class="dsi-loading">
        <LoaderCircle :size="18" class="animate-spin" />
        <span>正在读取内容…</span>
      </div>

      <template v-else-if="fileDetail">
        <!-- 1. 查看原文（选「置顶补充要求」看开关清单；选「核心规则全文/细则」看完整干净排版） -->
        <template v-if="viewMode === 'view'">
          <DramaSkillTuningBox
            v-if="selectedFile === 'TUNING.md'"
            :rules="skill.rules"
            :busy="busy"
            @save-rules="handleSaveRules"
          />
          <DramaSkillDocReader
            v-else
            :file-path="selectedFile"
            :content="fileDetail.content"
            :modified="isCurrentFileModified"
            @open-diff="viewMode = 'diff'"
          />
        </template>

        <!-- 2. 原来是啥 ↔ 现在改成了啥 -->
        <DramaSkillDiffViewer
          v-else-if="viewMode === 'diff'"
          :file-path="fileDetail.path"
          :current-content="fileDetail.content"
          :previous-content="fileDetail.previousContent"
          :baseline-content="fileDetail.baselineContent"
          :has-recent-diff="fileDetail.hasRecentDiff"
          :has-baseline-diff="fileDetail.hasBaselineDiff"
        />

        <!-- 3. 编辑文字 -->
        <textarea
          v-else
          v-model="editorDraft"
          class="textarea dsi-textarea"
          :disabled="busy"
        />
      </template>
    </div>

    <ConfirmDialog
      :open="confirmResetOpen"
      title="确认恢复为出厂初始原版？"
      :message="`将把「${skill.displayName}」还原到初始状态，期间添加的要求与修改都会被清空。`"
      :loading="busy"
      @cancel="confirmResetOpen = false"
      @confirm="handleResetBaseline"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LoaderCircle, MoreHorizontal, Pencil, RotateCcw, Save } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import AppMenu from '~/components/AppMenu.vue'
import AppMenuItem from '~/components/AppMenuItem.vue'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import DramaSkillDiffViewer from '~/components/DramaSkillDiffViewer.vue'
import DramaSkillDocReader from '~/components/DramaSkillDocReader.vue'
import DramaSkillTuningBox from '~/components/DramaSkillTuningBox.vue'
import { toastError } from '~/composables/useToast'
import {
  downloadDramaSkillZipApi,
  fetchDramaSkillSubfileApi,
  friendlySkillFileLabel,
  resetDramaSkillBaselineApi,
  saveDramaSkillSubfileApi,
  undoDramaSkillApi,
  updateDramaSkillRulesApi,
  type DramaSkillFileDetail,
  type DramaSkillItem,
  type DramaSkillRule,
} from '~/utils/dramaSkills'

const props = defineProps<{
  skill: DramaSkillItem | null
  selectedFile: string
  canDelete: boolean
  externalRefreshTick: number
}>()

const emit = defineEmits<{
  updated: [item: DramaSkillItem]
  'run-single': [item: DramaSkillItem]
  'delete-skill': [item: DramaSkillItem]
}>()

const viewMode = ref<'view' | 'diff' | 'edit'>('view')
const bodyEl = ref<HTMLElement | null>(null)
const fileDetail = ref<DramaSkillFileDetail | null>(null)
const editorDraft = ref('')
const fileLoading = ref(false)
const busy = ref(false)
const moreMenuOpen = ref(false)
const confirmResetOpen = ref(false)

const changedFilesSet = computed(() => {
  const sk = props.skill
  if (!sk) return new Set<string>()
  return new Set([...(sk.recentChangedFiles || []), ...(sk.baselineChangedFiles || [])])
})

const isCurrentFileModified = computed(() =>
  changedFilesSet.value.has(props.selectedFile),
)

async function loadFile(relPath = props.selectedFile) {
  const sk = props.skill
  if (!sk || !relPath) return
  fileLoading.value = true
  try {
    const res = await fetchDramaSkillSubfileApi(sk.stage, sk.id, relPath)
    fileDetail.value = res
    editorDraft.value = res.content
  } catch (err) {
    toastError(err, '读取内容失败')
  } finally {
    fileLoading.value = false
  }
}

watch(
  () => [props.skill ? `${props.skill.stage}:${props.skill.id}` : '', props.selectedFile] as const,
  ([skKey, rel], prev) => {
    if (!skKey || !props.skill || !rel) return
    if (skKey !== prev?.[0] || rel !== prev?.[1]) {
      fileDetail.value = null
      if (bodyEl.value) bodyEl.value.scrollTop = 0
      const recentlyEditedThisFile = Boolean(props.skill.recentChangedFiles?.includes(rel))
      viewMode.value = recentlyEditedThisFile ? 'diff' : 'view'
      void loadFile(rel)
    }
  },
  { immediate: true },
)

watch(() => props.externalRefreshTick, (tick) => {
  if (!tick || !props.skill) return
  viewMode.value = 'diff'
  void loadFile(props.selectedFile)
})

async function handleSaveRules(nextRules: DramaSkillRule[], toastMsg?: string) {
  if (!props.skill) return
  busy.value = true
  try {
    const updated = await updateDramaSkillRulesApi(props.skill.stage, props.skill.id, nextRules)
    emit('updated', updated)
    await loadFile(props.selectedFile)
    if (toastMsg) toast.success(toastMsg)
  } catch (err) {
    toastError(err, '保存失败')
  } finally {
    busy.value = false
  }
}

async function saveEditedText() {
  if (!props.skill || !props.selectedFile) return
  busy.value = true
  try {
    const updated = await saveDramaSkillSubfileApi(props.skill.stage, props.skill.id, props.selectedFile, editorDraft.value)
    emit('updated', updated)
    viewMode.value = 'diff'
    await loadFile(props.selectedFile)
    toast.success('已保存！当前展示修改前后的对比')
  } catch (err) {
    toastError(err, '保存失败')
  } finally {
    busy.value = false
  }
}

async function handleUndo() {
  if (!props.skill || busy.value) return
  busy.value = true
  try {
    const updated = await undoDramaSkillApi(props.skill.stage, props.skill.id)
    emit('updated', updated)
    if (!updated.hasUndo && !updated.hasBaselineDiff) viewMode.value = 'view'
    await loadFile(props.selectedFile)
    toast.success('已撤回修改')
  } catch (err) {
    toastError(err, '撤回失败')
  } finally {
    busy.value = false
  }
}

async function handleResetBaseline() {
  if (!props.skill || busy.value) return
  busy.value = true
  try {
    const updated = await resetDramaSkillBaselineApi(props.skill.stage, props.skill.id)
    confirmResetOpen.value = false
    emit('updated', updated)
    viewMode.value = 'view'
    await loadFile(props.selectedFile)
    toast.success('已恢复为出厂初始原版')
  } catch (err) {
    toastError(err, '恢复失败')
  } finally {
    busy.value = false
  }
}

async function exportZip() {
  if (!props.skill) return
  try {
    await downloadDramaSkillZipApi(props.skill.stage, props.skill.id)
    toast.success('已导出备份包')
  } catch (err) {
    toastError(err, '导出失败')
  }
}
</script>

<style scoped>
.dsi-panel {
  padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;
  height: 100%; min-height: 0; overflow: hidden;
}
.dsi-header {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: 10px; padding-bottom: 10px; border-bottom: 1px solid var(--border); flex-shrink: 0;
}
.dsi-breadcrumb { display: flex; align-items: center; gap: 7px; font-size: 14px; min-width: 0; }
.dsi-skill-name { color: var(--text-0); font-size: 15px; }
.dsi-sep { color: var(--text-3); }
.dsi-chapter-name { color: var(--text-2); font-size: 13.5px; }
.dsi-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.dsi-body {
  flex: 1; min-height: 0;
  overflow-y: auto; overflow-x: hidden;
  overscroll-behavior: contain;
  padding-right: 2px;
}
.dsi-body.is-fill-flex {
  display: flex; flex-direction: column;
  overflow: hidden; padding-right: 0;
}
.dsi-loading { flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; color: var(--text-2); font-size: 13px; }
.dsi-textarea { flex: 1; min-height: 0; width: 100%; font-size: 13px; line-height: 1.65; resize: none; overflow-y: auto; }
</style>
