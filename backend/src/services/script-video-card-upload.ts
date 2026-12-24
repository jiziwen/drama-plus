import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Context } from 'hono'
import type { SceneBatchRouteWiring } from '../routes/script-video-batch-handler.js'
import { ffprobePath } from '../utils/ffmpeg.js'
import { STORAGE_ROOT } from '../utils/paths.js'
import { success } from '../utils/response.js'
import { saveUploadedFile } from '../utils/storage.js'
import { extractVideoPoster } from '../utils/video-poster.js'
import { ScriptVideoStoreError, type ScriptVideoJob } from './script-video-store.js'
import { listScriptVideoVersions, officialScriptVideoUrl, type ScriptVideoVersion } from './script-video-versions.js'

const execFileAsync = promisify(execFile)

const CARD_VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const CARD_VIDEO_MIME = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'application/octet-stream',
])
const CARD_VIDEO_MAX_BYTES = 200 * 1024 * 1024

async function probeUploadedVideoDuration(absPath: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', absPath],
      { timeout: 10_000 },
    )
    const sec = Number.parseFloat(String(stdout || '').trim())
    if (Number.isFinite(sec) && sec > 0 && sec <= 600) {
      return Math.round(sec * 10) / 10
    }
  } catch {
    // ffprobe optional on minimal test fixtures
  }
  return undefined
}

export async function handleScriptVideoCardUpload(
  c: Context,
  wiring: SceneBatchRouteWiring,
  projectId: string,
  episodeId: string,
  cardId: string,
) {
  const form = await c.req.parseBody().catch(() => null)
  const file = form?.['file']
  if (!file || !(file instanceof File)) {
    throw new ScriptVideoStoreError('请选择要上传的视频文件', 400)
  }

  const ext = path.extname(file.name || '').toLowerCase()
  const mime = (file.type || '').toLowerCase()
  if (!CARD_VIDEO_EXT.has(ext) || (mime && !CARD_VIDEO_MIME.has(mime))) {
    throw new ScriptVideoStoreError('仅支持 MP4 / MOV / WebM / M4V 格式的视频文件', 400)
  }

  const buffer = await file.arrayBuffer()
  if (buffer.byteLength <= 0) {
    throw new ScriptVideoStoreError('上传的视频文件为空', 400)
  }
  if (buffer.byteLength > CARD_VIDEO_MAX_BYTES) {
    throw new ScriptVideoStoreError(`视频文件大小不能超过 ${Math.round(CARD_VIDEO_MAX_BYTES / 1024 / 1024)}MB`, 400)
  }

  const savedRelPath = await saveUploadedFile(buffer, 'videos', file.name || `upload${ext}`)
  const url = `/${savedRelPath.replace(/^\/+/u, '')}`
  const absPath = path.join(STORAGE_ROOT, savedRelPath.replace(/^static\/+/u, ''))

  try {
    await extractVideoPoster(savedRelPath).catch(() => {})
    const probedDuration = await probeUploadedVideoDuration(absPath)

    const result = await wiring.store.mutateEpisode<{
      url: string
      duration?: number
      replaced: boolean
      versions: ScriptVideoVersion[]
    }>(projectId, episodeId, (record) => {
      const episode = wiring.episodeOf(record.project, episodeId)
      const card = episode.cards.find((item: any) => item.id === cardId)
      if (!card) throw new ScriptVideoStoreError('分镜不存在', 404, 'NOT_FOUND')

      const active = record.jobs.some((j: ScriptVideoJob) =>
        j.action === 'video' && j.episodeId === episodeId && j.cardId === cardId
        && (j.status === 'queued' || j.status === 'running'),
      )
      if (active) {
        throw new ScriptVideoStoreError('请等本段生成完成后再上传或替换成片', 409, 'VIDEO_ACTIVE')
      }

      const hadExisting = Boolean(officialScriptVideoUrl(card))
      const archive = listScriptVideoVersions(card, episode.tasks)
      const duration = probedDuration ?? (typeof card.duration === 'number' ? card.duration : undefined)
      const nextVersion: ScriptVideoVersion = {
        url,
        modelLabel: hadExisting ? '本地替换' : '本地上传',
        ...(duration ? { duration } : {}),
      }
      if (!archive.some(v => v.url === url)) archive.push(nextVersion)

      card.videoVersions = archive
      card.videoUrl = url
      card.status = 'ready'

      return {
        result: { url, duration, replaced: hadExisting, versions: archive },
        documentChanged: true,
      }
    })

    return success(c, result)
  } catch (err) {
    await fs.rm(absPath, { force: true }).catch(() => {})
    throw err
  }
}
