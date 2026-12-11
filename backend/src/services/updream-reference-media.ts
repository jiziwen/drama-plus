import { lookup } from 'node:dns/promises'
import { open, realpath, stat } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import path from 'node:path'
import sharp from 'sharp'
import { STORAGE_ROOT } from '../utils/paths.js'

export const referenceFormats = {
  image: { extension: /\.(?:png|jpe?g|webp)$/iu, label: '图片', names: 'PNG、JPG、WebP' },
  video: { extension: /\.(?:mp4|mov)$/iu, label: '视频', names: 'MP4、MOV' },
  audio: { extension: /\.(?:mp3|wav)$/iu, label: '音频', names: 'MP3、WAV' },
}
export type ReferenceKind = keyof typeof referenceFormats

export function storedReference(source: string, kind: ReferenceKind): string | undefined {
  const relative = source.match(/^\/?static\/(.+)$/u)?.[1]
  if (!relative || !referenceFormats[kind].extension.test(relative) || /[%?#:\\\u0000-\u001f\u007f]/u.test(relative) ||
      relative.split('/').some(part => !part || part.startsWith('.'))) return
  return relative
}

const nonPublicAddresses = new BlockList()
for (const [address, mask] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublicAddresses.addSubnet(address, mask)
nonPublicAddresses.addSubnet('2001:db8::', 32, 'ipv6')
nonPublicAddresses.addSubnet('2002::', 16, 'ipv6')
const globalIPv6 = new BlockList()
globalIPv6.addSubnet('2000::', 3, 'ipv6')

function isPublicAddress(address: string) {
  if (isIP(address) === 4) return !nonPublicAddresses.check(address)
  return isIP(address) === 6 && globalIPv6.check(address, 'ipv6') && !nonPublicAddresses.check(address, 'ipv6')
}

export function publicHttpsUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || /[\\\u0000-\u0020\u007f]/u.test(value)) return
  const parsed = URL.parse(value)
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) return
  const hostname = parsed.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (isIP(hostname)) return isPublicAddress(hostname) ? { url: value, hostname } : undefined
  if (!hostname.includes('.') || /\.(?:localhost|local|internal|test|example|invalid|onion)$/iu.test(hostname)) return
  return { url: value, hostname }
}

export async function isPublicReferenceHost(hostname: string): Promise<boolean> {
  if (isIP(hostname)) return isPublicAddress(hostname)
  const addresses = await lookup(hostname, { all: true }).catch(() => [])
  return !!addresses.length && addresses.every(({ address }) => isPublicAddress(address))
}

async function matchesReferenceFormat(filename: string, kind: ReferenceKind) {
  if (kind === 'image') return ['jpeg', 'png', 'webp'].includes((await sharp(filename).metadata()).format ?? '')
  const handle = await open(filename, 'r')
  const header = Buffer.alloc(12)
  try { await handle.read(header, 0, header.length, 0) } finally { await handle.close() }
  if (kind === 'video') {
    const box = header.toString('ascii', 4, 8)
    return box === 'ftyp' || (/\.mov$/iu.test(filename) && ['mdat', 'moov'].includes(box))
  }
  if (/\.wav$/iu.test(filename)) return header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WAVE'
  return header.toString('ascii', 0, 3) === 'ID3' ||
    (header[0] === 0xff && (header[1] & 0xe0) === 0xe0 && (header[1] & 0x06) !== 0)
}

export async function resolveLocalReference(relative: string, kind: ReferenceKind): Promise<string | undefined> {
  try {
    const root = await realpath(STORAGE_ROOT)
    const filename = await realpath(path.join(root, relative))
    const fromRoot = path.relative(root, filename)
    if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('..' + path.sep) || path.isAbsolute(fromRoot)) return
    const file = await stat(filename)
    if (file.isFile() && file.size > 0 && referenceFormats[kind].extension.test(filename) && await matchesReferenceFormat(filename, kind)) {
      return filename
    }
  } catch { /* The source is no longer readable. */ }
}
