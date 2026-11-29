export type ZipArchiveEntry = {
  path: string
  uncompressedSize: number
  read: (limits: { maxUncompressedSize: number; maxCompressedSize: number }) => Promise<Uint8Array>
}

const maxArchiveEntries = 10000
const maxDirectorySize = 32 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })

function readName(bytes: Uint8Array, utf8Flag: boolean) {
  try {
    return utf8.decode(bytes)
  } catch {
    if (utf8Flag) throw new Error('ZIP 文件名不是有效 UTF-8')
    // Some Chinese Windows ZIP writers omit the UTF-8 flag.
    return new TextDecoder('gb18030').decode(bytes)
  }
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function u16(view: DataView, offset: number) {
  return view.getUint16(offset, true)
}
function u32(view: DataView, offset: number) {
  return view.getUint32(offset, true)
}
function requireRange(length: number, start: number, count: number) {
  if (start < 0 || count < 0 || start + count > length)
    throw new Error('ZIP 结构损坏或不完整')
}
async function inflateRaw(blob: Blob, limit: number): Promise<Uint8Array> {
  let stream: DecompressionStream
  try {
    stream = new DecompressionStream('deflate-raw')
  } catch {
    throw new Error('浏览器不支持解压此 ZIP，请先解压后导入')
  }
  const reader = blob.stream().pipeThrough(stream).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        await reader.cancel()
        throw new Error('ZIP 条目解压后超过大小限制')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const content = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    content.set(chunk, offset)
    offset += chunk.length
  }
  return content
}

/** Read the ZIP tail and central directory first, then load contents only on demand.
 * The central directory sizes also support entries that use data descriptors. */
export async function* readZipArchive(
  file: Blob,
  options?: { onInvalidName?: (message: string) => void },
): AsyncGenerator<ZipArchiveEntry> {
  const tailStart = Math.max(0, file.size - 65557)
  const tail = new DataView(await file.slice(tailStart).arrayBuffer())
  let end = -1
  for (let pos = tail.byteLength - 22; pos >= 0; pos--) {
    if (
      u32(tail, pos) === 0x06054b50 &&
      pos + 22 + u16(tail, pos + 20) === tail.byteLength
    ) {
      end = pos
      break
    }
  }
  if (end < 0) throw new Error('ZIP 目录不存在或文件损坏')
  if (
    u16(tail, end + 4) ||
    u16(tail, end + 6) ||
    u16(tail, end + 8) !== u16(tail, end + 10)
  )
    throw new Error('不支持分卷 ZIP')
  const count = u16(tail, end + 10),
    directorySize = u32(tail, end + 12),
    directoryStart = u32(tail, end + 16)
  if (
    count === 0xffff ||
    directorySize === 0xffffffff ||
    directoryStart === 0xffffffff
  )
    throw new Error('不支持 ZIP64，请先解压后导入')
  if (count > maxArchiveEntries)
    throw new Error('ZIP 文件数量超过限制，请先解压后分批导入')
  if (directorySize > maxDirectorySize)
    throw new Error('ZIP 目录过大，请先解压后分批导入')
  requireRange(file.size, directoryStart, directorySize)
  if (directoryStart + directorySize > tailStart + end)
    throw new Error('ZIP 目录损坏')
  const directory = await file.slice(directoryStart, directoryStart + directorySize).arrayBuffer()
  const view = new DataView(directory), bytes = new Uint8Array(directory)
  let cursor = 0
  for (let entry = 0; entry < count; entry++) {
    requireRange(bytes.length, cursor, 46)
    if (u32(view, cursor) !== 0x02014b50) throw new Error('ZIP 目录损坏')
    const flags = u16(view, cursor + 8),
      method = u16(view, cursor + 10),
      expectedCrc = u32(view, cursor + 16),
      compressedSize = u32(view, cursor + 20),
      uncompressedSize = u32(view, cursor + 24),
      nameLength = u16(view, cursor + 28),
      extraLength = u16(view, cursor + 30),
      commentLength = u16(view, cursor + 32),
      local = u32(view, cursor + 42)
    const recordSize = 46 + nameLength + extraLength + commentLength
    requireRange(bytes.length, cursor, recordSize)
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength)
    cursor += recordSize
    let path: string
    try {
      path = readName(rawName, Boolean(flags & 0x800))
    } catch {
      const message = '无法解码条目名称'
      if (!options?.onInvalidName) throw new Error(message)
      options.onInvalidName(message)
      continue
    }
    yield {
      path,
      uncompressedSize,
      async read({ maxUncompressedSize, maxCompressedSize }) {
        if (flags & 1) throw new Error('不支持加密 ZIP 条目')
        if (method !== 0 && method !== 8) throw new Error('不支持此压缩方式')
        if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || local === 0xffffffff)
          throw new Error('不支持 ZIP64 条目')
        if (uncompressedSize > maxUncompressedSize) throw new Error('ZIP 条目超过解压大小限制')
        if (compressedSize > maxCompressedSize) throw new Error('压缩条目过大')
        requireRange(directoryStart, local, 30)
        const localView = new DataView(await file.slice(local, local + 30).arrayBuffer())
        if (u32(localView, 0) !== 0x04034b50) throw new Error('ZIP 文件头损坏')
        const start = local + 30 + u16(localView, 26) + u16(localView, 28)
        if (start + compressedSize > directoryStart)
          throw new Error('ZIP 条目范围无效')
        if (method === 0 && compressedSize !== uncompressedSize)
          throw new Error('ZIP 条目数据校验失败')
        const input = file.slice(start, start + compressedSize)
        const content = method === 0 ? new Uint8Array(await input.arrayBuffer()) : await inflateRaw(input, uncompressedSize)
        if (content.length !== uncompressedSize || crc32(content) !== expectedCrc)
          throw new Error('ZIP 条目数据校验失败')
        return content
      },
    }
  }
}
