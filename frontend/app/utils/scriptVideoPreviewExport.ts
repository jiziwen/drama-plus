import { buildScriptVideoDelivery, type ScriptVideoDeliveryOptions } from '../../../backend/src/services/script-video-delivery'
import { formatJimengReferenceLabel, formatJimengScriptPrompt } from '../../../backend/src/services/jimeng-reference-labels'
import {
  exportMarkdown,
  type PreviewAsset,
  type PreviewCard,
  type PreviewExportContext,
} from './scriptVideoPreview'

const encoder = new TextEncoder()
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function header(size: number, values: Array<[number, number, number]>) {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  for (const [offset, value, length] of values) {
    if (length === 2) view.setUint16(offset, value, true)
    else view.setUint32(offset, value, true)
  }
  return bytes
}

type ZipEntry = { name: string } & ({ bytes: Uint8Array } | { blob: Blob; checksum: number })

// Keep large video attachments as Blobs instead of duplicating all of them in the JS heap.
function zip(files: ZipEntry[]) {
  const chunks: BlobPart[] = [],
    directory: BlobPart[] = []
  let offset = 0,
    directorySize = 0
  for (const file of files) {
    const name = encoder.encode(file.name)
    const checksum = 'blob' in file ? file.checksum : crc32(file.bytes)
    const size = 'blob' in file ? file.blob.size : file.bytes.length
    const local = header(30, [
      [0, 0x04034b50, 4],
      [4, 20, 2],
      [6, 0x800, 2],
      [14, checksum, 4],
      [18, size, 4],
      [22, size, 4],
      [26, name.length, 2],
    ])
    const central = header(46, [
      [0, 0x02014b50, 4],
      [4, 20, 2],
      [6, 20, 2],
      [8, 0x800, 2],
      [16, checksum, 4],
      [20, size, 4],
      [24, size, 4],
      [28, name.length, 2],
      [42, offset, 4],
    ])
    chunks.push(local, name, 'blob' in file ? file.blob : new Uint8Array(file.bytes).buffer)
    directory.push(central, name)
    offset += local.length + name.length + size
    directorySize += central.length + name.length
    if (offset + directorySize + 22 >= 0xffffffff || files.length >= 0xffff) {
      throw new Error('交付文件超过 ZIP 容量限制，请分批导出片段')
    }
  }
  const end = header(22, [
    [0, 0x06054b50, 4],
    [8, files.length, 2],
    [10, files.length, 2],
    [12, directorySize, 4],
    [16, offset, 4],
  ])
  return new Blob([...chunks, ...directory, end], { type: 'application/zip' })
}

export function downloadPreviewFile(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function assetBlob(asset: PreviewAsset, url: string): Promise<Blob> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`参考图读取失败：${asset.name}`)
  return response.blob()
}

