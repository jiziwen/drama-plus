import type { ProjectRow, ScriptVideoDatabase } from './script-video-database.js'
import type { ScriptVideoProject } from './script-video-store.js'

/**
 * Builds a project snapshot for reference-frame catalog browsing without
 * parsing all 300+ unrendered episode documents or running prompt-reference
 * restoration across unrelated episodes.
 *
 * Guarantees identical `episodes` ordering and indices as `store.get(id)`:
 * - Target `episodeId` and its immediately preceding episode are loaded in full.
 * - Any episode containing a `/static/videos/` URL (official render, archived
 *   version, or completed task) is loaded in full.
 * - Unrendered unrelated episodes keep lightweight stubs at their exact index.
 */
export function buildReferenceFrameCatalogProject(
  catalog: ScriptVideoDatabase,
  row: ProjectRow,
  episodeId: string,
  restoreTarget: (project: ScriptVideoProject, episodes: ScriptVideoProject['episodes']) => void,
): ScriptVideoProject | undefined {
  const order = catalog.cache.getOrder(row.id, row.episode_order)
  const targetIndex = order.indexOf(episodeId)
  if (targetIndex < 0) return undefined

  const requiredIds = new Set<string>([episodeId])
  const previousId = targetIndex > 0 ? order[targetIndex - 1] : undefined
  if (previousId) requiredIds.add(previousId)

  // Every valid reference source URL passes `scriptVideoReferenceSourceUrl`
  // which requires `static/videos/`. SQLite LIKE is ASCII case-insensitive.
  const rows = catalog.db.prepare<[string, string, string], { id: string; document: string }>(`
    SELECT id, document FROM episodes
    WHERE project_id = ?
      AND (id = ? OR id = ? OR document LIKE '%static/videos/%')
  `).all(row.id, episodeId, previousId ?? '')

  const loadedById = new Map<string, any>()
  for (const item of rows) {
    loadedById.set(item.id, JSON.parse(item.document))
  }
  const targetEpisode = loadedById.get(episodeId)
  if (!targetEpisode) return undefined

  // Also ensure any explicit `sourceEpisodeId` in target card settings is loaded
  // even if its video was removed or missing.
  const missingExplicit = new Set<string>()
  for (const card of targetEpisode.cards || []) {
    const settings = card?.referenceFrameSettings
    for (const choice of [settings?.tail, ...Object.values(settings?.lighting ?? {}), ...Object.values(settings?.frames ?? {})] as Array<{ mode?: string; sourceEpisodeId?: string } | undefined>) {
      if (choice?.mode === 'manual' && choice.sourceEpisodeId && !loadedById.has(choice.sourceEpisodeId)) {
        missingExplicit.add(choice.sourceEpisodeId)
      }
    }
  }
  for (const extraId of missingExplicit) {
    const extra = catalog.episode(row.id, extraId)
    if (extra?.episode) loadedById.set(extraId, extra.episode)
  }

  const project = catalog.sharedReadonly(row)
  restoreTarget(project, [targetEpisode])

  project.episodes = order.map((id, index) => {
    const loaded = loadedById.get(id)
    if (loaded) return loaded
    return { id, number: index + 1, title: '', cards: [], tasks: [] }
  })
  return project
}
