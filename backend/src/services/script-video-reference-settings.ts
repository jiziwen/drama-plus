export const DEFAULT_FRAME_INSTRUCTION = '本帧不参与任何画面生成，只用于参考同场人物的受光方向、阴影、曝光与色调；机位、构图、人物站位和动作全部按本镜分镜。'

export type ScriptVideoImageFrameChoice = {
  mode: 'image'
  imageUrl: string
  imageName?: string
}

export type ScriptVideoFrameChoice =
  | { mode: 'off' }
  | {
      mode: 'manual'
      videoUrl: string
      seconds: number
      sourceCardId?: string
      sourceEpisodeId?: string
    }
  | ScriptVideoImageFrameChoice

export type ScriptVideoCustomFrame = (
  | Extract<ScriptVideoFrameChoice, { mode: 'manual' }>
  | ScriptVideoImageFrameChoice
) & { instruction: string }

export type ScriptVideoReferenceSettings = {
  /** 独立编号防止删除或替换一帧时，其他帧的用途发生错位。 */
  frames?: Record<string, ScriptVideoCustomFrame>
  tail?: ScriptVideoFrameChoice
  /** One entry per light range, keyed by its one-based starting shot. */
  lighting?: Record<string, ScriptVideoFrameChoice>
  /** 用户移除自动截取的上段同场景尾帧后，记录对应的上段成片地址，避免反复自动复活。 */
  autoBlockingDismissed?: string
}

export type ScriptVideoReferenceFrameRow = {
  kind: 'tail' | 'lighting' | 'frame'
  frameId?: string
  instruction?: string
  startShot?: number
  endShot?: number
  sceneName?: string
  mode: 'auto' | ScriptVideoFrameChoice['mode']
  state: 'ready' | 'pending' | 'missing' | 'off'
  imageUrl?: string
  videoUrl?: string
  seconds?: number
  sourceLabel?: string
  sourceCardId?: string
  sourceEpisodeId?: string
}

export type ScriptVideoReferenceFrameSource = { cardId: string; videoUrl: string; sourceLabel: string; sourceEpisodeId?: string }

export type ScriptVideoReferenceFrames = {
  frames?: ScriptVideoReferenceFrameRow[]
  tail?: ScriptVideoReferenceFrameRow
  lighting: ScriptVideoReferenceFrameRow[]
  previousEpisodeSources?: ScriptVideoReferenceFrameSource[]
  projectSources?: ScriptVideoReferenceFrameSource[]
  previousPlayableSource?: ScriptVideoReferenceFrameSource
  candidate?: { imageUrl: string; videoUrl: string; seconds: number; sourceCardId?: string; sourceEpisodeId?: string }
}

const object = (input: unknown): input is Record<string, unknown> =>
  !!input && typeof input === 'object' && !Array.isArray(input)

export function validScriptVideoFrameTime(seconds: unknown): seconds is number {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400
}

export function scriptVideoReferenceSourceUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 1024 ||
      !/^\/?static\/videos\/[^?#%\\\p{Cc}]+\.(?:mp4|webm|mov|m4v)$/iu.test(value) ||
      value.replace(/^\//u, '').split('/').some(part => !part || part === '.' || part === '..')) return undefined
  return '/' + value.replace(/^\//u, '')
}

export function scriptVideoReferenceImageUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 1024 ||
      !/^\/?static\/(?:uploads|videos)\/[^?#%\\\p{Cc}]+\.(?:png|jpe?g|webp|gif)$/iu.test(value) ||
      value.replace(/^\//u, '').split('/').some(part => !part || part === '.' || part === '..')) return undefined
  return '/' + value.replace(/^\//u, '')
}

export function scriptVideoReferenceSettings(input: unknown): ScriptVideoReferenceSettings | undefined {
  if (input === undefined) return undefined
  const invalid = () => { throw new Error('分镜参考帧设置无效') }
  if (!object(input) || Object.keys(input).some(key => !['tail', 'lighting', 'frames', 'autoBlockingDismissed'].includes(key))) return invalid()

  const choice = (value: unknown): ScriptVideoFrameChoice => {
    if (!object(value)) return invalid()
    if (value.mode === 'off' && Object.keys(value).length === 1) return { mode: 'off' }
    if (value.mode === 'manual' && Object.keys(value).every(key => ['mode', 'videoUrl', 'seconds', 'sourceCardId', 'sourceEpisodeId'].includes(key)) &&
        validScriptVideoFrameTime(value.seconds)) {
      const videoUrl = scriptVideoReferenceSourceUrl(value.videoUrl)
      const { sourceCardId, sourceEpisodeId } = value
      if (videoUrl && (sourceCardId === undefined || validScriptVideoReferenceCardId(sourceCardId)) &&
          (sourceEpisodeId === undefined || !!sourceCardId && validScriptVideoReferenceCardId(sourceEpisodeId)))
        return { mode: 'manual', videoUrl, seconds: Number(value.seconds.toFixed(3)), ...(sourceCardId && { sourceCardId }),
          ...(sourceEpisodeId && { sourceEpisodeId }) }
    }
    if (value.mode === 'image' && Object.keys(value).every(key => ['mode', 'imageUrl', 'imageName'].includes(key))) {
      const imageUrl = scriptVideoReferenceImageUrl(value.imageUrl)
      const imageName = typeof value.imageName === 'string' && value.imageName.trim().length <= 180
        ? value.imageName.trim()
        : undefined
      if (imageUrl && (value.imageName === undefined || typeof value.imageName === 'string')) {
        return { mode: 'image', imageUrl, ...(imageName && { imageName }) }
      }
    }
    return invalid()
  }

  const tail = input.tail === undefined ? undefined : choice(input.tail)
  const lighting: Record<string, ScriptVideoFrameChoice> = {}
  if (input.lighting !== undefined) {
    if (!object(input.lighting) || Object.keys(input.lighting).length > 500) return invalid()
    for (const [shot, value] of Object.entries(input.lighting)) {
      if (!/^[1-9]\d{0,3}$/u.test(shot)) return invalid()
      lighting[shot] = choice(value)
    }
  }
  const frames: Record<string, ScriptVideoCustomFrame> = {}
  if (input.frames !== undefined) {
    if (!object(input.frames)) return invalid()
    for (const [id, value] of Object.entries(input.frames)) {
      if (!validScriptVideoFrameId(id) || !object(value)) return invalid()
      const { instruction = DEFAULT_FRAME_INSTRUCTION, ...source } = value
      const frame = choice(source)
      if ((frame.mode !== 'manual' && frame.mode !== 'image') || typeof instruction !== 'string') return invalid()
      frames[id] = { ...frame, instruction }
    }
  }
  const autoBlockingDismissed = input.autoBlockingDismissed === undefined
    ? undefined
    : (scriptVideoReferenceSourceUrl(input.autoBlockingDismissed) ?? invalid())
  if (!tail && !Object.keys(lighting).length && !Object.keys(frames).length && !autoBlockingDismissed) return undefined
  return {
    ...(tail && { tail }),
    ...(Object.keys(lighting).length && { lighting }),
    ...(Object.keys(frames).length && { frames }),
    ...(autoBlockingDismissed && { autoBlockingDismissed }),
  }
}

export function validScriptVideoFrameId(id: unknown): id is string {
  return typeof id === 'string' && /^frame-[a-zA-Z0-9_-]{1,80}$/u.test(id)
}

export function validScriptVideoReferenceCardId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/u.test(id)
}

export function updateScriptVideoReferenceChoice(
  settings: ScriptVideoReferenceSettings | undefined,
  reference: Pick<ScriptVideoReferenceFrameRow, 'kind' | 'startShot' | 'frameId' | 'instruction'>,
  choice: ScriptVideoFrameChoice | undefined,
): ScriptVideoReferenceSettings | undefined {
  const next = { ...settings }
  if (reference.kind === 'frame') {
    const id = reference.frameId
    if (!validScriptVideoFrameId(id)) throw new Error('参考帧编号无效')
    const frames = { ...settings?.frames }
    const previous = frames[id]
    if (choice?.mode === 'manual' || choice?.mode === 'image') {
      frames[id] = { ...choice, instruction: reference.instruction ?? frames[id]?.instruction ?? DEFAULT_FRAME_INSTRUCTION }
      if (id === 'frame-auto-blocking') delete next.autoBlockingDismissed
    } else {
      delete frames[id]
      if (id === 'frame-auto-blocking' && previous?.mode === 'manual') {
        next.autoBlockingDismissed = previous.videoUrl
      }
    }
    if (Object.keys(frames).length) next.frames = frames
    else delete next.frames
  } else if (reference.kind === 'tail') {
    if (choice) next.tail = choice
    else delete next.tail
  } else if (reference.startShot !== undefined) {
    const lighting = { ...settings?.lighting }
    if (choice) lighting[reference.startShot] = choice
    else delete lighting[reference.startShot]
    if (Object.keys(lighting).length) next.lighting = lighting
    else delete next.lighting
  }
  return next.tail || next.lighting || next.frames || next.autoBlockingDismissed ? next : undefined
}
