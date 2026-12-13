<template>
  <Teleport to="body">
    <dialog ref="dialog" class="audio-picker" :aria-labelledby="titleId" @keydown.esc.stop @close="reset"
      @paste="paste" @dragover.prevent @drop.prevent="drop">
      <template v-if="target">
        <header>
          <div>
            <h2 :id="titleId"><AudioLines :size="18" />项目音频库 <small>· {{ target.name }}</small></h2>
            <p>{{ shared ? '同一年龄阶段的造型将共用所选声音。' : '仅替换当前资产的音频。' }}可先试听，确认后再使用。</p>
          </div>
          <button type="button" class="btn btn-icon" aria-label="关闭音频库" @click="dialog?.close()"><X :size="17" /></button>
        </header>
        <section>
          <input hidden ref="fileInput" type="file" accept=".mp3,.wav" @change="pickFile" />
          <button type="button" class="drop" :class="{ dragging }" @click="fileInput?.click()"
            @dragenter.prevent="dragging = true" @dragleave="dragging = false">
            <Upload :size="16" /><strong>选择本地音频</strong><span>支持拖拽或粘贴 · MP3 / WAV · 最大 15 MB</span>
          </button>
          <div class="filters">
            <BaseSelect v-model="scope" :options="options" :searchable="options.length > 6"
              :teleport-to="menuHost || dialog || 'body'" menu-class="vp-workspace-menu" aria-label="音频来源项目" />
            <label class="search">
              <Search :size="14" /><input class="input" type="search" v-model="query" placeholder="搜索资产名、文件名或项目" aria-label="搜索项目音频" />
            </label>
            <button type="button" class="btn btn-icon" :disabled="loading" aria-label="刷新音频库" title="刷新音频库" @click="load">
              <RefreshCw :size="14" :class="{ 'animate-spin': loading }" />
            </button>
          </div>
          <div class="kinds">
            <button v-for="tab in tabs" :key="tab.value" type="button" :aria-pressed="kind === tab.value" @click="kind = tab.value">{{ tab.label }}</button>
            <small>共 {{ filtered.length }} 条</small>
          </div>
          <div class="results" ref="results" aria-label="可用音频">
            <p v-if="loading" role="status">正在加载项目音频…</p>
            <p v-else-if="error" role="alert">{{ error }} <button class="btn btn-sm" type="button" @click="load">重试</button></p>
            <p v-else-if="!items.length">暂无可选音频，可从上方上传本地文件。</p>
            <p v-else-if="!filtered.length">未找到匹配音频，请更换关键词或项目。</p>
            <template v-else>
              <button v-for="item in filtered.slice(0, limit)" :key="item.projectId + ':' + item.assetId" type="button"
                class="track" :aria-pressed="selected === item" :aria-label="'试听 ' + item.projectTitle + ' · ' + item.name"
                @click="preview(item)">
                <span class="play"><Pause v-if="selected === item && playing" :size="14" /><Play v-else :size="14" /></span>
                <span class="info"><strong>{{ item.name }}</strong><small>{{ item.projectTitle }} · {{ item.audio.name }}</small></span>
                <small>{{ audioKinds[item.kind] }}</small>
                <span class="badge" v-if="target.voiceAudio?.url === item.audio.url">使用中</span>
                <Check v-else-if="selected === item" :size="16" />
              </button>
              <button v-if="filtered.length > limit" type="button" class="btn btn-sm more" @click="limit += 60">加载更多</button>
            </template>
          </div>
        </section>
        <footer>
          <p v-if="notice" role="alert">{{ notice }}</p>
          <div class="actions">
            <div class="selection">
              <strong>{{ file?.name || selected?.name || '请选择音频' }}</strong>
              <small v-if="file || selected">{{ file ? '本地文件' : selected?.projectTitle }}</small>
            </div>
            <audio v-if="source" ref="player" :key="source" :src="source" controls preload="auto" aria-label="试听所选音频"
              @playing="playing = true" @pause="playing = false" @canplay="playable = true" @error="playbackError" />
            <button type="button" class="btn btn-sm btn-primary" :disabled="!playable || !source || source === target.voiceAudio?.url" @click="apply">
              {{ source && source === target.voiceAudio?.url ? '正在使用' : '使用音频' }}
            </button>
          </div>
        </footer>
      </template>
      <div ref="menuHost" class="menu-host" />
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { AudioLines, Check, Pause, Play, RefreshCw, Search, Upload, X } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import { scriptVideoRequest } from '~/utils/scriptVideoClient'
import { audioKinds, filterProjectAudio, referenceAudioError, type PickedAudio, type ProjectAudioItem } from '~/utils/scriptVideoAudioPicker'
import type { PreviewAsset } from '~/utils/scriptVideoPreview'

