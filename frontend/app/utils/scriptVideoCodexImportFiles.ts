import { readZipArchive } from './readZipArchive.js'

const maxArchiveJsonBytes = 128 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

function parseJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/u, ''))
  } catch {
    throw new Error(`无法读取 JSON 文件「${name}」，请核对文件内容。`)
  }
}

async function readCodexImportZip(file: File): Promise<unknown[]> {
  const packages: unknown[] = []
  let total = 0
  for await (const entry of readZipArchive(file)) {
    const path = entry.path.replaceAll('\\', '/')
    if (!/\.json$/iu.test(path)) continue
    const parts = path.split('/')
    if (path.startsWith('/') || /^[a-z]:/iu.test(path) || parts.includes('..')) {
      throw new Error(`ZIP 内的文件路径无效「${path}」。`)
    }
    if (parts.some(part => part === '__MACOSX' || part.startsWith('.'))) continue
    total += entry.uncompressedSize
    if (total > maxArchiveJsonBytes) throw new Error('ZIP 内的 JSON 总大小超过 128 MB，请分批导入。')
    let text: string
    try {
      const bytes = await entry.read({ maxUncompressedSize: maxArchiveJsonBytes, maxCompressedSize: maxArchiveJsonBytes })
      text = decoder.decode(bytes)
    } catch (error) {
      throw new Error(`无法读取 ZIP 内的「${path}」。${error instanceof Error ? error.message : '读取失败。'}`)
    }
    packages.push(parseJson(text, path))
  }
  if (!packages.length) throw new Error('ZIP 中没有可导入的制作包 JSON 文件。')
  return packages
}

export async function readCodexImportPackages(files: readonly File[]): Promise<unknown[]> {
  const packages: unknown[] = []
  for (const file of files) {
    if (/\.zip$/iu.test(file.name)) {
      try {
        for (const pack of await readCodexImportZip(file)) packages.push(pack)
      } catch (error) {
      throw new Error(`无法读取制作包「${file.name}」。${error instanceof Error ? error.message : 'ZIP 读取失败。'}`)
      }
    } else {
      packages.push(parseJson(await file.text(), file.name))
    }
  }
  return packages
}
