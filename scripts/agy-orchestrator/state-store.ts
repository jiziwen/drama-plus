import fs from 'node:fs'
import path from 'node:path'
import type { AgyEvent, EpisodeStageRecord, PipelineRunConfig, PipelineState, TaskStatus } from './types.js'

const MAX_RECENT_EVENTS = 250

export class PipelineStateStore {
  readonly statePath: string
  readonly eventsPath: string
  private state: PipelineState
  private recentEvents: AgyEvent[] = []
  private listeners = new Set<(event: AgyEvent, state: PipelineState) => void>()

  constructor(workDir: string, initialConfig?: PipelineRunConfig) {
    fs.mkdirSync(workDir, { recursive: true })
    this.statePath = path.join(workDir, 'pipeline-state.json')
    this.eventsPath = path.join(workDir, 'events.jsonl')

    if (fs.existsSync(this.statePath)) {
      const existing = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as PipelineState
      this.state = initialConfig
        ? {
            ...existing,
            config: { ...existing.config, ...initialConfig },
            maxAgyConcurrency: initialConfig.maxAgyConcurrency,
            updatedAt: new Date().toISOString(),
          }
        : existing
    } else if (initialConfig) {
      const now = new Date().toISOString()
      this.state = {
        jobId: initialConfig.jobId,
        status: 'pending',
        config: initialConfig,
        projectId: initialConfig.projectId,
        projectTitle: initialConfig.projectTitle,
        startedAt: now,
        updatedAt: now,
        activeAgyWorkers: 0,
        maxAgyConcurrency: initialConfig.maxAgyConcurrency,
        episodes: {},
      }
      this.persist()
    } else {
      throw new Error(`未找到状态文件：${this.statePath}`)
    }

    if (fs.existsSync(this.eventsPath)) {
      const lines = fs.readFileSync(this.eventsPath, 'utf8').trim().split('\n').filter(Boolean)
      for (const line of lines.slice(-MAX_RECENT_EVENTS)) {
        try {
          this.recentEvents.push(JSON.parse(line) as AgyEvent)
        } catch {
          // ignore corrupted tail line
        }
      }
    }
  }

  snapshot(): PipelineState {
    return structuredClone(this.state)
  }

  events(): AgyEvent[] {
    return [...this.recentEvents]
  }

  subscribe(listener: (event: AgyEvent, state: PipelineState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  updateTop(patch: Partial<PipelineState>): void {
    this.state = {
      ...this.state,
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    this.recomputeSummary()
    this.persist()
  }

  ensureEpisode(episodeNumber: number, defaults?: Partial<EpisodeStageRecord>): EpisodeStageRecord {
    const key = String(episodeNumber)
    if (!this.state.episodes[key]) {
      this.state.episodes[key] = {
        episodeNumber,
        scriptStatus: 'pending',
        storyboardStatus: 'pending',
        importedToRemote: false,
        custodyStatus: 'pending',
        appliedToRemote: false,
        updatedAt: new Date().toISOString(),
        ...defaults,
      }
      this.recomputeSummary()
      this.persist()
    } else if (defaults) {
      this.updateEpisode(episodeNumber, defaults)
    }
    return this.state.episodes[key]!
  }

  updateEpisode(episodeNumber: number, patch: Partial<EpisodeStageRecord>): EpisodeStageRecord {
    const key = String(episodeNumber)
    const current = this.ensureEpisode(episodeNumber)
    const updated: EpisodeStageRecord = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    this.state.episodes[key] = updated
    this.state.updatedAt = updated.updatedAt
    this.recomputeSummary()
    this.persist()
    return updated
  }

  emit(event: Omit<AgyEvent, 'ts' | 'jobId'> & { ts?: string }): void {
    const full: AgyEvent = {
      ts: event.ts ?? new Date().toISOString(),
      jobId: this.state.jobId,
      ...event,
    }
    this.recentEvents.push(full)
    if (this.recentEvents.length > MAX_RECENT_EVENTS) {
      this.recentEvents.shift()
    }
    try {
      fs.appendFileSync(this.eventsPath, `${JSON.stringify(full)}\n`, 'utf8')
    } catch {
      // non-fatal log write failure
    }
    const snap = this.snapshot()
    for (const listener of this.listeners) {
      try {
        listener(full, snap)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  setStatus(status: TaskStatus, error?: string): void {
    this.updateTop({ status, ...(error !== undefined ? { error } : {}) })
  }

  private recomputeSummary(): void {
    const eps = Object.values(this.state.episodes)
    this.state.summary = {
      totalEpisodes: eps.length,
      scriptDone: eps.filter(e => e.scriptStatus === 'done' || e.scriptStatus === 'skipped').length,
      storyboardDone: eps.filter(e => e.storyboardStatus === 'done' || e.storyboardStatus === 'skipped').length,
      importedDone: eps.filter(e => e.importedToRemote).length,
      custodyDone: eps.filter(e => e.custodyStatus === 'done' || e.custodyStatus === 'skipped').length,
      failed: eps.filter(e =>
        e.scriptStatus === 'failed' || e.storyboardStatus === 'failed' || e.custodyStatus === 'failed',
      ).length,
    }
  }

  private persist(): void {
    const tmp = `${this.statePath}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
    fs.renameSync(tmp, this.statePath)
  }
}
