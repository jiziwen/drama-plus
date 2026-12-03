import { readZipArchive } from './readZipArchive.js'

export type ImportedPreviewAsset = {
  name: string
  originalName: string
  kind: 'character' | 'scene' | 'prop' | 'creature'
  image: string
  sourcePath: string
}
export type PreviewAssetImportResult = {
  assets: ImportedPreviewAsset[]
  skipped: string[]
  errors: string[]
}
export type PreviewAssetImportProgress = {
  phase: 'reading'
  processed: number
  total: number
  foundImages: number
  currentName: string
  inArchive?: boolean
}
export type ExistingPreviewAssetLike = {
  id: string
  name: string
  kind?: string
  image?: string
  imageStatus?: string
}
export type PreviewAssetImportPlan = {
  create: ImportedPreviewAsset[]
  fillExisting: Array<{ targetId: string; targetName: string; asset: ImportedPreviewAsset }>
  duplicates: Array<{ asset: ImportedPreviewAsset; reason: 'existing' | 'batch'; existingName: string }>
}

const imageTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
}
const maxImageSize = 15 * 1024 * 1024
const maxArchiveImagesSize = 1024 * 1024 * 1024
const maxCompressedImageSize = 20 * 1024 * 1024

function cleanPath(path: string) {
  return path.replace(/\\/g, '/')
}
function safePath(path: string) {
  const parts = cleanPath(path).split('/')
  return (
    !path.startsWith('/') &&
    !/^[a-z]:/i.test(path) &&
    parts.every((part) => part !== '..')
  )
}
function hiddenPath(path: string) {
  return cleanPath(path)
    .split('/')
    .some((part) => part === '__MACOSX' || part.startsWith('.'))
}
function fileType(path: string) {
  return imageTypes[path.split('.').pop()?.toLowerCase() || '']
}
function assetName(path: string) {
  return cleanPath(path)
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/, '')
    .trim()
}
export function normalizePreviewAssetName(name: string) {
  return name.trim().replace(/@/g, '＠').toLowerCase()
}
function assetKind(path: string): ImportedPreviewAsset['kind'] {
  const parts = cleanPath(path).split('/').slice(0, -1)
  for (const part of parts.reverse()) {
    const key = part.toLowerCase()
    if (
      [
        '背景',
        '场景',
        '环境',
        'scene',
        'scenes',
        'background',
        'backgrounds',
      ].includes(key)
    )
      return 'scene'
    if (['道具', '物品', 'prop', 'props'].includes(key)) return 'prop'
    if (['角色', '人物', 'character', 'characters'].includes(key))
      return 'character'
    if (['生物', '怪物', 'creature', 'creatures'].includes(key))
      return 'creature'
  }
  return 'character'
}
function toAsset(path: string, blob: Blob): ImportedPreviewAsset {
  const originalName = assetName(path)
  const name = originalName.replace(/@/g, '＠')
  return {
    name,
    originalName,
    kind: assetKind(path),
    image: URL.createObjectURL(blob),
    sourcePath: cleanPath(path),
  }
}
async function importZip(
  file: File,
  result: PreviewAssetImportResult,
  notify?: (currentName: string, inArchive: boolean) => void,
) {
  let totalSize = 0
  for await (const entry of readZipArchive(file, {
    onInvalidName: message => result.errors.push(file.name + '：' + message),
  })) {
    const path = cleanPath(entry.path)
    if (!path || path.endsWith('/')) continue
    const source = file.name + '/' + path
    if (!safePath(path)) {
      result.errors.push(source + '：路径无效')
      continue
    }
    const mime = fileType(path)
    if (hiddenPath(path) || !mime) {
      result.skipped.push(source)
      continue
    }
    notify?.(assetName(path) || path, true)
    try {
      if (entry.uncompressedSize > maxImageSize) throw new Error('图片超过 15 MB')
      if (totalSize + entry.uncompressedSize > maxArchiveImagesSize)
        throw new Error('ZIP 图片总大小超过 1 GiB')
      const content = await entry.read({ maxUncompressedSize: maxImageSize, maxCompressedSize: maxCompressedImageSize })
      const blob = new Blob([new Uint8Array(content).buffer], { type: mime })
      totalSize += content.length
      result.assets.push(toAsset(path, blob))
      notify?.(assetName(path) || path, true)
    } catch (error) {
      result.errors.push(source + '：' + (error instanceof Error ? error.message : '读取失败'))
    }
  }
}

