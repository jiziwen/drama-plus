const mediaLabels = { image: '图片', video: '视频', audio: '音频' }

/** Slots follow canvas attachment order, starting at one across all media types. */
export function formatJimengReferenceLabel(kind: keyof typeof mediaLabels, slot: number) {
  return mediaLabels[kind] + slot
}

/** Script-video submits images, videos, then audio. Its stored prompt uses type-local indices. */
export function formatJimengScriptPrompt(prompt: string, imageCount: number, audioCount: number, videoCount = 0) {
  return prompt.replace(/@(视频|音频|声音)[\t ]*(\d+)/gu, (tag, kindLabel: string, rawIndex: string) => {
    const index = Number(rawIndex)
    if (kindLabel === '视频') {
      return index > 0 && index <= videoCount ? '@' + formatJimengReferenceLabel('video', imageCount + index) : tag
    }
    return index > 0 && index <= audioCount ? '@' + formatJimengReferenceLabel('audio', imageCount + videoCount + index) : tag
  })
}
