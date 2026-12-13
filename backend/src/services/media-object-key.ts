// 历史地址保留在数据库中。这里仅映射线上 static 目录，不接收任意来源、桶或备份路径。
const serverPrefix = 'prod/server/'

export function isSafeMediaPath(path: string) {
  return path.startsWith('static/') && !/[\\?#%:\x00-\x1f\x7f]/u.test(path) &&
    path.split('/').every(part => !!part && !part.startsWith('.') && !/[ .]$/u.test(part)) &&
    Buffer.byteLength(serverPrefix + path) <= 1024 && Buffer.from(path).toString() === path
}

export function stableMediaPath(input: string) {
  const raw = input.split(/[?#]/u, 1)[0].replace(/^\//u, '')
  if (!raw.startsWith('static/') || /%2f/iu.test(raw)) return
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { return }
  if (isSafeMediaPath(decoded)) return decoded
}

export function mediaObjectKey(input: string) {
  const path = stableMediaPath(input)
  if (!path) throw new Error('无效的站内媒体路径')
  return serverPrefix + path
}
