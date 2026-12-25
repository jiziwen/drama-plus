import fs from 'node:fs'
import path from 'node:path'

export interface LivePatchTransport {
  getJson: <T>(apiPath: string) => Promise<T>
  patchChanges: <T>(projectId: string, payload: {
    clientId: string
    sequence: number
    changes: Array<Record<string, unknown>>
    loadedEpisodeIds?: string[]
  }) => Promise<T>
}

export interface LiveAssetRow {
  id: string
  name: string
  kind: string
  isCrowd?: boolean
  assetIdentity?: string
  aliases?: string[]
  image?: string
  images?: string[]
  imagePrompt?: string
  voiceMode?: string
  voiceDescription?: { text?: string; sourceLabel?: string } | string
  voiceAudio?: { url?: string; name?: string }
}

export interface LiveCardRow {
  id: string
  title?: string
  duration?: number
  summary?: string
  prompt?: string
  preservePromptFormat?: boolean
  assetIds?: string[]
  status?: string
  version?: number
  videoUrl?: string
  videoVersions?: Array<{ id?: string; url?: string }>
  selectedVideoVersionId?: string
  finalPromptEdit?: {
    text: string
    references: Array<Record<string, unknown>>
    promptMode?: string
    bodyOnly?: boolean
  }
}

export interface LiveEpisodeRow {
  id: string
  number?: number
  title?: string
  script?: string
  confirmedScript?: string
  cards?: LiveCardRow[]
}

export interface LiveProjectDoc {
  id: string
  title: string
  revision?: number
  settings?: { stylePreset?: { id?: string; name?: string; prefix?: string } }
  assets: LiveAssetRow[]
  episodes: LiveEpisodeRow[]
}

export function normalizeLookupKey(raw: string): string {
  return raw.trim().replace(/^@+/u, '').replace(/\s+/gu, '').toLowerCase()
}

export function cardHasLiveVideo(card: LiveCardRow | undefined): boolean {
  if (!card) return false
  if (typeof card.videoUrl === 'string' && card.videoUrl.trim().length > 0) return true
  return Array.isArray(card.videoVersions) && card.videoVersions.some(v => typeof v?.url === 'string' && v.url.trim().length > 0)
}

