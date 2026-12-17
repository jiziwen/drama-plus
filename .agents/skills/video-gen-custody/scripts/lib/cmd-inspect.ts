import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { annotateScriptVideoAssets, type MentionAsset } from '../../../../../backend/src/services/script-video-mentions.js'
import { getScriptVideoMaterialUse, getScriptVideoMissingVoices } from '../../../../../backend/src/services/script-video-delivery.js'
import { buildJimengAccountPool } from './accounts.js'
import type { DramaClient } from './client.js'
import {
  buildRadioPlayMarkdown,
  computeCardTimingStats,
  extractEpisodeDialogues,
  precleanCardPrompt,
} from './dialogue-and-clean.js'
import { buildDialogueDiffMarkdown, resolveModelQuota, runSixHardGates } from './hard-gate.js'
import type {
  CriticReviewFile,
  DialogueItem,
  DirectorPatchFile,
  EpisodeCard,
  EpisodeDocument,
  ProjectAsset,
  ProjectSummary,
  ProjectSummaryEpisode,
} from './types.js'

export function resolveEpisodeSummary(
  summary: ProjectSummary,
  opts: { episodeId?: string; episodeNumber?: number },
): ProjectSummaryEpisode {
  if (opts.episodeId) {
    const found = summary.episodes.find(e => e.id === opts.episodeId)
    if (!found) throw new Error(`未找到分集 ID: ${opts.episodeId}`)
    return found
  }
  if (opts.episodeNumber !== undefined) {
    const found = summary.episodes.find((e, idx) => (e.number ?? idx + 1) === opts.episodeNumber)
    if (!found) throw new Error(`未找到第 ${opts.episodeNumber} 集`)
    return found
  }
  throw new Error('请指定 --episode-number 或 --episode-id')
}

export async function cmdAccounts(client: DramaClient, opts: { model?: string; allowed?: string[]; disabled?: string[] }) {
  const [aiConfigs, board] = await Promise.all([
    client.getAiConfigs(),
    client.getActiveTasksBoard().catch(() => null),
  ])
  const pool = buildJimengAccountPool({
    aiConfigs,
    activeTasksBoard: board,
    requiredModel: opts.model || 'jimeng-seedance-2.5',
    allowedNames: opts.allowed,
    disabledNames: opts.disabled,
  })
  const totalFree = pool.reduce((sum, a) => sum + a.freeSlots, 0)
  const totalMax = pool.reduce((sum, a) => sum + a.maxSlots, 0)
  return { totalFree, totalMax, pool }
}

export async function cmdBoard(client: DramaClient) {
  const board = await client.getActiveTasksBoard()
  const items = Array.isArray((board as { items?: unknown }).items)
    ? ((board as { items: Array<Record<string, unknown>> }).items)
    : []
  const videoItems = items.filter(i => String(i.type || '') === 'video')
  return {
    generatedAt: (board as { generatedAt?: string }).generatedAt ?? null,
    summary: (board as { summary?: Record<string, unknown> }).summary ?? null,
    activeVideoCount: videoItems.length,
    runningVideoCount: videoItems.filter(i => i.status === 'running').length,
    queuedVideoCount: videoItems.filter(i => i.status === 'queued').length,
    videoItems: videoItems.map(i => ({
      id: i.id,
      episodeId: i.episodeId ?? null,
      episodeLabel: i.episodeLabel ?? null,
      cardId: i.cardId ?? null,
      status: i.status,
      provider: i.provider ?? null,
      model: i.model ?? null,
      elapsedSec: i.elapsedSec ?? 0,
      stage: i.stage ?? null,
    })),
  }
}

