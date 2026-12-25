import { pendingImageItems } from './active-tasks-image-queue.js'
import { gte, or, inArray, desc } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { canAccessResource, type AccessContext } from './user-access.js'
import { scriptVideoVoiceRequest } from './script-video-voice-generation.js'
import { safeTaskError } from './video-download.js'
import { resolvePositiveIntEnv } from './video-cli-resilience.js'
import type { ScriptVideoJob, ScriptVideoStore } from './script-video-store.js'
import {
  averageOrNull,
  buildScriptVideoRoute,
  formatProviderLabel,
  formatStageLabel,
  parseJsonSafe,
  resolveBoardDateRange,
  safeElapsedSec,
  startOfLocalDayMs,
  storyboardActionTitle,
  type ActiveTaskHistoryItem,
  type ActiveTaskItem,
  type ActiveTaskRecentItem,
  type ActiveTasksBoardQuery,
  type ActiveTasksBoardRangePreset,
  type ActiveTasksBoardSnapshot,
  type ActiveTaskType,
} from './active-tasks-board-types.js'

export type {
  ActiveTaskHistoryItem,
  ActiveTaskItem,
  ActiveTaskRecentItem,
  ActiveTasksBoardQuery,
  ActiveTasksBoardRangePreset,
  ActiveTasksBoardSnapshot,
  ActiveTaskStatus,
  ActiveTaskType,
} from './active-tasks-board-types.js'

const MAX_HISTORY_ITEMS = 500

