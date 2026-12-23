import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { scriptVideoRequest } from '~/utils/scriptVideoClient'
import { playbackDurationLabel, type ProjectPlaybackDuration } from '~/utils/scriptVideoPlaybackDuration'

export function useProjectPlaybackDuration(project: Readonly<Ref<{ id: string; revision?: number } | undefined>>,
  menuOpen: Ref<boolean>) {
  const playback = ref<ReturnType<typeof playbackDurationLabel>>()
  const visible = ref(false)
  const syncVisibility = () => { visible.value = !document.hidden }
  onMounted(() => {
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
  })
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', syncVisibility))

  watch([() => project.value?.id, () => project.value?.revision, menuOpen, visible],
    ([id, , open, active], [previousId, , , wasActive], onCleanup) => {
      if (id !== previousId) playback.value = undefined
      if (!active || !id || id === 'loading') return
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout>
      const refresh = async () => {
        try {
          const stats = await scriptVideoRequest<ProjectPlaybackDuration>(
            `/projects/${encodeURIComponent(id)}/playback-duration`, 'GET', undefined, controller.signal,
          )
          if (controller.signal.aborted) return
          playback.value = playbackDurationLabel(stats)
          if (stats.pending) timer = setTimeout(refresh, stats.pending > 20 ? 5000 : 2000)
        } catch {
          if (!controller.signal.aborted) {
            playback.value = { short: '时长暂不可用', detail: '读取项目时长失败，重新打开项目列表可重试' }
          }
        }
      }
      timer = setTimeout(refresh, id !== previousId || open || !wasActive ? 0 : 450)
      onCleanup(() => { clearTimeout(timer); controller.abort() })
    })
  return playback
}
