import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  extractAssetSpatialReferenceSummary,
  formatProjectAssetsBriefMarkdown,
  writePerEpisodeAssetBriefs,
} from './asset-spatial-brief.js'
import { assertStandalonePackPassesAllGates } from './standalone-pack-builders.js'
import {
  filterDramaPackEpisodesInput,
  writeLiveProjectSnapshotFiles,
  type LivePatchTransport,
  type LiveProjectDoc,
} from './standalone-live-patch.js'
import { fetchBridgeJson, type BridgeRemoteAuth } from './standalone-remote-io.js'
import {
  assertValidDramaPackSchema,
  deriveStoryboardStyleProfile,
  saveCachedStylePresets,
  type StandaloneStylePreset,
} from './standalone-style-and-schema.js'

export async function listRemoteStylesStandalone(auth: BridgeRemoteAuth): Promise<StandaloneStylePreset[]> {
  const raw = await fetchBridgeJson<Array<{ id: string; name: string; prefix: string; value?: string; description?: string }>>(
    auth,
    '/script-video/style-presets',
  )
  const presets = raw
    .filter(p => p.id !== 'empty' && p.name?.trim())
    .map(p => ({
      id: p.id,
      name: p.name,
      prefix: p.prefix ?? '',
      ...(p.value ? { value: p.value } : {}),
      ...(p.description ? { description: p.description } : {}),
    }))
  if (presets.length > 0) saveCachedStylePresets(presets)
  return presets
}

export async function listRemoteProjectsStandalone(auth: BridgeRemoteAuth) {
  const raw = await fetchBridgeJson<Array<Record<string, unknown>>>(auth, '/script-video/projects')
  return raw.map(p => ({
    id: String(p.id),
    title: String(p.title ?? ''),
    episodeCount: p.episodeCount ?? (Array.isArray(p.episodes) ? p.episodes.length : undefined),
    assetCount: Array.isArray(p.assets) ? p.assets.length : undefined,
    stylePreset: (p.stylePreset as { name?: string } | undefined)?.name
      ?? ((p.settings as { stylePreset?: { name?: string } } | undefined)?.stylePreset?.name),
    updatedAt: p.updatedAt,
  }))
}

