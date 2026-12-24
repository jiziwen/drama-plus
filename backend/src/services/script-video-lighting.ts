import fs from 'node:fs/promises'
import path from 'node:path'
import { STORAGE_ROOT } from '../utils/paths.js'
import type { ScriptVideoLightingRange } from './script-video-delivery.js'
import { buildScriptVideoEpisodeLightingPlan, type ScriptVideoLightingSceneRange } from './script-video-lighting-plan.js'
import { previousScriptVideoRender } from './script-video-predecessor.js'
import type { ScriptVideoJob, ScriptVideoProject } from './script-video-store.js'
import { officialScriptVideoUrl, type ScriptVideoVersion } from './script-video-versions.js'
import { scriptVideoReferenceImageUrl, type ScriptVideoFrameChoice } from './script-video-reference-settings.js'
import { compareVideoLightingFrames, extractVideoLightingFrame } from '../utils/video-lighting-frame.js'
import { extractVideoReferenceFrame } from '../utils/video-reference-frame.js'

type LightingSource = {
  cardId: string
  sourceEpisodeId?: string
  taskId?: number
  videoUrl: string
  start: number
  end: number
  stableStart: number
  manualSeconds?: number
}
type PlannedRange = {
  range: ScriptVideoLightingRange
  sceneKey: string
  source?: LightingSource
  choice?: ScriptVideoFrameChoice
}
export type RenderLightingRange = ScriptVideoLightingRange & {
  sceneKey: string
  source?: LightingSource
}
export type LightingCheck = { shot: number; start: number; end: number; reference: string }
type SelectedRender = { taskId?: number; cardVersion?: number; videoUrl: string; videoDuration?: number }

type VideoCard = { id: string; status?: string; videoUrl?: string; videoVersions?: readonly ScriptVideoVersion[]; version: number }

export function selectedScriptVideoRenders(episode: ScriptVideoProject['episodes'][number], jobs: readonly ScriptVideoJob[]) {
  const ready = new Map<string, SelectedRender>()
  for (const card of episode.cards as VideoCard[]) {
    const videoUrl = officialScriptVideoUrl(card)
    if (videoUrl) ready.set(card.id, { videoUrl,
      videoDuration: card.videoVersions?.find(version => version.url === videoUrl)?.duration })
  }
  const completedJobs = new Map(jobs.filter(job => job.episodeId === episode.id && job.action === 'video' &&
    job.status === 'completed' && job.taskId).map(job => [job.id, job]))
  for (const task of episode.tasks || []) {
    const job = completedJobs.get(task.id)
    const selected = ready.get(task.cardId)
    if (job && job.cardId === task.cardId && job.taskId === task.taskId && task.status === 'completed' &&
        selected && selected.videoUrl === task.videoUrl) {
      // The selected URL can be a deliberately promoted historical render.
      ready.set(task.cardId, { taskId: task.taskId, videoUrl: task.videoUrl,
        cardVersion: job.cardVersion, videoDuration: job.videoDuration ?? selected.videoDuration })
    }
  }
  return ready
}

export { previousScriptVideoRender } from './script-video-predecessor.js'

export function fallbackScriptVideoLightingRange(shotCount: number): ScriptVideoLightingRange {
  return { startShot: 1, endShot: Math.max(1, shotCount), sceneName: '本片段' }
}

function manualLightingSource(
  project: ScriptVideoProject, episodeId: string, cardId: string, choice: ScriptVideoFrameChoice | undefined,
): LightingSource | undefined {
  if (choice?.mode !== 'manual') return
  const owner = previousScriptVideoRender(project, episodeId, cardId, choice.videoUrl, choice.sourceCardId, choice.sourceEpisodeId)
  if (owner) return { ...owner, start: choice.seconds, end: choice.seconds, stableStart: choice.seconds, manualSeconds: choice.seconds }
}

