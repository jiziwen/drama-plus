import type { ScriptVideoStore } from './script-video-store.js'
import { scriptVideoVoiceAudioSchema, type ScriptVideoVoiceAudio } from './script-video-types.js'
import { canListResource, type AccessContext } from './user-access.js'

export type ProjectAudioItem = {
  projectId: string
  projectTitle: string
  assetId: string
  name: string
  kind: 'character' | 'creature' | 'audio'
  audio: ScriptVideoVoiceAudio
}

export async function listCrossProjectAudio(store: Pick<ScriptVideoStore, 'listProjectAssetRows'>, ctx: AccessContext) {
  const items: ProjectAudioItem[] = []
  for (const row of await store.listProjectAssetRows()) {
    if (!canListResource(ctx, row)) continue
    let assets: unknown
    try { assets = JSON.parse(row.assets) } catch { continue }
    if (!Array.isArray(assets)) continue
    for (const asset of assets) {
      if (!asset?.voiceAudio || !['character', 'creature', 'audio'].includes(asset.kind) ||
          typeof asset.id !== 'string' || !asset.id || typeof asset.name !== 'string' || !asset.name.trim()) continue
      const audio = scriptVideoVoiceAudioSchema.safeParse(asset.voiceAudio)
      if (!audio.success) continue
      items.push({ projectId: row.id, projectTitle: row.title, assetId: asset.id,
        name: asset.name, kind: asset.kind, audio: audio.data })
    }
  }
  return items
}
