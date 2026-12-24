import { activeGroupHeaders } from '~/utils/activeGroup'

export interface UploadedCardVideoResult {
  url: string
  duration?: number
  replaced: boolean
}

const ALLOWED_VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const MAX_VIDEO_BYTES = 200 * 1024 * 1024

export function validateCardVideoFile(file: File): string | null {
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
  if (!ALLOWED_VIDEO_EXT.has(ext)) {
    return '仅支持 MP4 / MOV / WebM / M4V 格式的视频文件'
  }
  if (file.size <= 0) return '视频文件为空，请重新选择'
  if (file.size > MAX_VIDEO_BYTES) return '视频文件大小不能超过 200MB'
  return null
}

export async function uploadScriptVideoCardFile(params: {
  projectId: string
  episodeId: string
  cardId: string
  file: File
}): Promise<UploadedCardVideoResult> {
  const err = validateCardVideoFile(params.file)
  if (err) throw new Error(err)

  const form = new FormData()
  form.append('file', params.file)

  const resp = await fetch(
    `/api/v1/script-video/projects/${encodeURIComponent(params.projectId)}/episodes/${encodeURIComponent(params.episodeId)}/cards/${encodeURIComponent(params.cardId)}/video-upload`,
    {
      method: 'POST',
      headers: { ...activeGroupHeaders() },
      body: form,
    },
  )
  const payload = await resp.json().catch(() => null)
  if (!resp.ok) {
    throw new Error(payload?.message || payload?.error || `上传失败（HTTP ${resp.status}）`)
  }
  return payload.data as UploadedCardVideoResult
}
