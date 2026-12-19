import { SCRIPT_VIDEO_BLACK_REFERENCE_KEY, SCRIPT_VIDEO_BLACK_REFERENCE_URL } from '../../../backend/src/services/script-video-black-reference'
import { scriptVideoReferenceKey, type ScriptVideoReferenceVideo } from '../../../backend/src/services/script-video-reference-videos'
import type { FinalPromptReference } from './scriptVideoClient'

/** Draft bindings only contain keys. A displayed attachment number can change after an edit. */
export function videoReferenceUrl(
  reference: { key?: string; url?: string },
  videos?: readonly ScriptVideoReferenceVideo[],
) {
  if (reference.key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY) return SCRIPT_VIDEO_BLACK_REFERENCE_URL
  return videos?.find(video => scriptVideoReferenceKey(video.url) === reference.key)?.url ?? reference.url ?? ''
}

export function videoReferenceOptions(
  reference: FinalPromptReference, index: number, videos?: readonly ScriptVideoReferenceVideo[],
) {
  if (!reference.tag) return []
  const placeholder = reference.key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY
  const videoUrl = videoReferenceUrl(reference, videos)
  return [{
    id: `final-video-${index}`, value: reference.tag, label: reference.name, kind: 'video',
    group: placeholder ? '占位视频（不参与制作）' : '参考视频',
    videoUrl, previewOnly: placeholder || !videos?.some(video => video.url === videoUrl),
  }]
}