export function createStandalonePatchTransport(auth: BridgeRemoteAuth): LivePatchTransport {
  return {
    getJson: <T>(apiPath: string) => fetchBridgeJson<T>(auth, apiPath),
    patchChanges: <T>(projectId: string, payload: Record<string, unknown>) =>
      fetchBridgeJson<T>(auth, `/script-video/projects/${encodeURIComponent(projectId)}/changes`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
  }
}

export async function pullProjectStandalone(params: {
  auth: BridgeRemoteAuth
  projectQuery: string
  workDir: string
  syncLocalEpisodeFiles?: boolean
}) {
  const rawList = await listRemoteProjectsStandalone(params.auth)
  const hit = rawList.find(p => p.id === params.projectQuery || p.title === params.projectQuery)
  const targetId = hit?.id || params.projectQuery
  const project = await fetchBridgeJson<LiveProjectDoc>(params.auth, `/script-video/projects/${encodeURIComponent(targetId)}`)

  fs.mkdirSync(params.workDir, { recursive: true })
  const pipelineDir = path.join(params.workDir, 'storyboard-out', '_pipeline')
  fs.mkdirSync(pipelineDir, { recursive: true })

  const scriptChunks = project.episodes
    .filter(ep => Boolean(ep.script?.trim() || ep.confirmedScript?.trim()))
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
    .map((ep, idx) => {
      const num = ep.number ?? idx + 1
      const text = ep.script?.trim() || ep.confirmedScript?.trim() || ''
      const cleanTitle = (ep.title || `第${num}集`).replace(/^第\d+集[·：:\s]*/u, '')
      return /^第\d+集[：:]/u.test(text) ? text : `第${num}集：${cleanTitle}\n${text}`
    })
  const episodesInputPath = path.join(params.workDir, 'episodes-input.md')
  fs.writeFileSync(episodesInputPath, `${scriptChunks.join('\n\n')}\n`, 'utf8')

  const styleProfile = deriveStoryboardStyleProfile(project.settings?.stylePreset)
  const items = project.assets
    .filter(a => a.kind !== 'audio' && a.name?.trim())
    .map((a) => {
      const isCrowd = Boolean(a.isCrowd)
      const kind = isCrowd ? 'crowd' : a.kind
      return {
        name: a.name!.trim(),
        kind,
        isCrowd,
        hasImage: Boolean(a.image?.trim() || (a.images && a.images.length > 0)),
        hasVoice: a.kind === 'character' ? (isCrowd || Boolean(a.voiceAudio?.url?.trim()) || a.voiceMode === 'model') : true,
        visualCue: (a.imagePrompt || '').replace(/\s+/gu, ' ').trim().slice(0, 72),
        spatialRef: extractAssetSpatialReferenceSummary(kind, a.imagePrompt),
        ...(Array.isArray((a as { sourceEpisodes?: number[] }).sourceEpisodes) ? { sourceEpisodes: (a as { sourceEpisodes?: number[] }).sourceEpisodes } : {}),
      }
    })

  const whitelistJsonPath = path.join(pipelineDir, 'project_assets_whitelist.json')
  const briefMdPath = path.join(pipelineDir, 'project_assets_brief.md')
  fs.writeFileSync(whitelistJsonPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    total: items.length,
    styleProfile,
    assets: items,
  }, null, 2), 'utf8')

  const epBriefFiles = writePerEpisodeAssetBriefs({
    pipelineDir,
    projectTitle: project.title,
    styleProfile,
    items,
    episodes: project.episodes,
  })
  fs.writeFileSync(
    briefMdPath,
    formatProjectAssetsBriefMarkdown({
      projectTitle: project.title,
      styleProfile,
      items,
      hasPerEpisodeBriefs: epBriefFiles.length > 0,
    }),
    'utf8',
  )
  const liveSnap = writeLiveProjectSnapshotFiles({
    project,
    workDir: params.workDir,
    syncLocalEpisodeFiles: params.syncLocalEpisodeFiles,
  })

  return {
    projectId: project.id,
    projectTitle: project.title,
    styleName: styleProfile.name,
    episodeCount: scriptChunks.length,
    assetCount: items.length,
    totalCards: liveSnap.totalCards,
    videoCards: liveSnap.videoCards,
    missingImages: items.filter(i => !i.hasImage).length,
    missingVoices: items.filter(i => i.kind === 'character' && !i.hasVoice).length,
    episodesInputPath,
    whitelistJsonPath,
    briefMdPath,
    liveSnapshotPath: liveSnap.liveSnapshotPath,
    ...(liveSnap.syncedLocalEpisodes.length ? { syncedLocalEpisodes: liveSnap.syncedLocalEpisodes } : {}),
  }
}