export async function cmdScan(
  client: DramaClient,
  opts: { projectId: string; from?: number; to?: number; recentMinutes?: number },
) {
  const [summary, board] = await Promise.all([
    client.getProjectSummary(opts.projectId),
    client.getActiveTasksBoard().catch(() => null),
  ])
  const activeByEp = new Map<string, { running: number; queued: number }>()
  const boardItems = Array.isArray((board as { items?: unknown } | null)?.items)
    ? ((board as { items: Array<Record<string, unknown>> }).items)
    : []
  for (const item of boardItems) {
    if (String(item.type || '') !== 'video' || !item.episodeId) continue
    const eid = String(item.episodeId)
    const cur = activeByEp.get(eid) ?? { running: 0, queued: 0 }
    if (item.status === 'queued') cur.queued += 1
    else cur.running += 1
    activeByEp.set(eid, cur)
  }

  const now = Date.now()
  const recentWindowMs = (opts.recentMinutes ?? 20) * 60_000
  const rows = summary.episodes
    .map((ep, idx) => {
      const epNum = ep.number ?? idx + 1
      const progObj = ep.progress && typeof ep.progress === 'object' ? ep.progress : null
      const progText = typeof ep.progress === 'string' ? ep.progress.trim() : ''
      const total = progObj?.total ?? ep.cardCount ?? 0
      const liveAct = activeByEp.get(ep.id) ?? { running: 0, queued: 0 }
      const generating = progObj?.generating ?? liveAct.running
      const queued = progObj?.queued ?? liveAct.queued
      const isDoneByText = progText === '已完成'
      const ready = progObj?.ready ?? ep.readyCardCount ?? (isDoneByText ? total : 0)
      const pending = isDoneByText ? 0 : Math.max(0, total - ready - generating - queued)
      const recentlyTouched = typeof ep.updatedAt === 'number' && now - ep.updatedAt < recentWindowMs
      const status = total === 0
        ? 'empty'
        : (isDoneByText || ready >= total)
          ? 'completed'
          : (generating > 0 || queued > 0 || ep.busy)
            ? 'active'
            : recentlyTouched
              ? 'recent_edit_risk'
              : 'pending'
      return {
        episodeNumber: epNum,
        episodeId: ep.id,
        title: ep.title || '',
        progressLabel: progText || null,
        total,
        ready,
        generating,
        queued,
        pending,
        status,
        episodeRevision: ep.episodeRevision ?? ep.revision ?? null,
        updatedAt: ep.updatedAt ?? null,
      }
    })
    .filter(r => (opts.from === undefined || r.episodeNumber >= opts.from) && (opts.to === undefined || r.episodeNumber <= opts.to))

  const counts = {
    totalEpisodes: rows.length,
    completed: rows.filter(r => r.status === 'completed').length,
    active: rows.filter(r => r.status === 'active').length,
    recentEditRisk: rows.filter(r => r.status === 'recent_edit_risk').length,
    pending: rows.filter(r => r.status === 'pending').length,
    empty: rows.filter(r => r.status === 'empty').length,
  }
  const cleanNextCandidates = rows.filter(r => r.status === 'pending').map(r => r.episodeNumber)
  return { projectId: summary.id, projectTitle: summary.title, counts, cleanNextCandidates, episodes: rows }
}

function buildEpisodePackMarkdown(params: {
  summary: ProjectSummary
  episode: EpisodeDocument
  episodeRevision: number
  prevCard?: EpisodeCard
  nextCard?: EpisodeCard
  preflightCards: Array<Record<string, unknown>>
  usedAssets: ProjectAsset[]
}): string {
  const { summary, episode, episodeRevision, prevCard, nextCard, preflightCards, usedAssets } = params
  const lines: string[] = [
    `# 《${summary.title || summary.id}》第 ${episode.number ?? '?'} 集整集精修数据包`,
    '',
    `- **projectId**: \`${summary.id}\``,
    `- **episodeId**: \`${episode.id}\` | **episodeRevision**: \`${episodeRevision}\``,
    `- **模型规格**: \`jimeng-seedance-2.5\`（参考图上限 **30 张**，严禁为凑 9 张误删正常出场资产；音频上限 **30s / 10 条**；单段时长 **≤ 30s**）`,
    '',
  ]

  if (prevCard) {
    lines.push('## 上一集末段衔接参考（只读，严禁修改）', `> ${prevCard.title || prevCard.id}`, '```text', (prevCard.prompt || '').slice(-1200), '```', '')
  }
  if (nextCard) {
    lines.push('## 下一集首段衔接参考（只读，严禁修改）', `> ${nextCard.title || nextCard.id}`, '```text', (nextCard.prompt || '').slice(0, 1200), '```', '')
  }
  if (episode.confirmedScript?.trim()) {
    lines.push('## 本集剧本原文（只读参照）', '```text', episode.confirmedScript.trim(), '```', '')
  }

  lines.push('## 本集涉及资产台账（核对全名、配图与音色状态）')
  for (const a of usedAssets) {
    const imgTag = a.image ? '有图' : '⚠️缺图'
    const voiceTag = a.kind === 'character' || a.kind === 'creature'
      ? (a.voiceAudio?.url ? `有参考音频(${a.voiceAudio.durationSeconds ?? a.voiceAudio.duration ?? '?'}s)` : a.voiceMode === 'model' ? '模型配音' : '⚠️缺音频')
      : '-'
    lines.push(`- \`@${a.name}\` [${a.kind}] | ${imgTag} | ${voiceTag}${a.isCrowd ? ' | 群众资产' : ''}`)
  }
  lines.push('')

  lines.push('## 0-Token 体检告警摘要')
  for (const pf of preflightCards) {
    lines.push(`- **第 ${pf.cardIndex} 段** (\`${pf.cardId}\` | status=\`${pf.status}\` | v${pf.version} | 图=${pf.imageCount}/30 | 留白=${pf.endingHoldSec ?? '无台词'}s): ${JSON.stringify(pf.warnings)}`)
  }
  lines.push('')

  lines.push('## 各段完整分镜提示词（已执行确定性机械预清洗预览）')
  episode.cards.forEach((card, idx) => {
    const pf = preflightCards[idx] as { precleanedPrompt?: string } | undefined
    lines.push(
      `### 第 ${idx + 1} 段 · ${card.title || card.id} (\`cardId=${card.id}\`, status=\`${card.status || 'draft'}\`, version=\`${card.version}\`)`,
      '```text',
      pf?.precleanedPrompt ?? card.prompt ?? '',
      '```',
      '',
    )
  })
  return lines.join('\n')
}