/** Keep scene lighting text and attach only explicitly chosen reference frames. */
export function planScriptVideoLighting(project: ScriptVideoProject, episodeId: string) {
  const episode = project.episodes.find(item => item.id === episodeId)
  const result: Record<string, PlannedRange[]> = Object.create(null)
  if (!episode) return result
  const ranges = buildScriptVideoEpisodeLightingPlan(project, episodeId)
  for (const card of episode.cards) {
    const scenes = ranges[card.id] || []
    result[card.id] = scenes.map((scene: ScriptVideoLightingSceneRange) => {
      const choice: ScriptVideoFrameChoice | undefined = card.referenceFrameSettings?.lighting?.[String(scene.firstShot)]
      return {
        range: { startShot: scene.firstShot, endShot: scene.lastShot, sceneName: scene.sceneName,
          lighting: scene.lighting, ...(scene.transitionIn && { transitionIn: true }) },
        sceneKey: scene.sceneKey,
        choice,
        source: manualLightingSource(project, episodeId, card.id, choice),
      }
    })
    const fallbackChoice: ScriptVideoFrameChoice | undefined = card.referenceFrameSettings?.lighting?.['1']
    if (!scenes.length && fallbackChoice?.mode === 'manual') {
      result[card.id].push({ range: fallbackScriptVideoLightingRange(card.shots?.length ?? 0), sceneKey: card.id,
        choice: fallbackChoice, source: manualLightingSource(project, episodeId, card.id, fallbackChoice) })
    }
    // 通用参考帧复用同一套来源校验、截帧缓存和任务快照，不依赖场景或正式镜头数。
    const frames = Object.entries(card.referenceFrameSettings?.frames ?? {}) as [string, ScriptVideoFrameChoice][]
    for (const [i, [frameId, choice]] of frames.entries()) {
      result[card.id].push({
        range: { ...fallbackScriptVideoLightingRange(card.shots?.length ?? 0), frameId, sceneName: '参考帧 ' + (i + 1) },
        sceneKey: frameId, choice, source: manualLightingSource(project, episodeId, card.id, choice),
      })
    }
  }
  return result
}

export async function prepareScriptVideoLighting(
  plans: readonly PlannedRange[], extract = extractVideoReferenceFrame,
) {
  const ranges: RenderLightingRange[] = []
  const warnings: string[] = []
  const frames = new Map<string, Promise<string | null>>()
  for (const { range, sceneKey, source, choice } of plans) {
    let imageUrl: string | null = null
    if (choice?.mode === 'image') {
      const safeUrl = scriptVideoReferenceImageUrl(choice.imageUrl)
      if (safeUrl) {
        const abs = path.join(STORAGE_ROOT, safeUrl.replace(/^\/static\//u, ''))
        const exists = await fs.access(abs).then(() => true, () => false)
        if (exists) imageUrl = safeUrl
      }
    } else if (source?.manualSeconds !== undefined) {
      const key = JSON.stringify([source.videoUrl, source.manualSeconds])
      let frame = frames.get(key)
      if (!frame) {
        frame = extract(source.videoUrl, source.manualSeconds).catch(() => null)
        frames.set(key, frame)
      }
      imageUrl = await frame
    }
    if ((choice?.mode === 'manual' || choice?.mode === 'image') && !imageUrl)
      warnings.push((range.frameId ? range.sceneName : '镜头' + range.startShot + '的手选光线参考帧') + '不可用，请重新选帧、重新上传图片或移除该参考。')
    ranges.push({ ...range, sceneKey, ...(imageUrl && { source, imageUrl }) })
  }
  return { ranges, warnings }
}

export async function reviewScriptVideoLighting(
  videoUrl: string, checks: readonly LightingCheck[],
  extract = extractVideoLightingFrame, compare = compareVideoLightingFrames,
) {
  const shots: number[] = []
  for (const check of checks) {
    const frame = await extract(videoUrl, check.start, check.end)
    if (frame && await compare(check.reference, frame) === 'review') shots.push(check.shot)
  }
  return shots
}
