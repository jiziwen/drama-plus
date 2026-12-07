import { and, asc, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import type { ScriptVideoStore } from './script-video-store.js'
import { canListResource, type AccessContext } from './user-access.js'

export type CrossProjectAssetKind = 'character' | 'scene' | 'prop' | 'creature'

export interface CrossProjectImageProject {
  id: string
  title: string
  imageCount: number
  updatedAt: string
  legacy?: boolean
}

export interface CrossProjectImageItem {
  key: string
  projectId: string
  projectTitle: string
  assetId: string
  name: string
  kind: CrossProjectAssetKind
  versionLabel?: string
  subjectName?: string
  aliases?: string[]
  image: string
}

export interface CrossProjectImageLibrary {
  projects: CrossProjectImageProject[]
  items: CrossProjectImageItem[]
}

const VALID_VISUAL_KINDS = new Set<CrossProjectAssetKind>(['character', 'scene', 'prop', 'creature'])
const NON_IMAGE_MEDIA_EXT = /\.(?:mp3|wav|m4a|aac|ogg|flac|mp4|mov|webm|m4v|avi|mkv|zip|json|txt|md)$/iu
const LEGACY_PROJECT_PREFIX = 'legacy:'

export function normalizeReplaceableStaticImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const normalized = trimmed.startsWith('static/') ? `/${trimmed}` : trimmed
  if (!normalized.startsWith('/static/') || /[?#\\]/u.test(normalized)) return null
  if (NON_IMAGE_MEDIA_EXT.test(normalized)) return null
  try {
    const decoded = decodeURIComponent(normalized)
    if (
      decoded.includes('\\')
      || decoded.split('/').some(segment => segment === '..' || segment === '.')
    ) {
      return null
    }
  } catch {
    return null
  }
  return normalized
}

function normalizeVisualKind(raw: unknown): CrossProjectAssetKind | null {
  if (typeof raw !== 'string') return null
  const kind = raw.trim().toLowerCase()
  if (VALID_VISUAL_KINDS.has(kind as CrossProjectAssetKind)) return kind as CrossProjectAssetKind
  if (kind === 'characters') return 'character'
  if (kind === 'scenes' || kind === 'background' || kind === 'location') return 'scene'
  if (kind === 'props') return 'prop'
  return null
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function parseJsonArray(raw: string): unknown[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

interface GalleryExtraRow {
  assetId: string
  name: string
  kind: CrossProjectAssetKind
  image: string
}

function collectGalleryAssetsByDrama(dramaIds: number[]): Map<number, GalleryExtraRow[]> {
  const byDrama = new Map<number, GalleryExtraRow[]>()
  if (!dramaIds.length) return byDrama

  const push = (dramaId: number, item: GalleryExtraRow) => {
    let bucket = byDrama.get(dramaId)
    if (!bucket) {
      bucket = []
      byDrama.set(dramaId, bucket)
    }
    bucket.push(item)
  }

  const charRows = db.select({
    id: schema.characters.id,
    dramaId: schema.characters.dramaId,
    name: schema.characters.name,
    imageUrl: schema.characters.imageUrl,
    localPath: schema.characters.localPath,
  })
    .from(schema.characters)
    .where(and(inArray(schema.characters.dramaId, dramaIds), isNull(schema.characters.deletedAt)))
    .orderBy(asc(schema.characters.id))
    .all()
  for (const row of charRows) {
    const image = normalizeReplaceableStaticImageUrl(row.localPath) ?? normalizeReplaceableStaticImageUrl(row.imageUrl)
    const name = (row.name || '').trim()
    if (image && name) push(row.dramaId, { assetId: `gallery-char-${row.id}`, name, kind: 'character', image })
  }

  const sceneRows = db.select({
    id: schema.scenes.id,
    dramaId: schema.scenes.dramaId,
    location: schema.scenes.location,
    imageUrl: schema.scenes.imageUrl,
    localPath: schema.scenes.localPath,
  })
    .from(schema.scenes)
    .where(and(inArray(schema.scenes.dramaId, dramaIds), isNull(schema.scenes.deletedAt)))
    .orderBy(asc(schema.scenes.id))
    .all()
  for (const row of sceneRows) {
    const image = normalizeReplaceableStaticImageUrl(row.localPath) ?? normalizeReplaceableStaticImageUrl(row.imageUrl)
    const name = (row.location || '').trim()
    if (image && name) push(row.dramaId, { assetId: `gallery-scene-${row.id}`, name, kind: 'scene', image })
  }

  const propRows = db.select({
    id: schema.props.id,
    dramaId: schema.props.dramaId,
    name: schema.props.name,
    imageUrl: schema.props.imageUrl,
    localPath: schema.props.localPath,
  })
    .from(schema.props)
    .where(and(inArray(schema.props.dramaId, dramaIds), isNull(schema.props.deletedAt)))
    .orderBy(asc(schema.props.id))
    .all()
  for (const row of propRows) {
    const image = normalizeReplaceableStaticImageUrl(row.localPath) ?? normalizeReplaceableStaticImageUrl(row.imageUrl)
    const name = (row.name || '').trim()
    if (image && name) push(row.dramaId, { assetId: `gallery-prop-${row.id}`, name, kind: 'prop', image })
  }

  return byDrama
}

export async function listCrossProjectAssetImages(
  store: Pick<ScriptVideoStore, 'listProjectAssetRows'>,
  ctx: AccessContext,
  options: { includeGallery?: boolean } = {},
): Promise<CrossProjectImageLibrary> {
  const rows = (await store.listProjectAssetRows()).filter(row => canListResource(ctx, {
    ownerUsername: row.ownerUsername,
    ownerGroupId: row.ownerGroupId,
  }))

  const includeGallery = options.includeGallery !== false
  const dramaRows = includeGallery
    ? db.select({
      id: schema.dramas.id,
      title: schema.dramas.title,
      scriptProjectId: schema.dramas.scriptProjectId,
      updatedAt: schema.dramas.updatedAt,
      ownerGroupId: schema.dramas.ownerGroupId,
      ownerUsername: schema.dramas.ownerUsername,
    })
      .from(schema.dramas)
      .where(isNull(schema.dramas.deletedAt))
      .orderBy(asc(schema.dramas.id))
      .all()
    : []

  const accessibleProjectIds = new Set(rows.map(row => row.id))
  const linkedDramasByProject = new Map<string, number[]>()
  const legacyDramas: typeof dramaRows = []

  for (const drama of dramaRows) {
    if (drama.scriptProjectId) {
      if (accessibleProjectIds.has(drama.scriptProjectId)) {
        const list = linkedDramasByProject.get(drama.scriptProjectId) ?? []
        list.push(drama.id)
        linkedDramasByProject.set(drama.scriptProjectId, list)
      }
    } else if (canListResource(ctx, { ownerUsername: drama.ownerUsername, ownerGroupId: drama.ownerGroupId })) {
      legacyDramas.push(drama)
    }
  }

  const neededDramaIds = [
    ...Array.from(linkedDramasByProject.values()).flat(),
    ...legacyDramas.map(item => item.id),
  ]
  const galleryByDrama = collectGalleryAssetsByDrama(neededDramaIds)

  const projectSummaries: CrossProjectImageProject[] = []
  const itemsByProject = new Map<string, CrossProjectImageItem[]>()

  for (const row of rows) {
    const shared = parseJsonObject(row.shared)
    const updatedAt = typeof shared.updatedAt === 'string'
      ? shared.updatedAt
      : (typeof shared.createdAt === 'string' ? shared.createdAt : '')
    const rawAssets = parseJsonArray(row.assets)

    const validPackageInputs: Array<{
      id: string
      name: string
      kind: CrossProjectAssetKind
      image: string
      versionLabel?: string
      subjectId?: string
      assetIdentity?: string
      aliases?: string[]
    }> = []

    for (const entry of rawAssets) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const asset = entry as Record<string, unknown>
      const id = typeof asset.id === 'string' ? asset.id.trim() : ''
      const name = typeof asset.name === 'string' ? asset.name.trim() : ''
      const kind = normalizeVisualKind(asset.kind ?? asset.category)
      const image = normalizeReplaceableStaticImageUrl(asset.image ?? asset.url)
      if (!id || !name || !kind || !image) continue
      const versionLabel = typeof asset.versionLabel === 'string' && asset.versionLabel.trim()
        ? asset.versionLabel.trim()
        : undefined
      const subjectId = typeof asset.subjectId === 'string' && asset.subjectId.trim()
        ? asset.subjectId.trim()
        : undefined
      const assetIdentity = typeof asset.assetIdentity === 'string' && asset.assetIdentity.trim()
        ? asset.assetIdentity.trim()
        : undefined
      const aliases = Array.isArray(asset.aliases)
        ? asset.aliases.filter((alias): alias is string => typeof alias === 'string' && !!alias.trim()).map(alias => alias.trim())
        : undefined
      validPackageInputs.push({
        id,
        name,
        kind,
        image,
        ...(versionLabel ? { versionLabel } : {}),
        ...(subjectId ? { subjectId } : {}),
        ...(assetIdentity ? { assetIdentity } : {}),
        ...(aliases?.length ? { aliases } : {}),
      })
    }

    const pkg = buildScriptVideoAssetPackage(validPackageInputs)
    const metaByAssetId = new Map<string, { subjectName: string; label: string }>()
    for (const subject of pkg.subjects) {
      for (const version of subject.versions) {
        metaByAssetId.set(version.assetId, { subjectName: subject.name, label: version.label })
      }
    }

    const projectItems: CrossProjectImageItem[] = []
    const seenImages = new Set<string>()
    for (const asset of validPackageInputs) {
      const meta = metaByAssetId.get(asset.id)
      const resolvedLabel = asset.versionLabel
        ?? (meta?.label && meta.label !== '默认' && meta.label !== asset.name ? meta.label : undefined)
      const subjectName = meta?.subjectName || asset.name
      seenImages.add(asset.image)
      projectItems.push({
        key: `${row.id}:${asset.id}`,
        projectId: row.id,
        projectTitle: row.title,
        assetId: asset.id,
        name: asset.name,
        kind: asset.kind,
        ...(resolvedLabel ? { versionLabel: resolvedLabel } : {}),
        ...(subjectName ? { subjectName } : {}),
        ...(asset.aliases?.length ? { aliases: asset.aliases } : {}),
        image: asset.image,
      })
    }

    for (const dramaId of linkedDramasByProject.get(row.id) ?? []) {
      for (const extra of galleryByDrama.get(dramaId) ?? []) {
        if (seenImages.has(extra.image)) continue
        seenImages.add(extra.image)
        projectItems.push({
          key: `${row.id}:${extra.assetId}`,
          projectId: row.id,
          projectTitle: row.title,
          assetId: extra.assetId,
          name: extra.name,
          kind: extra.kind,
          subjectName: extra.name,
          image: extra.image,
        })
      }
    }

    projectSummaries.push({
      id: row.id,
      title: row.title,
      imageCount: projectItems.length,
      updatedAt,
    })
    itemsByProject.set(row.id, projectItems)
  }

  for (const legacy of legacyDramas) {
    const extras = galleryByDrama.get(legacy.id) ?? []
    if (!extras.length) continue
    const projectId = `${LEGACY_PROJECT_PREFIX}${legacy.id}`
    const projectTitle = `${legacy.title}（历史归档）`
    const seenImages = new Set<string>()
    const projectItems: CrossProjectImageItem[] = []
    for (const extra of extras) {
      if (seenImages.has(extra.image)) continue
      seenImages.add(extra.image)
      projectItems.push({
        key: `${projectId}:${extra.assetId}`,
        projectId,
        projectTitle,
        assetId: extra.assetId,
        name: extra.name,
        kind: extra.kind,
        subjectName: extra.name,
        image: extra.image,
      })
    }
    if (!projectItems.length) continue
    projectSummaries.push({
      id: projectId,
      title: projectTitle,
      imageCount: projectItems.length,
      updatedAt: legacy.updatedAt || '',
      legacy: true,
    })
    itemsByProject.set(projectId, projectItems)
  }

  projectSummaries.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id))
  const orderedItems: CrossProjectImageItem[] = []
  for (const project of projectSummaries) {
    const projectItems = itemsByProject.get(project.id)
    if (projectItems?.length) orderedItems.push(...projectItems)
  }

  return {
    projects: projectSummaries,
    items: orderedItems,
  }
}
