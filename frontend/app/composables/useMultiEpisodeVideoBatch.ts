import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'

export interface EpisodeVideoBatchSummary {
  episodeId: string
  number: number
  title: string
  hasStoryboard: boolean
  totalCards: number
  completedCards: number
  runningCards: number
  pendingCards: number
  issueCards: number
  activeJobIds: string[]
}

export interface MultiEpisodeVideoBatchProps {
  projectId: string
  projectTitle?: string
  currentEpisodeId?: string
  modelConfigId?: number
  modelName?: string
  modelLabel?: string
  aspectRatio: string
  resolution?: string
  promptMode?: string
  request: <T = any>(path: string, method?: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown) => Promise<T>
}

export const MULTI_EPISODE_BATCH_MODE_OPTIONS = [
  { value: 'pending', label: '仅生成未出片片段（自动跳过已有成片与生成中）' },
  { value: 'all', label: '重抽所选集全部片段（跳过生成中）' },
]

export function useMultiEpisodeVideoBatch(
  props: MultiEpisodeVideoBatchProps,
  callbacks: { onSubmitted: () => void; onCanceled: () => void },
) {
  const visible = ref(false)
  const loading = ref(false)
  const submitting = ref(false)
  const canceling = ref(false)
  const episodes = ref<EpisodeVideoBatchSummary[]>([])
  const selectedIds = ref<string[]>([])
  const batchMode = ref<'pending' | 'all'>('pending')
  const allowMissingReferences = ref(false)
  const lastClickedIndex = ref<number | null>(null)

  const selectedSet = computed(() => new Set(selectedIds.value))
  const selectableEpisodes = computed(() => episodes.value.filter(ep => ep.hasStoryboard))
  const pendingEpisodes = computed(() => episodes.value.filter(ep => ep.hasStoryboard && ep.pendingCards > 0))
  const allSelectableSelected = computed(
    () => selectableEpisodes.value.length > 0 && selectableEpisodes.value.every(ep => selectedSet.value.has(ep.episodeId)),
  )
  const someSelectableSelected = computed(
    () => selectableEpisodes.value.some(ep => selectedSet.value.has(ep.episodeId)),
  )

  const estimatedClipCount = computed(() => {
    let sum = 0
    for (const ep of episodes.value) {
      if (!selectedSet.value.has(ep.episodeId) || !ep.hasStoryboard) continue
      const candidates = batchMode.value === 'all'
        ? Math.max(0, ep.totalCards - ep.runningCards)
        : ep.pendingCards
      const ready = allowMissingReferences.value
        ? candidates
        : Math.max(0, candidates - Math.min(candidates, ep.issueCards))
      sum += ready
    }
    return sum
  })

  const selectedActiveJobCount = computed(() =>
    episodes.value
      .filter(ep => selectedSet.value.has(ep.episodeId))
      .reduce((sum, ep) => sum + ep.activeJobIds.length, 0),
  )

  const selectedIssueCount = computed(() =>
    episodes.value
      .filter(ep => selectedSet.value.has(ep.episodeId))
      .reduce((sum, ep) => sum + ep.issueCards, 0),
  )

  function cleanEpisodeTitle(epNum: number, rawTitle: string) {
    const stripped = String(rawTitle || '').replace(/^第\s*\d+\s*集[\s·・：:—-]*/u, '').trim()
    return stripped || rawTitle || `第 ${epNum} 集`
  }

  function onGlobalKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && visible.value && !document.querySelector('.app-menu')) close()
  }
  watch(visible, (openNow) => {
    if (typeof window === 'undefined') return
    if (openNow) window.addEventListener('keydown', onGlobalKeydown)
    else window.removeEventListener('keydown', onGlobalKeydown)
  })
  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onGlobalKeydown)
  })

  function toggleSelectAll() {
    selectedIds.value = allSelectableSelected.value
      ? []
      : selectableEpisodes.value.map(ep => ep.episodeId)
  }

  function selectPendingOnly() {
    selectedIds.value = pendingEpisodes.value.map(ep => ep.episodeId)
  }

  function onRowClick(event: MouseEvent, ep: EpisodeVideoBatchSummary, idx: number) {
    if (!ep.hasStoryboard || submitting.value || canceling.value) return
    if (event.shiftKey && lastClickedIndex.value !== null) {
      event.preventDefault()
      const start = Math.min(lastClickedIndex.value, idx)
      const end = Math.max(lastClickedIndex.value, idx)
      const next = new Set(selectedIds.value)
      const shouldAdd = !next.has(ep.episodeId)
      for (let i = start; i <= end; i++) {
        const item = episodes.value[i]
        if (!item?.hasStoryboard) continue
        if (shouldAdd) next.add(item.episodeId)
        else next.delete(item.episodeId)
      }
      selectedIds.value = [...next]
    }
    lastClickedIndex.value = idx
  }

  async function loadEpisodes(preserveSelection = false) {
    if (!props.projectId || props.projectId === 'loading') return
    loading.value = true
    try {
      const data = await props.request<{ episodes: EpisodeVideoBatchSummary[] }>(
        `/projects/${encodeURIComponent(props.projectId)}/video-batch/episodes`,
      )
      episodes.value = data.episodes || []
      if (preserveSelection && selectedIds.value.length) {
        const validIds = new Set(selectableEpisodes.value.map(ep => ep.episodeId))
        selectedIds.value = selectedIds.value.filter(id => validIds.has(id))
      } else if (pendingEpisodes.value.length > 0) {
        selectedIds.value = pendingEpisodes.value.map(ep => ep.episodeId)
      } else {
        selectedIds.value = selectableEpisodes.value.map(ep => ep.episodeId)
      }
    } catch (error: any) {
      toast.error(error?.message || '读取多集视频状态失败')
    } finally {
      loading.value = false
    }
  }

  function close() {
    if (submitting.value || canceling.value) return
    visible.value = false
  }

  function open() {
    lastClickedIndex.value = null
    visible.value = true
    void loadEpisodes(false)
  }

  async function submitBatch() {
    if (submitting.value || !selectedIds.value.length || !props.modelConfigId || !props.modelName) return
    submitting.value = true
    try {
      const res = await props.request<{
        scheduledEpisodeCount: number
        startedCount: number
        queuedCount: number
        skippedIssues: Array<{ episodeNumber: number; cardNumber: number; reason: string }>
        jimengDraftOnly?: boolean
      }>(`/projects/${encodeURIComponent(props.projectId)}/video-batch`, 'POST', {
        episodeIds: selectedIds.value,
        mode: batchMode.value,
        configId: props.modelConfigId,
        model: props.modelName,
        aspectRatio: props.aspectRatio,
        ...(props.resolution ? { resolution: props.resolution } : {}),
        ...(props.promptMode ? { promptMode: props.promptMode } : {}),
        allowMissingReferences: allowMissingReferences.value,
      })
      const totalScheduled = res.startedCount + res.queuedCount
      if (totalScheduled > 0) {
        const skipNote = res.skippedIssues.length > 0 ? `；另有 ${res.skippedIssues.length} 段因缺素材已自动跳过` : ''
        if (res.jimengDraftOnly) {
          const queueNote = res.queuedCount > 0 ? `（先推 ${res.startedCount} 段新场景草稿，${res.queuedCount} 段同场景等前段回填成片后自动推）` : ''
          toast.success(`已推送 ${res.scheduledEpisodeCount} 集共 ${totalScheduled} 段即梦草稿${queueNote}，请在即梦网页端点击生成，完成后自动同步回成片${skipNote}`)
        } else {
          const queueNote = res.queuedCount > 0 ? `（${res.startedCount} 段新场景立即并发，${res.queuedCount} 段同场景排队等前段尾帧）` : ''
          toast.success(`已提交 ${res.scheduledEpisodeCount} 集共 ${totalScheduled} 段视频任务${queueNote}${skipNote}`)
        }
      } else {
        toast.info('所选分集片段均已完成或已在生成中，无需重复提交')
      }
      callbacks.onSubmitted()
      close()
    } catch (error: any) {
      toast.error(error?.message || '多集批量视频提交失败，请重试')
    } finally {
      submitting.value = false
    }
  }

  async function cancelSelectedActiveJobs() {
    const targets = episodes.value.filter(ep => selectedSet.value.has(ep.episodeId) && ep.activeJobIds.length > 0)
    if (!targets.length || canceling.value) return
    canceling.value = true
    try {
      await Promise.allSettled(
        targets.map(ep =>
          props.request(`/projects/${encodeURIComponent(props.projectId)}/episodes/${encodeURIComponent(ep.episodeId)}/video-cancel`, 'POST', {
            jobIds: ep.activeJobIds,
          }),
        ),
      )
      toast.info(`已停止 ${targets.length} 集中的排队/生成任务`)
      await loadEpisodes(true)
      callbacks.onCanceled()
    } catch (error: any) {
      toast.error(error?.message || '停止任务失败，请重试')
    } finally {
      canceling.value = false
    }
  }

  return {
    visible,
    loading,
    submitting,
    canceling,
    episodes,
    selectedIds,
    batchMode,
    allowMissingReferences,
    lastClickedIndex,
    selectedSet,
    selectableEpisodes,
    pendingEpisodes,
    allSelectableSelected,
    someSelectableSelected,
    estimatedClipCount,
    selectedActiveJobCount,
    selectedIssueCount,
    cleanEpisodeTitle,
    toggleSelectAll,
    selectPendingOnly,
    onRowClick,
    loadEpisodes,
    submitBatch,
    cancelSelectedActiveJobs,
    open,
    close,
  }
}