function prepareDelivery(card: PreviewCard, assets: PreviewAsset[], options: ScriptVideoDeliveryOptions) {
  const delivery = buildScriptVideoDelivery(card, assets, options)
  const { prompt, images, videos, voices, imageBindings, openingFrame, lightingRanges, lightingImages } = delivery
  const referenceVoices = voices.map(({asset, roles}) => ({ url: asset.voiceAudio!.url, assetIds: roles.map(role => role.id) }))
  const assetIds = [...new Set([...imageBindings.map(item => item.assetId), ...referenceVoices.flatMap(voice => voice.assetIds)])]
  const referenceImageCount = images.length + Number(!!openingFrame?.imageIndex) + lightingImages.length
  const jimeng = options.provider === 'jimeng'
  const voiceOffset = jimeng ? referenceImageCount + videos.length : 0
  const videoFiles = videos.map(({ name, url }, index) => {
    const label = formatJimengReferenceLabel('video', (jimeng ? referenceImageCount : 0) + index + 1)
    const extension = url.match(/\.(mp4|mov)$/iu)?.[1]?.toLowerCase()
    if (!extension) throw new Error(`参考视频格式无效：${name}`)
    const clean = name.replace(/\.(mp4|mov)$/iu, '').replace(/[/\\:*?"<>|\u0000-\u001f]/gu, '-').trim()
    const base = Array.from(clean).slice(0, 55).join('') || '参考视频'
    return { name, key: `video:${index + 1}`, tag: '@' + label, file: `${label}-${base}.${extension}` }
  })
  // Export stable, package-local references instead of the upload URLs and their UUIDs.
  const { referenceVideos: _uploads, finalPromptEdit, ...content } = card
  const references = finalPromptEdit?.references.flatMap(ref => {
    if (!ref.key.startsWith('video:')) return [ref]
    const index = videos.findIndex(video => video.key === ref.key)
    return index < 0 ? [] : [{ ...ref, key: videoFiles[index]!.key }]
  }) ?? []
  const portable = {
    ...content, editorPrompt: card.prompt,
    ...(finalPromptEdit && { finalPromptEdit: { ...finalPromptEdit, references } }),
    prompt: jimeng ? formatJimengScriptPrompt(prompt, referenceImageCount, voices.length, videos.length) : prompt,
    assetIds, imageBindings,
    referenceImages: images.map(asset => asset.id),
    ...(videoFiles.length && { referenceVideos: videoFiles }),
    referenceVoices,
    ...(lightingRanges.length && { lightingRanges }),
    ...(lightingImages.length && { lightingImages: lightingImages.map((url, i) => ({
      url, file: lightingFrameFile(images.length + Number(!!openingFrame?.imageIndex) + i + 1, lightingRanges.find(range => range.imageUrl === url)?.frameId),
    })) }),
    ...(openingFrame && { openingFrame: { ...openingFrame, file: openingFrameFile(openingFrame.imageIndex) } }),
  }
  return { delivery, portable, videoFiles, voiceOffset }
}

export function portableDeliveryCard(card: PreviewCard, assets: PreviewAsset[], options: ScriptVideoDeliveryOptions) {
  return prepareDelivery(card, assets, options).portable
}

function openingFrameFile(imageIndex?: number) {
  return `${imageIndex ? `图${imageIndex}` : '首帧'}-上一段视频尾帧.jpg`
}
function lightingFrameFile(index: number, frameId?: string) {
  return `图${index}-${frameId ? '连续性参考' : '场景光线参考'}.jpg`
}

export async function exportPreviewPackage(
  cards: PreviewCard[],
  assets: PreviewAsset[],
  filename = '剧本转视频-交付.zip',
  context: PreviewExportContext = {},
) {
  const options: ScriptVideoDeliveryOptions = context.delivery || { stylePreset: context.production?.stylePreset, cast: context.production?.characters }
  const cardOptions = (card: PreviewCard): ScriptVideoDeliveryOptions => ({
    ...options, continuation: context.continuations?.[card.id] ?? options.continuation,
    lightingRanges: context.lightingRanges?.[card.id] ?? options.lightingRanges,
  })
  const prepared = cards.map(card => prepareDelivery(card, assets, cardOptions(card)))
  const files: ZipEntry[] = [
    {
      name: '分镜脚本.md',
      bytes: encoder.encode(exportMarkdown(cards, assets, { ...context, delivery: options })),
    },
    {
      name: '分镜数据.json',
      bytes: encoder.encode(
        JSON.stringify(
          {
            workflow: 'script-to-video',
            schemaVersion: 2,
            production: context.production,
            cards: prepared.map(item => item.portable),
            assets: assets.map(({ image, ...asset }) => asset),
          },
          null,
          2,
        ),
      ),
    },
  ]
  for (const [cardIndex, { delivery, portable, videoFiles, voiceOffset }] of prepared.entries()) {
    const folder = `片段${String(cardIndex + 1).padStart(2, '0')}`
    const jimeng = options.provider === 'jimeng'
    files.push({
      name: `${folder}/视频提示词.txt`,
      bytes: encoder.encode(portable.prompt),
    })
    for (const [index, asset] of delivery.images.entries()) {
      const url = context.referenceImages?.[asset.image] || asset.image
      const blob = await assetBlob(asset, url)
      const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }
      const extension = extensions[blob.type] || /\.(jpe?g|png|webp|gif|avif)$/iu.exec(url)?.[1] || 'png'
      const safeName = asset.name.replace(/[/\\:*?"<>|]/g, '-')
      files.push({
        name: `${folder}/图${index + 1}-${safeName}.${extension}`,
        bytes: new Uint8Array(await blob.arrayBuffer()),
      })
    }
    if (delivery.openingFrame) {
      const frame = delivery.openingFrame
      const response = await fetch(frame.imageUrl)
      if (!response.ok) throw new Error('上一段视频尾帧读取失败')
      files.push({ name: `${folder}/${openingFrameFile(frame.imageIndex)}`, bytes: new Uint8Array(await response.arrayBuffer()) })
    }
    for (const [i, url] of delivery.lightingImages.entries()) {
      const response = await fetch(url)
      if (!response.ok) throw new Error('参考帧读取失败')
      const index = delivery.images.length + Number(!!delivery.openingFrame?.imageIndex) + i + 1
      const frameId = delivery.lightingRanges.find(range => range.imageUrl === url)?.frameId
      files.push({ name: `${folder}/${lightingFrameFile(index, frameId)}`, bytes: new Uint8Array(await response.arrayBuffer()) })
    }
    for (const [index, video] of delivery.videos.entries()) {
      const response = await fetch(video.url)
      if (!response.ok) throw new Error(`参考视频读取失败：${video.name}`)
      const blob = await response.blob()
      if (!blob.size) throw new Error(`参考视频为空：${video.name}`)
      const checksum = crc32(new Uint8Array(await blob.arrayBuffer()))
      files.push({ name: `${folder}/${videoFiles[index]!.file}`, blob, checksum })
    }
    const voiceFiles = new Map<string, { file: string; roles: string[] }>()
    for (const { asset, roles } of delivery.voices) {
      if (!asset.voiceAudio) continue
      const response = await fetch(asset.voiceAudio.url)
      if (!response.ok) throw new Error(`角色声音读取失败：${asset.name}`)
      const blob = await response.blob()
      const extension = asset.voiceAudio.url.match(/\.(mp3|wav|m4a|aac)$/iu)?.[1]?.toLowerCase() || 'wav'
      const safeName = asset.name.replace(/[/\\:*?"<>|]/g, '-')
      const label = jimeng ? formatJimengReferenceLabel('audio', voiceOffset + voiceFiles.size + 1) : `声音${voiceFiles.size + 1}`
      const file = `${label}-${safeName}.${extension}`
      voiceFiles.set(asset.voiceAudio.url, { file, roles: roles.map(role => role.name) })
      files.push({ name: `${folder}/${file}`, bytes: new Uint8Array(await blob.arrayBuffer()) })
    }
    if (voiceFiles.size) files.push({ name: `${folder}/角色声音参考.txt`, bytes: encoder.encode([...voiceFiles.values()].map((item, index) => `音频${voiceOffset + index + 1}：${item.roles.join('、')}\n文件：${item.file}`).join('\n\n')) })
  }
  downloadPreviewFile(filename, zip(files))
}
