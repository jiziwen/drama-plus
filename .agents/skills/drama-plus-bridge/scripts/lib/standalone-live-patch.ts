import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  assertZeroDialogueMutationBetweenPrompts,
  verifyBlockingFixFiles,
} from './storyboard-dialogue-lock.js'
import {
  parseStoryboardShotSlices,
  resolveFolderQaGatesConfig,
  validateSameSceneTailRuleBetweenSegments,
  validateSegmentSpatialBlocking,
} from './pack-quality-gates.js'
import {
  applyExactFindReplace,
  cardHasLiveVideo,
  fetchLiveEpisodeByNumber,
  filterDramaPackEpisodesInput,
  inspectLiveEpisode,
  normalizeLookupKey,
  resolveProjectAndSummary,
  writeLiveProjectSnapshotFiles,
  type LiveAssetRow,
  type LivePatchTransport,
  type LiveProjectDoc,
} from './standalone-live-snapshot.js'

export {
  cardHasLiveVideo,
  filterDramaPackEpisodesInput,
  inspectLiveEpisode,
  writeLiveProjectSnapshotFiles,
  type LivePatchTransport,
  type LiveProjectDoc,
}

const ANTI_400_GORE_RE = /(?:血肉模糊|皮开肉绽|深可见骨|白骨森森|断肢残骸|脑浆|内脏流出)/u

export async function patchLiveEpisodeScript(params: {
  transport: LivePatchTransport
  projectQuery: string
  episodeNumber: number
  findText?: string
  replaceText?: string
  replaceAll?: boolean
  scriptFile?: string
  newTitle?: string
  workDir?: string
  force?: boolean
}) {
  const { projectId, projectTitle, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber,
  )
  const liveScript = episode.script?.trim() || episode.confirmedScript?.trim() || ''
  let nextScript: string

  if (params.findText !== undefined) {
    nextScript = applyExactFindReplace(
      liveScript,
      params.findText,
      params.replaceText ?? '',
      Boolean(params.replaceAll),
      `第 ${params.episodeNumber} 集线上实时剧本`,
    )
  } else if (params.scriptFile) {
    const incoming = fs.readFileSync(path.resolve(params.scriptFile), 'utf8').trim()
    if (!incoming) throw new Error('传入的 --script-file 内容为空')
    if (params.workDir && !params.force) {
      const epFile = `ep${String(params.episodeNumber).padStart(3, '0')}.md`
      const baselinePath = path.join(params.workDir, 'scripts-live', epFile)
      if (fs.existsSync(baselinePath)) {
        const baseline = fs.readFileSync(baselinePath, 'utf8').trim()
        const norm = (s: string) => s.replace(/\r\n/gu, '\n').trim()
        if (liveScript && norm(liveScript) !== norm(baseline) && norm(liveScript) !== norm(incoming)) {
          fs.writeFileSync(baselinePath, `${liveScript}\n`, 'utf8')
          throw new Error(
            `检测到第 ${params.episodeNumber} 集剧本在网页端已被手动修改！已将网页最新版保存至 ${baselinePath}，请先合并网页手改内容（或优先用 --find/--replace 局部替换，确需整集覆盖再加 --force）`,
          )
        }
      }
    }
    nextScript = incoming
  } else {
    throw new Error('patch-script 需要提供 (--find "<原文本>" --replace "<新文本>") 或 --script-file <剧本文件>')
  }

  const fields: Record<string, unknown> = {
    script: nextScript,
    confirmedScript: nextScript,
  }
  if (params.newTitle?.trim()) fields.title = params.newTitle.trim()

  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    loadedEpisodeIds: [episode.id],
    changes: [{ target: 'episode', id: episode.id, fields }],
  })

  if (params.workDir) {
    const liveDir = path.join(params.workDir, 'scripts-live')
    fs.mkdirSync(liveDir, { recursive: true })
    const epFile = `ep${String(params.episodeNumber).padStart(3, '0')}.md`
    fs.writeFileSync(path.join(liveDir, epFile), `${nextScript}\n`, 'utf8')
  }

  return {
    ok: true,
    mode: 'patch-script',
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    preservedCards: (episode.cards || []).length,
    preservedVideos: (episode.cards || []).filter(c => cardHasLiveVideo(c)).length,
    scriptChars: nextScript.length,
  }
}

