type VideoTaskSettledListener = (taskId: number) => void

const settledListeners = new Set<VideoTaskSettledListener>()

export function onVideoTaskSettled(listener: VideoTaskSettledListener): () => void {
  settledListeners.add(listener)
  return () => {
    settledListeners.delete(listener)
  }
}

export function emitVideoTaskSettled(taskId: number): void {
  if (!Number.isSafeInteger(taskId) || taskId <= 0) return
  for (const listener of settledListeners) {
    try {
      listener(taskId)
    } catch {
      // Listener errors must never disrupt core video task state transitions.
    }
  }
}
