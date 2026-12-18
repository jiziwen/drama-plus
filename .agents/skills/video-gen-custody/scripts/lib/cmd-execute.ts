import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scriptVideoReferenceSettings, type ScriptVideoFrameChoice, type ScriptVideoReferenceSettings } from '../../../../../backend/src/services/script-video-reference-settings.js'
import { validateScriptVideoChanges, type ScriptVideoChange } from '../../../../../backend/src/services/script-video-sync.js'
import { buildJimengAccountPool, isTransientJimengError, pickNextAccount } from './accounts.js'
import type { DramaClient } from './client.js'
import { cmdGate } from './cmd-inspect.js'
import { generateContactSheet } from './contact-sheet.js'
import { assertFrameChoice, readFrameManifest } from './frame-candidates.js'
import { isAudioDurationLimitError, submitCardWithAudioFallback } from './voice-fallback.js'
import type { DirectorPatchFile, EpisodeCard } from './types.js'

function isCardProtected(card: EpisodeCard, activeCardIds: ReadonlySet<string>, allowRedraw: ReadonlySet<string>): string | null {
  if (activeCardIds.has(card.id)) return '正在生成或排队中'
  if ((card.status === 'ready' || Boolean(card.videoUrl)) && !allowRedraw.has(card.id)) return '已完成成片（未授权重抽）'
  return null
}

export async function cmdApply(
  client: DramaClient,
  opts: {
    workDir: string
    patchFile?: string
    criticFile?: string
    allowRedraw?: string[]
    forceRevision?: boolean
    dryRun?: boolean
  },
) {
  const gate = cmdGate({ workDir: opts.workDir, patchFile: opts.patchFile, criticFile: opts.criticFile })
  if (!gate.passed) {
    throw new Error(`6 重硬门禁未通过（${gate.errorCount} 项阻断错误），严禁写回。请查看 ${path.join(opts.workDir, 'gate-report.json')}`)
  }

  const patchPath = opts.patchFile || path.join(opts.workDir, 'director-patch.json')
  const patch = JSON.parse(readFileSync(patchPath, 'utf8')) as DirectorPatchFile
  const allowRedraw = new Set(opts.allowRedraw ?? [])

  const [latest, activity] = await Promise.all([
    client.getEpisode(patch.projectId, patch.episodeId),
    client.getEpisodeActivity(patch.projectId, patch.episodeId),
  ])
  if (!opts.forceRevision && latest.episodeRevision !== patch.expectedEpisodeRevision) {
    throw new Error(
      `防撞车拦截：本集线上 episodeRevision 已变为 ${latest.episodeRevision}（本地拉取时为 ${patch.expectedEpisodeRevision}），疑似另一台设备正在修改本集！`,
    )
  }

  const activeSet = new Set([...activity.activeCardIds, ...activity.queuedCardIds])
  const changes: ScriptVideoChange[] = []
  const skipped: Array<{ cardId: string; reason: string }> = []

  for (const item of patch.cards) {
    const liveCard = latest.episode.cards.find(c => c.id === item.cardId)
    if (!liveCard) {
      skipped.push({ cardId: item.cardId, reason: '线上未找到该分段' })
      continue
    }
    const blocked = isCardProtected(liveCard, activeSet, allowRedraw)
    if (blocked) {
      skipped.push({ cardId: item.cardId, reason: blocked })
      continue
    }
    if (liveCard.prompt === item.prompt) {
      skipped.push({ cardId: item.cardId, reason: '内容无变化' })
      continue
    }
    changes.push({
      target: 'card',
      episodeId: patch.episodeId,
      id: item.cardId,
      fields: { prompt: item.prompt, promptNeedsSync: false },
    })
  }

  if (patch.confirmedScript !== undefined && patch.confirmedScript !== latest.episode.confirmedScript) {
    changes.push({
      target: 'episode',
      id: patch.episodeId,
      fields: { confirmedScript: patch.confirmedScript },
    })
  }

  validateScriptVideoChanges(changes)
  if (opts.dryRun || changes.length === 0) {
    return { dryRun: Boolean(opts.dryRun), appliedChanges: changes.length, skipped, episodeRevision: latest.episodeRevision }
  }

  const res = await client.applyChanges(patch.projectId, {
    clientId: `custody_${randomUUID().replaceAll('-', '').slice(0, 14)}`,
    sequence: 1,
    changes,
    loadedEpisodeIds: [patch.episodeId],
  })
  return {
    dryRun: false,
    appliedChanges: changes.length,
    skipped,
    newProjectRevision: res.revision,
    updatedCardVersions: res.episodes[0]?.cards.map(c => ({ cardId: c.id, version: c.version, status: c.status })) ?? [],
  }
}

