type CheckMessage = {
  message: string
  blocking?: boolean
  imageAssetId?: string
  shotNumber?: number
}

type CheckAsset = { id: string; name: string }

type MergedCheckMessage = {
  key: string
  message: string
  blocking: boolean
  shotNumbers: number[]
  imageAssetId?: string
}

function missingImageName(message: string) {
  return /^找不到分镜绑定的资产或图片[：:]\s*(.+)$/u.exec(message)?.[1]
    ?? /^缺少「(.+)」的配图，请(?:补齐|重新选择)素材[。.]?$/u.exec(message)?.[1]
}

export function mergeScriptVideoCheckMessages(messages: readonly CheckMessage[], assets: readonly CheckAsset[] = []) {
  const byId = new Map(assets.map(asset => [asset.id, asset]))
  const byName = new Map<string, CheckAsset | null>()
  for (const asset of assets) {
    byName.set(asset.name, byName.has(asset.name) ? null : asset)
  }
  const knownMissingImages = new Set<string>()
  for (const { message, imageAssetId } of messages) {
    const id = imageAssetId ?? byName.get(missingImageName(message.trim()) ?? '')?.id
    if (id) knownMissingImages.add(id)
  }

  const groups = new Map<string, MergedCheckMessage>()
  const missingVoices = new Set<string>()
  let voiceGuidance = ''
  for (const token of messages) {
    const text = token.message.trim()
    if (!text) continue

    const missingName = missingImageName(text)
    const supplementName = /^请补齐「(.+)」对应的素材[。.]?$/u.exec(text)?.[1]
    const supplement = supplementName ? byName.get(supplementName) : undefined
    const imageAssetId = token.imageAssetId ?? (missingName ? byName.get(missingName)?.id : undefined)
      ?? (supplement && knownMissingImages.has(supplement.id) ? supplement.id : undefined)
    const voice = /^缺少角色参考音频[：:]\s*([^。\n]+)(?:。(.*))?$/u.exec(text)
    const key = imageAssetId ? 'image:' + imageAssetId : voice ? 'voices' : 'text:' + text.replace(/[。.]$/u, '')
    const group: MergedCheckMessage = groups.get(key) ?? {
      key, message: text, blocking: false, shotNumbers: [], ...(imageAssetId && { imageAssetId }),
    }
    group.blocking ||= !!token.blocking
    if (token.shotNumber && !group.shotNumbers.includes(token.shotNumber)) group.shotNumbers.push(token.shotNumber)
    const imageName = imageAssetId ? byId.get(imageAssetId)?.name : undefined
    if (imageName) group.message = '「' + imageName + '」缺少参考图。'
    if (voice?.[1]) {
      for (const name of voice[1].split('、')) if (name.trim()) missingVoices.add(name.trim())
      voiceGuidance ||= voice[2]?.trim() ?? ''
      group.message = '缺少角色参考音频：' + [...missingVoices].join('、') + '。' + voiceGuidance
    }
    groups.set(key, group)
  }
  for (const group of groups.values()) group.shotNumbers.sort((a, b) => a - b)
  return [...groups.values()]
}