export function writeLiveProjectSnapshotFiles(params: {
  project: LiveProjectDoc
  workDir: string
  syncLocalEpisodeFiles?: boolean
}): {
  liveSnapshotPath: string
  liveScriptsDir: string
  totalCards: number
  videoCards: number
  syncedLocalEpisodes: string[]
} {
  const { project, workDir } = params
  const pipelineDir = path.join(workDir, 'storyboard-out', '_pipeline')
  const liveScriptsDir = path.join(workDir, 'scripts-live')
  fs.mkdirSync(pipelineDir, { recursive: true })
  fs.mkdirSync(liveScriptsDir, { recursive: true })

  let totalCards = 0
  let videoCards = 0
  const syncedLocalEpisodes: string[] = []

  const sortedEps = [...(project.episodes || [])].sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
  const snapshotEpisodes = sortedEps.map((ep, idx) => {
    const epNum = ep.number ?? idx + 1
    const scriptText = (ep.script?.trim() || ep.confirmedScript?.trim() || '')
    const cards = (ep.cards || []).map((c, cIdx) => {
      totalCards++
      const hasVideo = cardHasLiveVideo(c)
      if (hasVideo) videoCards++
      const finalPromptEditText = c.finalPromptEdit?.text
      return {
        segment: cIdx + 1,
        cardId: c.id,
        title: c.title || `第${cIdx + 1}段`,
        duration: c.duration ?? 0,
        summary: c.summary || '',
        prompt: c.prompt || '',
        ...(finalPromptEditText !== undefined ? { finalPromptEditText } : {}),
        effectivePrompt: finalPromptEditText ?? c.prompt ?? '',
        hasVideo,
        ...(c.videoUrl ? { videoUrl: c.videoUrl } : {}),
        videoVersionCount: Array.isArray(c.videoVersions) ? c.videoVersions.length : (c.videoUrl ? 1 : 0),
        status: c.status || 'draft',
        assetIds: c.assetIds || [],
      }
    })

    if (scriptText) {
      const epFile = `ep${String(epNum).padStart(3, '0')}.md`
      const cleanTitle = (ep.title || `第${epNum}集`).replace(/^第\d+集[·：:\s]*/u, '')
      const fullMd = /^第\d+集[：:]/u.test(scriptText) ? `${scriptText}\n` : `第${epNum}集：${cleanTitle}\n${scriptText}\n`
      fs.writeFileSync(path.join(liveScriptsDir, epFile), fullMd, 'utf8')
      if (params.syncLocalEpisodeFiles) {
        fs.writeFileSync(path.join(workDir, epFile), fullMd, 'utf8')
        syncedLocalEpisodes.push(epFile)
      }
    }

    return {
      episodeId: ep.id,
      number: epNum,
      title: ep.title || `第${epNum}集`,
      hasScript: Boolean(scriptText),
      scriptLength: scriptText.length,
      cardCount: cards.length,
      videoCardCount: cards.filter(c => c.hasVideo).length,
      cards,
    }
  })

  const snapshotAssets = (project.assets || []).map(a => ({
    assetId: a.id,
    name: a.name,
    kind: a.kind,
    ...(a.isCrowd ? { isCrowd: true } : {}),
    ...(a.assetIdentity ? { assetIdentity: a.assetIdentity } : {}),
    ...(a.aliases?.length ? { aliases: a.aliases } : {}),
    hasImage: Boolean(a.image?.trim() || (a.images && a.images.length > 0)),
    ...(a.image ? { image: a.image } : {}),
    imagePrompt: a.imagePrompt || '',
    ...(a.voiceMode ? { voiceMode: a.voiceMode } : {}),
    ...(a.voiceDescription ? { voiceDescription: a.voiceDescription } : {}),
    ...(a.voiceAudio?.url ? { voiceAudioUrl: a.voiceAudio.url } : {}),
  }))

  const liveSnapshotPath = path.join(pipelineDir, 'project_live_snapshot.json')
  fs.writeFileSync(liveSnapshotPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    revision: project.revision ?? null,
    pulledAt: new Date().toISOString(),
    totalAssets: snapshotAssets.length,
    totalEpisodes: snapshotEpisodes.length,
    totalCards,
    videoCards,
    assets: snapshotAssets,
    episodes: snapshotEpisodes,
  }, null, 2), 'utf8')

  return { liveSnapshotPath, liveScriptsDir, totalCards, videoCards, syncedLocalEpisodes }
}

export function filterDramaPackEpisodesInput(
  rawPackObj: Record<string, unknown>,
  episodesFilterRaw?: string,
): Record<string, unknown> {
  if (!episodesFilterRaw?.trim() || !Array.isArray(rawPackObj.episodes)) return rawPackObj
  const wanted = new Set<number>()
  for (const part of episodesFilterRaw.split(/[,，\s]+/u)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const range = /^(\d+)\s*-\s*(\d+)$/u.exec(trimmed)
    if (range) {
      const a = Number.parseInt(range[1]!, 10)
      const b = Number.parseInt(range[2]!, 10)
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) wanted.add(n)
    } else {
      const num = Number.parseInt(trimmed, 10)
      if (Number.isFinite(num) && num > 0) wanted.add(num)
    }
  }
  if (wanted.size === 0) return rawPackObj
  const filtered = (rawPackObj.episodes as Array<Record<string, unknown>>).filter((ep, idx) => {
    const n = typeof ep.number === 'number' ? ep.number : idx + 1
    return wanted.has(n)
  })
  if (filtered.length === 0) {
    throw new Error(`制作包中未找到指定集号（--episodes ${episodesFilterRaw}）`)
  }
  return { ...rawPackObj, episodes: filtered }
}

