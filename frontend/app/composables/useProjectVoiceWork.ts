import { computed, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { scriptVideoRequest } from '../utils/scriptVideoClient'

export type VoiceWorkItem = {
  assetId: string
  profileId?: string
  state: 'queued' | 'preparing' | 'processing'
  taskId?: number
}
type Target = { id: string; voiceProfile?: { id: string } }
type Batch = { projectId: string; stop: boolean; error: string }

export function useProjectVoiceWork(project: Ref<string>, wake: () => void) {
  const snapshot = shallowRef<VoiceWorkItem[]>([])
  const summary = computed(() => {
    const queued = snapshot.value.filter(item => item.state === 'queued').length
    return snapshot.value.length ? `组内配音 · 排队 ${queued} 条 · 进行中 ${snapshot.value.length - queued} 条` : ''
  })
  const index = computed(() => {
    const byId = new Map<string, VoiceWorkItem>()
    for (const item of snapshot.value) {
      byId.set('asset/' + item.assetId, item)
      if (item.profileId) byId.set('profile/' + item.profileId, item)
    }
    return byId
  })
  const lookup = (asset: Target) => index.value.get('asset/' + asset.id) ||
    (asset.voiceProfile && index.value.get('profile/' + asset.voiceProfile.id))
  let version = 0
  function accept(id: string, items: VoiceWorkItem[]) {
    if (id !== project.value || !Array.isArray(items)) return
    version++
    if (JSON.stringify(snapshot.value) === JSON.stringify(items)) return
    const previous = snapshot.value
    snapshot.value = items
    // Active badges use the lightweight feed. Refresh history for observers once
    // the queue drains, rather than making every open tab poll historical jobs.
    if (previous.length && !items.length) wake()
  }
  async function refresh(id: string) {
    const seq = ++version
    try {
      const items = await scriptVideoRequest<VoiceWorkItem[]>(`/projects/${encodeURIComponent(id)}/assets/voice-work`,
        'GET', undefined, AbortSignal.timeout(6000))
      if (seq === version) accept(id, items)
    } catch { /* Keep the last known state until the next activity response. */ }
  }

  let close: (() => void) | undefined
  async function reserve(batch: Batch, ids: string[]) {
    const id = batch.projectId
    const path = `/projects/${encodeURIComponent(id)}/assets/voice-batch`
    const { token, assetIds } = await scriptVideoRequest<{ token: string; assetIds: string[] }>(
      path, 'POST', { assetIds: ids }, AbortSignal.timeout(12000))
    const pending = new Set(assetIds)
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let changed: ReturnType<typeof setTimeout> | undefined
    let busy = false
    let dirty = false
    let lastOk = Date.now()
    function finish() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      clearTimeout(changed)
      if (close === finish) close = undefined
      window.removeEventListener('pagehide', leave)
      if (assetIds.length) {
        void scriptVideoRequest(path, 'POST', { token, assetIds: [] }, AbortSignal.timeout(6000), { keepalive: true })
          .catch(() => {}).finally(() => { if (project.value === id) void refresh(id) })
      }
    }
    function leave() {
      batch.stop = true
      finish()
    }
    async function renew() {
      if (stopped) return
      if (batch.stop || project.value !== id) return leave()
      if (!pending.size) return finish()
      if (busy) { dirty = true; return }
      busy = true
      clearTimeout(timer)
      let interval = 25000
      try {
        await scriptVideoRequest(path, 'POST', { token, assetIds: [...pending] }, AbortSignal.timeout(8000))
        lastOk = Date.now()
      } catch (error) {
        interval = 5000
        if ((error as { code?: string }).code === 'VOICE_BATCH_EXPIRED' || Date.now() - lastOk > 90000) {
          batch.error = '配音排队状态失效，已停止后续提交。已提交的任务继续运行。'
          leave()
        }
      } finally {
        busy = false
        if (!stopped) timer = setTimeout(renew, dirty ? 0 : interval)
        dirty = false
      }
    }
    if (assetIds.length && !batch.stop && id === project.value) {
      close = finish
      window.addEventListener('pagehide', leave)
      timer = setTimeout(renew, 25000)
    } else finish()
    if (id === project.value) void refresh(id)
    return {
      token, pending, finish,
      settle(assetId: string) {
        if (stopped || !pending.delete(assetId) || changed) return
        changed = setTimeout(() => { changed = undefined; void renew() }, 250)
      },
    }
  }
  watch(project, () => {
    version++
    snapshot.value = []
    close?.()
  }, { flush: 'sync' })
  onBeforeUnmount(() => { close?.() })
  return { accept, refresh, lookup, reserve, summary, stop: () => close?.() }
}
