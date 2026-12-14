type ProjectLockState = {
  projectTail: Promise<void>
  activeProjectCount: number
  episodeTails: Map<string, Promise<void>>
}

/**
 * Hierarchical project / episode lock manager.
 *
 * - `exclusiveProject(projectId, fn)` acquires an exclusive lock across the
 *   entire project: waits for any prior project-wide lock AND all currently
 *   running episode-scoped locks on the same project, while blocking new
 *   episode-scoped locks until it finishes (fair FIFO, no starvation).
 * - `exclusiveEpisode(projectId, episodeId, fn)` acquires an exclusive lock on
 *   `(projectId, episodeId)` only: waits for any pending/active project-wide
 *   lock and any prior lock on the SAME episode, while allowing different
 *   episodes of the SAME project to execute concurrently.
 */
export class ScriptVideoLockManager {
  private states = new Map<string, ProjectLockState>()

  private getState(projectId: string): ProjectLockState {
    let state = this.states.get(projectId)
    if (!state) {
      state = { projectTail: Promise.resolve(), activeProjectCount: 0, episodeTails: new Map() }
      this.states.set(projectId, state)
    }
    return state
  }

  private cleanupIfIdle(projectId: string, state: ProjectLockState) {
    if (this.states.get(projectId) === state && state.activeProjectCount === 0 && state.episodeTails.size === 0) {
      this.states.delete(projectId)
    }
  }

  async exclusiveProject<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const state = this.getState(projectId)
    state.activeProjectCount++
    const priorProject = state.projectTail
    const activeEpisodes = [...state.episodeTails.values()]
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const queued = priorProject.catch(() => {}).then(() => gate)
    state.projectTail = queued
    await priorProject.catch(() => {})
    if (activeEpisodes.length) await Promise.allSettled(activeEpisodes)
    try {
      return await operation()
    } finally {
      state.activeProjectCount--
      release()
      if (state.projectTail === queued) {
        this.cleanupIfIdle(projectId, state)
      }
    }
  }

  async exclusiveEpisode<T>(projectId: string, episodeId: string, operation: () => Promise<T>): Promise<T> {
    const state = this.getState(projectId)
    const priorProject = state.projectTail
    const priorEpisode = state.episodeTails.get(episodeId)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const waitFor = priorEpisode
      ? Promise.allSettled([priorProject, priorEpisode]).then(() => {})
      : priorProject.catch(() => {})
    const queued = waitFor.then(() => gate)
    state.episodeTails.set(episodeId, queued)
    await waitFor
    try {
      return await operation()
    } finally {
      release()
      if (state.episodeTails.get(episodeId) === queued) {
        state.episodeTails.delete(episodeId)
        this.cleanupIfIdle(projectId, state)
      }
    }
  }
}
