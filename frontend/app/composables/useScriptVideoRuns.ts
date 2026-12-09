import { computed, shallowReactive, type Ref } from 'vue'
import type { ScriptVideoPromptMode } from '../../../backend/src/services/script-video-delivery'

export type VideoRun = {
  id: string
  scope: string
  controller: AbortController
  cardIds: string[]
  promptMode: ScriptVideoPromptMode
  allowMissingReferences: boolean
  cardStatuses: Map<string, 'queued' | 'generating'>
  waitingToSubmit: Set<string>
}

export function useScriptVideoRuns(episodeKey: Readonly<Ref<string>>) {
  const activeVideoRequests = shallowReactive(new Map<string, VideoRun>())
  const activeVideoRuns = computed(() => [...activeVideoRequests.values()].filter(run => run.scope === episodeKey.value))
  const submissionQueues = new Map<string, Promise<void>>()

  function videoRunForCard(scope: string, cardId: string) {
    return [...activeVideoRequests.values()].find(run => run.scope === scope && run.cardIds.includes(cardId))
  }

  function startVideoRun(input: Pick<VideoRun, 'id' | 'scope' | 'cardIds' | 'promptMode' | 'allowMissingReferences'>) {
    const run: VideoRun = {
      ...input,
      controller: new AbortController(),
      cardStatuses: shallowReactive(new Map(input.cardIds.map(id => [id, 'queued' as const]))),
      waitingToSubmit: new Set(),
    }
    run.controller.signal.addEventListener('abort', () => run.cardStatuses.clear(), { once: true })
    activeVideoRequests.set(run.id, run)
    return run
  }

  function finishVideoRun(run: VideoRun) {
    activeVideoRequests.delete(run.id)
  }

  // The server checks the episode revision when registering a job. Queue those
  // writes per episode, then let renders and snapshot refreshes run independently.
  async function enqueueVideoSubmission<T>(scope: string, submit: () => Promise<T>): Promise<T> {
    const pending = (submissionQueues.get(scope) ?? Promise.resolve()).then(submit)
    const settled = pending.then(() => {}, () => {})
    submissionQueues.set(scope, settled)
    try {
      return await pending
    } finally {
      if (submissionQueues.get(scope) === settled) submissionQueues.delete(scope)
    }
  }

  return { activeVideoRequests, activeVideoRuns, videoRunForCard, startVideoRun, finishVideoRun, enqueueVideoSubmission }
}