export async function cmdSubmit(
  client: DramaClient,
  opts: {
    projectId: string
    episodeId: string
    cardIds: string[]
    model?: string
    resolution?: string
    aspectRatio?: string
    allowedAccounts?: string[]
    disabledAccounts?: string[]
    preferredConfigId?: number
    allowRedraw?: string[]
    audioFallback?: boolean
    dryRun?: boolean
  },
) {
  const model = opts.model || 'jimeng-seedance-2.5'
  const resolution = opts.resolution || '480p'
  const aspectRatio = opts.aspectRatio || '16:9'
  const allowRedraw = new Set(opts.allowRedraw ?? [])

  const [latest, activity, aiConfigs, board] = await Promise.all([
    client.getEpisode(opts.projectId, opts.episodeId),
    client.getEpisodeActivity(opts.projectId, opts.episodeId),
    client.getAiConfigs(),
    client.getActiveTasksBoard().catch(() => null),
  ])
  const activeSet = new Set([...activity.activeCardIds, ...activity.queuedCardIds])
  const pool = buildJimengAccountPool({
    aiConfigs,
    activeTasksBoard: board,
    requiredModel: model,
    allowedNames: opts.allowedAccounts,
    disabledNames: opts.disabledAccounts,
  })
  if (!pool.length) {
    throw new Error('未找到可用的即梦 480P 主力账号（已排除 即梦积分-2）')
  }

  const results: Array<Record<string, unknown>> = []
  for (const cardId of opts.cardIds) {
    const card = latest.episode.cards.find(c => c.id === cardId)
    if (!card) {
      results.push({ cardId, status: 'skipped', reason: '分镜不存在' })
      continue
    }
    const blocked = isCardProtected(card, activeSet, allowRedraw)
    if (blocked) {
      results.push({ cardId, status: 'skipped', reason: blocked })
      continue
    }

    const triedConfigs = new Set<number>()
    let submitted = false
    let lastError = ''

    while (triedConfigs.size < pool.length) {
      const account = pickNextAccount(pool, triedConfigs, triedConfigs.size === 0 ? opts.preferredConfigId : undefined)
      if (!account) break
      triedConfigs.add(account.configId)

      // Pre-flight check with server final-prompt (verifies exact audio <= 30s & assets)
      const preview = await client.previewFinalPrompt(opts.projectId, opts.episodeId, {
        cardId,
        cardVersion: card.version,
        configId: account.configId,
        model,
        aspectRatio,
        resolution,
      })
      const fatalWarning = (preview.warnings || []).find(w => /超过\s*30\s*秒|配额|超出|缺少角色参考音频/u.test(w))
      if (fatalWarning) {
        lastError = `最终提示词预检拦截: ${fatalWarning}`
        break
      }
      if (opts.dryRun) {
        results.push({
          cardId,
          status: 'dry_run_ok',
          account: account.name,
          configId: account.configId,
          images: preview.images?.length ?? 0,
          voices: preview.voices?.length ?? 0,
          warnings: preview.warnings ?? [],
        })
        submitted = true
        break
      }

      try {
        const res = await client.submitCardVideo(opts.projectId, opts.episodeId, cardId, {
          expectedCardVersion: card.version,
          configId: account.configId,
          model,
          aspectRatio,
          resolution,
          requestId: `custody_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
        })
        account.activeJobs += 1
        account.freeSlots = Math.max(0, account.maxSlots - account.activeJobs)
        results.push({ cardId, status: 'submitted', account: account.name, configId: account.configId, response: res })
        submitted = true
        break
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (opts.audioFallback && isAudioDurationLimitError(msg)) {
          try {
            const fb = await submitCardWithAudioFallback({
              client,
              projectId: opts.projectId,
              episodeId: opts.episodeId,
              card,
              submitFn: latestVer => client.submitCardVideo(opts.projectId, opts.episodeId, cardId, {
                expectedCardVersion: latestVer,
                configId: account.configId,
                model,
                aspectRatio,
                resolution,
                requestId: `custody_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
              }),
            })
            account.activeJobs += 1
            account.freeSlots = Math.max(0, account.maxSlots - account.activeJobs)
            results.push({
              cardId,
              status: 'submitted',
              account: account.name,
              configId: account.configId,
              audioFallbackDowngraded: fb.downgradedNames,
              response: fb.response,
            })
            submitted = true
            break
          } catch (fbErr) {
            lastError = `[${account.name}] ${fbErr instanceof Error ? fbErr.message : String(fbErr)}`
            if (!isTransientJimengError(lastError)) break
            continue
          }
        }
        lastError = `[${account.name}] ${msg}`
        // Transient error: fail over to another active account WITHOUT banning this account.
        if (!isTransientJimengError(msg)) break
      }
    }

    if (!submitted) {
      results.push({ cardId, status: 'failed', error: lastError || '提交失败' })
    }
  }

  return { model, resolution, aspectRatio, results }
}

