import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activeTasksBoardAPI } from '~/composables/useApi'
import { formatClockTime, type ActiveTaskItem, type ActiveTasksBoardSnapshot } from '~/utils/activeTasksBoard'

const POLL_INTERVAL_MS = 5_000
const TICK_INTERVAL_MS = 1_000

export function useActiveTasksBoard() {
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
  let inFlight = false
  let alive = true

  async function load(manual = false) {
    if (inFlight || !alive) return
    inFlight = true
    loading.value = true
    if (manual) {
      refreshSpin.value = false
      requestAnimationFrame(() => { refreshSpin.value = true })
      setTimeout(() => { refreshSpin.value = false }, 600)
    }
    try {
      const res = await activeTasksBoardAPI.get() as ActiveTasksBoardSnapshot
      if (!alive) return
      board.value = res
      tickSec.value = 0
      lastFetchedAt.value = res.generatedAt || new Date().toISOString()
      error.value = ''
    } catch (err: any) {
      if (!alive) return
      error.value = err?.message || '读取进行中任务失败'
    } finally {
      inFlight = false
      loading.value = false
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
