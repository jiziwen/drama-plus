import { jimengVideoModel, jimengVideoModelSpecs } from './jimeng-video-models.js'
import { libtvReferenceVideoModels } from './libtv-video-models.js'

export interface ScriptVideoReferenceVideo {
  url: string
  name: string
}

export const MAX_REFERENCE_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_REFERENCE_VIDEOS = Math.max(...[...Object.values(jimengVideoModelSpecs), ...libtvReferenceVideoModels].map(spec => spec.videos))
export const UNSUPPORTED_REFERENCE_VIDEO = '本段有手动参考视频，请选择即梦积分模型或 LibTV Seedance 2.6 系列，或移除参考视频'
const uploadPath = /^\/static\/uploads\/([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})\.(?:mp4|mov)$/iu

export function scriptVideoReferenceModel(provider?: string, model?: string) {
  if (provider === 'jimeng') return jimengVideoModel(model ?? '')
  if (provider === 'libtv') return libtvReferenceVideoModels.find(spec => spec.id === model)
}

/** The upload ID stays stable when a preceding attachment is removed or renumbered. */
export function scriptVideoReferenceKey(url: string): string {
  const id = uploadPath.exec(url)?.[1]
  return id ? 'video:' + id.toLowerCase() : ''
}

export function normalizeScriptVideoReferenceVideos(input: unknown): ScriptVideoReferenceVideo[] {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > MAX_REFERENCE_VIDEOS) throw new Error(`每段最多保存 ${MAX_REFERENCE_VIDEOS} 个参考视频`)
  const keys = new Set<string>()
  return input.map(item => {
    const key = typeof item?.url === 'string' && scriptVideoReferenceKey(item.url)
    if (!key || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 200 ||
        /[\u0000-\u001f\u007f]/u.test(item.name)) throw new Error('参考视频须是已上传的 MP4 或 MOV 文件')
    if (keys.has(key)) throw new Error('本段参考视频不能重复')
    keys.add(key)
    return { url: item.url, name: item.name.trim() }
  })
}

export function scriptVideoManualVideos(
  input: ScriptVideoReferenceVideo[] | undefined,
  options: { provider?: string; model?: string; preview?: boolean },
  warnings: Set<string>,
) {
  const videos = normalizeScriptVideoReferenceVideos(input)
  if (!videos.length) return []
  const spec = scriptVideoReferenceModel(options.provider, options.model)
  const message = !spec ? UNSUPPORTED_REFERENCE_VIDEO
    : videos.length > spec.videos ? `所选模型最多支持 ${spec.videos} 段参考视频` : ''
  if (message) {
    if (!options.preview && options.provider) throw new Error(message)
    warnings.add(message)
  }
  return videos.map(video => ({ ...video, key: scriptVideoReferenceKey(video.url) }))
}

export function scriptVideoEditedVideoTag(videos: ScriptVideoReferenceVideo[] | undefined, key: string) {
  const index = videos?.findIndex(video => scriptVideoReferenceKey(video.url) === key) ?? -1
  return index < 0 ? '' : '@视频' + (index + 1)
}
