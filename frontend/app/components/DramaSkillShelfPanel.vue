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
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { LoaderCircle, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import DramaNovelLibraryModal from '~/components/DramaNovelLibraryModal.vue'
import DramaPackQuickStartPanel from '~/components/DramaPackQuickStartPanel.vue'
import DramaSkillAddModal from '~/components/DramaSkillAddModal.vue'
import DramaSkillInspectorPanel from '~/components/DramaSkillInspectorPanel.vue'
import DramaSkillNavigator from '~/components/DramaSkillNavigator.vue'
import DramaSkillRunModal, { type SuiteRunBundle } from '~/components/DramaSkillRunModal.vue'
import DramaSkillSuiteBar from '~/components/DramaSkillSuiteBar.vue'
import { useSettingsPanel } from '~/composables/useSettingsPanel'
import { toastError } from '~/composables/useToast'
import {
  DRAMA_SKILL_COLUMNS,
  deleteDramaSkillApi,
  fetchDramaSkillsOverview,
  type DetectedLocalPack,
  type DramaSkillItem,
  type DramaSkillProjectOption,
  type DramaSkillStage,
  type DramaSkillStyleOption,
  type DramaSkillSuite,
  type StoredNovelItem,
} from '~/utils/dramaSkills'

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

const LIVE_POLL_MS = 2500

const loading = ref(true)
const skills = ref<DramaSkillItem[]>([])
const suites = ref<DramaSkillSuite[]>([])
const novels = ref<StoredNovelItem[]>([])
const localPacks = ref<DetectedLocalPack[]>([])
const stylePresets = ref<DramaSkillStyleOption[]>([])
const projects = ref<DramaSkillProjectOption[]>([])

const selectedByStage = reactive<Record<DramaSkillStage, string>>({
  novel: '',
  assets: '',
  storyboard: '',
})

const activeStage = ref<DramaSkillStage>('novel')
const selectedFile = ref('SKILL.md')
const externalRefreshTick = ref(0)
const justUpdatedKeys = reactive(new Set<string>())
const knownRevisions = new Map<string, string>()

const addOpen = ref(false)
const addingStage = ref<DramaSkillStage>('novel')
const runOpen = ref(false)
const runMode = ref<'single' | 'suite'>('single')
const runTargetSkill = ref<DramaSkillItem | null>(null)
const preselectedNovel = ref<StoredNovelItem | null>(null)
const pendingDeleteSkill = ref<DramaSkillItem | null>(null)
const deletingSkill = ref(false)
const selectedPageStyleName = ref('')
const styleAttention = ref(false)
const { revision: settingsRevision } = useSettingsPanel()

let pollTimer: ReturnType<typeof setInterval> | null = null

function skillsByStage(stage: DramaSkillStage): DramaSkillItem[] {
  return skills.value.filter(s => s.stage === stage)
}

const inspectedSkill = computed<DramaSkillItem | null>(() => {
  const boundId = selectedByStage[activeStage.value]
  return skills.value.find(s => s.stage === activeStage.value && s.id === boundId)
    || skillsByStage(activeStage.value)[0]
    || skills.value[0]
    || null
})

function defaultFileForSkill(sk: DramaSkillItem | null): string {
  if (!sk) return 'SKILL.md'
  if (sk.files.includes('SKILL.md')) return 'SKILL.md'
  return sk.files[0] || 'SKILL.md'
}

watch(
  () => inspectedSkill.value ? `${inspectedSkill.value.stage}:${inspectedSkill.value.id}` : '',
  (nextKey, prevKey) => {
    if (nextKey && nextKey !== prevKey && inspectedSkill.value) {
      if (!inspectedSkill.value.files.includes(selectedFile.value)) {
        selectedFile.value = defaultFileForSkill(inspectedSkill.value)
      }
    }
  },
)

function suiteUsesSkill(suite: DramaSkillSuite, stage: DramaSkillStage, id: string): boolean {
  return (stage === 'novel' && suite.novelSkillId === id)
    || (stage === 'assets' && suite.assetsSkillId === id)
    || (stage === 'storyboard' && suite.storyboardSkillId === id)
}

const deleteConfirmMessage = computed(() => {
  const sk = pendingDeleteSkill.value
  if (!sk) return ''
  const linked = suites.value.filter(s => suiteUsesSkill(s, sk.stage, sk.id)).map(s => s.name)
  if (linked.length) {
    return `删除后不可撤销，关联的整套预设「${linked.join('、')}」也会一并移除。`
  }
  return `确认永久删除「${sk.displayName}」？此操作不可撤销。`
})

const activeSuite = computed(() =>
  suites.value.find(
    s =>
      s.novelSkillId === selectedByStage.novel
      && s.assetsSkillId === selectedByStage.assets
      && s.storyboardSkillId === selectedByStage.storyboard,
  ) || null,
)

const hasCompleteSelection = computed(() =>
  Boolean(selectedByStage.novel && selectedByStage.assets && selectedByStage.storyboard),
)

const currentSuiteBundle = computed<SuiteRunBundle | null>(() => {
  const n = skills.value.find(s => s.stage === 'novel' && s.id === selectedByStage.novel)
  const a = skills.value.find(s => s.stage === 'assets' && s.id === selectedByStage.assets)
  const sb = skills.value.find(s => s.stage === 'storyboard' && s.id === selectedByStage.storyboard)
  if (!n || !a || !sb) return null
  return {
    suiteName: activeSuite.value?.name || `${n.displayName} + ${a.displayName} + ${sb.displayName}`,
    novelSkill: n,
    assetsSkill: a,
    storyboardSkill: sb,
  }
})

function ensureValidSelections() {
  if (!selectedByStage.novel && suites.value[0]) {
    applySuite(suites.value[0])
  }
  for (const col of DRAMA_SKILL_COLUMNS) {
    const stageList = skillsByStage(col.stage)
    if (!stageList.some(s => s.id === selectedByStage[col.stage])) {
      selectedByStage[col.stage] = stageList[0]?.id || ''
    }
  }
}

async function loadOverview(silent = false) {
  if (!silent) loading.value = true
  try {
    const res = await fetchDramaSkillsOverview()
    const nextSkills = res.skills || []
    const hadSnapshot = knownRevisions.size > 0
    let newlyChangedSkill: DramaSkillItem | null = null

    for (const sk of nextSkills) {
      const key = `${sk.stage}:${sk.id}`
      const rev = sk.revisionHash || ''
      const prevRev = knownRevisions.get(key)
      if (hadSnapshot && rev && prevRev !== rev) {
        newlyChangedSkill = sk
        justUpdatedKeys.add(key)
        setTimeout(() => justUpdatedKeys.delete(key), 15_000)
      }
      if (rev) knownRevisions.set(key, rev)
    }

    skills.value = nextSkills
    suites.value = res.suites || []
    novels.value = res.novels || []
    localPacks.value = res.localPacks || []
    stylePresets.value = res.stylePresets || []
    projects.value = res.projects || []
    emit('novels-count', novels.value.length)
    ensureValidSelections()

    if (newlyChangedSkill) {
      selectedByStage[newlyChangedSkill.stage] = newlyChangedSkill.id
      activeStage.value = newlyChangedSkill.stage
      selectedFile.value = newlyChangedSkill.recentChangedFiles?.[0] || defaultFileForSkill(newlyChangedSkill)
      externalRefreshTick.value++
      toast.success(`AI 刚刚修改了「${newlyChangedSkill.displayName}」，右侧已自动展开对比`)
    }
  } catch (err) {
    if (!silent) toastError(err, '加载创作规则失败')
  } finally {
    loading.value = false
  }
}

function onSelectStage(stage: DramaSkillStage) {
  if (activeStage.value === stage) return
  activeStage.value = stage
  const nextSk = skills.value.find(s => s.stage === stage && s.id === selectedByStage[stage]) || skillsByStage(stage)[0] || null
  selectedFile.value = defaultFileForSkill(nextSk)
}

function applySuite(suite: DramaSkillSuite) {
  selectedByStage.novel = suite.novelSkillId
  selectedByStage.assets = suite.assetsSkillId
  selectedByStage.storyboard = suite.storyboardSkillId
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

function requestDeleteSkill(item: DramaSkillItem) {
  if (skillsByStage(item.stage).length <= 1) return
  pendingDeleteSkill.value = item
}

async function confirmCardDelete() {
  const target = pendingDeleteSkill.value
  if (!target || deletingSkill.value) return
  deletingSkill.value = true
  try {
    await deleteDramaSkillApi(target.stage, target.id)
    knownRevisions.delete(`${target.stage}:${target.id}`)
    toast.success(`已删除「${target.displayName}」`)
    pendingDeleteSkill.value = null
    skills.value = skills.value.filter(s => !(s.stage === target.stage && s.id === target.id))
    suites.value = suites.value.filter(s => !suiteUsesSkill(s, target.stage, target.id))
    ensureValidSelections()
  } catch (err) {
    toastError(err, '删除失败')
  } finally {
    deletingSkill.value = false
  }
}

function onSkillCreated(item: DramaSkillItem) {
  if (item.revisionHash) knownRevisions.set(`${item.stage}:${item.id}`, item.revisionHash)
  skills.value = [item, ...skills.value]
  selectedByStage[item.stage] = item.id
  activeStage.value = item.stage
  selectedFile.value = defaultFileForSkill(item)
}

function onSkillUpdated(item: DramaSkillItem) {
  if (item.revisionHash) knownRevisions.set(`${item.stage}:${item.id}`, item.revisionHash)
  skills.value = skills.value.map(s => (s.stage === item.stage && s.id === item.id ? item : s))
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

function onWindowFocus() {
  void loadOverview(true)
}

watch(() => [props.importOpen, props.novelsOpen, settingsRevision.value], ([imp, nov], prev) => {
  if (imp || nov || settingsRevision.value !== prev?.[2]) void loadOverview(true)
})

onMounted(() => {
  void loadOverview(false)
  window.addEventListener('focus', onWindowFocus)
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      void loadOverview(true)
    }
  }, LIVE_POLL_MS)
})

onUnmounted(() => {
  window.removeEventListener('focus', onWindowFocus)
  if (pollTimer) clearInterval(pollTimer)
})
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