export async function cmdPull(
  client: DramaClient,
  opts: { projectId: string; episodeId?: string; episodeNumber?: number; outDir: string; model?: string },
) {
  const summary = await client.getProjectSummary(opts.projectId)
  const targetMeta = resolveEpisodeSummary(summary, opts)
  const targetIdx = summary.episodes.findIndex(e => e.id === targetMeta.id)
  const prevMeta = targetIdx > 0 ? summary.episodes[targetIdx - 1] : undefined
  const nextMeta = targetIdx >= 0 && targetIdx + 1 < summary.episodes.length ? summary.episodes[targetIdx + 1] : undefined

  const [targetRes, prevRes, nextRes] = await Promise.all([
    client.getEpisode(opts.projectId, targetMeta.id),
    prevMeta ? client.getEpisode(opts.projectId, prevMeta.id, { snapshot: true }).catch(() => null) : Promise.resolve(null),
    nextMeta ? client.getEpisode(opts.projectId, nextMeta.id, { snapshot: true }).catch(() => null) : Promise.resolve(null),
  ])

  const episode = targetRes.episode
  const assets = summary.assets || []
  const prevCard = prevRes?.episode?.cards?.length ? prevRes.episode.cards[prevRes.episode.cards.length - 1] : undefined
  const nextCard = nextRes?.episode?.cards?.length ? nextRes.episode.cards[0] : undefined
  return materializePullBundle({
    projectId: summary.id,
    projectTitle: summary.title,
    projectRevision: summary.revision,
    stylePreset: episode.production?.stylePreset || summary.settings?.stylePreset,
    assets,
    episode,
    episodeNumber: episode.number ?? targetIdx + 1,
    episodeRevision: targetRes.episodeRevision,
    prevCard,
    nextCard,
    outDir: opts.outDir,
    model: opts.model,
  })
}

export function cmdPullFromBundle(opts: { bundleFile: string; outDir: string; model?: string }) {
  const bundle = JSON.parse(readFileSync(opts.bundleFile, 'utf8')) as {
    projectId: string
    projectTitle?: string
    projectRevision?: number
    stylePreset?: { id?: string; name?: string; promptPrefix?: string }
    assets: ProjectAsset[]
    episode: EpisodeDocument
    episodeNumber?: number
    episodeRevision: number
    prevCard?: EpisodeCard
    nextCard?: EpisodeCard
  }
  return materializePullBundle({
    projectId: bundle.projectId,
    projectTitle: bundle.projectTitle,
    projectRevision: bundle.projectRevision ?? 0,
    stylePreset: bundle.stylePreset ?? bundle.episode.production?.stylePreset,
    assets: bundle.assets || [],
    episode: bundle.episode,
    episodeNumber: bundle.episodeNumber ?? bundle.episode.number ?? 0,
    episodeRevision: bundle.episodeRevision,
    prevCard: bundle.prevCard,
    nextCard: bundle.nextCard,
    outDir: opts.outDir,
    model: opts.model,
  })
}