export async function cmdStatus(
  client: DramaClient,
  opts: { projectId: string; episodeId: string },
) {
  const [epRes, actRes, statusRes] = await Promise.all([
    client.getEpisode(opts.projectId, opts.episodeId),
    client.getEpisodeActivity(opts.projectId, opts.episodeId),
    client.getEpisodeVideoStatus(opts.projectId, opts.episodeId).catch(() => ({ tasks: [] })),
  ])
  const activeSet = new Set(actRes.activeCardIds)
  const queuedSet = new Set(actRes.queuedCardIds)
  const latestTaskByCard = new Map<string, { status?: string; error?: string; taskId?: number }>()
  for (const t of statusRes.tasks || []) {
    if (!t.cardId) continue
    latestTaskByCard.set(t.cardId, { status: t.status, error: t.error, taskId: t.taskId })
  }
  const cards = epRes.episode.cards.map((c, idx) => {
    const active = activeSet.has(c.id)
    const queued = queuedSet.has(c.id)
    const ready = Boolean(c.videoUrl) && c.status === 'ready' && !active && !queued
    const task = latestTaskByCard.get(c.id)
    const state = active ? 'running' : queued ? 'queued' : ready ? 'ready' : (task?.status === 'failed' ? 'failed' : (c.status || 'pending'))
    return {
      cardId: c.id,
      index: idx + 1,
      title: c.title || `第${idx + 1}段`,
      version: c.version,
      state,
      ready,
      active,
      queued,
      videoUrl: c.videoUrl || null,
      lastError: task?.error || null,
      taskId: task?.taskId ?? null,
      referenceFrameSettings: c.referenceFrameSettings ?? null,
    }
  })
  return {
    episodeId: epRes.episode.id,
    episodeNumber: epRes.episode.number ?? null,
    episodeRevision: epRes.episodeRevision,
    total: cards.length,
    readyCount: cards.filter(c => c.ready).length,
    activeCount: cards.filter(c => c.active || c.queued).length,
    pendingCount: cards.filter(c => !c.ready && !c.active && !c.queued).length,
    cards,
  }
}

