import { crc32, deflateRawSync } from 'node:zlib'

export function makeZip(entries, filename = '素材.zip') {
  const local = [], central = []
  let offset = 0
  for (const { name, data, method = 8, badCrc = false } of entries) {
    const encoded = Buffer.from(name)
    const raw = Buffer.from(data)
    const compressed = method ? deflateRawSync(raw) : raw
    const crc = badCrc ? 0 : crc32(raw)

    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x800, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(raw.length, 22)
    header.writeUInt16LE(encoded.length, 26)
    local.push(header, encoded, compressed)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(20, 4)
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x800, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(compressed.length, 20)
    record.writeUInt32LE(raw.length, 24)
    record.writeUInt16LE(encoded.length, 28)
    record.writeUInt32LE(offset, 42)
    central.push(record, encoded)
    offset += header.length + encoded.length + compressed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new File([...local, directory, end], filename, { type: 'application/zip' })
}
