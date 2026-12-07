import { api, apiErrorMessage } from '~/composables/useApi'
import { activeGroupHeaders } from '~/utils/activeGroup'

export type PackConflictPolicy = 'update' | 'skip'
export type PackExportFormat = 'zip' | 'json'

export interface DramaPackPreviewItem {
  name: string
  kind: 'character' | 'scene' | 'prop' | 'creature' | 'audio'
  assetIdentity?: string
  baseAssetName?: string
  isPlaceholder?: boolean
  action: 'create' | 'reuse'
  hasExistingImage: boolean
  hasBundledImage: boolean
  hasBundledAudio: boolean
}

export interface DramaPackPreviewEpisode {
  number: number
  title: string
  action: 'create' | 'update' | 'skip'
  segmentCount: number
  totalDuration: number
  hasExistingVideos: boolean
  existingEpisodeId?: string
}

export interface DramaPackPreview {
  schema: 'drama-pack-v1'
  projectTitle?: string
  stylePresetName?: string
  assets: {
    total: number
    createCount: number
    reuseCount: number
    bundledImageCount: number
    bundledAudioCount: number
    items: DramaPackPreviewItem[]
  }
  episodes: DramaPackPreviewEpisode[]
  warnings: string[]
}

export interface PackCommitSummary {
  createdAssets: number
  reusedAssets: number
  uploadedImages: number
  uploadedAudios: number
  createdEpisodes: number
  updatedEpisodes: number
  skippedEpisodes: number
  importedSegments: number
  importedEpisodeIds: string[]
  warnings: string[]
}

export interface PackExportResult {
  filename: string
  assetCount: number
  episodeCount: number
  segmentCount: number
  mediaCount: number
}

export const PACK_CONFLICT_OPTIONS = [
  { value: 'update', label: '覆盖更新同集号分镜（保留原资产图）' },
  { value: 'skip', label: '跳过已有同集号分集' },
]

export const PACK_EXPORT_FORMAT_OPTIONS = [
  { value: 'zip', label: '完整制作包（.zip · 含资产图与参考音频，推荐）' },
  { value: 'json', label: '纯文本制作包（.json · 仅剧本、资产词与分镜）' },
]

export function packAssetKindLabel(kind: string) {
  return ({ character: '角色', scene: '场景', prop: '道具', creature: '生物', audio: '音频' } as Record<string, string>)[kind] || kind
}

export function packEpisodeActionLabel(action: 'create' | 'update' | 'skip') {
  return action === 'create' ? '新建' : action === 'update' ? '更新' : '跳过'
}

function buildPackForm(file: File, conflictPolicy: PackConflictPolicy, overwriteExistingMedia: boolean) {
  const form = new FormData()
  form.append('file', file)
  form.append('conflictPolicy', conflictPolicy)
  form.append('overwriteExistingMedia', String(overwriteExistingMedia))
  return form
}

export function previewScriptVideoPack(projectId: string, file: File, conflictPolicy: PackConflictPolicy, overwriteExistingMedia: boolean) {
  return api.post<DramaPackPreview>(
    `/script-video/projects/${encodeURIComponent(projectId)}/import-pack/preview`,
    buildPackForm(file, conflictPolicy, overwriteExistingMedia),
  )
}

export function commitScriptVideoPack(projectId: string, file: File, conflictPolicy: PackConflictPolicy, overwriteExistingMedia: boolean) {
  return api.post<{ summary: PackCommitSummary }>(
    `/script-video/projects/${encodeURIComponent(projectId)}/import-pack`,
    buildPackForm(file, conflictPolicy, overwriteExistingMedia),
  )
}

function parseDownloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback
  const utf8Match = /filename\*=UTF-8''([^;]+)/iu.exec(header)
  if (utf8Match?.[1]) {
    try { return decodeURIComponent(utf8Match[1].trim()) } catch { /* ignore */ }
  }
  const plainMatch = /filename="([^"]+)"/iu.exec(header)
  return plainMatch?.[1]?.trim() || fallback
}

export async function exportScriptVideoPack(
  projectId: string,
  options: { format: PackExportFormat; episodeIds?: string[]; includeAllAssets: boolean },
): Promise<PackExportResult> {
  const response = await fetch(`/api/v1/script-video/projects/${encodeURIComponent(projectId)}/export-pack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...activeGroupHeaders() },
    body: JSON.stringify(options),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(apiErrorMessage(payload, response.status))
  }
  const blob = await response.blob()
  const fallback = `drama-pack.${options.format}`
  const filename = parseDownloadFilename(response.headers.get('Content-Disposition'), fallback)
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return {
    filename,
    assetCount: Number(response.headers.get('X-Drama-Pack-Assets') || 0),
    episodeCount: Number(response.headers.get('X-Drama-Pack-Episodes') || 0),
    segmentCount: Number(response.headers.get('X-Drama-Pack-Segments') || 0),
    mediaCount: Number(response.headers.get('X-Drama-Pack-Media') || 0),
  }
}
