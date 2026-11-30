/** Direct-model limits documented by the Jimeng Agent OpenAPI. */
export function jimengAgentVideoModel(model: string) {
  switch (model) {
    case 'seedance25': return { maxDuration: 30, images: 30, videos: 10, audios: 10, audioDuration: 30, resolutions: ['480P', '720P', '1080P'] }
    case 'seedance25_flash': return { maxDuration: 30, images: 10, videos: 5, audios: 5, audioDuration: 30, resolutions: ['480P', '720P'] }
    case 'seedance20': return { maxDuration: 15, images: 9, videos: 3, audios: 3, audioDuration: 15, resolutions: ['480P', '720P', '1080P', '4K'] }
    case 'seedance20_fast':
    case 'seedance20_mini': return { maxDuration: 15, images: 9, videos: 3, audios: 3, audioDuration: 15, resolutions: ['480P', '720P'] }
    default: return undefined
  }
}