function materializePullBundle(params: {
  projectId: string
  projectTitle?: string
  projectRevision: number
  stylePreset?: { id?: string; name?: string; promptPrefix?: string }
  assets: ProjectAsset[]
  episode: EpisodeDocument
  episodeNumber: number
  episodeRevision: number
  prevCard?: EpisodeCard
  nextCard?: EpisodeCard
  outDir: string
  model?: string
}) {
  const { episode, assets, stylePreset, prevCard, nextCard } = params
  const summary: ProjectSummary = {
    id: params.projectId,
    title: params.projectTitle,
    revision: params.projectRevision,
    settings: stylePreset ? { stylePreset } : undefined,
    assets,
    episodes: [],
  }
  const quota = resolveModelQuota(params.model || 'jimeng-seedance-2.5')
  const usedAssetIds = new Set<string>()
  const preflightCards: Array<Record<string, unknown>> = []

  episode.cards.forEach((card, idx) => {
    const cleaned = precleanCardPrompt(card.prompt || '', assets, card.assetIds)
    const testCard: EpisodeCard = { ...card, prompt: cleaned.prompt, promptNeedsSync: false }
    const scan = annotateScriptVideoAssets(cleaned.prompt, assets as MentionAsset[], card.assetIds, {
      card: testCard as Parameters<typeof annotateScriptVideoAssets>[3]['card'],
      characters: card.characters,
      cast: episode.production?.characters,
    })
    for (const m of scan.mentions) usedAssetIds.add(m.id)
    for (const id of card.assetIds || []) usedAssetIds.add(id)

    const delivery = getScriptVideoMaterialUse(
      testCard as Parameters<typeof getScriptVideoMaterialUse>[0],
      assets as Parameters<typeof getScriptVideoMaterialUse>[1],
      { cast: episode.production?.characters, stylePreset },
    )
    const missingVoices = getScriptVideoMissingVoices(
      testCard as Parameters<typeof getScriptVideoMissingVoices>[0],
      assets as Parameters<typeof getScriptVideoMissingVoices>[1],
      { cast: episode.production?.characters, stylePreset },
    )
    const timing = computeCardTimingStats(cleaned.prompt)
    const warnings: string[] = []
    if (scan.problems.length) warnings.push(`未解析/歧义@${scan.problems.map(p => p.name).join(',')}`)
    if (missingVoices.length) warnings.push(`缺音频:${missingVoices.join(',')}`)
    if (cleaned.ghostHeaderAssetNames.length) warnings.push(`0出场幽灵资产:${cleaned.ghostHeaderAssetNames.join(',')}`)
    if (delivery.imageIds.length > quota.maxImages) warnings.push(`图数超限:${delivery.imageIds.length}/${quota.maxImages}`)
    if (timing.endingHoldSec !== null && timing.endingHoldSec < 0.5) warnings.push(`段尾留白不足:${timing.endingHoldSec}s`)
    if (timing.totalDurationSec !== null && timing.totalDurationSec > quota.maxDuration) warnings.push(`超30s:${timing.totalDurationSec}s`)

    preflightCards.push({
      cardId: card.id,
      cardIndex: idx + 1,
      title: card.title || '',
      status: card.status || 'draft',
      version: card.version,
      hasVideo: Boolean(card.videoUrl),
      durationSec: timing.totalDurationSec,
      endingHoldSec: timing.endingHoldSec,
      imageCount: delivery.imageIds.length,
      imageLimit: quota.maxImages,
      audioCount: new Set([...delivery.audioIds, ...delivery.speakerIds]).size,
      missingVoices,
      ghostHeaderAssetNames: cleaned.ghostHeaderAssetNames,
      precleanChanges: cleaned.changes,
      warnings,
      precleanedPrompt: cleaned.prompt,
    })
  })

  const usedAssets = assets.filter(a => usedAssetIds.has(a.id))
  const checklist = extractEpisodeDialogues(episode)
  const radioPlay = buildRadioPlayMarkdown(episode, checklist)
  const packMd = buildEpisodePackMarkdown({
    summary,
    episode,
    episodeRevision: params.episodeRevision,
    prevCard,
    nextCard,
    preflightCards,
    usedAssets,
  })

  mkdirSync(params.outDir, { recursive: true })
  const rawBundle = {
    pulledAt: new Date().toISOString(),
    projectId: summary.id,
    projectTitle: summary.title,
    projectRevision: summary.revision,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    episodeRevision: params.episodeRevision,
    stylePreset,
    assets,
    episode,
  }
  const templatePatch: DirectorPatchFile = {
    projectId: summary.id,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    expectedEpisodeRevision: params.episodeRevision,
    model: quota.model,
    cards: episode.cards
      .map((card, idx) => ({
        cardId: card.id,
        cardIndex: idx + 1,
        prompt: String((preflightCards[idx] as { precleanedPrompt: string }).precleanedPrompt),
        wave: idx === 0 ? 1 : 2,
        dependsOnCardIds: [],
      }))
      .filter((_, idx) => episode.cards[idx]!.status !== 'ready' && !episode.cards[idx]!.videoUrl),
    signoffs: checklist.map(item => ({
      id: item.id,
      verdict: 'PASS',
      before: item.text,
    })),
  }

  writeFileSync(path.join(params.outDir, 'raw-episode.json'), JSON.stringify(rawBundle, null, 2))
  writeFileSync(path.join(params.outDir, 'episode-pack.md'), packMd)
  writeFileSync(path.join(params.outDir, 'dialogue-checklist.json'), JSON.stringify(checklist, null, 2))
  writeFileSync(path.join(params.outDir, 'radio-play.md'), radioPlay)
  writeFileSync(path.join(params.outDir, 'preflight-report.json'), JSON.stringify({
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    episodeRevision: params.episodeRevision,
    missingImages: usedAssets.filter(a => !a.image).map(a => ({ id: a.id, name: a.name, kind: a.kind })),
    cards: preflightCards.map(({ precleanedPrompt: _omit, ...rest }) => rest),
  }, null, 2))
  writeFileSync(path.join(params.outDir, 'director-patch.template.json'), JSON.stringify(templatePatch, null, 2))

  return {
    outDir: params.outDir,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    episodeRevision: params.episodeRevision,
    cardCount: episode.cards.length,
    editableCards: templatePatch.cards.length,
    dialogueCount: checklist.length,
    missingImageCount: usedAssets.filter(a => !a.image).length,
    files: ['raw-episode.json', 'episode-pack.md', 'dialogue-checklist.json', 'radio-play.md', 'preflight-report.json', 'director-patch.template.json'],
  }
}

