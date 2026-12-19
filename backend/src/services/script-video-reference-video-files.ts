import { resolveUploadedFile } from '../utils/storage.js'
import { probePlaybackEnd } from '../utils/video-reference-frame.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_KEY } from './script-video-black-reference.js'
import { ensureScriptVideoBlackReferenceFile } from './script-video-black-reference-file.js'
import {
  MAX_REFERENCE_VIDEO_BYTES, UNSUPPORTED_REFERENCE_VIDEO, scriptVideoReferenceKey, scriptVideoReferenceModel, type ScriptVideoReferenceVideo,
} from './script-video-reference-videos.js'

/** Check the actual upload before the CLI can create a canvas or upload media. */
async function videoDuration(video: ScriptVideoReferenceVideo) {
  if (!scriptVideoReferenceKey(video.url)) throw new Error('参考视频路径无效')
  const file = await resolveUploadedFile(video.url, MAX_REFERENCE_VIDEO_BYTES)
  if (!file) {
    throw new Error(`「${video.name}」不存在、无法读取或超过 50 MB，请重新上传`)
  }
  const playback = await probePlaybackEnd(file.input)
  if (!playback) throw new Error(`无法读取「${video.name}」，请上传有效的 MP4 或 MOV 视频`)
  if (playback.duration < 2) throw new Error(`「${video.name}」不足 2 秒，请更换参考视频`)
  return playback.duration
}

export async function prepareScriptVideoReferenceVideos(
  videos: readonly (ScriptVideoReferenceVideo & { key: string })[], options: { provider?: string; model?: string },
): Promise<string[]> {
  if (!videos.length) return []
  if (videos.length === 1 && videos[0].key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY) {
    return [await ensureScriptVideoBlackReferenceFile()]
  }
  const spec = scriptVideoReferenceModel(options.provider, options.model)
  if (!spec) throw new Error(UNSUPPORTED_REFERENCE_VIDEO)
  let total = 0
  for (const video of videos) {
    total += await videoDuration(video)
    if (total > spec.videoDuration + 1e-6) throw new Error(`所选模型的参考视频总时长不能超过 ${spec.videoDuration} 秒`)
  }
  return videos.map(video => video.url)
}
