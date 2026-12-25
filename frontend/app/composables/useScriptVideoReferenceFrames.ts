import { computed, onScopeDispose, ref, shallowRef, toRaw, watch } from 'vue'
import { uploadAPI } from '~/composables/useApi'
import { prepareImageUpload } from '~/utils/prepareImageUpload'
import { DEFAULT_FRAME_INSTRUCTION, updateScriptVideoReferenceChoice, validScriptVideoFrameTime } from '../../../backend/src/services/script-video-reference-settings'
import type { ScriptVideoFrameChoice, ScriptVideoReferenceFrameRow, ScriptVideoReferenceFrames, ScriptVideoReferenceSettings } from '../../../backend/src/services/script-video-reference-settings'

type Scope = { projectId: string; episodeId: string; card: { id: string; version?: number; referenceFrameSettings?: ScriptVideoReferenceSettings } }
type Request = (path: string, body: object, signal: AbortSignal) => Promise<ScriptVideoReferenceFrames>
export type FrameSelection = 'clear' | 'manual'
export type FrameSource = NonNullable<ScriptVideoReferenceFrames['projectSources']>[number]

function choiceOf(settings: ScriptVideoReferenceSettings | undefined, row: ScriptVideoReferenceFrameRow) {
  if (row.kind === 'frame') return row.frameId ? settings?.frames?.[row.frameId] : undefined
  return row.kind === 'tail' ? settings?.tail : settings?.lighting?.[String(row.startShot)]
}

function newFrameId() {
  return 'frame-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('-')
}

