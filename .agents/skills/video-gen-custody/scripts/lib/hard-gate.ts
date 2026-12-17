import { annotateScriptVideoAssets, type MentionAsset } from '../../../../../backend/src/services/script-video-mentions.js'
import { getScriptVideoMaterialUse, getScriptVideoMissingVoices } from '../../../../../backend/src/services/script-video-delivery.js'
import { jimengVideoModel, jimengVideoModelSpecs } from '../../../../../backend/src/services/jimeng-video-models.js'
import {
  computeCardTimingStats,
  extractCardDialogues,
  findAssetPipeSpacingViolations,
  findGhostHeaderAssets,
} from './dialogue-and-clean.js'
import type {
  CardGateSummary,
  CriticReviewFile,
  DialogueItem,
  DirectorPatchFile,
  EpisodeCard,
  EpisodeDocument,
  GateIssue,
  GateReport,
  ProjectAsset,
} from './types.js'

const DEFAULT_MODEL = 'jimeng-seedance-2.5'
const MIN_ENDING_HOLD_SEC = 0.5

export function resolveModelQuota(model = DEFAULT_MODEL) {
  const spec = jimengVideoModel(model) ?? jimengVideoModelSpecs[DEFAULT_MODEL]
  return {
    model: jimengVideoModel(model) ? model : DEFAULT_MODEL,
    maxDuration: spec.maxDuration,
    maxImages: spec.images,
    maxAudios: spec.audios,
    maxVideos: spec.videos,
    maxReferences: spec.maxReferences,
    maxAudioDuration: spec.audioDuration,
  }
}

function countLockedReferenceFrames(card: EpisodeCard): number {
  let extra = 0
  const settings = card.referenceFrameSettings
  if (settings?.tail?.mode === 'manual') extra += 1
  if (settings?.lighting) {
    for (const choice of Object.values(settings.lighting)) {
      if (choice.mode === 'manual') extra += 1
    }
  }
  return extra
}

function estimateAudioDurationSec(audioIds: readonly string[], speakerIds: readonly string[], assets: readonly ProjectAsset[]): number | null {
  const byId = new Map(assets.map(a => [a.id, a]))
  const uniqueIds = [...new Set([...audioIds, ...speakerIds])]
  let total = 0
  let anyKnown = false
  for (const id of uniqueIds) {
    const asset = byId.get(id)
    if (!asset) continue
    if (asset.voiceMode === 'model' && asset.kind !== 'audio') continue
    const d = asset.voiceAudio?.durationSeconds ?? asset.voiceAudio?.duration
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
      total += d
      anyKnown = true
    }
  }
  return anyKnown ? Number(total.toFixed(2)) : null
}

