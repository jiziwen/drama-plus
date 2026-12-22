<template>
  <div class="dss-root">
    <div v-if="loading && !skills.length" class="card dss-loading" role="status">
      <LoaderCircle :size="20" class="animate-spin" />
      <span>正在读取本地三段 Skill 与套装预设…</span>
    </div>

    <template v-else>
      <DramaSkillSuiteBar
        :suites="suites"
        :style-presets="stylePresets"
        :selected-style-name="selectedPageStyleName"
        :style-attention="styleAttention"
        :active-suite-id="activeSuite?.id || null"
        :has-complete-selection="hasCompleteSelection"
        :can-run-suite="Boolean(currentSuiteBundle)"
        :selected-by-stage="selectedByStage"
        @update:selected-style-name="onPageStyleChange"
        @apply-suite="applySuite"
        @suite-saved="s => suites = [...suites, s]"
        @suite-deleted="id => suites = suites.filter(s => s.id !== id)"
        @open-suite-run="openSuiteRun()"
      />

      <!-- 三列 Skill 架：点卡片切换当前套装组合，支持调优、单跑或直接删除 -->
      <section class="dss-grid">
        <article v-for="col in DRAMA_SKILL_COLUMNS" :key="col.stage" class="card dss-column">
          <header class="dss-col-head">
            <div class="dss-col-title">
              <span class="dss-col-num">{{ col.num }}</span>
              <strong>{{ col.title }}</strong>
            </div>
            <button type="button" class="btn btn-sm" @click="openAdd(col.stage)">
              <Plus :size="13" /> 新增
            </button>
          </header>

          <div class="dss-card-list">
            <div
              v-for="item in skillsByStage(col.stage)"
              :key="item.id"
              class="dss-skill-card"
              :class="{ 'is-selected': selectedByStage[col.stage] === item.id }"
              @click="selectStageSkill(col.stage, item.id)"
            >
              <div class="dss-skill-top">
                <div class="dss-skill-head">
                  <div class="dss-name-wrap">
                    <Check v-if="selectedByStage[col.stage] === item.id" :size="13" class="dss-check-icon" />
                    <strong class="dss-skill-name" :title="item.displayName">{{ item.displayName }}</strong>
                  </div>
                  <div class="dss-head-right" @click.stop>
                    <span v-if="item.activeRuleCount > 0" class="dss-rule-badge">
                      {{ item.activeRuleCount }} 条调优
                    </span>
                    <button
                      type="button"
                      class="dss-card-del"
                      :disabled="skillsByStage(col.stage).length <= 1"
                      :title="skillsByStage(col.stage).length <= 1 ? '每个阶段至少保留 1 个可用 Skill' : `删除「${item.displayName}」`"
                      :aria-label="`删除 ${item.displayName}`"
                      @click.stop="requestDeleteSkill(item)"
                    >
                      <Trash2 :size="13" />
                    </button>
                  </div>
                </div>
                <div class="dss-skill-id-row">
                  <code class="dss-skill-id" :title="item.relDir">{{ item.id }}</code>
                </div>
                <p class="dss-skill-desc">{{ item.summary }}</p>
              </div>

              <div class="dss-skill-actions" @click.stop>
                <button type="button" class="btn btn-sm dss-btn" @click="openTune(item)">
                  调优
                </button>
                <button type="button" class="btn btn-sm btn-primary dss-btn" @click="openSingleRun(item)">
                  单跑这步
                </button>
              </div>
            </div>

            <div v-if="!skillsByStage(col.stage).length" class="dss-col-empty">
              暂无此阶段 Skill，点击右上角「+ 新增」导入或新建。
            </div>
          </div>
        </article>
      </section>
    </template>

    <DramaSkillAddModal
      :open="addOpen"
      :stage="addingStage"
      :same-stage-skills="skillsByStage(addingStage)"
      @close="addOpen = false"
      @created="onSkillCreated"
    />

    <DramaSkillTuneModal
      :open="tuneOpen"
      :skill="activeSkill"
      :can-delete="activeSkill ? skillsByStage(activeSkill.stage).length > 1 : false"
      @close="tuneOpen = false"
      @updated="onSkillUpdated"
      @deleted="onTuneSkillDeleted"
    />

    <DramaSkillRunModal
      :open="runOpen"
      :mode="runMode"
      :skill="activeSkill"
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
              <div class="dialog-sub">平时由 Agy 自动直推即可；外部包或本机未直推的产物包可在此导入。</div>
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
import { Check, LoaderCircle, Plus, Trash2, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import DramaNovelLibraryModal from '~/components/DramaNovelLibraryModal.vue'
import DramaPackQuickStartPanel from '~/components/DramaPackQuickStartPanel.vue'
import DramaSkillAddModal from '~/components/DramaSkillAddModal.vue'
import DramaSkillRunModal, { type SuiteRunBundle } from '~/components/DramaSkillRunModal.vue'
import DramaSkillSuiteBar from '~/components/DramaSkillSuiteBar.vue'
import DramaSkillTuneModal from '~/components/DramaSkillTuneModal.vue'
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

const props = defineProps<{
  importOpen: boolean
  novelsOpen: boolean
}>()

const emit = defineEmits<{
  'update:importOpen': [val: boolean]
  'update:novelsOpen': [val: boolean]
  'novels-count': [count: number]
}>()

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

const addOpen = ref(false)
const addingStage = ref<DramaSkillStage>('novel')
const tuneOpen = ref(false)
const runOpen = ref(false)
const runMode = ref<'single' | 'suite'>('single')
const activeSkill = ref<DramaSkillItem | null>(null)
const preselectedNovel = ref<StoredNovelItem | null>(null)
const pendingDeleteSkill = ref<DramaSkillItem | null>(null)
const deletingSkill = ref(false)
const selectedPageStyleName = ref('')
const styleAttention = ref(false)
const { revision: settingsRevision } = useSettingsPanel()

function skillsByStage(stage: DramaSkillStage): DramaSkillItem[] {
  return skills.value.filter(s => s.stage === stage)
}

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
    return `删除后将移除本地目录 ${sk.relDir}（不可撤销），关联的整套预设「${linked.join('、')}」也会一并移除。`
  }
  return `删除后将移除本地目录 ${sk.relDir}，此操作不可撤销。`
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
    skills.value = res.skills || []
    suites.value = res.suites || []
    novels.value = res.novels || []
    localPacks.value = res.localPacks || []
    stylePresets.value = res.stylePresets || []
    projects.value = res.projects || []
    emit('novels-count', novels.value.length)
    ensureValidSelections()
    if (activeSkill.value) {
      const refreshed = skills.value.find(
        s => s.stage === activeSkill.value!.stage && s.id === activeSkill.value!.id,
      )
      if (refreshed) activeSkill.value = refreshed
    }
  } catch (err) {
    if (!silent) toastError(err, '读取三段 Skill 列表失败')
  } finally {
    loading.value = false
  }
}