/**
 * 规划资产导入：
 * 1. 名称始终只取最后的文件名（绝不拼接父级目录路径）；
 * 2. 按归一化名称去重：
 *    - 项目中已有同名且已有图（或正在生图/音频）的资产 → 跳过；
 *    - 项目中已有同名且尚无图的资产 → 复用该资产并补图，不重复新建；
 *    - 本次导入批次内出现同名文件 → 仅保留首个，其余跳过。
 */
export function planPreviewAssetImport(
  rows: ImportedPreviewAsset[],
  existingAssets: ReadonlyArray<ExistingPreviewAssetLike> = [],
): PreviewAssetImportPlan {
  const existingByKey = new Map<string, ExistingPreviewAssetLike>()
  for (const existing of existingAssets) {
    const key = normalizePreviewAssetName(existing.name)
    if (!key) continue
    const prior = existingByKey.get(key)
    if (!prior || (!prior.image && existing.image)) existingByKey.set(key, existing)
  }
  const seenBatch = new Map<string, string>()
  const create: ImportedPreviewAsset[] = []
  const fillExisting: PreviewAssetImportPlan['fillExisting'] = []
  const duplicates: PreviewAssetImportPlan['duplicates'] = []

  for (const row of rows) {
    const cleanName = assetName(row.name || row.sourcePath).replace(/@/g, '＠') || '未命名素材'
    const normalizedRow: ImportedPreviewAsset = cleanName === row.name ? row : { ...row, name: cleanName }
    const key = normalizePreviewAssetName(cleanName)
    const batchName = seenBatch.get(key)
    if (batchName) {
      duplicates.push({ asset: normalizedRow, reason: 'batch', existingName: batchName })
      continue
    }
    const existing = existingByKey.get(key)
    if (existing) {
      seenBatch.set(key, existing.name)
      const canFillImage = existing.kind !== 'audio' && !existing.image && existing.imageStatus !== 'generating'
      if (canFillImage) {
        fillExisting.push({ targetId: existing.id, targetName: existing.name, asset: normalizedRow })
      } else {
        duplicates.push({ asset: normalizedRow, reason: 'existing', existingName: existing.name })
      }
      continue
    }
    seenBatch.set(key, cleanName)
    create.push(normalizedRow)
  }
  return { create, fillExisting, duplicates }
}

/** 仅保留最后的文件名，并按已有名称与批次内重名去重（不再拼接父级路径）。 */
export function resolvePreviewAssetNames(
  rows: ImportedPreviewAsset[],
  existingNames: string[] = [],
): ImportedPreviewAsset[] {
  const existing = existingNames.map((name, index) => ({ id: `existing-${index}`, name, image: 'present' }))
  return planPreviewAssetImport(rows, existing).create
}

export async function importPreviewAssets(
  files: File[],
  options?: { onProgress?: (progress: PreviewAssetImportProgress) => void },
): Promise<PreviewAssetImportResult> {
  const result: PreviewAssetImportResult = {
    assets: [],
    skipped: [],
    errors: [],
  }
  const total = files.length
  let processed = 0
  const emitProgress = (currentName: string, inArchive = false) => {
    options?.onProgress?.({
      phase: 'reading',
      processed,
      total,
      foundImages: result.assets.length,
      currentName,
      inArchive,
    })
  }
  for (const file of files) {
    const path = cleanPath(file.webkitRelativePath || file.name)
    const displayName = assetName(path) || file.name
    emitProgress(displayName, /\.zip$/i.test(path))
    if (!safePath(path)) {
      result.errors.push(`${path}：路径无效`)
      processed++
      emitProgress(displayName)
      continue
    }
    if (hiddenPath(path)) {
      result.skipped.push(path)
      processed++
      emitProgress(displayName)
      continue
    }
    if (/\.zip$/i.test(path)) {
      try {
        await importZip(file, result, (entryName, inArchive) => emitProgress(entryName, inArchive))
      } catch (error) {
        result.errors.push(
          `${path}：${error instanceof Error ? error.message : 'ZIP 读取失败'}`,
        )
      }
      processed++
      emitProgress(displayName)
      continue
    }
    const mime = fileType(path)
    if (!mime) {
      result.skipped.push(path)
      processed++
      emitProgress(displayName)
      continue
    }
    if (file.size > maxImageSize) {
      result.errors.push(`${path}：图片超过 15 MB`)
      processed++
      emitProgress(displayName)
      continue
    }
    try {
      result.assets.push(toAsset(path, file.slice(0, file.size, mime)))
    } catch {
      result.errors.push(`${path}：图片读取失败`)
    }
    processed++
    emitProgress(displayName)
  }
  return result
}