export function runSixHardGates(params: {
  episode: EpisodeDocument
  assets: readonly ProjectAsset[]
  patch: DirectorPatchFile
  originalChecklist: readonly DialogueItem[]
  criticReview?: CriticReviewFile | null
  model?: string
  stylePreset?: { id?: string; name?: string; promptPrefix?: string }
  onlyCardIds?: ReadonlySet<string>
}): GateReport {
  const { episode, assets, patch, originalChecklist, criticReview, stylePreset, onlyCardIds } = params
  const quota = resolveModelQuota(params.model || patch.model || DEFAULT_MODEL)
  const patchByCard = new Map(patch.cards.map(c => [c.cardId, c]))
  const issues: GateIssue[] = []
  const cardSummaries: CardGateSummary[] = []
  const effectiveStyle = stylePreset ?? episode.production?.stylePreset

  for (let i = 0; i < episode.cards.length; i++) {
    const baseCard = episode.cards[i]!
    if (onlyCardIds && !onlyCardIds.has(baseCard.id)) continue
    const cardPatch = patchByCard.get(baseCard.id)
    const prompt = cardPatch?.prompt ?? baseCard.prompt
    const mergedCard: EpisodeCard = { ...baseCard, prompt, promptNeedsSync: false }
    const cardIndex = i + 1

    // Gate 1: Official `@` asset syntax + `@Asset｜` missing-space check
    const scan = annotateScriptVideoAssets(prompt, assets as MentionAsset[], mergedCard.assetIds, {
      card: mergedCard as Parameters<typeof annotateScriptVideoAssets>[3]['card'],
      characters: mergedCard.characters,
      cast: episode.production?.characters,
    })
    const unknownMentions = scan.problems.filter(p => p.type === 'unknown').map(p => p.name)
    const ambiguousMentions = scan.problems
      .filter(p => p.type === 'ambiguous')
      .map(p => ({ name: p.name, candidates: p.candidates ?? [] }))
    const spacingViolations = findAssetPipeSpacingViolations(prompt, assets)

    for (const u of unknownMentions) {
      issues.push({ gate: 'G1_ASSET_SYNTAX', cardId: baseCard.id, cardIndex, severity: 'error', message: `未解析资产引用 ${u}` })
    }
    for (const a of ambiguousMentions) {
      issues.push({
        gate: 'G1_ASSET_SYNTAX',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `歧义资产引用 ${a.name}（候选：${a.candidates.join(' / ')}）`,
        details: a,
      })
    }
    for (const s of spacingViolations) {
      issues.push({ gate: 'G1_ASSET_SYNTAX', cardId: baseCard.id, cardIndex, severity: 'error', message: `缺少空格导致 @资产｜ 粘连：${s}` })
    }

    // Gate 2: Shot timeline continuity & duration <= model maxDuration (30s)
    const timing = computeCardTimingStats(prompt)
    for (const err of timing.timelineErrors) {
      issues.push({ gate: 'G2_TIMELINE_DURATION', cardId: baseCard.id, cardIndex, severity: 'error', message: err })
    }
    if (timing.totalDurationSec !== null && timing.totalDurationSec > quota.maxDuration + 0.05) {
      issues.push({
        gate: 'G2_TIMELINE_DURATION',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `本段总时长 ${timing.totalDurationSec}s 超过模型上限 ${quota.maxDuration}s`,
      })
    }

    // Gate 3: Official material delivery count vs dynamic model quota (Seedance 2.5 = 30 images)
    const delivery = getScriptVideoMaterialUse(
      mergedCard as Parameters<typeof getScriptVideoMaterialUse>[0],
      assets as Parameters<typeof getScriptVideoMaterialUse>[1],
      { cast: episode.production?.characters, stylePreset: effectiveStyle },
    )
    const lockedFrames = countLockedReferenceFrames(mergedCard)
    const imageCount = delivery.imageIds.length + lockedFrames
    const audioCount = new Set([...delivery.audioIds, ...delivery.speakerIds]).size
    const blackRefCount = mergedCard.excludeBlackVideoReference ? 0 : 1
    const totalRefCount = imageCount + audioCount + blackRefCount
    const ghostHeaderAssets = findGhostHeaderAssets(prompt, assets, mergedCard.assetIds).map(g => g.name)

    if (imageCount > quota.maxImages) {
      issues.push({
        gate: 'G3_MODEL_IMAGE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `参考图 ${imageCount} 张（含 ${lockedFrames} 张锁定帧）超过 ${quota.model} 上限 ${quota.maxImages} 张`,
      })
    }
    if (totalRefCount > quota.maxReferences) {
      issues.push({
        gate: 'G3_MODEL_IMAGE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `总参考素材 ${totalRefCount} 项超过 ${quota.model} 上限 ${quota.maxReferences} 项`,
      })
    }
    if (ghostHeaderAssets.length > 0) {
      issues.push({
        gate: 'G3_MODEL_IMAGE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: 'warning',
        message: `段头挂了但镜头正文 0 出场的幽灵资产：${ghostHeaderAssets.join('、')}`,
      })
    }

    // Gate 4: Missing voices & audio quota <= 30s
    const missingVoices = getScriptVideoMissingVoices(
      mergedCard as Parameters<typeof getScriptVideoMissingVoices>[0],
      assets as Parameters<typeof getScriptVideoMissingVoices>[1],
      { cast: episode.production?.characters, stylePreset: effectiveStyle },
    )
    if (missingVoices.length > 0) {
      issues.push({
        gate: 'G4_AUDIO_VOICE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `缺少角色参考音频：${missingVoices.join('、')}`,
      })
    }
    if (audioCount > quota.maxAudios) {
      issues.push({
        gate: 'G4_AUDIO_VOICE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: 'error',
        message: `参考音频条数 ${audioCount} 超过 ${quota.model} 上限 ${quota.maxAudios} 条`,
      })
    }
    const estAudioSec = estimateAudioDurationSec(delivery.audioIds, delivery.speakerIds, assets)
    if (estAudioSec !== null && estAudioSec > quota.maxAudioDuration) {
      const canBackendAutoTrim = audioCount > 0 && audioCount <= quota.maxAudios && audioCount * 2 <= quota.maxAudioDuration
      issues.push({
        gate: 'G4_AUDIO_VOICE_QUOTA',
        cardId: baseCard.id,
        cardIndex,
        severity: canBackendAutoTrim ? 'warning' : 'error',
        message: canBackendAutoTrim
          ? `估算参考音频总时长 ${estAudioSec}s 超过上限 ${quota.maxAudioDuration}s（后端上传时将按「最长优先・最少动刀」自动裁切临时副本至 ≤ ${quota.maxAudioDuration}s，原资产不变）`
          : `估算参考音频总时长 ${estAudioSec}s 超过上限 ${quota.maxAudioDuration}s 且无法靠最低 2s 自动裁切压入上限（需减配角发声或启用单段模型配音例外）`,
      })
    }

    // Gate 5: End-of-segment hold >= 0.5s after last dialogue
    if (timing.endingHoldSec !== null && timing.endingHoldSec < MIN_ENDING_HOLD_SEC) {
      if (cardPatch?.endingHoldExemptReason) {
        issues.push({
          gate: 'G5_ENDING_HOLD',
          cardId: baseCard.id,
          cardIndex,
          severity: 'warning',
          message: `段尾留白 ${timing.endingHoldSec}s < ${MIN_ENDING_HOLD_SEC}s（已声明豁免：${cardPatch.endingHoldExemptReason}）`,
        })
      } else {
        issues.push({
          gate: 'G5_ENDING_HOLD',
          cardId: baseCard.id,
          cardIndex,
          severity: 'error',
          message: `段尾收束过急：末镜结束 ${timing.finalShotEndSec}s，末句台词结束 ${timing.lastDialogueEndSec}s，留白仅 ${timing.endingHoldSec}s（要求 ≥ ${MIN_ENDING_HOLD_SEC}s）`,
        })
      }
    }

    const cardFailed = issues.some(item => item.cardId === baseCard.id && item.severity === 'error')
    cardSummaries.push({
      cardId: baseCard.id,
      cardIndex,
      title: baseCard.title || `第 ${cardIndex} 段`,
      durationSec: timing.totalDurationSec,
      imageCount,
      imageLimit: quota.maxImages,
      audioCount,
      audioLimit: quota.maxAudios,
      totalRefCount,
      totalRefLimit: quota.maxReferences,
      endingHoldSec: timing.endingHoldSec,
      unknownMentions,
      ambiguousMentions,
      spacingViolations,
      missingVoices,
      ghostHeaderAssets,
      passed: !cardFailed,
    })
  }

  // Gate 6: 100% line-by-line dialogue sign-off coverage + Blind Listener Critic check
  const signoffMap = new Map(patch.signoffs.map(s => [s.id, s]))
  const requiredItems = onlyCardIds
    ? originalChecklist.filter(item => onlyCardIds.has(item.cardId))
    : originalChecklist
  const missingIds = requiredItems.filter(item => !signoffMap.has(item.id)).map(item => item.id)
  if (missingIds.length > 0) {
    issues.push({
      gate: 'G6_DIALOGUE_SIGNOFF',
      severity: 'error',
      message: `台词逐句签核漏审 ${missingIds.length} 句：${missingIds.slice(0, 8).join(', ')}${missingIds.length > 8 ? ' ...' : ''}`,
      details: missingIds,
    })
  }
  for (const s of patch.signoffs) {
    if (s.verdict === 'REWRITE' && (!s.after || !s.after.trim())) {
      issues.push({
        gate: 'G6_DIALOGUE_SIGNOFF',
        severity: 'error',
        message: `签核 ${s.id} 标记为 REWRITE 但缺少改后台词`,
      })
    }
  }
  if (criticReview) {
    const rawCritic = criticReview as unknown as {
      verdict?: string
      passed?: boolean
      issues?: Array<{ severity?: string; resolved?: boolean }>
      blockers?: unknown[]
    }
    const issuesList = Array.isArray(rawCritic.issues) ? rawCritic.issues : []
    const blockersList = Array.isArray(rawCritic.blockers) ? rawCritic.blockers : []
    const unresolvedBlockers = issuesList.filter(i => i.severity === 'blocker' && !i.resolved)
    const isPass = rawCritic.verdict === 'PASS' || (rawCritic.verdict === undefined && rawCritic.passed === true)
    if (!isPass || unresolvedBlockers.length > 0 || blockersList.length > 0) {
      issues.push({
        gate: 'G6_DIALOGUE_SIGNOFF',
        severity: 'error',
        message: `盲听台词质检仍有 ${unresolvedBlockers.length + blockersList.length} 条未解决阻断项（verdict=${rawCritic.verdict ?? rawCritic.passed}）`,
        details: unresolvedBlockers.length > 0 ? unresolvedBlockers : blockersList,
      })
    }
  }

  const errorCount = issues.filter(i => i.severity === 'error').length
  const warningCount = issues.filter(i => i.severity === 'warning').length
  return {
    passed: errorCount === 0,
    model: quota.model,
    episodeId: episode.id,
    checkedAt: new Date().toISOString(),
    errorCount,
    warningCount,
    cards: cardSummaries,
    issues,
  }
}