export async function buildActiveTasksBoard(
  ctx: AccessContext,
  store: ScriptVideoStore,
  query?: ActiveTasksBoardQuery,
): Promise<ActiveTasksBoardSnapshot> {
  const nowMs = Date.now()
  const dayStartMs = startOfLocalDayMs(nowMs)
  const last24hMs = nowMs - 24 * 60 * 60 * 1000
  const recent30mMs = nowMs - 30 * 60 * 1000
  const range = resolveBoardDateRange(query, nowMs)
  const inRange = (ms: number) => ms >= range.startMs && ms <= range.endMs

  const svSnapshot = await store.readActiveTasksSnapshot(range.querySinceIso)

  const accessibleProjectIds = new Set<string>()
  const projectMeta = new Map<string, {
    title: string
    ownerUsername: string | null
    ownerGroupId: string | null
    assetNames: Map<string, string>
  }>()

  for (const row of svSnapshot.projects) {
    if (!canAccessResource(ctx, { ownerUsername: row.owner_username, ownerGroupId: row.owner_group_id })) continue
    accessibleProjectIds.add(row.id)
    const assetsArr = parseJsonSafe<Array<{ id?: string; name?: string }>>(row.assets) ?? []
    const assetNames = new Map<string, string>()
    for (const a of assetsArr) if (a?.id && a?.name) assetNames.set(a.id, a.name)
    projectMeta.set(row.id, {
      title: row.title || '未命名项目',
      ownerUsername: row.owner_username,
      ownerGroupId: row.owner_group_id,
      assetNames,
    })
  }

  const episodeMeta = new Map<string, { number: number; title: string; cards: Map<string, { index: number; title: string }> }>()
  for (const epRow of svSnapshot.episodes) {
    if (!accessibleProjectIds.has(epRow.project_id)) continue
    const doc = parseJsonSafe<{ number?: number; title?: string; cards?: Array<{ id?: string; title?: string }> }>(epRow.document)
    const cards = new Map<string, { index: number; title: string }>()
    ;(doc?.cards ?? []).forEach((c, idx) => {
      if (c?.id) cards.set(c.id, { index: idx + 1, title: c.title || `片段 ${String(idx + 1).padStart(2, '0')}` })
    })
    episodeMeta.set(`${epRow.project_id}:${epRow.id}`, {
      number: typeof doc?.number === 'number' ? doc.number : 1,
      title: doc?.title || '',
      cards,
    })
  }

  const videoJobByTaskId = new Map<number, ScriptVideoJob>()
  const activeVideoCardKeys = new Set<string>()
  const parsedJobs: ScriptVideoJob[] = []
  for (const row of svSnapshot.jobs) {
    if (!accessibleProjectIds.has(row.project_id)) continue
    const job = parseJsonSafe<ScriptVideoJob>(row.document)
    if (!job) continue
    parsedJobs.push(job)
    if (job.action === 'video') {
      if (typeof job.taskId === 'number') videoJobByTaskId.set(job.taskId, job)
      if ((job.status === 'queued' || job.status === 'running') && job.cardId) {
        activeVideoCardKeys.add(`${job.projectId}:${job.episodeId}:${job.cardId}`)
      }
    }
  }

  const sysTasks = db
    .select()
    .from(schema.sysTask)
    .where(or(
      inArray(schema.sysTask.status, ['pending', 'processing']),
      gte(schema.sysTask.updatedAt, range.querySinceIso),
      gte(schema.sysTask.completedAt, range.querySinceIso),
    ))
    .orderBy(desc(schema.sysTask.createdAt))
    .all()

  const dramaIdsNeeded = new Set<number>()
  for (const t of sysTasks) if (typeof t.dramaId === 'number') dramaIdsNeeded.add(t.dramaId)
  const dramaNameById = new Map<number, { title: string; ownerUsername: string | null; ownerGroupId: string | null }>()
  if (dramaIdsNeeded.size) {
    const dramaRows = db
      .select({ id: schema.dramas.id, title: schema.dramas.title, ownerUsername: schema.dramas.ownerUsername, ownerGroupId: schema.dramas.ownerGroupId })
      .from(schema.dramas)
      .where(inArray(schema.dramas.id, [...dramaIdsNeeded]))
      .all()
    for (const d of dramaRows) {
      dramaNameById.set(d.id, { title: d.title || `短剧 #${d.id}`, ownerUsername: d.ownerUsername ?? null, ownerGroupId: d.ownerGroupId ?? null })
    }
  }

  const items: ActiveTaskItem[] = []
  const historyItems: ActiveTaskHistoryItem[] = []
  const recentFinished: ActiveTaskRecentItem[] = []
  const latencyBuckets: Record<'video' | 'image' | 'storyboard' | 'asset', number[]> = { video: [], image: [], storyboard: [], asset: [] }
  const projectTodayDone = new Map<string, number>()
  const projectHistoryStats = new Map<string, { projectId: string | null; title: string; rangeDone: number; rangeFailed: number }>()
  let todayCompleted = 0
  let todayFailed = 0
  let rangeCompleted = 0
  let rangeFailed = 0
  const bumpProjectDone = (projectKey: string) => projectTodayDone.set(projectKey, (projectTodayDone.get(projectKey) ?? 0) + 1)
  const recordHistoryProject = (projectId: string | null, title: string, ok: boolean) => {
    const existing = projectHistoryStats.get(title) ?? { projectId, title, rangeDone: 0, rangeFailed: 0 }
    if (!existing.projectId && projectId) existing.projectId = projectId
    if (ok) existing.rangeDone += 1
    else existing.rangeFailed += 1
    projectHistoryStats.set(title, existing)
  }

  const activeImageRequests = new Set<string>()
  // 1. sys_task (video / image / voice)
  for (const task of sysTasks) {
    const dramaInfo = typeof task.dramaId === 'number' ? dramaNameById.get(task.dramaId) : undefined
    const owner = { ownerUsername: task.ownerUsername ?? dramaInfo?.ownerUsername ?? null, ownerGroupId: task.ownerGroupId ?? dramaInfo?.ownerGroupId ?? null }
    const linkedVideoJob = videoJobByTaskId.get(task.id)
    const paramsObj = parseJsonSafe<{ scriptVideoAsset?: { projectId?: string; assetId?: string; assetName?: string; requestId?: string } }>(task.params)
    const voiceReq = task.type === 'video' ? scriptVideoVoiceRequest(task.params) : undefined

    const svProjectId = linkedVideoJob?.projectId ?? paramsObj?.scriptVideoAsset?.projectId ?? voiceReq?.projectId ?? null
    if (svProjectId) { if (!accessibleProjectIds.has(svProjectId)) continue }
    else if (!canAccessResource(ctx, owner)) continue

    const type: ActiveTaskType = voiceReq ? 'voice' : task.type === 'image' ? 'image' : 'video'
    const svProj = svProjectId ? projectMeta.get(svProjectId) : undefined
    const projectTitle = svProj?.title ?? dramaInfo?.title ?? '独立创作任务'
    const episodeId = linkedVideoJob?.episodeId ?? null
    const cardId = linkedVideoJob?.cardId ?? null
    let episodeLabel = svProj ? '项目资产库' : '创作空间'
    let title = ''

    if (type === 'video' && linkedVideoJob) {
      const ep = episodeMeta.get(`${linkedVideoJob.projectId}:${linkedVideoJob.episodeId}`)
      episodeLabel = ep ? `第 ${ep.number} 集` : '分镜制作'
      const card = linkedVideoJob.cardId ? ep?.cards.get(linkedVideoJob.cardId) : undefined
      title = card ? `片段 ${String(card.index).padStart(2, '0')} · ${card.title}` : `视频生成任务 #${task.id}`
    } else if (type === 'voice' && voiceReq) {
      title = `角色音色 · ${svProj?.assetNames.get(voiceReq.assetId) ?? voiceReq.assetId}`
    } else if (type === 'image' && paramsObj?.scriptVideoAsset) {
      const assetId = paramsObj.scriptVideoAsset.assetId
      const assetName = paramsObj.scriptVideoAsset.assetName ?? (assetId ? svProj?.assetNames.get(assetId) : undefined) ?? `资产图 #${task.id}`
      title = `资产参考图 · ${assetName}`
    } else {
      const snippet = (task.prompt || '').replace(/\s+/gu, ' ').trim().slice(0, 28)
      title = type === 'image' ? (snippet ? `生图 · ${snippet}` : `图片生成 #${task.id}`) : (snippet ? `生视频 · ${snippet}` : `视频生成 #${task.id}`)
    }

    const createdMs = Date.parse(task.createdAt) || nowMs
    const updatedMs = Date.parse(task.completedAt || task.updatedAt) || nowMs
    const status = (task.status || 'processing').toLowerCase()

    if (status === 'pending' || status === 'processing') {
      if (type === 'image' && paramsObj?.scriptVideoAsset?.requestId) activeImageRequests.add(paramsObj.scriptVideoAsset.requestId)
      const elapsedSec = safeElapsedSec(createdMs, nowMs)
      const isQueued = status === 'pending' || task.stage === 'queued'
      items.push({
        id: `sys-${task.id}`, type, title, projectId: svProjectId, projectTitle, episodeLabel, episodeId, cardId,
        status: isQueued ? 'queued' : 'running',
        stage: formatStageLabel(task.stage, isQueued ? '排队等待执行' : '上游生成处理中'),
        provider: formatProviderLabel(task.provider), model: task.model || '默认模型',
        elapsedSec, progress: null, slow: !isQueued && elapsedSec >= (type === 'video' ? 300 : 120),
        upstreamId: task.taskId || `#${task.id}`, startedAt: task.createdAt, owner: owner.ownerUsername || '系统',
        targetRoute: buildScriptVideoRoute(svProjectId, episodeId),
      })
    } else if (status === 'completed' || status === 'failed') {
      const durationSec = safeElapsedSec(createdMs, updatedMs)
      const ok = status === 'completed'
      const finishedAt = task.completedAt || task.updatedAt
      const providerLabel = formatProviderLabel(task.provider)
      const reason = !ok && task.errorMsg ? safeTaskError(task.errorMsg) : undefined
      if (updatedMs >= dayStartMs) {
        if (ok) { todayCompleted += 1; bumpProjectDone(projectTitle) }
        else todayFailed += 1
      }
      if (inRange(updatedMs)) {
        if (ok) rangeCompleted += 1
        else rangeFailed += 1
        recordHistoryProject(svProjectId, projectTitle, ok)
        historyItems.push({
          id: `sys-hist-${task.id}`, type, title, projectId: svProjectId, projectTitle, episodeLabel, episodeId, cardId,
          provider: providerLabel, model: task.model || '默认模型', durationSec, startedAt: task.createdAt, finishedAt, ok,
          ...(reason ? { reason } : {}),
          upstreamId: task.taskId || `#${task.id}`, owner: owner.ownerUsername || '系统',
          targetRoute: buildScriptVideoRoute(svProjectId, episodeId),
        })
      }
      const latencyMatch = range.preset === 'today' ? updatedMs >= last24hMs : inRange(updatedMs)
      if (ok && latencyMatch && (type === 'video' || type === 'image')) latencyBuckets[type].push(durationSec)
      if (updatedMs >= recent30mMs) {
        recentFinished.push({
          id: `sys-fin-${task.id}`, type, title, projectTitle, episodeLabel, provider: providerLabel,
          durationSec, finishedAt, ok,
          ...(reason ? { reason } : {}),
        })
      }
    }
  }

  // 2. script-video jobs (storyboard / pre-sysTask video)
  for (const job of parsedJobs) {
    const proj = projectMeta.get(job.projectId)
    if (!proj) continue
    const ep = episodeMeta.get(`${job.projectId}:${job.episodeId}`)
    const episodeLabel = ep ? `第 ${ep.number} 集` : '分集'
    const card = job.cardId ? ep?.cards.get(job.cardId) : undefined

    if (job.action === 'video') {
      if (typeof job.taskId === 'number') continue
      const createdMs = Date.parse(job.createdAt) || nowMs
      const updatedMs = Date.parse(job.updatedAt) || nowMs
      const videoTitle = card ? `片段 ${String(card.index).padStart(2, '0')} · ${card.title}` : '视频提交准备中'
      if (job.status === 'queued' || job.status === 'running') {
        const elapsedSec = safeElapsedSec(createdMs, nowMs)
        items.push({
          id: `sv-job-${job.id}`, type: 'video',
          title: videoTitle,
          projectId: job.projectId, projectTitle: proj.title, episodeLabel, episodeId: job.episodeId, cardId: job.cardId ?? null,
          status: job.status === 'queued' ? 'queued' : 'running',
          stage: job.status === 'queued'
            ? (job.videoWaitingForCardId ? '排队等待前序同场景出片截尾帧' : '排队等待提交视频任务')
            : '准备参考素材并提交上游',
          provider: formatProviderLabel(job.videoProvider), model: job.videoModel || '默认模型',
          elapsedSec, progress: null, slow: job.status === 'running' && elapsedSec >= 180,
          upstreamId: job.id, startedAt: job.createdAt, owner: proj.ownerUsername || '系统',
          targetRoute: buildScriptVideoRoute(job.projectId, job.episodeId),
        })
      } else if (job.status === 'failed' && inRange(updatedMs)) {
        rangeFailed += 1
        if (updatedMs >= dayStartMs) todayFailed += 1
        recordHistoryProject(job.projectId, proj.title, false)
        historyItems.push({
          id: `sv-job-hist-${job.id}`, type: 'video',
          title: card ? `片段 ${String(card.index).padStart(2, '0')} · ${card.title}` : '视频生成提交失败',
          projectId: job.projectId, projectTitle: proj.title, episodeLabel, episodeId: job.episodeId, cardId: job.cardId ?? null,
          provider: formatProviderLabel(job.videoProvider), model: job.videoModel || '默认模型',
          durationSec: safeElapsedSec(createdMs, updatedMs), startedAt: job.createdAt, finishedAt: job.updatedAt, ok: false,
          ...(job.error ? { reason: job.error.slice(0, 120) } : {}),
          upstreamId: job.id, owner: proj.ownerUsername || '系统',
          targetRoute: buildScriptVideoRoute(job.projectId, job.episodeId),
        })
      }
      continue
    }

    const title = storyboardActionTitle(job.action, card?.title)
    const createdMs = Date.parse(job.createdAt) || nowMs
    const updatedMs = Date.parse(job.updatedAt) || nowMs

    if (job.status === 'queued' || job.status === 'running') {
      const elapsedSec = safeElapsedSec(createdMs, nowMs)
      const prog = job.progress as { completed?: number; total?: number; stage?: string; message?: string } | undefined
      const pct = typeof prog?.completed === 'number' && typeof prog?.total === 'number' && prog.total > 0
        ? Math.min(99, Math.round((prog.completed / prog.total) * 100)) : null
      items.push({
        id: `sv-job-${job.id}`, type: 'storyboard',
        title: pct !== null && prog?.total ? `${title}（${prog.completed}/${prog.total}）` : title,
        projectId: job.projectId, projectTitle: proj.title, episodeLabel, episodeId: job.episodeId, cardId: job.cardId ?? null,
        status: job.status === 'queued' ? 'queued' : 'running',
        stage: prog?.message || formatStageLabel(prog?.stage || job.action, 'AI 分镜编排中'),
        provider: 'AI 文本模型', model: job.storyboardMode || '标准模式',
        elapsedSec, progress: pct, slow: job.status === 'running' && elapsedSec >= 240,
        upstreamId: job.id, startedAt: job.createdAt, owner: proj.ownerUsername || '系统',
        targetRoute: buildScriptVideoRoute(job.projectId, job.episodeId),
      })
    } else if (job.status === 'completed' || job.status === 'failed') {
      const durationSec = safeElapsedSec(createdMs, updatedMs)
      const ok = job.status === 'completed'
      const reason = !ok && job.error ? job.error.slice(0, 120) : undefined
      if (updatedMs >= dayStartMs) {
        if (ok) { todayCompleted += 1; bumpProjectDone(proj.title) }
        else todayFailed += 1
      }
      if (inRange(updatedMs)) {
        if (ok) rangeCompleted += 1
        else rangeFailed += 1
        recordHistoryProject(job.projectId, proj.title, ok)
        historyItems.push({
          id: `sv-job-hist-${job.id}`, type: 'storyboard', title,
          projectId: job.projectId, projectTitle: proj.title, episodeLabel, episodeId: job.episodeId, cardId: job.cardId ?? null,
          provider: 'AI 文本模型', model: job.storyboardMode || '标准模式', durationSec,
          startedAt: job.createdAt, finishedAt: job.updatedAt, ok,
          ...(reason ? { reason } : {}),
          upstreamId: job.id, owner: proj.ownerUsername || '系统',
          targetRoute: buildScriptVideoRoute(job.projectId, job.episodeId),
        })
      }
      const latencyMatch = range.preset === 'today' ? updatedMs >= last24hMs : inRange(updatedMs)
      if (ok && latencyMatch) latencyBuckets.storyboard.push(durationSec)
      if (updatedMs >= recent30mMs) {
        recentFinished.push({
          id: `sv-job-fin-${job.id}`, type: 'storyboard', title, projectTitle: proj.title, episodeLabel,
          provider: 'AI 文本模型', durationSec, finishedAt: job.updatedAt, ok,
          ...(reason ? { reason: reason.slice(0, 80) } : {}),
        })
      }
    }
  }

  // 3. asset_extraction_jobs (生资产)
  for (const ext of svSnapshot.extractions) {
    const proj = projectMeta.get(ext.project_id)
    if (!proj) continue
    const epIds = parseJsonSafe<string[]>(ext.episode_ids) ?? []
    const firstEpId = epIds[0] ?? null
    const firstEp = firstEpId ? episodeMeta.get(`${ext.project_id}:${firstEpId}`) : undefined
    const episodeLabel = epIds.length > 1 ? `批量 ${epIds.length} 集` : firstEp ? `第 ${firstEp.number} 集` : '全项目资产'
    const isAliveRunning = ext.status === 'running' && (ext.lease_until == null || ext.lease_until > nowMs)
    const updatedMs = ext.updated_at || nowMs

    if (isAliveRunning) {
      const pct = ext.total > 0 ? Math.min(99, Math.round((ext.completed / ext.total) * 100)) : null
      const elapsedSec = safeElapsedSec(updatedMs, nowMs)
      items.push({
        id: `ext-${ext.project_id}-${ext.id}`, type: 'asset',
        title: ext.total > 0 ? `提取剧本资产（${ext.completed}/${ext.total} 段）` : '提取剧本资产',
        projectId: ext.project_id, projectTitle: proj.title, episodeLabel, episodeId: firstEpId, cardId: null,
        status: 'running', stage: formatStageLabel(ext.stage, '正在提取角色、场景与道具'),
        provider: 'AI 文本模型', model: '资产提取', elapsedSec, progress: pct, slow: elapsedSec >= 180,
        upstreamId: ext.id, startedAt: new Date(updatedMs).toISOString(), owner: proj.ownerUsername || '系统',
        targetRoute: buildScriptVideoRoute(ext.project_id, firstEpId),
      })
    } else if (ext.status === 'completed' || ext.status === 'failed') {
      const ok = ext.status === 'completed'
      const finishedIso = new Date(updatedMs).toISOString()
      const extTitle = ext.added != null ? `提取剧本资产（新增 ${ext.added} 项）` : '提取剧本资产'
      const reason = !ok && ext.error ? ext.error.slice(0, 120) : undefined
      if (updatedMs >= dayStartMs) {
        if (ok) { todayCompleted += 1; bumpProjectDone(proj.title) }
        else todayFailed += 1
      }
      if (inRange(updatedMs)) {
        if (ok) rangeCompleted += 1
        else rangeFailed += 1
        recordHistoryProject(ext.project_id, proj.title, ok)
        historyItems.push({
          id: `ext-hist-${ext.project_id}-${ext.id}`, type: 'asset', title: extTitle,
          projectId: ext.project_id, projectTitle: proj.title, episodeLabel, episodeId: firstEpId, cardId: null,
          provider: 'AI 文本模型', model: '资产提取', durationSec: null,
          startedAt: finishedIso, finishedAt: finishedIso, ok,
          ...(reason ? { reason } : {}),
          upstreamId: ext.id, owner: proj.ownerUsername || '系统',
          targetRoute: buildScriptVideoRoute(ext.project_id, firstEpId),
        })
      }
      if (updatedMs >= recent30mMs) {
        recentFinished.push({
          id: `ext-fin-${ext.project_id}-${ext.id}`, type: 'asset', title: extTitle,
          projectTitle: proj.title, episodeLabel, provider: 'AI 文本模型', durationSec: null,
          finishedAt: finishedIso, ok,
          ...(reason ? { reason: reason.slice(0, 80) } : {}),
        })
      }
    }
  }

  // 4. Browser video queue reservations
  for (const q of svSnapshot.queuedCards) {
    if (!accessibleProjectIds.has(q.projectId) || activeVideoCardKeys.has(`${q.projectId}:${q.episodeId}:${q.cardId}`)) continue
    const proj = projectMeta.get(q.projectId)
    if (!proj) continue
    const ep = episodeMeta.get(`${q.projectId}:${q.episodeId}`)
    const card = ep?.cards.get(q.cardId)
    items.push({
      id: `queue-${q.projectId}-${q.episodeId}-${q.cardId}`, type: 'video',
      title: card ? `片段 ${String(card.index).padStart(2, '0')} · ${card.title}` : `分镜片段 ${q.cardId}`,
      projectId: q.projectId, projectTitle: proj.title, episodeLabel: ep ? `第 ${ep.number} 集` : '分集',
      episodeId: q.episodeId, cardId: q.cardId, status: 'queued', stage: '批量生成排队中，等待提交',
      provider: '视频队列', model: '待分配', elapsedSec: 0, progress: null, slow: false,
      upstreamId: q.requestId, startedAt: new Date(nowMs).toISOString(), owner: proj.ownerUsername || '系统',
      targetRoute: buildScriptVideoRoute(q.projectId, q.episodeId),
    })
  }

  items.push(...pendingImageItems(store, projectMeta, activeImageRequests, nowMs))
  items.sort((a, b) => (a.status !== b.status ? (a.status === 'running' ? -1 : 1) : a.slow !== b.slow ? (a.slow ? -1 : 1) : b.elapsedSec - a.elapsedSec))
  historyItems.sort((a, b) => (Date.parse(b.finishedAt) || 0) - (Date.parse(a.finishedAt) || 0))
  recentFinished.sort((a, b) => (Date.parse(b.finishedAt) || 0) - (Date.parse(a.finishedAt) || 0))

  const typeCounts: Record<ActiveTaskType, number> = { video: 0, image: 0, storyboard: 0, asset: 0, voice: 0 }
  const historyTypeCounts: Record<ActiveTaskType, number> = { video: 0, image: 0, storyboard: 0, asset: 0, voice: 0 }
  const projBuckets = new Map<string, { projectId: string | null; title: string; active: number; running: number; queued: number; todayDone: number }>()
  let runningCount = 0, queuedCount = 0, slowCount = 0

  for (const item of items) {
    typeCounts[item.type] += 1
    if (item.status === 'running') runningCount += 1; else queuedCount += 1
    if (item.slow) slowCount += 1
    const bucket = projBuckets.get(item.projectTitle) ?? {
      projectId: item.projectId, title: item.projectTitle, active: 0, running: 0, queued: 0, todayDone: projectTodayDone.get(item.projectTitle) ?? 0,
    }
    bucket.active += 1
    if (item.status === 'running') bucket.running += 1; else bucket.queued += 1
    projBuckets.set(item.projectTitle, bucket)
  }

  for (const h of historyItems) historyTypeCounts[h.type] += 1

  const historyProjects = [...projectHistoryStats.values()]
    .map(stat => {
      const live = projBuckets.get(stat.title)
      return {
        projectId: stat.projectId ?? live?.projectId ?? null,
        title: stat.title,
        active: live?.active ?? 0,
        running: live?.running ?? 0,
        queued: live?.queued ?? 0,
        rangeDone: stat.rangeDone,
        rangeFailed: stat.rangeFailed,
      }
    })
    .sort((a, b) => (b.rangeDone + b.rangeFailed) - (a.rangeDone + a.rangeFailed))

  const totalToday = todayCompleted + todayFailed
  const totalRange = rangeCompleted + rangeFailed
  return {
    generatedAt: new Date(nowMs).toISOString(),
    range: { preset: range.preset, from: range.from, to: range.to, label: range.label },
    summary: {
      activeTotal: items.length, runningCount, queuedCount, slowCount, todayCompleted, todayFailed,
      todaySuccessRate: totalToday > 0 ? Number(((todayCompleted / totalToday) * 100).toFixed(1)) : null,
    },
    rangeSummary: {
      completed: rangeCompleted,
      failed: rangeFailed,
      successRate: totalRange > 0 ? Number(((rangeCompleted / totalRange) * 100).toFixed(1)) : null,
      label: range.label,
    },
    avgLatencySec: {
      video: averageOrNull(latencyBuckets.video), image: averageOrNull(latencyBuckets.image),
      storyboard: averageOrNull(latencyBuckets.storyboard), asset: averageOrNull(latencyBuckets.asset),
    },
    channels: [
      { key: 'libtv', name: 'LibTV 视频', used: items.filter(i => i.status === 'running' && i.provider === 'LibTV').length, max: resolvePositiveIntEnv('LIBTV_MAX_CONCURRENCY', 10, 20), type: 'video' },
      { key: 'jimeng', name: '即梦通道', used: items.filter(i => i.status === 'running' && i.provider.includes('即梦')).length, max: resolvePositiveIntEnv('JIMENG_MAX_PREPARE_CONCURRENCY', 10, 20), type: 'image' },
      { key: 'ai', name: 'AI 编排 / 提取', used: items.filter(i => i.status === 'running' && (i.type === 'storyboard' || i.type === 'asset')).length, max: 6, type: 'storyboard' },
    ],
    typeCounts,
    historyTypeCounts,
    projects: [...projBuckets.values()].sort((a, b) => b.active - a.active),
    historyProjects,
    items,
    historyItems: historyItems.slice(0, MAX_HISTORY_ITEMS),
    historyTotal: historyItems.length,
    recentFinished: recentFinished.slice(0, 15),
  }
}
