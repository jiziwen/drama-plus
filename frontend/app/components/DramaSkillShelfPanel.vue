<template>
  <div class="dss-root">
    <div v-if="loading && !skills.length" class="card dss-loading" role="status">
      <LoaderCircle :size="20" class="animate-spin" />
      <span>正在加载创作规则与流派预设…</span>
    </div>

    <template v-else>
      <!-- 单行紧凑工具栏（占高仅 ~48px） -->
      <DramaSkillSuiteBar
        :suites="suites"
        :style-presets="stylePresets"
        :selected-style-name="selectedPageStyleName"
        :style-attention="styleAttention"
        :active-suite-id="activeSuite?.id || null"
        :has-complete-selection="hasCompleteSelection"
        :can-run-suite="Boolean(currentSuiteBundle)"
        :novels-count="novelsCount"
        :selected-by-stage="selectedByStage"
        @update:selected-style-name="onPageStyleChange"
        @apply-suite="applySuite"
        @suite-saved="s => suites = [...suites, s]"
        @suite-deleted="id => suites = suites.filter(s => s.id !== id)"
        @open-suite-run="openSuiteRun()"
        @open-push-skill="pushSkillOpen = true"
        @open-novels="emit('update:novelsOpen', true)"
        @open-import="emit('update:importOpen', true)"
        @open-bridge="emit('open-bridge')"
        @switch-classic="emit('switch-classic')"
      />

      <!-- 全屏高占比左右两栏工作台 -->
      <div class="dss-split">
        <DramaSkillNavigator
          :skills="skills"
          :selected-by-stage="selectedByStage"
          :active-stage="activeStage"
          :active-file="selectedFile"
          :current-skill="inspectedSkill"
          :just-updated-keys="justUpdatedKeys"
          @select-stage="onSelectStage"
          @select-stage-skill="selectStageSkill"
          @select-file="selectedFile = $event"
          @open-add="openAdd"
        />

        <DramaSkillInspectorPanel
          :skill="inspectedSkill"
          :selected-file="selectedFile"
          :can-delete="Boolean(inspectedSkill && !inspectedSkill.builtin && skillsByStage(inspectedSkill.stage).length > 1)"
          :external-refresh-tick="externalRefreshTick"
          @updated="onSkillUpdated"
          @run-single="openSingleRun"
          @delete-skill="requestDeleteSkill"
        />
      </div>
    </template>

    <DramaSkillAddModal
      :open="addOpen"
      :stage="addingStage"
      :same-stage-skills="skillsByStage(addingStage)"
      @close="addOpen = false"
      @created="onSkillCreated"
    />

    <DramaSkillRunModal
      :open="runOpen"
      :mode="runMode"
      :skill="runTargetSkill"
      :suite-bundle="currentSuiteBundle"
      :page-style-name="selectedPageStyleName"
      :preselected-novel="preselectedNovel"
      :novels="novels"
      :projects="projects"
      @sync-page-style="onPageStyleChange"
      @close="runOpen = false; preselectedNovel = null"
      @open-novels="runOpen = false; emit('update:novelsOpen', true)"
    />

    <DramaNovelLibraryModal
      :open="novelsOpen"
      :novels="novels"
      @close="emit('update:novelsOpen', false)"
      @uploaded="onNovelUploaded"
      @deleted="onNovelDeleted"
      @run-novel="onRunFromNovel"
    />

    <DramaPushSkillModal
      :open="pushSkillOpen"
      @close="pushSkillOpen = false"
    />

    <ConfirmDialog
      :open="Boolean(pendingDeleteSkill)"
      :title="pendingDeleteSkill ? `确认删除「${pendingDeleteSkill.displayName}」？` : ''"
      :message="deleteConfirmMessage"
      :loading="deletingSkill"
      @cancel="pendingDeleteSkill = null"
      @confirm="confirmCardDelete"
    />

    <Teleport to="body">
      <div v-if="importOpen" class="overlay" @click.self="emit('update:importOpen', false)">
        <div
          class="dialog dss-import-modal"
          role="dialog"
          aria-modal="true"
          aria-label="手动导入制作包"
          @keydown.esc.stop.prevent="emit('update:importOpen', false)"
        >
          <div class="dialog-head dss-import-head">
            <div>
              <div class="dialog-title">手动导入制作包</div>
              <div class="dialog-sub">平时由 AI 自动直推即可；外部制作包文件可在此手动导入。</div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click="emit('update:importOpen', false)">
              <X :size="15" />
            </button>
          </div>
          <div class="dialog-body">
            <DramaPackQuickStartPanel
              :local-packs="localPacks"
              @imported="emit('update:importOpen', false)"
            />
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, toRef } from 'vue'
import { LoaderCircle, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import DramaNovelLibraryModal from '~/components/DramaNovelLibraryModal.vue'
import DramaPackQuickStartPanel from '~/components/DramaPackQuickStartPanel.vue'
import DramaPushSkillModal from '~/components/DramaPushSkillModal.vue'
import DramaSkillAddModal from '~/components/DramaSkillAddModal.vue'
import DramaSkillInspectorPanel from '~/components/DramaSkillInspectorPanel.vue'
import DramaSkillNavigator from '~/components/DramaSkillNavigator.vue'
import DramaSkillRunModal from '~/components/DramaSkillRunModal.vue'
import DramaSkillSuiteBar from '~/components/DramaSkillSuiteBar.vue'
import { defaultFileForSkill, useDramaSkillShelf } from '~/composables/useDramaSkillShelf'
import type { DramaSkillItem, DramaSkillStage, StoredNovelItem } from '~/utils/dramaSkills'

const props = withDefaults(defineProps<{
  importOpen: boolean
  novelsOpen: boolean
  novelsCount?: number
}>(), {
  novelsCount: 0,
})

const emit = defineEmits<{
  'update:importOpen': [val: boolean]
  'update:novelsOpen': [val: boolean]
  'novels-count': [count: number]
  'open-bridge': []
  'switch-classic': []
}>()

const {
  loading,
  skills,
  suites,
  novels,
  localPacks,
  stylePresets,
  projects,
  selectedByStage,
  activeStage,
  selectedFile,
  externalRefreshTick,
  justUpdatedKeys,
  pendingDeleteSkill,
  deletingSkill,
  inspectedSkill,
  deleteConfirmMessage,
  activeSuite,
  hasCompleteSelection,
  currentSuiteBundle,
  skillsByStage,
  applySuite,
  requestDeleteSkill,
  confirmCardDelete,
  onSkillCreated,
  onSkillUpdated,
} = useDramaSkillShelf({
  importOpen: toRef(props, 'importOpen'),
  novelsOpen: toRef(props, 'novelsOpen'),
  onNovelsCount: count => emit('novels-count', count),
})

const pushSkillOpen = ref(false)
const addOpen = ref(false)
const addingStage = ref<DramaSkillStage>('novel')
const runOpen = ref(false)
const runMode = ref<'single' | 'suite'>('single')
const runTargetSkill = ref<DramaSkillItem | null>(null)
const preselectedNovel = ref<StoredNovelItem | null>(null)
const selectedPageStyleName = ref('')
const styleAttention = ref(false)

function onSelectStage(stage: DramaSkillStage) {
  if (activeStage.value === stage) return
  activeStage.value = stage
  const nextSk = skills.value.find(s => s.stage === stage && s.id === selectedByStage[stage]) || skillsByStage(stage)[0] || null
  selectedFile.value = defaultFileForSkill(nextSk)
}

function selectStageSkill(stage: DramaSkillStage, id: string) {
  selectedByStage[stage] = id
  activeStage.value = stage
  const nextSk = skills.value.find(s => s.stage === stage && s.id === id) || null
  selectedFile.value = defaultFileForSkill(nextSk)
}

function openAdd(stage: DramaSkillStage) {
  addingStage.value = stage
  addOpen.value = true
}

function onPageStyleChange(val: string) {
  selectedPageStyleName.value = val
  if (val.trim()) styleAttention.value = false
}

function requirePageStyleSelected(): boolean {
  const valid = Boolean(
    selectedPageStyleName.value.trim()
    && stylePresets.value.some(s => s.name === selectedPageStyleName.value),
  )
  if (valid) return true
  styleAttention.value = true
  toast.error('请先在顶部选择「画风」')
  return false
}

function openSingleRun(item: DramaSkillItem) {
  if (!requirePageStyleSelected()) return
  runTargetSkill.value = item
  runMode.value = 'single'
  preselectedNovel.value = null
  runOpen.value = true
}

function openSuiteRun(novel?: StoredNovelItem) {
  if (!requirePageStyleSelected()) return
  runMode.value = 'suite'
  preselectedNovel.value = novel || null
  runOpen.value = true
}

function onNovelUploaded(saved: StoredNovelItem) {
  novels.value = [saved, ...novels.value.filter(n => n.fileName !== saved.fileName)]
  emit('novels-count', novels.value.length)
}

function onNovelDeleted(fileName: string) {
  novels.value = novels.value.filter(n => n.fileName !== fileName)
  emit('novels-count', novels.value.length)
}

function onRunFromNovel(novel: StoredNovelItem) {
  emit('update:novelsOpen', false)
  openSuiteRun(novel)
}
</script>

<style scoped>
.dss-root {
  flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px;
}
.dss-loading { padding: 36px 20px; display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--text-2); font-size: 13px; }
.dss-split {
  flex: 1; min-height: 0; overflow: hidden;
  display: grid;
  grid-template-columns: 288px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 10px;
}
@media (max-width: 960px) {
  .dss-split { grid-template-columns: 1fr; grid-template-rows: auto; height: auto; overflow: visible; }
}
.dss-import-modal { width: 580px; max-width: calc(100vw - 32px); }
.dss-import-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
</style>