function applySuite(suite: DramaSkillSuite) {
  selectedByStage.novel = suite.novelSkillId
  selectedByStage.assets = suite.assetsSkillId
  selectedByStage.storyboard = suite.storyboardSkillId
}

function selectStageSkill(stage: DramaSkillStage, id: string) {
  selectedByStage[stage] = id
}

function openAdd(stage: DramaSkillStage) {
  addingStage.value = stage
  addOpen.value = true
}

function openTune(item: DramaSkillItem) {
  activeSkill.value = item
  tuneOpen.value = true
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
  toast.error('请先在页面顶部选择「本剧画风定调」，未选择画风不允许执行处理')
  return false
}

function openSingleRun(item: DramaSkillItem) {
  if (!requirePageStyleSelected()) return
  activeSkill.value = item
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

function removeSkillLocally(stage: DramaSkillStage, id: string) {
  skills.value = skills.value.filter(s => !(s.stage === stage && s.id === id))
  suites.value = suites.value.filter(s => !suiteUsesSkill(s, stage, id))
  if (activeSkill.value?.stage === stage && activeSkill.value?.id === id) {
    activeSkill.value = null
  }
  ensureValidSelections()
}

async function confirmCardDelete() {
  const target = pendingDeleteSkill.value
  if (!target || deletingSkill.value) return
  deletingSkill.value = true
  try {
    await deleteDramaSkillApi(target.stage, target.id)
    toast.success(`已删除「${target.displayName}」`)
    pendingDeleteSkill.value = null
    removeSkillLocally(target.stage, target.id)
  } catch (err) {
    toastError(err, '删除 Skill 失败')
  } finally {
    deletingSkill.value = false
  }
}

function onSkillCreated(item: DramaSkillItem) {
  skills.value = [item, ...skills.value]
  selectedByStage[item.stage] = item.id
}

function onSkillUpdated(item: DramaSkillItem) {
  skills.value = skills.value.map(s => (s.stage === item.stage && s.id === item.id ? item : s))
  activeSkill.value = item
}

function onTuneSkillDeleted(id: string) {
  if (activeSkill.value) removeSkillLocally(activeSkill.value.stage, id)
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
})

