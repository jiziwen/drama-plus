import fs from 'node:fs/promises'
import path from 'node:path'
import type { DramaSkillCatalogItem } from './drama-skill-catalog.js'

interface CachedSkillEntry {
  signature: string
  item: DramaSkillCatalogItem
}

interface CachedNovelEntry {
  mtimeMs: number
  size: number
  charCount: number
}

const skillCache = new Map<string, CachedSkillEntry>()
const novelCharCountCache = new Map<string, CachedNovelEntry>()

export async function computeSkillDirStatSignature(
  skillDir: string,
  editableFiles: readonly string[],
): Promise<string> {
  const targets = [...editableFiles, '.history.json', '.backup.json']
  const stats = await Promise.all(
    targets.map(async (rel) => {
      const st = await fs.stat(path.join(skillDir, rel)).catch(() => null)
      return st ? `${rel}:${Math.trunc(st.mtimeMs)}:${st.size}` : `${rel}:-`
    }),
  )
  return stats.join('|')
}

export function getCachedSkillItem(
  cacheKey: string,
  signature: string,
): DramaSkillCatalogItem | null {
  const hit = skillCache.get(cacheKey)
  if (!hit || hit.signature !== signature) return null
  return hit.item
}

export function setCachedSkillItem(
  cacheKey: string,
  signature: string,
  item: DramaSkillCatalogItem,
): void {
  skillCache.set(cacheKey, { signature, item })
}

export function invalidateSkillCatalogCache(prefix?: string): void {
  if (!prefix) {
    skillCache.clear()
    return
  }
  const normalized = path.resolve(prefix)
  for (const key of skillCache.keys()) {
    if (key.startsWith(normalized)) skillCache.delete(key)
  }
}

export async function getCachedNovelCharCount(
  absPath: string,
  mtimeMs: number,
  size: number,
): Promise<number> {
  const resolved = path.resolve(absPath)
  const hit = novelCharCountCache.get(resolved)
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {
    return hit.charCount
  }
  const text = await fs.readFile(resolved, 'utf8').catch(() => '')
  const charCount = text.replace(/\s+/gu, '').length
  novelCharCountCache.set(resolved, { mtimeMs, size, charCount })
  return charCount
}
