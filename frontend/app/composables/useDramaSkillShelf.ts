import { computed, onMounted, onUnmounted, reactive, ref, watch, type Ref } from 'vue'
import { toast } from 'vue-sonner'
import type { SuiteRunBundle } from '~/components/DramaSkillRunModal.vue'
import { useSettingsPanel } from '~/composables/useSettingsPanel'
import { toastError } from '~/composables/useToast'
import {
  DRAMA_SKILL_COLUMNS,
  deleteDramaSkillApi,
  fetchDramaSkillRevisions,
  fetchDramaSkillsOverview,
  getCachedDramaSkillsOverview,
  type DetectedLocalPack,
  type DramaSkillItem,
  type DramaSkillProjectOption,
  type DramaSkillStage,
  type DramaSkillStyleOption,
  type DramaSkillSuite,
  type StoredNovelItem,
} from '~/utils/dramaSkills'

const LIVE_POLL_MS = 2500

export function suiteUsesSkill(suite: DramaSkillSuite, stage: DramaSkillStage, id: string): boolean {
  return (stage === 'novel' && suite.novelSkillId === id)
    || (stage === 'assets' && suite.assetsSkillId === id)
    || (stage === 'storyboard' && suite.storyboardSkillId === id)
}

export function defaultFileForSkill(sk: DramaSkillItem | null): string {
  if (!sk) return 'SKILL.md'
  if (sk.files.includes('SKILL.md')) return 'SKILL.md'
  return sk.files[0] || 'SKILL.md'
}

export function useDramaSkillShelf(options: {
  importOpen: Ref<boolean>
  novelsOpen: Ref<boolean>
  onNovelsCount: (count: number) => void
}) {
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
  const pendingDeleteSkill = ref<DramaSkillItem | null>(null)
  const deletingSkill = ref(false)
  const { revision: settingsRevision } = useSettingsPanel()

  let pollTimer: ReturnType<typeof setInterval> | null = null
  let pollInFlight = false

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

  function applySuite(suite: DramaSkillSuite) {
    selectedByStage.novel = suite.novelSkillId
    selectedByStage.assets = suite.assetsSkillId
    selectedByStage.storyboard = suite.storyboardSkillId
  }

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

  function applyOverviewData(res: Awaited<ReturnType<typeof fetchDramaSkillsOverview>>, detectExternalEdit: boolean) {
    const nextSkills = res.skills || []
    const hadSnapshot = detectExternalEdit && knownRevisions.size > 0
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
    options.onNovelsCount(novels.value.length)
    ensureValidSelections()

    if (newlyChangedSkill) {
      selectedByStage[newlyChangedSkill.stage] = newlyChangedSkill.id
      activeStage.value = newlyChangedSkill.stage
      selectedFile.value = newlyChangedSkill.recentChangedFiles?.[0] || defaultFileForSkill(newlyChangedSkill)
      externalRefreshTick.value++
      toast.success(`AI 刚刚修改了「${newlyChangedSkill.displayName}」，右侧已自动展开对比`)
    }
  }

  async function loadOverview(silent = false) {
    if (!silent && !skills.value.length) loading.value = true
    try {
      const res = await fetchDramaSkillsOverview()
      applyOverviewData(res, true)
    } catch (err) {
      if (!silent && !skills.value.length) toastError(err, '加载创作规则失败')
    } finally {
      loading.value = false
    }
  }

  async function pollSkillRevisions() {
    if (pollInFlight) return
    pollInFlight = true
    try {
      const { revisions } = await fetchDramaSkillRevisions()
      const entries = Object.entries(revisions || {})
      const countChanged = entries.length !== knownRevisions.size
      const hashChanged = countChanged || entries.some(([k, v]) => knownRevisions.get(k) !== v)
      if (hashChanged) await loadOverview(true)
    } catch {
      // ignore transient background poll errors
    } finally {
      pollInFlight = false
    }
  }

  function requestDeleteSkill(item: DramaSkillItem) {
    if (item.builtin || skillsByStage(item.stage).length <= 1) return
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

  function onWindowFocus() {
    void pollSkillRevisions()
  }

  watch(() => [options.importOpen.value, options.novelsOpen.value, settingsRevision.value], ([imp, nov], prev) => {
    if (imp || nov || settingsRevision.value !== prev?.[2]) void loadOverview(true)
  })

  onMounted(() => {
    const cached = getCachedDramaSkillsOverview()
    if (cached?.skills?.length) {
      applyOverviewData(cached, false)
      loading.value = false
      void loadOverview(true)
    } else {
      void loadOverview(false)
    }
    window.addEventListener('focus', onWindowFocus)
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollSkillRevisions()
      }
    }, LIVE_POLL_MS)
  })

  onUnmounted(() => {
    window.removeEventListener('focus', onWindowFocus)
    if (pollTimer) clearInterval(pollTimer)
  })

  return {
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
  }
}
