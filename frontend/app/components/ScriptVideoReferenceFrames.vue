<template>
  <section ref="section" class="sv-frame-list" :class="{ 'sv-frame-list-compact': compact }" aria-label="成片参考帧">
    <div class="sv-frame-header">
      <h3 class="sv-frame-heading">连续性参考</h3>
      <button v-if="frames?.frames" type="button" class="btn btn-sm btn-ghost sv-frame-add"
        :disabled="busy || pickedKey === keyOf(newFrame)" @click="openPicker(newFrame)">＋ 添加参考帧</button>
    </div>
    <p v-if="loading" class="sv-frame-status" role="status">正在准备参考帧…</p>
    <p v-if="loadingSources" class="sv-frame-status" role="status">正在读取来源成片…</p>
    <p v-if="error" class="sv-frame-error" role="alert">{{ error }}
      <button type="button" class="btn btn-sm btn-ghost" :disabled="busy" @click="$emit('retry')">重新读取</button>
    </p>
    <div v-for="(row, index) in rows" :key="editKeys.get(keyOf(row)) ?? keyOf(row)" class="sv-frame-row">
      <button v-if="isActiveMode(row) && row.imageUrl" type="button" class="sv-frame-preview" :aria-label="`查看${label(row)}图片`"
        aria-haspopup="dialog" title="点击查看大图" @click="previewFrame(row)">
        <img :src="thumbOf(row.imageUrl)" :alt="label(row)" class="sv-frame-thumb" loading="lazy" decoding="async" />
      </button>
      <div v-else class="sv-frame-thumb sv-frame-placeholder" aria-hidden="true" />
      <div class="sv-frame-details">
        <strong>{{ label(row) }}</strong>
        <span>{{ frameStatus(row) }}<template v-if="row.sourceLabel"> · 来源 {{ row.sourceLabel }}</template><template v-if="row.state === 'ready' && row.seconds !== undefined"> · {{ row.seconds.toFixed(2) }} 秒</template></span>
      </div>
      <div class="sv-frame-actions">
        <button v-if="row !== newFrame" type="button" class="btn btn-sm btn-ghost" :aria-label="`为${label(row)}选帧或换图`" :disabled="busy || !canPick(row)" @click="openPicker(row)">{{ row.mode === 'image' ? '换图' : row.mode === 'manual' ? '换帧' : '选帧' }}</button>
        <button v-if="isActiveMode(row)" type="button" class="btn btn-sm btn-ghost" :aria-label="`移除${label(row)}`" :disabled="busy" @click="change(row, 'clear')">移除</button>
      </div>
      <div v-if="frames?.frames && isActiveMode(row)" class="sv-frame-instruction">
        <div>
          <label :for="`frame-instruction-${keyOf(row)}`">本帧用途</label>
          <button type="button" :disabled="changing || row.instruction === DEFAULT_FRAME_INSTRUCTION"
            @click="editInstruction(row, DEFAULT_FRAME_INSTRUCTION)">{{ row.kind === 'frame' ? '恢复默认' : '使用默认用途' }}</button>
        </div>
        <textarea :id="`frame-instruction-${keyOf(row)}`" :aria-label="`第 ${index + 1} 张参考帧用途`"
          :rows="row.kind === 'frame' ? 4 : 2" :value="row.instruction ?? (row.kind === 'frame' ? DEFAULT_FRAME_INSTRUCTION : '')"
          :placeholder="row.kind === 'frame' ? '留空时使用默认用途' : '沿用旧版规则。输入用途或换帧后转为普通参考图。'"
          :readonly="changing" @input="editInstruction(row, ($event.target as HTMLTextAreaElement).value)"
          @blur="restoreEmpty(row, $event)" />
      </div>
      <div v-if="pickedKey === keyOf(row)" class="sv-frame-picker">
        <div v-if="sourceOptions.length" class="sv-frame-source">
          <span>来源成片（全部分集）</span>
          <BaseSelect aria-label="选帧来源成片" menu-class="vp-workspace-menu" :model-value="sourceKey(pickedSource, pickedSourceCardId, pickedSourceEpisodeId)" :options="sourceOptions"
            :open-highlight-value="sourceMenuOpeningValue" placeholder="选择来源成片" searchable :disabled="busy" @update:model-value="changeSource" />
        </div>
        <span v-else-if="!pickedSource">暂无可选成片</span>
        <video v-if="pickedSource" ref="videos" :key="sourceKey(pickedSource, pickedSourceCardId, pickedSourceEpisodeId)" :src="pickedSource" controls playsinline preload="metadata"
          :aria-label="`${label(row)}来源成片`" @loadedmetadata="metadata($event, row)" @durationchange="metadata($event, row)"
          @timeupdate="readTime" @seeked="readTime" @error="playbackError = '来源成片暂时无法播放。'" />
        <span v-if="playbackError" role="alert">{{ playbackError }}</span>
        <div class="sv-frame-actions">
          <span v-if="seconds !== undefined">当前 {{ seconds.toFixed(2) }} 秒</span>
          <button type="button" class="btn btn-sm btn-primary" :disabled="busy || !ready || !!playbackError" @click="useFrame(row)">使用当前帧</button>
          <button type="button" class="btn btn-sm btn-ghost" :disabled="changing || uploadingImage" @click="pickedKey = ''">取消</button>
          <button v-if="chooseCustomImage" type="button" class="btn btn-sm" :disabled="busy || uploadingImage" @click="triggerCustomImage(row)">
            {{ uploadingImage ? '上传中…' : '上传自定义图' }}
          </button>
        </div>
      </div>
    </div>
    <input ref="customImageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="onCustomImagePicked" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { thumbOf } from '~/composables/useMedia'