export async function patchLiveAsset(params: {
  transport: LivePatchTransport
  projectQuery: string
  assetName: string
  kind?: string
  findText?: string
  replaceText?: string
  replaceAll?: boolean
  prompt?: string
  promptFile?: string
  voiceDescription?: string
}) {
  const { projectId, summary } = await resolveProjectAndSummary(params.transport, params.projectQuery)
  const key = normalizeLookupKey(params.assetName)
  const candidates = summary.assets.filter((a) => {
    if (params.kind && a.kind !== params.kind) return false
    return normalizeLookupKey(a.name || '') === key
      || (typeof a.assetIdentity === 'string' && normalizeLookupKey(a.assetIdentity) === key)
  })
  if (candidates.length === 0) {
    throw new Error(`项目《${summary.title}》中未找到资产「${params.assetName}」`)
  }
  if (candidates.length > 1) {
    throw new Error(`资产名「${params.assetName}」匹配到多项（${candidates.map(c => `${c.kind}:${c.name}`).join(', ')}），请加 --kind 指定分类`)
  }
  const asset = candidates[0]!

  let nextPrompt: string | undefined
  if (params.findText !== undefined) {
    nextPrompt = applyExactFindReplace(
      asset.imagePrompt || '',
      params.findText,
      params.replaceText ?? '',
      Boolean(params.replaceAll),
      `资产「${asset.name}」线上实时提示词`,
    )
  } else if (params.promptFile) {
    nextPrompt = fs.readFileSync(path.resolve(params.promptFile), 'utf8').trim()
  } else if (params.prompt !== undefined) {
    nextPrompt = params.prompt.trim()
  }

  if (nextPrompt !== undefined && ANTI_400_GORE_RE.test(nextPrompt)) {
    throw new Error(`资产「${asset.name}」提示词包含易触发 API 400 拦截的重度血腥词，请改为温和暗色痕迹描述`)
  }

  const fields: Record<string, unknown> = {}
  if (nextPrompt !== undefined) fields.imagePrompt = nextPrompt
  if (params.voiceDescription?.trim()) fields.voiceDescription = { text: params.voiceDescription.trim() }
  if (Object.keys(fields).length === 0) {
    throw new Error('patch-asset 需要提供 (--find/--replace | --prompt | --prompt-file | --voice)')
  }

  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    changes: [{ target: 'asset', id: asset.id, fields }],
  })

  return {
    ok: true,
    mode: 'patch-asset',
    projectId,
    projectTitle: summary.title,
    assetId: asset.id,
    assetName: asset.name,
    kind: asset.kind,
    preservedExistingImage: Boolean(asset.image?.trim()),
    preservedExistingVoice: Boolean(asset.voiceAudio?.url),
    updatedFields: Object.keys(fields),
  }
}

function collectMentionedAssetIds(text: string, assets: readonly LiveAssetRow[]): string[] {
  const matched: string[] = []
  const sorted = [...assets]
    .filter(a => a.kind !== 'audio' && a.name?.trim())
    .sort((a, b) => b.name.length - a.name.length)
  for (const a of sorted) {
    if (text.includes(`@${a.name}`)) matched.push(a.id)
  }
  return matched
}