export function cmdGate(opts: { workDir: string; patchFile?: string; criticFile?: string; model?: string }) {
  const raw = JSON.parse(readFileSync(path.join(opts.workDir, 'raw-episode.json'), 'utf8')) as {
    assets: ProjectAsset[]
    episode: EpisodeDocument
    stylePreset?: { id?: string; name?: string; promptPrefix?: string }
  }
  const checklist = JSON.parse(readFileSync(path.join(opts.workDir, 'dialogue-checklist.json'), 'utf8')) as DialogueItem[]
  const patchPath = opts.patchFile || path.join(opts.workDir, 'director-patch.json')
  const patch = JSON.parse(readFileSync(patchPath, 'utf8')) as DirectorPatchFile
  const criticPath = opts.criticFile || path.join(opts.workDir, 'critic-review.json')
  let criticReview: CriticReviewFile | null = null
  try {
    criticReview = JSON.parse(readFileSync(criticPath, 'utf8')) as CriticReviewFile
  } catch {
    criticReview = null
  }

  const onlyCardIds = patch.cards.length < raw.episode.cards.length
    ? new Set(patch.cards.map(c => c.cardId))
    : undefined
  const report = runSixHardGates({
    episode: raw.episode,
    assets: raw.assets,
    patch,
    originalChecklist: checklist,
    criticReview,
    model: opts.model || patch.model,
    stylePreset: raw.stylePreset,
    onlyCardIds,
  })
  const diffMd = buildDialogueDiffMarkdown(raw.episode, patch)
  const patchPromptMap = new Map(patch.cards.map(c => [c.cardId, c.prompt]))
  const epAfter: EpisodeDocument = {
    ...raw.episode,
    cards: raw.episode.cards.map(c => ({ ...c, prompt: patchPromptMap.get(c.id) ?? c.prompt })),
  }
  const radioPlayAfter = buildRadioPlayMarkdown(epAfter, extractEpisodeDialogues(epAfter))
  writeFileSync(path.join(opts.workDir, 'gate-report.json'), JSON.stringify(report, null, 2))
  writeFileSync(path.join(opts.workDir, 'dialogue-diff.md'), diffMd)
  writeFileSync(path.join(opts.workDir, 'radio-play-after.md'), radioPlayAfter)
  return report
}