export async function cmdPoll(
  client: DramaClient,
  opts: { projectId: string; episodeId: string; cardIds: string[]; intervalSec?: number; timeoutSec?: number },
) {
  const intervalMs = Math.max(5, opts.intervalSec ?? 20) * 1000
  const deadline = Date.now() + Math.max(30, opts.timeoutSec ?? 600) * 1000
  const targetSet = new Set(opts.cardIds)

  while (true) {
    const [epRes, actRes] = await Promise.all([
      client.getEpisode(opts.projectId, opts.episodeId),
      client.getEpisodeActivity(opts.projectId, opts.episodeId),
    ])
    const activeSet = new Set([...actRes.activeCardIds, ...actRes.queuedCardIds])
    const states = opts.cardIds.map(cardId => {
      const card = epRes.episode.cards.find(c => c.id === cardId)
      const active = activeSet.has(cardId)
      const done = Boolean(card?.videoUrl) && card?.status === 'ready' && !active
      return {
        cardId,
        status: active ? 'running' : done ? 'ready' : (card?.status || 'unknown'),
        videoUrl: card?.videoUrl || null,
      }
    })
    const stillRunning = states.some(s => s.status === 'running')
    const allReady = states.every(s => s.status === 'ready')
    if (allReady || !stillRunning || Date.now() >= deadline) {
      return {
        allReady,
        timedOut: stillRunning && Date.now() >= deadline,
        targetCount: targetSet.size,
        states,
      }
    }
    await delay(intervalMs)
  }
}

export async function cmdSheet(
  client: DramaClient | null,
  opts: {
    videoPath?: string
    projectId?: string
    episodeId?: string
    cardId?: string
    outDir: string
    mode?: 'tail' | 'style'
  },
) {
  let localVideo = opts.videoPath
  let sourceVideoUrl: string | undefined
  if (!localVideo) {
    if (!client || !opts.projectId || !opts.episodeId || !opts.cardId) {
      throw new Error('请提供 --video <本地视频路径> 或 --project-id + --episode-id + --card-id')
    }
    const ep = await client.getEpisode(opts.projectId, opts.episodeId)
    const card = ep.episode.cards.find(c => c.id === opts.cardId)
    if (!card?.videoUrl) throw new Error(`分段 ${opts.cardId} 尚未产出成片 videoUrl`)
    sourceVideoUrl = card.videoUrl
    localVideo = path.join(opts.outDir, `${opts.cardId}.mp4`)
    await client.downloadFile(card.videoUrl, localVideo)
  }

  const mode = opts.mode || 'tail'
  const outSheetPath = path.join(opts.outDir, `${opts.cardId || 'frame'}-${mode}-sheet.jpg`)
  const result = await generateContactSheet({ videoPath: localVideo, outSheetPath, mode })
  const manifestPath = path.join(opts.outDir, `${opts.cardId || 'frame'}-${mode}-sheet.json`)
  const manifest = { ...result, sourceCardId: opts.cardId, sourceEpisodeId: opts.episodeId, sourceVideoUrl, manifestPath }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return manifest
}