export async function pushPackStandalone(params: {
  auth: BridgeRemoteAuth
  packPath: string
  projectId?: string
  createNew?: boolean
  projectTitle?: string
  episodesFilter?: string
}) {
  const absPack = path.resolve(params.packPath)
  const rawText = fs.readFileSync(absPack, 'utf8')
  const rawObj = filterDramaPackEpisodesInput(JSON.parse(rawText) as Record<string, unknown>, params.episodesFilter) as {
    project?: { title?: string; stylePreset?: { id?: string; name?: string; prefix?: string } | string }
    assets?: unknown[]
    episodes?: Array<Record<string, unknown>>
  }
  const validated = assertValidDramaPackSchema(rawObj)
  assertStandalonePackPassesAllGates(validated)

  let targetId = params.projectId
  if (targetId && !targetId.startsWith('project-')) {
    const list = await listRemoteProjectsStandalone(params.auth)
    const hit = list.find(p => p.id === targetId || p.title === targetId)
    if (hit) targetId = hit.id
  }

  if (params.createNew || !targetId) {
    try {
      return await fetchBridgeJson(params.auth, '/script-video/import-pack/create-project', {
        method: 'POST',
        body: JSON.stringify({ pack: rawObj, ...(params.projectTitle ? { projectTitle: params.projectTitle } : {}) }),
      })
    } catch (err) {
      if ((err as { status?: number })?.status !== 404) throw err
      const title = params.projectTitle || rawObj.project?.title?.trim() || '新建导入短剧项目'
      const remoteStyles = await listRemoteStylesStandalone(params.auth).catch(() => [])
      const desiredStyle = rawObj.project?.stylePreset
      const wantName = typeof desiredStyle === 'string' ? desiredStyle : desiredStyle?.name
      const matchedRemoteStyle = wantName ? remoteStyles.find(s => s.name === wantName || s.id === wantName) : undefined
      const stylePayload = matchedRemoteStyle
        ?? (typeof desiredStyle === 'object' && desiredStyle?.name
          ? { id: `custom-${randomUUID()}`, name: desiredStyle.name, prefix: desiredStyle.prefix || '' }
          : undefined)
      const created = await fetchBridgeJson<{ id: string; title: string }>(params.auth, '/script-video/projects', {
        method: 'POST',
        body: JSON.stringify({ title, ...(stylePayload ? { stylePreset: stylePayload } : {}) }),
      })
      targetId = created.id
    }
  }

  if (validated.assets.length > 0 && validated.episodes.length === 0) {
    const form = new FormData()
    form.append('file', new Blob([rawText], { type: 'application/json' }), path.basename(absPack))
    form.append('conflictPolicy', 'skip')
    form.append('overwriteExistingMedia', 'false')
    form.append('restoreLinks', 'true')
    const summary = await fetchBridgeJson(
      params.auth,
      `/script-video/projects/${encodeURIComponent(targetId)}/import-asset-pack`,
      { method: 'POST', body: form },
    )
    return { projectId: targetId, mode: 'stage2-asset-pack', summary }
  }

  let effectivePackObj: Record<string, unknown> = rawObj
  if (validated.episodes.some(e => !e.script?.trim())) {
    const existing = await fetchBridgeJson<{ episodes?: Array<{ number?: number; title?: string; script?: string; confirmedScript?: string }> }>(
      params.auth,
      `/script-video/projects/${encodeURIComponent(targetId)}`,
    ).catch(() => null)
    if (existing?.episodes?.length) {
      const byNum = new Map<number, { title: string; script: string }>()
      existing.episodes.forEach((ep, idx) => {
        const num = ep.number ?? idx + 1
        byNum.set(num, { title: ep.title || `第${num}集`, script: ep.script?.trim() || ep.confirmedScript?.trim() || '' })
      })
      effectivePackObj = {
        ...rawObj,
        episodes: validated.episodes.map((ep, idx) => {
          const prev = byNum.get(ep.number ?? idx + 1)
          return { ...ep, title: ep.title || prev?.title, script: ep.script?.trim() || prev?.script || '（分镜导入）' }
        }),
      }
    }
  }

  const res = await fetchBridgeJson<{ summary?: unknown }>(
    params.auth,
    `/script-video/projects/${encodeURIComponent(targetId)}/import-pack`,
    {
      method: 'POST',
      body: JSON.stringify({
        pack: effectivePackObj,
        conflictPolicy: 'update',
        overwriteExistingMedia: false,
      }),
    },
  )
  return { projectId: targetId, summary: res?.summary ?? res }
}

export function inspectStandaloneStudioProgress(workDir: string) {
  const exists = fs.existsSync(workDir)
  if (!exists) return { workDir, exists: false }
  const files = fs.readdirSync(workDir)
  const winDir = path.join(workDir, 'windows')
  const epSrcDir = path.join(workDir, 'episodes_src')
  const sbDir = path.join(workDir, 'storyboard-out')
  const rawAssetsDir = path.join(workDir, 'assets-raw')

  const totalWindows = fs.existsSync(winDir) ? fs.readdirSync(winDir).filter(f => /^win_\d+\.txt$/u.test(f)).length : 0
  const plannedWindows = files.filter(f => /^win_\d+_plan\.json$/u.test(f)).length
  const totalEpSlices = fs.existsSync(epSrcDir) ? fs.readdirSync(epSrcDir).filter(f => /^ep\d+\.txt$/u.test(f)).length : 0
  const finishedScriptEps = files.filter(f => /^ep\d+\.md$/u.test(f)).sort()
  const finishedAssetBatches = fs.existsSync(rawAssetsDir) ? fs.readdirSync(rawAssetsDir).filter(f => f.endsWith('.json')).sort() : []
  const finishedStoryboards = fs.existsSync(sbDir)
    ? fs.readdirSync(sbDir).filter(f => /^ep\d+.*_分镜导入包\.json$/u.test(f)).sort()
    : []
  const packs = files.filter(f => f.endsWith('.drama-pack.json')).sort()

  return {
    workDir,
    exists: true,
    stage1_script: { totalWindows, plannedWindows, totalEpSlices, finishedEpisodes: finishedScriptEps.length, latestEpisode: finishedScriptEps.at(-1) ?? null },
    stage2_assets: { batchFiles: finishedAssetBatches },
    stage3_storyboard: { finishedEpisodes: finishedStoryboards.length, latestStoryboard: finishedStoryboards.at(-1) ?? null },
    readyPacks: packs,
  }
}
