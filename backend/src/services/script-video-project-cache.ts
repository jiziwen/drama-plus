import { createHash } from 'node:crypto'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import type { ProjectRow, ScriptVideoHomeProject } from './script-video-database.js'
import type { ScriptVideoProject } from './script-video-store.js'

export type CachedHomeAssets = Pick<ScriptVideoHomeProject, 'characters' | 'scenes' | 'propsCount'>

type AssetsCacheEntry = {
  assetsJson: string
  assets: ScriptVideoProject['assets']
  assetPackage: ReturnType<typeof buildScriptVideoAssetPackage>
  assetsDigest: string
  token: number
  homeAssets?: CachedHomeAssets
}

type SharedCacheEntry = {
  sharedJson: string
  shared: Record<string, any>
  token: number
}

type OrderCacheEntry = {
  orderJson: string
  order: string[]
}

const MAX_CACHED_PROJECTS = 48

function touchLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function computeDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function buildHomeAssets(assets: ScriptVideoProject['assets']): CachedHomeAssets {
  const characters: ScriptVideoHomeProject['characters'] = []
  const scenes: ScriptVideoHomeProject['scenes'] = []
  let propsCount = 0
  for (const asset of assets) {
    if (!asset) continue
    const imageUrl = asset.kind === 'image' && typeof asset.url === 'string' ? asset.url : ''
    if (asset.category === 'scene') {
      scenes.push({ id: asset.id, location: asset.name, name: asset.name, imageUrl })
    } else if (asset.category === 'prop') {
      propsCount++
    } else if (asset.category === 'character' || asset.category === 'creature') {
      characters.push({ id: asset.id, name: asset.name, imageUrl })
    }
  }
  return { characters, scenes, propsCount }
}

/**
 * Per-project parsed cache keyed by exact raw SQLite JSON strings.
 *
 * Guarantees consistency even across external SQLite updates while avoiding
 * repeated multi-MB JSON.parse / JSON.stringify / assetPackage rebuilds on
 * concurrent reads and episode-scoped writes.
 */
export class ScriptVideoProjectCache {
  private nextToken = 1
  private assetsCache = new Map<string, AssetsCacheEntry>()
  private sharedCache = new Map<string, SharedCacheEntry>()
  private orderCache = new Map<string, OrderCacheEntry>()

  getAssetsEntry(projectId: string, assetsJson: string, preParsed?: ScriptVideoProject['assets']): AssetsCacheEntry {
    const existing = this.assetsCache.get(projectId)
    if (existing && existing.assetsJson === assetsJson) {
      touchLru(this.assetsCache, projectId, existing, MAX_CACHED_PROJECTS)
      return existing
    }
    let assets: ScriptVideoProject['assets']
    if (preParsed) {
      assets = preParsed
    } else {
      try {
        assets = JSON.parse(assetsJson) || []
      } catch {
        assets = []
      }
    }
    const entry: AssetsCacheEntry = {
      assetsJson,
      assets,
      assetPackage: buildScriptVideoAssetPackage(assets),
      assetsDigest: computeDigest(assetsJson),
      token: this.nextToken++,
    }
    touchLru(this.assetsCache, projectId, entry, MAX_CACHED_PROJECTS)
    return entry
  }

  getSharedEntry(projectId: string, sharedJson: string): SharedCacheEntry {
    const existing = this.sharedCache.get(projectId)
    if (existing && existing.sharedJson === sharedJson) {
      touchLru(this.sharedCache, projectId, existing, MAX_CACHED_PROJECTS)
      return existing
    }
    let shared: Record<string, any> = {}
    try {
      shared = JSON.parse(sharedJson) || {}
    } catch {
      shared = {}
    }
    const entry: SharedCacheEntry = {
      sharedJson,
      shared,
      token: this.nextToken++,
    }
    touchLru(this.sharedCache, projectId, entry, MAX_CACHED_PROJECTS)
    return entry
  }

  getOrder(projectId: string, orderJson: string): string[] {
    const existing = this.orderCache.get(projectId)
    if (existing && existing.orderJson === orderJson) {
      touchLru(this.orderCache, projectId, existing, MAX_CACHED_PROJECTS)
      return existing.order
    }
    let order: string[] = []
    try {
      const parsed = JSON.parse(orderJson)
      if (Array.isArray(parsed)) order = parsed
    } catch {
      order = []
    }
    const entry: OrderCacheEntry = { orderJson, order }
    touchLru(this.orderCache, projectId, entry, MAX_CACHED_PROJECTS)
    return order
  }

  getAssetPackage(projectId: string, assetsJson: string, preParsed?: ScriptVideoProject['assets']) {
    return this.getAssetsEntry(projectId, assetsJson, preParsed).assetPackage
  }

  getAssetsDigest(projectId: string, assetsJson: string): string {
    return this.getAssetsEntry(projectId, assetsJson).assetsDigest
  }

  getHomeAssets(projectId: string, assetsJson: string): CachedHomeAssets {
    const entry = this.getAssetsEntry(projectId, assetsJson)
    if (!entry.homeAssets) entry.homeAssets = buildHomeAssets(entry.assets)
    return entry.homeAssets
  }

  getTokens(row: Pick<ProjectRow, 'id' | 'assets' | 'shared'>): { assetsToken: number; sharedToken: number } {
    return {
      assetsToken: this.getAssetsEntry(row.id, row.assets).token,
      sharedToken: this.getSharedEntry(row.id, row.shared).token,
    }
  }

  /**
   * Read-only project view sharing cached parsed assets & shared metadata.
   * Callers MUST NOT mutate `project.assets` or nested `project.settings`.
   */
  sharedReadonly(row: ProjectRow): ScriptVideoProject {
    const sharedEntry = this.getSharedEntry(row.id, row.shared)
    const assetsEntry = this.getAssetsEntry(row.id, row.assets)
    return {
      ...sharedEntry.shared,
      assets: assetsEntry.assets,
      assetPackage: assetsEntry.assetPackage,
      revision: row.revision,
      episodes: [],
    } as unknown as ScriptVideoProject
  }

  /**
   * Mutable project view with freshly parsed `shared` and `assets`,
   * reusing the cached `assetPackage` without re-serializing all assets.
   */
  sharedMutable(row: ProjectRow): ScriptVideoProject {
    const assets = JSON.parse(row.assets)
    const assetPackage = this.getAssetPackage(row.id, row.assets)
    return {
      ...JSON.parse(row.shared),
      assets,
      assetPackage,
      revision: row.revision,
      episodes: [],
    } as unknown as ScriptVideoProject
  }

  invalidate(projectId: string) {
    this.assetsCache.delete(projectId)
    this.sharedCache.delete(projectId)
    this.orderCache.delete(projectId)
  }
}