const props = defineProps<{ projectId: string }>()
const emit = defineEmits<{ choose: [assetId: string, choice: PickedAudio] }>()
const titleId = useId()
const dialog = ref<HTMLDialogElement>()
const menuHost = ref<HTMLElement>()
const fileInput = ref<HTMLInputElement>()
const results = ref<HTMLElement>()
const player = ref<HTMLAudioElement>()
const target = shallowRef<PreviewAsset>()
const shared = ref(false)
const items = shallowRef<ProjectAudioItem[]>([])
const selected = shallowRef<ProjectAudioItem>()
const file = shallowRef<File>()
const objectUrl = ref('')
const source = computed(() => objectUrl.value || selected.value?.audio.url)
const playing = ref(false)
const playable = ref(false)
const dragging = ref(false)
const loading = ref(false)
const error = ref('')
const notice = ref('')
const query = ref('')
const scope = ref('')
const kind = ref('')
const limit = ref(60)
let controller: AbortController | undefined
let trigger: HTMLElement | undefined
const tabs = [{ label: '全部', value: '' }, ...Object.entries(audioKinds).map(([value, label]) => ({ value, label }))]
const options = computed(() => {
  const projects = new Map(items.value.map(item => [item.projectId, item.projectTitle]))
  return [{ label: '全部项目', value: '' }, ...Array.from(projects, ([id, title]) =>
    ({ label: title + (id === props.projectId ? '（当前）' : ''), value: id }))]
})
const filtered = computed(() => filterProjectAudio(items.value, scope.value, query.value, kind.value))
watch([scope, query, kind], () => {
  limit.value = 60
  if (results.value) results.value.scrollTop = 0
  if (selected.value && !filtered.value.includes(selected.value)) clearPreview()
})

async function load() {
  controller?.abort()
  const request = controller = new AbortController()
  if (selected.value) clearPreview()
  loading.value = true
  error.value = ''
  items.value = []
  try {
    const data = await scriptVideoRequest<ProjectAudioItem[]>('/asset-audio-library', 'GET', undefined, request.signal)
    if (request.signal.aborted) return
    items.value = data
    if (!options.value.some(opt => opt.value === scope.value)) scope.value = ''
  } catch (e) {
    if (!request.signal.aborted) error.value = e instanceof Error ? e.message : '加载音频库失败'
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}

async function open(asset: PreviewAsset, share: boolean, from: EventTarget | null) {
  target.value = asset
  shared.value = share
  trigger = from instanceof HTMLElement ? from : undefined
  void load()
  await nextTick()
  if (dialog.value?.isConnected && !dialog.value.open) dialog.value.showModal()
}

function clearPreview() {
  player.value?.pause()
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
  objectUrl.value = ''
  selected.value = file.value = undefined
  playing.value = playable.value = false
  notice.value = ''
}
function reset() {
  controller?.abort()
  clearPreview()
  items.value = []
  target.value = undefined
  dragging.value = false
  scope.value = query.value = kind.value = ''
  limit.value = 60
  if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  trigger = undefined
}
function playbackError() {
  playable.value = false
  notice.value = '音频无法播放，请选择其他音频或重新上传。'
}
async function preview(item: ProjectAudioItem | File) {
  if (!(item instanceof File) && selected.value === item && player.value) {
    if (!player.value.paused) player.value.pause()
    else await player.value.play().catch(() => {})
    return
  }
  const sameUrl = !(item instanceof File) && source.value === item.audio.url && playable.value
  clearPreview()
  if (item instanceof File) {
    notice.value = referenceAudioError(item)
    if (notice.value) return
    file.value = item
    objectUrl.value = URL.createObjectURL(item)
  } else selected.value = item
  playable.value = sameUrl
  await nextTick()
  // Some browsers require a second explicit play gesture. Native controls remain available.
  await player.value?.play().catch(() => {})
}
function pickFile(event: Event) {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0]
  input.value = ''
  if (picked) void preview(picked)
}
function paste(event: ClipboardEvent) {
  const picked = event.clipboardData?.files[0]
  if (!picked) return
  event.preventDefault()
  void preview(picked)
}
function drop(event: DragEvent) {
  dragging.value = false
  const picked = event.dataTransfer?.files[0]
  if (picked) void preview(picked)
}
function apply() {
  if (!target.value || !playable.value || !source.value || source.value === target.value.voiceAudio?.url) return
  if (file.value) emit('choose', target.value.id, { file: file.value })
  else if (selected.value) emit('choose', target.value.id, { audio: { ...selected.value.audio } })
  dialog.value?.close()
}
onBeforeUnmount(reset)
defineExpose({ open })
</script>