export function useScriptVideoReferenceFrames(
  current: () => Scope | undefined, sourceRevision: () => string,
  save: (projectId: string) => Promise<void>, request: Request,
) {
  const rows = shallowRef<ScriptVideoReferenceFrames>()
  const catalog = shallowRef<Pick<ScriptVideoReferenceFrames, 'projectSources' | 'previousPlayableSource'>>()
  const frames = computed(() => {
    const state = rows.value
    if (!state) return
    const local = current()?.card.referenceFrameSettings?.frames
    const custom = state.frames?.map(row => {
      const choice = row.frameId && local?.[row.frameId]
      return choice && choice.instruction !== row.instruction ? { ...row, instruction: choice.instruction } : row
    })
    return { ...state, ...catalog.value, ...(custom && { frames: custom }) }
  })
  const loading = ref(false), changing = ref(false), error = ref('')
  let reader: AbortController | undefined, writer: AbortController | undefined
  let catalogReader: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let sourceVersion = 0
  let refreshQueued = false
  let lastSyncedSettingsKey = ''
  const settingsWatchKey = () => JSON.stringify(current()?.card.referenceFrameSettings,
    (key, value) => key === 'instruction' ? undefined : value)
  const path = computed(() => {
    const scope = current()
    return scope ? `/projects/${scope.projectId}/episodes/${scope.episodeId}/cards/${scope.card.id}/reference-frames` : ''
  })

  async function load(saveFirst: boolean, keepError = false) {
    const scope = current(), endpoint = path.value
    if (!scope) return
    cancelRead()
    refreshQueued = false
    const controller = reader = new AbortController()
    // Keep the current rows and player usable while newer results are fetched.
    const initial = !rows.value
    loading.value = initial
    if (!keepError) error.value = ''
    try {
      if (saveFirst) await save(scope.projectId)
      if (controller.signal.aborted) return
      const result = await request(endpoint, { scope: 'selected' }, controller.signal)
      if (!controller.signal.aborted) {
        if (initial) error.value = ''
        rows.value = result
        const autoRow = result.frames?.find(row => row.frameId === 'frame-auto-blocking' && row.mode === 'manual' && row.videoUrl && validScriptVideoFrameTime(row.seconds))
        if (autoRow?.videoUrl && validScriptVideoFrameTime(autoRow.seconds)) {
          const existing = scope.card.referenceFrameSettings?.frames?.['frame-auto-blocking']
          const same = existing?.mode === 'manual'
            && existing.videoUrl === autoRow.videoUrl
            && existing.seconds === autoRow.seconds
            && existing.sourceCardId === autoRow.sourceCardId
            && existing.sourceEpisodeId === autoRow.sourceEpisodeId
          if (!same && scope.card.referenceFrameSettings?.autoBlockingDismissed !== autoRow.videoUrl) {
            const nextSettings: ScriptVideoReferenceSettings = {
              ...scope.card.referenceFrameSettings,
              frames: {
                ...(scope.card.referenceFrameSettings?.frames ?? {}),
                'frame-auto-blocking': {
                  mode: 'manual',
                  videoUrl: autoRow.videoUrl,
                  seconds: autoRow.seconds,
                  ...(autoRow.sourceCardId && { sourceCardId: autoRow.sourceCardId }),
                  ...(autoRow.sourceEpisodeId && { sourceEpisodeId: autoRow.sourceEpisodeId }),
                  instruction: autoRow.instruction ?? existing?.instruction ?? DEFAULT_FRAME_INSTRUCTION,
                },
              },
            }
            delete nextSettings.autoBlockingDismissed
            scope.card.referenceFrameSettings = nextSettings
            lastSyncedSettingsKey = settingsWatchKey()
          }
        }
      }
    } catch (cause) {
      if (!controller.signal.aborted && (!keepError || initial))
        error.value = cause instanceof Error ? cause.message : '参考帧读取失败'
    } finally {
      if (reader === controller) {
        reader = undefined
        loading.value = false
        if (refreshQueued) queueRefresh()
      }
    }
  }
  const refresh = async () => { if (!changing.value) await load(true) }

  async function loadSources() {
    const scope = current(), endpoint = path.value
    if (!scope || !rows.value || changing.value || catalogReader) return
    const controller = catalogReader = new AbortController()
    error.value = ''
    try {
      await save(scope.projectId)
      if (controller.signal.aborted) return
      const result = await request(endpoint, {}, controller.signal)
      if (controller.signal.aborted) return
      catalog.value = { projectSources: result.projectSources, previousPlayableSource: result.previousPlayableSource }
      return result
    } catch (cause) {
      if (!controller.signal.aborted)
        error.value = cause instanceof Error ? cause.message : '来源成片读取失败'
    } finally {
      if (catalogReader === controller) catalogReader = undefined
    }
  }

  function queueRefresh() {
    refreshQueued = true
    if (timer || reader || changing.value) return
    timer = setTimeout(() => { void load(true, true) }, 500)
  }
  function cancelRead() {
    clearTimeout(timer)
    timer = undefined
    reader?.abort()
    reader = undefined
    loading.value = false
  }
  function reset() {
    cancelRead()
    refreshQueued = false
    rows.value = undefined
    catalogReader?.abort()
    catalogReader = undefined
    catalog.value = undefined
    writer?.abort()
    writer = undefined
    changing.value = false
    error.value = ''
  }
  watch(path, reset, { flush: 'sync' })
  watch(sourceRevision, () => { sourceVersion++ }, { flush: 'sync' })
  // 用途随项目自动保存，单独编辑文字不需要重新截帧。
  watch([path, sourceRevision, () => current()?.card.version, settingsWatchKey], ([next, nextRev, nextVer, nextSettings], [prior, priorRev, priorVer]) => {
    if (!next) return
    if (next !== prior) { lastSyncedSettingsKey = ''; void refresh(); return }
    if (nextRev === priorRev && nextVer === priorVer && nextSettings && nextSettings === lastSyncedSettingsKey) {
      lastSyncedSettingsKey = ''
      return
    }
    queueRefresh()
  }, { immediate: true })
  onScopeDispose(reset)

  function matchesSource(state: ScriptVideoReferenceFrames, row: ScriptVideoReferenceFrameRow | undefined, source: FrameSource) {
    return (row?.sourceCardId === source.cardId && row.videoUrl === source.videoUrl &&
        (!source.sourceEpisodeId || row.sourceEpisodeId === source.sourceEpisodeId)) ||
      (state.projectSources ?? state.previousEpisodeSources)?.some(item => item.cardId === source.cardId && item.videoUrl === source.videoUrl &&
        (!source.sourceEpisodeId || item.sourceEpisodeId === source.sourceEpisodeId))
  }

  function setInstruction(row: ScriptVideoReferenceFrameRow, instruction: string) {
    const card = current()?.card, state = rows.value
    if (!card || !state?.frames || changing.value) return
    const settings = card.referenceFrameSettings
    const choice = choiceOf(settings, row)
    if (choice?.mode !== 'manual' && choice?.mode !== 'image') return
    if (row.kind === 'frame') {
      if (!row.frameId || !state.frames.some(item => item.frameId === row.frameId)) return
      card.referenceFrameSettings = updateScriptVideoReferenceChoice(settings, { ...row, instruction }, choice)
      return
    }
    // 旧帧只有在用户改变用途时才解除首帧或镜头范围约束。
    const frameId = newFrameId()
    const next = updateScriptVideoReferenceChoice(settings, row, undefined)
    card.referenceFrameSettings = updateScriptVideoReferenceChoice(next, { kind: 'frame', frameId, instruction }, choice)
    rows.value = { ...state,
      tail: row.kind === 'tail' ? undefined : state.tail,
      lighting: state.lighting.filter(item => row.kind !== 'lighting' || item.startShot !== row.startShot),
      frames: [...state.frames, { ...row, kind: 'frame', frameId, instruction }],
    }
    return frameId
  }

  async function choose(row: ScriptVideoReferenceFrameRow, mode: FrameSelection, seconds?: number, source?: FrameSource) {
    const scope = current(), endpoint = path.value, available = frames.value
    if (!scope || !available || changing.value || loading.value) return false
    const selectedRow = (state: ScriptVideoReferenceFrames) => {
      if (row.kind === 'frame') return row.frameId ? state.frames?.find(item => item.frameId === row.frameId) : row
      return row.kind === 'tail' ? state.tail : state.lighting.find(item => item.startShot === row.startShot)
    }
    const selected = selectedRow(available)
    if (!selected || toRaw(selected) !== toRaw(row) || (row.kind === 'lighting' && !row.startShot)) return false
    if (row.kind === 'frame' && (!available.frames || (mode === 'manual' ? !source : !row.frameId))) return false
    const frameId = row.kind === 'frame' ? row.frameId ?? newFrameId() : undefined
    const videoUrl = source?.videoUrl ?? row.videoUrl
    if (mode === 'manual' && (!videoUrl || !validScriptVideoFrameTime(seconds) || (source && !matchesSource(available, selected, source)))) return false
    const controller = writer = new AbortController()
    const version = sourceVersion
    const original = choiceOf(scope.card.referenceFrameSettings, row)
    const originalChoice = JSON.stringify(original)
    changing.value = true
    if (reader || timer) refreshQueued = true
    cancelRead()
    error.value = ''
    let saved = false
    try {
      let choice: ScriptVideoFrameChoice | undefined
      if (mode === 'manual') {
        const result = await request(endpoint, {
          kind: row.kind, ...(frameId && { frameId }), ...(row.kind === 'lighting' && { startShot: row.startShot }), seconds, expectedVideoUrl: videoUrl,
          ...(source && { sourceCardId: source.cardId, ...(source.sourceEpisodeId && { sourceEpisodeId: source.sourceEpisodeId }) }),
        }, controller.signal)
        if (controller.signal.aborted) return false
        const frame = result.candidate
        if (!frame?.imageUrl || frame.videoUrl !== videoUrl || (source && frame.sourceCardId !== source.cardId) ||
            (source?.sourceEpisodeId && frame.sourceEpisodeId !== source.sourceEpisodeId) ||
            !validScriptVideoFrameTime(frame.seconds))
          throw new Error('来源成片已变化，请刷新后重新选帧。')
        if (sourceVersion !== version) {
          const latest = await request(endpoint, source ? {} : { scope: 'selected' }, controller.signal)
          if (controller.signal.aborted) return false
          const latestRow = selectedRow(latest)
          if (!latestRow || (source ? !matchesSource(latest, latestRow, source) : latestRow.videoUrl !== videoUrl))
            throw new Error('来源成片已变化，请重新选帧。')
        }
        choice = { mode, videoUrl: frame.videoUrl, seconds: frame.seconds, ...(frame.sourceCardId && { sourceCardId: frame.sourceCardId }),
          ...(frame.sourceEpisodeId && { sourceEpisodeId: frame.sourceEpisodeId }) }
      }
      const card = current()?.card
      if (!card || controller.signal.aborted) return false
      const prior = card.referenceFrameSettings
      const latest = choiceOf(prior, row)
      if (JSON.stringify(latest) !== originalChoice) throw new Error('这张参考帧的设置已更新，请刷新后重试。')
      const migrate = available.frames && choice && row.kind !== 'frame'
      const settings = migrate
        ? updateScriptVideoReferenceChoice(updateScriptVideoReferenceChoice(prior, row, undefined), { kind: 'frame', frameId: newFrameId() }, choice)
        : updateScriptVideoReferenceChoice(prior, { ...row, frameId, instruction: undefined }, choice)
      if (settings) card.referenceFrameSettings = settings
      else delete card.referenceFrameSettings
      await save(scope.projectId)
      saved = !controller.signal.aborted
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : '参考帧设置失败'
    } finally {
      if (controller === writer && (saved || sourceVersion !== version)) await load(false, !saved)
      if (controller === writer) {
        changing.value = false
        writer = undefined
        if (refreshQueued) queueRefresh()
      }
    }
    return saved
  }

  async function chooseCustomImage(row: ScriptVideoReferenceFrameRow, file: File) {
    const scope = current(), available = frames.value
    if (!scope || !available || changing.value || loading.value) return false
    const frameId = row.kind === 'frame' ? row.frameId ?? newFrameId() : newFrameId()
    const controller = writer = new AbortController(), version = sourceVersion
    const original = choiceOf(scope.card.referenceFrameSettings, row)
    const originalChoice = JSON.stringify(original)
    changing.value = true
    if (reader || timer) refreshQueued = true
    cancelRead()
    error.value = ''
    let saved = false
    try {
      const prepared = await prepareImageUpload(file)
      if (controller.signal.aborted) return false
      const uploaded = await uploadAPI.image(prepared)
      if (controller.signal.aborted) return false
      const imageUrl = uploaded?.url
      if (!imageUrl) throw new Error('上传图片失败，未返回图片地址')
      const card = current()?.card
      if (!card || controller.signal.aborted) return false
      const prior = card.referenceFrameSettings
      const latest = choiceOf(prior, row)
      if (JSON.stringify(latest) !== originalChoice) throw new Error('这张参考帧的设置已更新，请刷新后重试。')
      const imageName = file.name.trim().slice(0, 180)
      const choice: ScriptVideoFrameChoice = { mode: 'image', imageUrl, ...(imageName && { imageName }) }
      const migrate = available.frames && row.kind !== 'frame'
      const settings = migrate
        ? updateScriptVideoReferenceChoice(updateScriptVideoReferenceChoice(prior, row, undefined), { kind: 'frame', frameId }, choice)
        : updateScriptVideoReferenceChoice(prior, { ...row, frameId, instruction: undefined }, choice)
      if (settings) card.referenceFrameSettings = settings
      else delete card.referenceFrameSettings
      await save(scope.projectId)
      saved = !controller.signal.aborted
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : '上传自定义参考图失败'
    } finally {
      if (controller === writer && (saved || sourceVersion !== version)) await load(false, !saved)
      if (controller === writer) {
        changing.value = false
        writer = undefined
        if (refreshQueued) queueRefresh()
      }
    }
    return saved
  }

  return { frames, loading, changing, error, refresh, loadSources, choose, chooseCustomImage, setInstruction }
}
