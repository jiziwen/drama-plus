import path from 'node:path'
import { z } from 'zod'
import { resolveUploadedFile, saveUploadedFile } from '../utils/storage.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_KEY } from './script-video-black-reference.js'
import type { DramaPackExportMedia } from './script-video-pack-export.js'
import type { DramaPackSegment, ParsedDramaPack } from './script-video-pack-parser.js'
import {
  MAX_REFERENCE_VIDEO_BYTES, MAX_REFERENCE_VIDEOS, normalizeScriptVideoReferenceVideos, scriptVideoReferenceKey,
} from './script-video-reference-videos.js'
import { ScriptVideoStoreError } from './script-video-store.js'
import type { ScriptVideoCard } from './script-video-types.js'

export const MAX_PACK_VIDEO_BYTES = MAX_REFERENCE_VIDEO_BYTES
export const isPackVideo = (file: string) => ['.mp4', '.mov'].includes(path.extname(file).toLowerCase())

export const packReferenceVideosSchema = z.array(z.object({
  videoFile: z.string().trim().min(1).max(500).refine(
    file => isPackVideo(file) && !/[\\:?#\p{Cc}]/u.test(file) &&
      file.split('/').every(part => part && part !== '.' && part !== '..'),
    '参考视频须为包内 MP4 或 MOV 文件',
  ),
  name: z.string().transform(value => value.replace(/\p{Cc}/gu, '').trim()).pipe(z.string().min(1).max(200)),
})).max(MAX_REFERENCE_VIDEOS, `每段最多保存 ${MAX_REFERENCE_VIDEOS} 个参考视频`)

export function validatePackVideos(seg: DramaPackSegment, files: ParsedDramaPack['mediaFiles']) {
  if (!seg.referenceVideos?.length) return
  const seen = new Set<string>()
  for (const { videoFile } of seg.referenceVideos) {
    if (seen.has(videoFile)) throw new ScriptVideoStoreError('本段参考视频不能重复', 400, 'INVALID_PACK')
    seen.add(videoFile)
    const file = files.get(videoFile)
    if (!file?.data.length || !isPackVideo(videoFile) || file.data.length > MAX_PACK_VIDEO_BYTES) {
      throw new ScriptVideoStoreError(`制作包参考视频「${videoFile}」缺失、格式无效或超过 50 MB`, 400, 'INVALID_PACK')
    }
  }
}

// Reference positions are local to each segment. Upload IDs belong only to their source project.
const packKey = (index: number) => 'video:pack-' + (index + 1)
function rebindVideoEdit(edit: ScriptVideoCard['finalPromptEdit'], bindings: ReadonlyMap<string, string>) {
  if (!edit || !Array.isArray(edit.references)) return
  const references = edit.references.flatMap(ref => {
    if (!ref?.key?.startsWith('video:') || ref.key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY) return [ref]
    const key = bindings.get(ref.key)
    return key ? [{ ...ref, key }] : []
  })
  return { ...edit, references }
}

export async function bundlePackVideos(cards: readonly ScriptVideoCard[], mediaFiles: DramaPackExportMedia[]) {
  const files = new Map<string, string>()
  for (const card of cards) {
    if (!card?.referenceVideos?.length || typeof card.prompt !== 'string' || !card.prompt.trim()) continue
    for (const video of normalizeScriptVideoReferenceVideos(card.referenceVideos)) {
      if (files.has(video.url)) continue
      const file = await resolveUploadedFile(video.url, MAX_PACK_VIDEO_BYTES)
      if (!file) {
        throw new ScriptVideoStoreError(`参考视频「${video.name}」无法读取或超过 50 MB，请重新上传后导出`, 400, 'INVALID_EXPORT')
      }
      const zipPath = `videos/${String(files.size + 1).padStart(3, '0')}${path.extname(file.input).toLowerCase()}`
      files.set(video.url, zipPath)
      mediaFiles.push({ ...file, zipPath })
    }
  }
  return files
}

export function serializePackVideos(card: ScriptVideoCard, files: ReadonlyMap<string, string>) {
  const bindings = new Map<string, string>()
  const referenceVideos = (card.referenceVideos ?? []).flatMap(({ url, name }, index) => {
    const videoFile = files.get(url)
    if (!videoFile) return []
    bindings.set(scriptVideoReferenceKey(url), packKey(index))
    return [{ name, videoFile }]
  })
  return { referenceVideos, edit: rebindVideoEdit(card.finalPromptEdit, bindings) }
}

/** Save only videos in imported episodes, once per ZIP member, under a fresh upload ID. */
export function createPackVideoImporter(parsed: ParsedDramaPack, uploadedPaths: string[]) {
  const saved = new Map<string, string>()
  return async (seg: DramaPackSegment, card: ScriptVideoCard) => {
    const bindings = new Map<string, string>()
    const videos = []
    for (const { name, videoFile } of seg.referenceVideos ?? []) {
      let url = saved.get(videoFile)
      if (!url) {
        const media = parsed.mediaFiles.get(videoFile)!
        const rel = await saveUploadedFile(media.data, 'uploads', videoFile)
        uploadedPaths.push(rel)
        url = '/' + rel
        saved.set(videoFile, url)
      }
      bindings.set(packKey(videos.length), scriptVideoReferenceKey(url))
      videos.push({ name, url })
    }
    if (videos.length) card.referenceVideos = normalizeScriptVideoReferenceVideos(videos)
    if (card.finalPromptEdit) card.finalPromptEdit = rebindVideoEdit(card.finalPromptEdit, bindings)
  }
}