export function buildDialogueDiffMarkdown(episode: EpisodeDocument, patch: DirectorPatchFile): string {
  const lines: string[] = [
    `# 第 ${episode.number ?? '?'} 集台词修改前后对照表（Dialogue Diff）`,
    '',
    '| ID | 段落/镜头 | 结论 | 原台词 | 改后台词 | 修改原因 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
  ]
  const patchMap = new Map(patch.cards.map(c => [c.cardId, c.prompt]))
  const beforeMap = new Map<string, DialogueItem>()
  const afterMap = new Map<string, DialogueItem>()
  episode.cards.forEach((card, idx) => {
    for (const d of extractCardDialogues(card, idx)) beforeMap.set(d.id, d)
    const afterPrompt = patchMap.get(card.id) ?? card.prompt
    for (const d of extractCardDialogues({ ...card, prompt: afterPrompt }, idx)) afterMap.set(d.id, d)
  })

  let rewriteCount = 0
  for (const s of patch.signoffs) {
    if (s.verdict !== 'REWRITE') continue
    rewriteCount++
    const b = beforeMap.get(s.id)
    const a = afterMap.get(s.id)
    const loc = b ? `第${b.cardIndex}段·镜${b.shotNumber}` : s.id
    const beforeTxt = (s.before ?? b?.text ?? '').replaceAll('|', '\\|')
    const afterTxt = (s.after ?? a?.text ?? '').replaceAll('|', '\\|')
    const reason = (s.reason ?? '').replaceAll('|', '\\|')
    lines.push(`| \`${s.id}\` | ${loc} | REWRITE | ${beforeTxt} | ${afterTxt} | ${reason} |`)
  }
  if (rewriteCount === 0) {
    lines.push('| - | 全集 | PASS | （本集所有台词经逐句签核均自然顺口，无台词改写） | - | - |')
  }
  lines.push('', `> 合计逐句签核 **${patch.signoffs.length}** 句，其中改写 **${rewriteCount}** 句。`)
  return lines.join('\n') + '\n'
}
