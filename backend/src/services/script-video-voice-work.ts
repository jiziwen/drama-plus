import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { ScriptVideoStoreError } from './script-video-store.js'
import type { ScriptVideoAsset as Asset } from './script-video-types.js'
import { scriptVideoVoiceRequest } from './script-video-voice-generation.js'
import type { ScriptVideoVoiceProfile } from './script-video-project-voices.js'

const leaseMs = 120_000

type ScriptVideoAsset = Asset & { voiceProfile?: ScriptVideoVoiceProfile }
type Target = { id: string; profile?: string; members: string[] }
type Batch = { projectId: string; username: string; targets: Target[]; until: number }
type Busy = 'queued' | 'preparing' | 'processing'
type Snapshot = { assetId: string; profileId?: string; state: Busy; taskId?: number }[]

function expired() {
  return new ScriptVideoStoreError('批量配音排队已过期，请刷新后重新选择剩余角色', 409, 'VOICE_BATCH_EXPIRED')
}

function active() {
  return new ScriptVideoStoreError('组内已有该角色的声音任务，请等待完成', 409, 'VOICE_GENERATION_ACTIVE')
}

function target(asset: ScriptVideoAsset, members: ScriptVideoAsset[]): Target {
  return { id: asset.id, profile: asset.voiceProfile?.id, members: members.map(item => item.id) }
}

function processing(projectId: string) {
  const t = schema.sysTask
  const rows = db.select({ id: t.id, params: t.params }).from(t)
    .where(and(eq(t.status, 'processing'), eq(t.type, 'video'))).all()
  return rows.flatMap(row => {
    const owner = scriptVideoVoiceRequest(row.params)
    return owner?.projectId === projectId ? [{
      id: owner.assetId, profile: owner.profileId, members: owner.memberAssetIds ?? [owner.assetId], taskId: row.id,
    }] : []
  })
}

// Only the browser's unsubmitted queue is leased. Real tasks remain in sys_task
// independent of the tab, the lease and the lifetime of this app process.
export class ScriptVideoVoiceWork {
  private batches = new Map<string, Batch>()
  private preparing = new Map<Target, string>()
  constructor(private now = Date.now) {}

  private prune() {
    for (const [token, batch] of this.batches) if (batch.until <= this.now()) this.batches.delete(token)
  }

  private pending(projectId: string) {
    this.prune()
    return [...this.batches.values()].flatMap(batch => batch.projectId === projectId ? batch.targets : [])
  }

  private starting(projectId: string) {
    return [...this.preparing].flatMap(([item, id]) => id === projectId ? [item] : [])
  }

  snapshot(projectId: string): Snapshot {
    const result = new Map<string, Snapshot[number]>()
    function add(item: Target, state: Busy, taskId?: number) {
      result.set(item.profile ? 'p/' + item.profile : 'a/' + item.id,
        { assetId: item.id, profileId: item.profile, state, taskId })
    }
    for (const item of this.pending(projectId)) add(item, 'queued')
    for (const item of this.starting(projectId)) add(item, 'preparing')
    for (const item of processing(projectId)) add(item, 'processing', item.taskId)
    return [...result.values()]
  }

  // Admission is synchronous, including the check for jobs already submitted by other accounts.
  reserve(projectId: string, username: string, assets: ScriptVideoAsset[], ids: string[]) {
    const byId = new Map(assets.map(asset => [asset.id, asset]))
    const groups = new Map<string, ScriptVideoAsset[]>()
    for (const asset of assets) {
      const profile = asset.voiceProfile?.id
      if (!profile || asset.isCrowd || asset.kind !== 'character') continue
      if (!groups.has(profile)) groups.set(profile, [])
      groups.get(profile)!.push(asset)
    }
    const busy = [...this.pending(projectId), ...this.starting(projectId), ...processing(projectId)]
    const taken = new Set(busy.flatMap(item => [item.id, ...item.members]))
    const profiles = new Set(busy.map(item => item.profile).filter(Boolean))
    const targets: Target[] = []
    for (const id of ids) {
      const asset = byId.get(id)
      if (!asset || asset.kind !== 'character' || asset.isCrowd || taken.has(id)) continue
      const profile = asset.voiceProfile?.id
      if (profile && profiles.has(profile)) continue
      const members = profile ? groups.get(profile)! : [asset]
      if (members.some(m => taken.has(m.id) || m.voiceAudio?.url || m.voiceProfile?.ageConflict?.length || m.voiceProfile?.audioConflict)) continue
      targets.push(target(asset, members))
      taken.add(id)
      if (profile) profiles.add(profile)
    }
    const token = randomUUID()
    if (targets.length) this.batches.set(token, { projectId, username, targets, until: this.now() + leaseMs })
    return { token, assetIds: targets.map(item => item.id) }
  }

  private owned(projectId: string, username: string, token: string) {
    this.prune()
    const batch = this.batches.get(token)
    if (!batch || batch.projectId !== projectId || batch.username !== username) throw expired()
    return batch
  }

  renew(projectId: string, username: string, token: string, ids: string[]) {
    const batch = this.owned(projectId, username, token)
    const keep = new Set(ids)
    batch.targets = batch.targets.filter(item => keep.has(item.id))
    batch.until = this.now() + leaseMs
    if (!batch.targets.length) this.batches.delete(token)
  }

  begin(projectId: string, username: string, token: string | undefined, asset: ScriptVideoAsset, members: ScriptVideoAsset[]) {
    const item = target(asset, members)
    const overlaps = (other: Target) => (item.profile && item.profile === other.profile) ||
      item.members.some(id => id === other.id || other.members.includes(id))
    const own = token ? this.owned(projectId, username, token).targets.find(t => t.id === asset.id && t.profile === item.profile) : undefined
    if (token && !own) throw expired()
    if (this.pending(projectId).some(t => t !== own && overlaps(t)) ||
        this.starting(projectId).some(overlaps) || processing(projectId).some(overlaps)) throw active()
    this.preparing.set(item, projectId)
    return () => this.preparing.delete(item)
  }
}