export async function cmdLockFrame(
  client: DramaClient,
  opts: {
    projectId: string
    episodeId: string
    cardId: string
    tailOff?: boolean
    tailSourceCardId?: string
    tailSourceEpisodeId?: string
    tailSeconds?: number
    styleShot?: number
    styleOff?: boolean
    styleSourceCardId?: string
    styleSourceEpisodeId?: string
    styleSeconds?: number
    /** Contact-sheet manifests: when given, the chosen second must be one of their candidates. */
    tailManifestPath?: string
    styleManifestPath?: string
  },
) {
  if (!opts.tailOff && opts.tailSourceCardId && opts.tailSeconds !== undefined) {
    assertFrameChoice('tail', opts.tailSourceCardId, opts.tailSeconds,
      opts.tailManifestPath ? readFrameManifest(opts.tailManifestPath) : undefined)
  }
  if (opts.styleShot !== undefined && !opts.styleOff && opts.styleSourceCardId && opts.styleSeconds !== undefined) {
    assertFrameChoice('style', opts.styleSourceCardId, opts.styleSeconds,
      opts.styleManifestPath ? readFrameManifest(opts.styleManifestPath) : undefined)
  }
  const epRes = await client.getEpisode(opts.projectId, opts.episodeId)
  const targetCard = epRes.episode.cards.find(c => c.id === opts.cardId)
  if (!targetCard) throw new Error(`未找到目标分段: ${opts.cardId}`)

  const resolveVideoUrl = async (sourceCardId: string, sourceEpisodeId?: string): Promise<string> => {
    const srcEpId = sourceEpisodeId || opts.episodeId
    const srcEp = srcEpId === opts.episodeId ? epRes.episode : (await client.getEpisode(opts.projectId, srcEpId)).episode
    const srcCard = srcEp.cards.find(c => c.id === sourceCardId)
    if (!srcCard?.videoUrl) throw new Error(`参考源分段 ${sourceCardId} 尚无可用成片 videoUrl`)
    return srcCard.videoUrl
  }

  const nextSettings: ScriptVideoReferenceSettings = {
    ...(targetCard.referenceFrameSettings?.tail ? { tail: targetCard.referenceFrameSettings.tail } : {}),
    ...(targetCard.referenceFrameSettings?.lighting ? { lighting: { ...targetCard.referenceFrameSettings.lighting } } : {}),
  }

  if (opts.tailOff) {
    nextSettings.tail = { mode: 'off' }
  } else if (opts.tailSourceCardId && opts.tailSeconds !== undefined) {
    const videoUrl = await resolveVideoUrl(opts.tailSourceCardId, opts.tailSourceEpisodeId)
    nextSettings.tail = {
      mode: 'manual',
      videoUrl,
      seconds: Number(opts.tailSeconds.toFixed(3)),
      sourceCardId: opts.tailSourceCardId,
      ...(opts.tailSourceEpisodeId && { sourceEpisodeId: opts.tailSourceEpisodeId }),
    }
  }

  if (opts.styleShot !== undefined) {
    const shotKey = String(opts.styleShot)
    const lighting: Record<string, ScriptVideoFrameChoice> = { ...(nextSettings.lighting || {}) }
    if (opts.styleOff) {
      lighting[shotKey] = { mode: 'off' }
    } else if (opts.styleSourceCardId && opts.styleSeconds !== undefined) {
      const videoUrl = await resolveVideoUrl(opts.styleSourceCardId, opts.styleSourceEpisodeId)
      lighting[shotKey] = {
        mode: 'manual',
        videoUrl,
        seconds: Number(opts.styleSeconds.toFixed(3)),
        sourceCardId: opts.styleSourceCardId,
        ...(opts.styleSourceEpisodeId && { sourceEpisodeId: opts.styleSourceEpisodeId }),
      }
    }
    nextSettings.lighting = lighting
  }

  const validated = scriptVideoReferenceSettings(nextSettings)
  const changes: ScriptVideoChange[] = [{
    target: 'card',
    episodeId: opts.episodeId,
    id: opts.cardId,
    fields: { referenceFrameSettings: validated },
  }]
  validateScriptVideoChanges(changes)

  const res = await client.applyChanges(opts.projectId, {
    clientId: `custody_${randomUUID().replaceAll('-', '').slice(0, 14)}`,
    sequence: 1,
    changes,
    loadedEpisodeIds: [opts.episodeId],
  })
  const updatedCard = res.episodes[0]?.cards.find(c => c.id === opts.cardId)
  return {
    cardId: opts.cardId,
    cardVersion: updatedCard?.version ?? targetCard.version,
    referenceFrameSettings: validated,
  }
}