import { DEFAULT_FRAME_INSTRUCTION } from '../../../backend/src/services/script-video-reference-settings'
import type { ScriptVideoReferenceFrameRow as Row, ScriptVideoReferenceFrames } from '../../../backend/src/services/script-video-reference-settings'
import type { FrameSelection, FrameSource } from '~/composables/useScriptVideoReferenceFrames'

const props = defineProps<{
  frames?: ScriptVideoReferenceFrames
  compact?: boolean
  loading: boolean
  changing: boolean
  error: string
  loadSources?: () => Promise<ScriptVideoReferenceFrames | undefined>
  choose: (row: Row, mode: FrameSelection, seconds?: number, source?: FrameSource) => Promise<boolean>
  chooseCustomImage?: (row: Row, file: File) => Promise<boolean>
  setInstruction?: (row: Row, instruction: string) => string | undefined
}>()
const emit = defineEmits<{ retry: []; preview: [name: string, url: string] }>()
const isActiveMode = (row: Row) => row.mode === 'manual' || row.mode === 'image'
const emptyTail: Row = { kind: 'tail', mode: 'off', state: 'off' }
const emptyStyle: Row = { kind: 'lighting', mode: 'off', state: 'off' }
const newFrame: Row = { kind: 'frame', mode: 'off', state: 'off' }
const customImageInput = ref<HTMLInputElement>()
const pendingImageRow = ref<Row>()
const uploadingImage = ref(false)
const rows = computed(() => {
  if (!props.frames) return []
  const legacy = [props.frames.tail ?? emptyTail, ...(props.frames.lighting.length
    ? [...props.frames.lighting].sort((a, b) => (a.startShot ?? Infinity) - (b.startShot ?? Infinity)) : [emptyStyle])]
  if (!props.frames.frames) return legacy
  return [...legacy.filter(row => isActiveMode(row)), ...props.frames.frames,
    ...(pickedKey.value === keyOf(newFrame) ? [newFrame] : [])]
})
const loadingSources = ref(false)
const section = ref<HTMLElement>()
const busy = computed(() => props.loading || props.changing || loadingSources.value)
const pickedKey = ref(''), pickedSource = ref(''), ready = ref(false), seconds = ref<number>(), playbackError = ref('')
const pickedSourceCardId = ref<string>()
const pickedSourceEpisodeId = ref<string>()
const videos = ref<HTMLVideoElement[]>([])
watch(pickedKey, key => {
  if (key) section.value?.querySelector('.sv-frame-picker')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
const keyOf = (row: Row) => row.kind === 'frame' ? row.frameId ?? 'add-frame' : row.kind === 'tail' ? 'tail' : 'lighting-' + row.startShot
const frameNumbers = computed(() => new Map(props.frames?.frames?.map((row, i) => [row.frameId, i + 1])))
// 首次修改旧帧时复用原来的输入框，避免丢失光标与输入法状态。
const editKeys = new Map<string, string>()
function editInstruction(row: Row, instruction: string) {
  const id = props.setInstruction?.(row, instruction)
  if (id) editKeys.set(id, keyOf(row))
}
function restoreEmpty(row: Row, event: FocusEvent) {
  if (row.kind === 'frame' && !(event.target as HTMLTextAreaElement).value.trim()) editInstruction(row, DEFAULT_FRAME_INSTRUCTION)
}
const manualSources = computed(() => props.frames?.projectSources ?? props.frames?.previousEpisodeSources ?? [])
const pickerRow = computed(() => rows.value.find(row => keyOf(row) === pickedKey.value))
const sourceKey = (videoUrl: string, cardId?: string, sourceEpisodeId?: string) =>
  JSON.stringify(sourceEpisodeId ? [sourceEpisodeId, cardId, videoUrl] : [cardId, videoUrl])
function sourceChoices(row: Row) {
  const choices = manualSources.value
  if ((!choices.length && !props.frames?.projectSources) || !row.videoUrl || !row.sourceCardId ||
      choices.some(source => source.cardId === row.sourceCardId && source.videoUrl === row.videoUrl &&
        (!row.sourceEpisodeId || source.sourceEpisodeId === row.sourceEpisodeId))) return choices
  const matchingEpisodes = new Set(choices.flatMap(source => source.cardId === row.sourceCardId && source.sourceEpisodeId
    ? [source.sourceEpisodeId] : []))
  const episodeId = row.sourceEpisodeId ?? (matchingEpisodes.size === 1 ? [...matchingEpisodes][0] : undefined)
  const groupEnd = episodeId ? choices.findLastIndex(source => source.sourceEpisodeId === episodeId) : -1
  const insertAt = groupEnd === -1 ? choices.length : groupEnd + 1
  const selectedVersion = { cardId: row.sourceCardId, videoUrl: row.videoUrl,
    ...(episodeId && { sourceEpisodeId: episodeId }), sourceLabel: (row.sourceLabel || '当前参考帧') + '（已选版本）' }
  return [...choices.slice(0, insertAt), selectedVersion, ...choices.slice(insertAt)]
}
const pickerSources = computed(() => pickerRow.value ? sourceChoices(pickerRow.value) : [])
const sourceOptions = computed(() => pickerSources.value.map(source => ({
  value: sourceKey(source.videoUrl, source.cardId, source.sourceEpisodeId), label: source.sourceLabel,
})))
const sourceMenuOpeningValue = computed(() => {
  if (props.frames?.projectSources) return sourceOptions.value[0]?.value ?? ''
  const source = props.frames?.previousPlayableSource
  return source ? sourceKey(source.videoUrl, source.cardId, source.sourceEpisodeId) : undefined
})
const selectedSource = computed(() => pickerSources.value.find(source =>
  source.cardId === pickedSourceCardId.value && source.videoUrl === pickedSource.value &&
  source.sourceEpisodeId === pickedSourceEpisodeId.value))
function canPick(row: Row) {
  if (row.kind === 'frame' || props.chooseCustomImage) return true
  if (row.videoUrl) return true
  if (row.kind === 'lighting' && row.startShot === undefined) return false
  return manualSources.value.length > 0 || (!!props.frames && !!props.loadSources)
}
function label(row: Row) {
  if (row.kind === 'frame') return row.frameId ? '参考帧 ' + frameNumbers.value.get(row.frameId) : '添加参考帧'
  if (row.kind === 'tail') return props.frames?.previousEpisodeSources?.length ? '续接参考帧' : '上一段尾帧'
  const span = row.endShot && row.endShot !== row.startShot ? `${row.startShot}–${row.endShot}` : row.startShot
  return ['风格参考', row.sceneName, row.endShot && span && `镜头 ${span}`].filter(Boolean).join(' · ')
}
function previewFrame(row: Row) {
  if (row.imageUrl) emit('preview', label(row), row.imageUrl)
}
function frameStatus(row: Row) {
  if (row.mode === 'image') return row.state === 'ready' ? '自定义图片' : '自定义图片暂不可用'
  if (row.mode !== 'manual') return '未选帧'
  return row.state === 'ready' ? '手动选帧' : '已选帧暂不可用'
}
const sourceAvailable = computed(() => pickedSourceCardId.value ? !!selectedSource.value :
  !!pickedSource.value && pickerRow.value?.videoUrl === pickedSource.value)
watch(sourceAvailable, available => { if (pickedKey.value && pickedSource.value && !available) pickedKey.value = '' })
function showSource(videoUrl: string, cardId?: string, sourceEpisodeId?: string) {
  ready.value = false
  seconds.value = undefined
  playbackError.value = ''
  pickedSource.value = videoUrl
  pickedSourceCardId.value = cardId
  pickedSourceEpisodeId.value = sourceEpisodeId
}
async function openPicker(row: Row) {
  const key = keyOf(row)
  if (pickedKey.value === key || busy.value) return
  let state = props.frames
  if (props.loadSources) {
    loadingSources.value = true
    try { state = await props.loadSources() }
    finally { loadingSources.value = false }
    if (!state) return
  }
  if (state?.projectSources) {
    const source = row.kind === 'frame' && row.videoUrl && row.sourceCardId
      ? { videoUrl: row.videoUrl, cardId: row.sourceCardId, sourceEpisodeId: row.sourceEpisodeId }
      : state.previousPlayableSource
    showSource(source?.videoUrl ?? '', source?.cardId, source?.sourceEpisodeId)
    pickedKey.value = key
    return
  }
  const choices = sourceChoices(row)
  const saved = choices.find(source => source.videoUrl === row.videoUrl && (!row.sourceCardId || source.cardId === row.sourceCardId) &&
    (!row.sourceEpisodeId || source.sourceEpisodeId === row.sourceEpisodeId))
  const preferred = saved ?? (!row.videoUrl ? choices.at(-1) : undefined)
  showSource(preferred?.videoUrl ?? row.videoUrl ?? '', preferred?.cardId ?? row.sourceCardId, preferred?.sourceEpisodeId ?? row.sourceEpisodeId)
  pickedKey.value = key
}
function changeSource(key: string) {
  if (busy.value) return
  const source = pickerSources.value.find(item => sourceKey(item.videoUrl, item.cardId, item.sourceEpisodeId) === key)
  if (!source || (pickedSource.value === source.videoUrl && pickedSourceCardId.value === source.cardId &&
      pickedSourceEpisodeId.value === source.sourceEpisodeId)) return
  showSource(source.videoUrl, source.cardId, source.sourceEpisodeId)
}
function isPickedVideo(video: HTMLVideoElement) {
  return video === videos.value[0] && !!pickedSource.value && video.currentSrc === new URL(pickedSource.value, video.baseURI).href
}
function metadata(event: Event, row: Row) {
  const video = event.currentTarget as HTMLVideoElement
  if (ready.value || video.readyState === 0 || !isPickedVideo(video)) return
  const savedTime = row.videoUrl === pickedSource.value &&
    (!row.sourceCardId || row.sourceCardId === pickedSourceCardId.value) &&
    (!row.sourceEpisodeId || row.sourceEpisodeId === pickedSourceEpisodeId.value) ? row.seconds : undefined
  const hasDuration = Number.isFinite(video.duration) && video.duration > 0
  if (savedTime !== undefined) video.currentTime = hasDuration ? Math.min(savedTime, video.duration) : savedTime
  else if (row.kind === 'tail' || row.kind === 'frame') {
    if (!hasDuration) return
    // The frame capture uses the exact media endpoint to select the last displayed picture.
    video.currentTime = video.duration
  }
  readTime(event)
  ready.value = true
}
function readTime(event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  if (isPickedVideo(video)) seconds.value = video.currentTime
}
async function change(row: Row, mode: FrameSelection, time?: number, source?: FrameSource) {
  const saved = source ? await props.choose(row, mode, time, source) : await props.choose(row, mode, time)
  if (saved) {
    pickedKey.value = ''
    if (row === newFrame) {
      const inputs = section.value?.querySelectorAll('.sv-frame-instruction')
      inputs?.[inputs.length - 1]?.scrollIntoView({ block: 'nearest' })
    }
  }
}
function useFrame(row: Row) {
  const video = videos.value[0]
  if (!video || !ready.value || !sourceAvailable.value || !isPickedVideo(video)) return
  video.pause()
  const time = Number.isFinite(video.duration) ? Math.min(video.currentTime, video.duration) : video.currentTime
  void change(row, 'manual', time, selectedSource.value)
}
function triggerCustomImage(row: Row) {
  if (!props.chooseCustomImage || busy.value || uploadingImage.value) return
  pendingImageRow.value = row
  const el = customImageInput.value
  if (el) {
    el.value = ''
    el.click()
  }
}
async function onCustomImagePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const row = pendingImageRow.value
  pendingImageRow.value = undefined
  if (!file || !row || !props.chooseCustomImage) return
  uploadingImage.value = true
  try {
    const saved = await props.chooseCustomImage(row, file)
    if (saved) {
      pickedKey.value = ''
      if (row === newFrame) {
        const inputs = section.value?.querySelectorAll('.sv-frame-instruction')
        inputs?.[inputs.length - 1]?.scrollIntoView({ block: 'nearest' })
      }
    }
  } finally {
    uploadingImage.value = false
  }
}
</script>

<style scoped>
.sv-frame-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin-top: 10px; }
.sv-frame-header, .sv-frame-instruction > div { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.sv-frame-add { padding: 3px 7px; font-size: 12px; }
.sv-frame-instruction { flex-basis: 100%; grid-column: 1 / -1; min-width: 0; display: grid; gap: 4px; margin: 3px 0; font-size: 12px; }
.sv-frame-instruction button { font-size: 11px; border: 0; padding: 2px 0; background: none; color: var(--accent); cursor: pointer; }
.sv-frame-instruction button:disabled { color: var(--text-3); cursor: default; }
.sv-frame-instruction textarea {
  box-sizing: border-box; width: 100%; min-width: 0; resize: vertical; padding: 6px 8px; font: inherit; line-height: 1.55;
  color: var(--text-1); border: 1px solid var(--border); border-radius: var(--vp-corner-radius, 7px); background: var(--surface-input);
}
.sv-frame-instruction textarea:focus { outline: 1px solid var(--accent); }
.sv-frame-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 9px 12px; border: 1px solid var(--border); border-radius: var(--vp-corner-radius, 7px); }
.sv-frame-preview { display: block; flex-shrink: 0; padding: 0; border: 0; border-radius: var(--vp-corner-radius, 7px); background: transparent; cursor: zoom-in; }
.sv-frame-preview:is(:hover, :focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.sv-frame-thumb { display: block; width: 76px; height: 46px; border-radius: var(--vp-corner-radius, 7px); object-fit: contain; background: var(--surface-input); }
.sv-frame-placeholder { border: 1px dashed var(--border); }
.sv-frame-details { display: grid; gap: 3px; margin-right: auto; font-size: 13px; }
.sv-frame-details span, .sv-frame-status, .sv-frame-picker span { color: var(--text-3); font-size: 12px; }
.sv-frame-status, .sv-frame-error { margin: 0; }
.sv-frame-error { color: var(--warning); }
.sv-frame-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sv-frame-picker { flex-basis: 100%; display: grid; justify-items: start; gap: 7px; }
.sv-frame-source { width: min(100%, 520px); display: grid; gap: 4px; }
.sv-frame-picker video { width: min(100%, 520px); max-height: 36vh; background: black; border-radius: var(--vp-corner-radius, 7px); }
.sv-frame-list-compact { gap: 5px; margin-top: 0; }
.sv-frame-heading { margin: 3px 0 0; font-size: 12px; color: var(--text-1); }
.sv-frame-list-compact .sv-frame-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 3px 6px;
  padding: 4px 6px;
}
.sv-frame-list-compact .sv-frame-thumb { width: 54px; height: 34px; }
.sv-frame-list-compact .sv-frame-details { gap: 1px; margin: 0; font-size: 11px; overflow-wrap: anywhere; }
.sv-frame-list-compact :is(.sv-frame-details span, .sv-frame-status, .sv-frame-picker span) { font-size: 10px; }
.sv-frame-list-compact .sv-frame-row > .sv-frame-actions { justify-content: flex-end; max-width: 95px; }
.sv-frame-list-compact .sv-frame-picker { grid-column: 1 / -1; min-width: 0; }
.sv-frame-list-compact .sv-frame-actions { gap: 4px; }
.sv-frame-list-compact .sv-frame-actions .btn { padding: 2px 4px; min-height: 25px; font-size: 11px; }
@media (max-width: 350px) {
  .sv-frame-list-compact .sv-frame-thumb { width: 40px; height: 30px; }
  .sv-frame-list-compact .sv-frame-row > .sv-frame-actions { max-width: 70px; }
}
</style>