export async function patchLiveStoryboardCard(params: {
  transport: LivePatchTransport
  projectQuery: string
  episodeNumber: number
  segmentRef: string
  findText?: string
  replaceText?: string
  replaceAll?: boolean
  prompt?: string
  promptFile?: string
  newTitle?: string
  newDuration?: number
  newSummary?: string
  allowVideoCard?: boolean
  lockDialogue?: boolean
}) {
  const { projectId, projectTitle, assets, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber,
  )
  const cards = episode.cards || []
  if (cards.length === 0) {
    throw new Error(`第 ${params.episodeNumber} 集当前尚无任何分镜段，请先用 push-pack 导入该集初始分镜`)
  }

  const segTrim = params.segmentRef.trim()
  const targetIdx = /^\d+$/u.test(segTrim)
    ? Number.parseInt(segTrim, 10) - 1
    : cards.findIndex(c => c.id === segTrim)
  const card = cards[targetIdx]
  if (!card) {
    throw new Error(`第 ${params.episodeNumber} 集未找到目标分镜段「${segTrim}」（该集共 ${cards.length} 段，段号范围 1..${cards.length}）`)
  }

  const hasVideo = cardHasLiveVideo(card)
  if (hasVideo && !params.allowVideoCard) {
    throw new Error(
      `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段「${card.title || card.id}」已有生成视频（${card.videoUrl || '历史版本'}）！为防误改段号已拦截；若确实要修改本段提示词请加 --allow-video-card（原视频 URL 与历史版本仍会完整保留）`,
    )
  }

  const fields: Record<string, unknown> = {}
  const unset: string[] = []
  let effectiveTextForAssets = ''

  if (params.findText !== undefined) {
    const rep = params.replaceText ?? ''
    const all = Boolean(params.replaceAll)
    const inFinal = Boolean(card.finalPromptEdit?.text && card.finalPromptEdit.text.includes(params.findText))
    const inFormal = Boolean((card.prompt || '').includes(params.findText))
    if (!inFinal && !inFormal) {
      applyExactFindReplace(
        card.finalPromptEdit?.text ?? card.prompt ?? '',
        params.findText,
        rep,
        all,
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段线上实时分镜`,
      )
    }
    if (inFinal && card.finalPromptEdit) {
      const nextFinal = applyExactFindReplace(card.finalPromptEdit.text, params.findText, rep, all, '视频提示词(finalPromptEdit)')
      fields.finalPromptEdit = { ...card.finalPromptEdit, text: nextFinal }
      effectiveTextForAssets = nextFinal
    }
    if (inFormal) {
      const nextFormal = applyExactFindReplace(card.prompt || '', params.findText, rep, all, '正式分镜(prompt)')
      fields.prompt = nextFormal
      if (!effectiveTextForAssets) effectiveTextForAssets = nextFormal
    }
  } else if (params.promptFile || params.prompt !== undefined) {
    const fullPrompt = params.promptFile
      ? fs.readFileSync(path.resolve(params.promptFile), 'utf8').trim()
      : params.prompt!.trim()
    if (!fullPrompt) throw new Error('分镜提示词不能为空')
    fields.prompt = fullPrompt
    fields.preservePromptFormat = true
    effectiveTextForAssets = fullPrompt
    if (card.finalPromptEdit) unset.push('finalPromptEdit')
  }

  if (effectiveTextForAssets) {
    if (params.lockDialogue) {
      const prevEffective = card.finalPromptEdit?.text ?? card.prompt ?? ''
      assertZeroDialogueMutationBetweenPrompts(
        prevEffective,
        effectiveTextForAssets,
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段`,
      )
    }
    if (ANTI_400_GORE_RE.test(effectiveTextForAssets)) {
      throw new Error(`第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段包含易触发 API 400 的重度血腥词，请改为温和暗色伤痕描述`)
    }
    const gates = resolveFolderQaGatesConfig()
    const effDur = params.newDuration ?? Number(card.duration) ?? 15
    const minPromptChars = Math.max(120, Math.round(effDur * 14))
    if (gates.antiLaziness && effectiveTextForAssets.length < minPromptChars) {
      throw new Error(
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段（${effDur}s）修改后仅 ${effectiveTextForAssets.length} 字（低于防偷懒下限 ${minPromptChars} 字），禁止简化缩水`,
      )
    }
    const shots = parseStoryboardShotSlices(effectiveTextForAssets)
    if (gates.antiLaziness && effDur >= 8 && shots.length > 0 && shots.length < Math.max(2, Math.floor(effDur / 6.5))) {
      throw new Error(
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段（${effDur}s）仅 ${shots.length} 镜，低于防偷懒镜头数下限`,
      )
    }
    const knownScenesNorm = new Set(
      assets
        .filter(a => a.kind === 'scene' && a.name?.trim())
        .map(a => a.name.trim().normalize('NFKC').replace(/[\s\-－＿·・]+/gu, '_').toLowerCase()),
    )
    const segLabel = `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段`
    const spatialErrors = (gates.spatialBlockingAnchor || gates.forbidVagueBlocking)
      ? validateSegmentSpatialBlocking({
          segLabel,
          prompt: effectiveTextForAssets,
          shots,
          checkSpatialAnchor: gates.spatialBlockingAnchor,
          checkVagueCliche: gates.forbidVagueBlocking,
        })
      : []
    const nextCard = targetIdx + 1 < cards.length ? cards[targetIdx + 1] : undefined
    const tailErrors = gates.tailOneSecondContinuity
      ? validateSameSceneTailRuleBetweenSegments({
          curLabel: segLabel,
          curDuration: effDur,
          curPrompt: effectiveTextForAssets,
          nextLabel: nextCard ? `第 ${params.episodeNumber} 集第 ${targetIdx + 2} 段` : undefined,
          nextPrompt: nextCard ? (nextCard.finalPromptEdit?.text ?? nextCard.prompt ?? '') : undefined,
          knownScenesNorm,
        })
      : []
    const combinedGateErrors = [...spatialErrors, ...tailErrors]
    if (combinedGateErrors.length > 0) {
      throw new Error(`分镜空间站位与段尾连戏门禁拦截：\n- ${combinedGateErrors.join('\n- ')}`)
    }
    const mentionedIds = collectMentionedAssetIds(effectiveTextForAssets, assets)
    fields.assetIds = [...new Set([...(card.assetIds || []), ...mentionedIds])]
  }
  if (params.newTitle?.trim()) fields.title = params.newTitle.trim()
  if (params.newSummary?.trim()) fields.summary = params.newSummary.trim()
  if (params.newDuration !== undefined && Number.isFinite(params.newDuration) && params.newDuration > 0) {
    if (params.newDuration < 4 || params.newDuration > 30) {
      throw new Error(`单段分镜时长须在 4–30 秒之间，当前传入：${params.newDuration}`)
    }
    fields.duration = params.newDuration
  }

  if (Object.keys(fields).length === 0 && unset.length === 0) {
    throw new Error('patch-card 需要提供 (--find/--replace | --prompt | --prompt-file | --title | --duration | --summary)')
  }

  const changes: Array<Record<string, unknown>> = [{
    target: 'card',
    episodeId: episode.id,
    id: card.id,
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(unset.length ? { unset } : {}),
  }]

  // Keep structured `shots` synchronized when rewriting a preservePromptFormat card
  // so legacy multi-shot durations (e.g. 7 shots = 22.8s) never linger after patching to 30s.
  if (fields.preservePromptFormat === true && typeof fields.prompt === 'string') {
    const syncDuration = typeof fields.duration === 'number'
      ? fields.duration
      : (Number.isFinite(Number(card.duration)) && Number(card.duration) > 0 ? Number(card.duration) : 30)
    const existingShots = Array.isArray((card as any).shots) ? (card as any).shots as Array<{ id?: string }> : []
    if (existingShots.length > 0 && existingShots[0]?.id) {
      changes.push({
        target: 'shot',
        episodeId: episode.id,
        cardId: card.id,
        id: existingShots[0].id,
        fields: {
          duration: syncDuration,
          camera: '—',
          action: fields.prompt,
          dialogue: '',
        },
      })
      for (const extra of existingShots.slice(1)) {
        if (extra?.id) {
          changes.push({
            target: 'shot',
            episodeId: episode.id,
            cardId: card.id,
            id: extra.id,
            remove: true,
          })
        }
      }
    } else {
      const newShotId = randomUUID()
      changes.push({
        target: 'shot',
        episodeId: episode.id,
        cardId: card.id,
        id: newShotId,
        value: {
          id: newShotId,
          duration: syncDuration,
          camera: '—',
          action: fields.prompt,
          dialogue: '',
        },
      })
    }
  }

  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    loadedEpisodeIds: [episode.id],
    changes,
  })

  const untouchedVideoSegments = cards
    .map((c, i) => ({ seg: i + 1, hasVideo: cardHasLiveVideo(c) }))
    .filter((x, i) => i !== targetIdx && x.hasVideo)
    .map(x => x.seg)

  return {
    ok: true,
    mode: 'patch-card',
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    patchedSegment: targetIdx + 1,
    cardId: card.id,
    targetCardKeptVideo: hasVideo,
    untouchedSegmentsCount: cards.length - 1,
    untouchedVideoSegments,
    updatedFields: Object.keys(fields),
    ...(unset.length ? { clearedFields: unset } : {}),
  }
}