export async function resolveProjectAndSummary(
  transport: LivePatchTransport,
  projectQuery: string,
): Promise<{ projectId: string; summary: LiveProjectDoc; isFullProject: boolean }> {
  let targetId = projectQuery.trim()
  if (!targetId.startsWith('project-')) {
    const list = await transport.getJson<Array<{ id: string; title?: string }>>('/script-video/projects')
    const hit = list.find(p => p.id === targetId || p.title === targetId)
    if (!hit) {
      const available = list.slice(0, 12).map(p => `${p.title || '(无标题)'} (${p.id})`).join(' / ')
      throw new Error(`未找到项目「${projectQuery}」。当前可用项目：${available || '无'}`)
    }
    targetId = hit.id
  }
  try {
    const summary = await transport.getJson<LiveProjectDoc>(`/script-video/projects/${encodeURIComponent(targetId)}?view=summary`)
    if (summary && Array.isArray(summary.episodes) && Array.isArray(summary.assets)) {
      return { projectId: targetId, summary, isFullProject: false }
    }
  } catch {
    // Fallback to full project endpoint
  }
  const full = await transport.getJson<LiveProjectDoc>(`/script-video/projects/${encodeURIComponent(targetId)}`)
  return { projectId: targetId, summary: full, isFullProject: true }
}

export async function fetchLiveEpisodeByNumber(
  transport: LivePatchTransport,
  projectQuery: string,
  episodeNumber: number,
): Promise<{ projectId: string; projectTitle: string; assets: LiveAssetRow[]; episode: LiveEpisodeRow }> {
  const { projectId, summary, isFullProject } = await resolveProjectAndSummary(transport, projectQuery)
  const epMeta = summary.episodes.find((ep, idx) => (ep.number ?? idx + 1) === episodeNumber)
  if (!epMeta) {
    const nums = summary.episodes.map((ep, idx) => ep.number ?? idx + 1).join(', ')
    throw new Error(`项目《${summary.title}》中未找到第 ${episodeNumber} 集（当前已有集号：${nums || '无'}）`)
  }
  if (isFullProject && Array.isArray(epMeta.cards)) {
    return { projectId, projectTitle: summary.title, assets: summary.assets, episode: epMeta }
  }
  const detail = await transport.getJson<{ episode: LiveEpisodeRow } | LiveEpisodeRow>(
    `/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(epMeta.id)}`,
  )
  const episode = ('episode' in detail && detail.episode ? detail.episode : detail) as LiveEpisodeRow
  return { projectId, projectTitle: summary.title, assets: summary.assets, episode }
}

export function applyExactFindReplace(source: string, findText: string, replaceText: string, replaceAll: boolean, label: string): string {
  if (!findText) throw new Error(`${label}：--find 不能为空`)
  if (!source.includes(findText)) {
    const preview = source.slice(0, 220).replace(/\s+/gu, ' ')
    throw new Error(`${label}未命中待替换文本「${findText}」（线上实时内容开头预览：${preview}...）。请先用 inspect-episode / pull-project 查看网页最新文本，切勿盲改！`)
  }
  if (!replaceAll) {
    const first = source.indexOf(findText)
    const second = source.indexOf(findText, first + findText.length)
    if (second !== -1) {
      throw new Error(`${label}中「${findText}」出现了多次，请提供更长上下文使匹配唯一，或显式加 --replace-all`)
    }
    return source.slice(0, first) + replaceText + source.slice(first + findText.length)
  }
  return source.split(findText).join(replaceText)
}

export async function inspectLiveEpisode(params: {
  transport: LivePatchTransport
  projectQuery: string
  episodeNumber: number
  outPath?: string
}) {
  const { projectId, projectTitle, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber,
  )
  const script = episode.script?.trim() || episode.confirmedScript?.trim() || ''
  const cards = (episode.cards || []).map((c, idx) => ({
    segment: idx + 1,
    cardId: c.id,
    title: c.title || `第${idx + 1}段`,
    duration: c.duration ?? 0,
    hasVideo: cardHasLiveVideo(c),
    ...(c.videoUrl ? { videoUrl: c.videoUrl } : {}),
    videoVersionCount: Array.isArray(c.videoVersions) ? c.videoVersions.length : (c.videoUrl ? 1 : 0),
    hasFinalPromptEdit: Boolean(c.finalPromptEdit?.text),
    effectivePrompt: c.finalPromptEdit?.text ?? c.prompt ?? '',
    formalPrompt: c.prompt ?? '',
  }))
  const payload = {
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    title: episode.title || `第${params.episodeNumber}集`,
    script,
    cardCount: cards.length,
    videoCardCount: cards.filter(c => c.hasVideo).length,
    cards,
  }
  if (params.outPath) {
    const abs = path.resolve(params.outPath)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, JSON.stringify(payload, null, 2), 'utf8')
  }
  return payload
}