<style scoped>
.audio-picker { width: min(720px, 95vw); max-width: 95vw; max-height: 90dvh; margin: auto; padding: 0; border: 1px solid var(--surface-outline-strong); border-radius: 14px; background: var(--surface-raised); color: var(--text-1); box-shadow: 0 24px 64px #0008; font-size: 13px; }
.audio-picker[open] { display: flex; flex-direction: column; }
.audio-picker::backdrop { background: rgb(0 0 0 / 68%); }
header, h2, .drop, .kinds, .track, .actions, .search { display: flex; align-items: center; gap: 10px; }
header, footer { padding: 14px 18px; }
header { justify-content: space-between; border-bottom: 1px solid var(--surface-outline); }
h2 { margin: 0; flex-wrap: wrap; font-size: 16px; color: var(--text-0); }
small, p, .drop span { color: var(--text-2); font-size: 12px; font-weight: 400; }
p { margin: 5px 0 0; }
section { display: flex; flex-direction: column; gap: 12px; padding: 14px 18px 0; min-height: 0; }
.drop, .track, .kinds button { border: 1px solid var(--surface-outline); background: var(--surface-input); border-radius: 8px; padding: 10px 12px; color: inherit; cursor: pointer; text-align: left; }
.drop { border: 1.5px dashed var(--surface-outline-strong); flex-wrap: wrap; }
.drop > * { pointer-events: none; }
.drop span { margin-left: auto; }
.filters { display: grid; grid-template-columns: minmax(150px, 2fr) minmax(0, 3fr) auto; gap: 10px; }
.search { position: relative; }
.search svg { position: absolute; left: 10px; color: var(--text-3); }
.search input { width: 100%; padding-left: 32px; }
.kinds { gap: 6px; flex-wrap: wrap; }
.kinds button { border-radius: 18px; padding: 4px 10px; font-size: 12px; }
.kinds small { margin-left: auto; }
.results { height: clamp(150px, 36dvh, 330px); min-height: 68px; overflow-y: auto; overscroll-behavior: contain; }
.results p { margin: 28px 0; text-align: center; }
.track { width: 100%; gap: 12px; margin-bottom: 6px; }
.track:hover, .drop:hover, .drop.dragging, .kinds button:hover, button[aria-pressed=true] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 9%, var(--surface-input)); }
.play, .badge { display: inline-grid; place-items: center; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.play { width: 30px; height: 30px; border-radius: 50%; }
.badge { font-size: 11px; border-radius: 5px; padding: 2px 6px; }
.info, .selection { display: grid; gap: 3px; min-width: 0; flex: 1; }
.info > *, .selection > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.more { display: block; margin: 8px auto; }
footer { border-top: 1px solid var(--surface-outline); }
footer p { margin: 0 0 8px; }
p[role=alert] { color: var(--danger, #f87171); }
audio { width: min(48%, 320px); height: 34px; }
.menu-host { position: relative; z-index: 20; }
@media (max-width: 590px), (max-height: 560px) {
  .audio-picker[open] { display: block; overflow-y: auto; }
  .filters { grid-template-columns: 1fr auto; }
  .filters > :first-child { grid-column: 1 / -1; }
  .drop span { margin: 0; }
  .actions { flex-wrap: wrap; }
  audio { order: 3; width: 100%; }
}
</style>