export async function dispatchLivePatchCliCommand(params: {
  cmd: string
  getTransport: () => Promise<LivePatchTransport>
  defaultStudioDir: (dramaName: string) => string
  str: (k: string, fallback?: string) => string | undefined
  num: (k: string) => number | undefined
  bool: (k: string) => boolean
}): Promise<boolean> {
  const { cmd, getTransport, defaultStudioDir, str, num, bool } = params
  if (cmd === 'verify-blocking-fix') {
    const beforePath = str('before'); const afterPath = str('after')
    if (!beforePath || !afterPath) {
      throw new Error('用法：verify-blocking-fix --before <修前分镜初稿> --after <子Agent修穿帮后分镜稿>')
    }
    console.log(JSON.stringify(verifyBlockingFixFiles({ beforePath, afterPath }), null, 2))
    return true
  }
  if (cmd === 'inspect-episode') {
    const proj = str('project'); const ep = num('episode')
    if (!proj || !ep) throw new Error('用法：inspect-episode --project <id或剧名> --episode <集号> [--out <json路径>]')
    console.log(JSON.stringify(await inspectLiveEpisode({
      transport: await getTransport(), projectQuery: proj, episodeNumber: ep, outPath: str('out'),
    }), null, 2))
    return true
  }
  if (cmd === 'patch-script') {
    const proj = str('project'); const ep = num('episode')
    if (!proj || !ep) throw new Error('用法：patch-script --project <id或剧名> --episode <集号> (--find "<原句>" --replace "<新句>" [--replace-all] | --script-file <ep.md> [--force]) [--title "<新标题>"]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(proj)
    console.log(JSON.stringify(await patchLiveEpisodeScript({
      transport: await getTransport(), projectQuery: proj, episodeNumber: ep,
      findText: str('find'), replaceText: str('replace'), replaceAll: bool('replace-all'),
      scriptFile: str('script-file'), newTitle: str('title'), workDir, force: bool('force'),
    }), null, 2))
    return true
  }
  if (cmd === 'patch-asset') {
    const proj = str('project'); const assetName = str('name') || str('asset')
    if (!proj || !assetName) throw new Error('用法：patch-asset --project <id或剧名> --name <资产名> [--kind <分类>] (--find "<原词>" --replace "<新词>" | --prompt "<完整词>" | --prompt-file <file>) [--voice "<音色>"]')
    console.log(JSON.stringify(await patchLiveAsset({
      transport: await getTransport(), projectQuery: proj, assetName, kind: str('kind'),
      findText: str('find'), replaceText: str('replace'), replaceAll: bool('replace-all'),
      prompt: str('prompt'), promptFile: str('prompt-file'), voiceDescription: str('voice'),
    }), null, 2))
    return true
  }
  if (cmd === 'patch-card') {
    const proj = str('project'); const ep = num('episode'); const seg = str('segment') || str('card')
    if (!proj || !ep || !seg) throw new Error('用法：patch-card --project <id或剧名> --episode <集号> --segment <段号1..N或cardId> (--find "<原词>" --replace "<新词>" | --prompt "<完整词>" | --prompt-file <file>) [--duration <秒>] [--title "<标题>"] [--lock-dialogue] [--allow-video-card]')
    console.log(JSON.stringify(await patchLiveStoryboardCard({
      transport: await getTransport(), projectQuery: proj, episodeNumber: ep, segmentRef: seg,
      findText: str('find'), replaceText: str('replace'), replaceAll: bool('replace-all'),
      prompt: str('prompt'), promptFile: str('prompt-file'),
      newTitle: str('title'), newDuration: num('duration'), newSummary: str('summary'),
      allowVideoCard: bool('allow-video-card'),
      lockDialogue: bool('lock-dialogue'),
    }), null, 2))
    return true
  }
  return false
}
