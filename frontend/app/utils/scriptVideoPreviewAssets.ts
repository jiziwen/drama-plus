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
async function importZip(file: File, result: PreviewAssetImportResult) {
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
    try {
      if (entry.uncompressedSize > maxImageSize) throw new Error('图片超过 15 MB')
      if (totalSize + entry.uncompressedSize > maxArchiveImagesSize)
        throw new Error('ZIP 图片总大小超过 1 GiB')
      const content = await entry.read({ maxUncompressedSize: maxImageSize, maxCompressedSize: maxCompressedImageSize })
      const blob = new Blob([new Uint8Array(content).buffer], { type: mime })
      totalSize += content.length
      result.assets.push(toAsset(path, blob))
    } catch (error) {
      result.errors.push(source + '：' + (error instanceof Error ? error.message : '读取失败'))
    }
  }
}

/** Preserves the full base filename. Collisions gain their parent path then a number. */
export function resolvePreviewAssetNames(
  rows: ImportedPreviewAsset[],
  existingNames: string[] = [],
): ImportedPreviewAsset[] {
  const used = new Set(existingNames)
  return rows.map((row) => {
    let name = row.name
    if (used.has(name)) {
      const parent = cleanPath(row.sourcePath)
        .split('/')
        .slice(0, -1)
        .filter(Boolean)
        .join('/')
        .replace(/@/g, '＠')
      if (parent) name = `${parent}/${row.name}`
      const base = name
      let index = 2
      while (used.has(name)) name = `${base}-${index++}`
    }
    used.add(name)
    return { ...row, name }
  })
}

export async function importPreviewAssets(
  files: File[],
): Promise<PreviewAssetImportResult> {
  const result: PreviewAssetImportResult = {
    assets: [],
    skipped: [],
    errors: [],
  }
  for (const file of files) {
    const path = cleanPath(file.webkitRelativePath || file.name)
    if (!safePath(path)) {
      result.errors.push(`${path}：路径无效`)
      continue
    }
    if (hiddenPath(path)) {
      result.skipped.push(path)
      continue
    }
    if (/\.zip$/i.test(path)) {
      try {
        await importZip(file, result)
      } catch (error) {
        result.errors.push(
          `${path}：${error instanceof Error ? error.message : 'ZIP 读取失败'}`,
        )
      }
      continue
    }
    const mime = fileType(path)
    if (!mime) {
      result.skipped.push(path)
      continue
    }
    if (file.size > maxImageSize) {
      result.errors.push(`${path}：图片超过 15 MB`)
      continue
    }
    try {
      result.assets.push(toAsset(path, file.slice(0, file.size, mime)))
    } catch {
      result.errors.push(`${path}：图片读取失败`)
    }
  }
  return result
}