onUnmounted(() => {
  window.removeEventListener('focus', onWindowFocus)
})
</script>

<style scoped>
.dss-root { display: flex; flex-direction: column; gap: 14px; }
.dss-loading { padding: 36px 20px; display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--text-2); font-size: 13px; }
.dss-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; align-items: start; }
@media (max-width: 960px) { .dss-grid { grid-template-columns: 1fr; } }
.dss-column { padding: 15px; display: flex; flex-direction: column; gap: 12px; }
.dss-col-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--border); }
.dss-col-title { display: flex; align-items: center; gap: 8px; font-size: 14px; color: var(--text-0); }
.dss-col-num { font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 999px; background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); }
.dss-card-list { display: flex; flex-direction: column; gap: 10px; }
.dss-skill-card { padding: 12px 13px; border-radius: 13px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); display: flex; flex-direction: column; gap: 10px; cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.dss-skill-card:hover { border-color: var(--border-hover, var(--accent)); }
.dss-skill-card.is-selected { border-color: var(--accent); background: var(--accent-bg); }
.dss-skill-top { display: flex; flex-direction: column; gap: 5px; }
.dss-skill-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dss-name-wrap { display: flex; align-items: center; gap: 5px; min-width: 0; }
.dss-check-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.dss-skill-name { font-size: 13.5px; color: var(--text-0); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dss-head-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.dss-rule-badge { font-size: 11px; padding: 1px 8px; border-radius: 999px; background: var(--surface-raised, var(--bg-0)); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); flex-shrink: 0; }
.dss-card-del { width: 24px; height: 24px; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--text-3); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; transition: color .15s ease, background .15s ease, border-color .15s ease; }
.dss-card-del:hover:not(:disabled) { color: var(--action-danger, #ef4444); background: var(--action-danger-bg, rgba(239, 68, 68, 0.12)); border-color: var(--action-danger, #ef4444); }
.dss-card-del:disabled { opacity: 0.3; cursor: not-allowed; }
.dss-skill-id-row { display: flex; align-items: center; }
.dss-skill-id { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11px; line-height: 1.35; padding: 1px 6px; border-radius: 5px; background: var(--surface-raised, var(--bg-0)); color: var(--text-2); border: 1px solid var(--border); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dss-skill-card.is-selected .dss-skill-id { color: var(--accent-text, var(--accent)); border-color: var(--accent); }
.dss-skill-desc { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.55; }
.dss-skill-actions { display: flex; align-items: center; gap: 8px; }
.dss-btn { flex: 1; justify-content: center; }
.dss-col-empty { padding: 20px 12px; border-radius: 11px; border: 1px dashed var(--border); text-align: center; font-size: 12px; color: var(--text-3); }
.dss-import-modal { width: 580px; max-width: calc(100vw - 32px); }
.dss-import-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
</style>
