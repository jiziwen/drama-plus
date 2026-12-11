import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { activeTasksBoardAPI } from '~/composables/useApi'
import {
  formatClockTime,
  type ActiveTaskItem,
  type ActiveTasksBoardQuery,
  type ActiveTasksBoardSnapshot,
} from '~/utils/activeTasksBoard'

const POLL_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 1_000

export function useActiveTasksBoard(queryRef?: Ref<ActiveTasksBoardQuery>) {
  const board = ref<ActiveTasksBoardSnapshot | null>(null)
  const loading = ref(false)
  const error = ref('')
  const autoRefresh = ref(true)
  const liveTick = ref(true)
  const tickSec = ref(0)
  const lastFetchedAt = ref<string>('')
  const refreshSpin = ref(false)

  let pollTimer: ReturnType<typeof setInterval> | undefined
  let tickTimer: ReturnType<typeof setInterval> | undefined
  let requestSeq = 0
  let pollInFlight = false
  let alive = true

  function buildParams(): URLSearchParams | undefined {
    const q = queryRef?.value
    if (!q) return undefined
    const params = new URLSearchParams({ range: q.range })
    if (q.range === 'custom') {
      if (q.from) params.set('from', q.from)
      if (q.to) params.set('to', q.to)
    }
    return params
  }

  async function load(manual = false, force = false) {
    if (!alive) return
    if (!force && !manual && pollInFlight) return
    const seq = ++requestSeq
    pollInFlight = true
    loading.value = true
    if (manual) {
      refreshSpin.value = false
      requestAnimationFrame(() => { refreshSpin.value = true })
      setTimeout(() => { refreshSpin.value = false }, 600)
    }
    try {
      const res = await activeTasksBoardAPI.get(buildParams()) as ActiveTasksBoardSnapshot
      if (!alive || seq !== requestSeq) return
      board.value = res
      tickSec.value = 0
      lastFetchedAt.value = res.generatedAt || new Date().toISOString()
      error.value = ''
    } catch (err: any) {
      if (!alive || seq !== requestSeq) return
      error.value = err?.message || '读取任务看板失败'
    } finally {
      if (seq === requestSeq) {
        pollInFlight = false
        loading.value = false
      }
    }
  }

  function startPoll() {
    stopPoll()
    if (!autoRefresh.value) return
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void load(false)
    }, POLL_INTERVAL_MS)
  }

  function stopPoll() {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  function startTick() {
    stopTick()
    tickTimer = setInterval(() => {
      if (!liveTick.value || !board.value?.items.length) return
      tickSec.value += 1
    }, TICK_INTERVAL_MS)
  }

  function stopTick() {
    if (tickTimer !== undefined) {
      clearInterval(tickTimer)
      tickTimer = undefined
    }
  }

  function elapsedFor(item: ActiveTaskItem): number {
    return item.status === 'running' ? item.elapsedSec + tickSec.value : item.elapsedSec
  }

  const lastUpdatedText = computed(() =>
    lastFetchedAt.value ? `${formatClockTime(lastFetchedAt.value)} 更新` : '同步中…',
  )

  watch(autoRefresh, () => startPoll())

  if (queryRef) {
    watch(
      () => `${queryRef.value.range}|${queryRef.value.from ?? ''}|${queryRef.value.to ?? ''}`,
      () => {
        void load(false, true)
      },
    )
  }

  onMounted(() => {
    void load(false)
    startPoll()
    startTick()
  })

  onBeforeUnmount(() => {
    alive = false
    stopPoll()
    stopTick()
  })

  return {
    board,
    loading,
    error,
    autoRefresh,
    liveTick,
    refreshSpin,
    lastUpdatedText,
    load,
    elapsedFor,
  }
}
