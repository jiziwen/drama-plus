export interface UpdreamVideoModel {
  maxImages: number
  maxVideos: number
  maxAudios: number
  maxTotalReferences: number | null
  minDuration: number
  maxDuration: number
  ratios: readonly string[]
  resolutions: readonly string[]
  defaultResolution: string
  maxPromptLength: number
}

// Updream CLI model get --type video. Use operation_constraints.reference_to_video
// for reference limits; the top-level max_ref_audios does not cover that mode.
const seedance2: UpdreamVideoModel = {
  maxImages: 9, maxVideos: 3, maxAudios: 3, maxTotalReferences: null,
  minDuration: 4, maxDuration: 15,
  ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'],
  resolutions: ['480p', '720p', '1080p', '4k'],
  defaultResolution: '720p', maxPromptLength: 10_000,
}

const models = new Map<string, UpdreamVideoModel>([
  ['sed2', seedance2],
  ['sed2-fast', { ...seedance2, resolutions: ['480p', '720p', '1080p', '2k', '4k'] }],
  ['sed2-mini', { ...seedance2, maxImages: 12, ratios: seedance2.ratios.filter(ratio => ratio !== 'adaptive'),
    resolutions: ['480p', '720p'] }],
  ['sed2-5', { ...seedance2, maxDuration: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, maxTotalReferences: 50 }],
])

export function updreamVideoModel(model?: string | null): UpdreamVideoModel | undefined {
  return models.get(model?.trim() ?? '')
}

export function formatUpdreamReferenceTags(prompt: string): string {
  return prompt.replace(/\[@(?:图片|视频|音频)\d+\]|@(?:图片|视频|音频)\d+/gu,
    tag => tag.startsWith('[') ? tag : `[${tag}]`)
}
