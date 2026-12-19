<template>
  <section v-if="spec || videos.length" class="sv-video-refs" aria-label="本段参考视频">
    <div v-if="spec" class="sv-video-uploads">
      <input ref="picker" type="file" hidden multiple accept=".mp4,.mov,video/mp4,video/quicktime" @change="upload" />
      <button type="button" class="btn btn-sm btn-ghost sv-video-upload" :disabled="busy || videos.length >= spec.videos"
        @click="picker?.click()">
        <Film :size="13" aria-hidden="true" />
        {{ progress || '上传视频' }} · {{ videos.length }}/{{ spec.videos }}
      </button>
      <span>
        MP4 / MOV，每段至少 2 秒且不超过 {{ maxVideoMB }} MB，合计最多 {{ spec.videoDuration }} 秒。
        <template v-if="provider === 'libtv' && model === 'star-video2.6'">参考视频时长计入 LibTV 计费总时长。</template>
      </span>
    </div>
    <p v-if="!spec" role="alert">{{ UNSUPPORTED_REFERENCE_VIDEO }}。</p>
    <p v-else-if="videos.length > spec.videos" role="alert">当前模型最多支持 {{ spec.videos }} 段参考视频，请移除多余的视频。</p>
    <div v-for="video in rows" :key="video.url" class="sv-video-row">
      <button type="button" class="btn btn-sm btn-ghost sv-video-preview" aria-haspopup="dialog"
        :title="video.name" :aria-label="`预览参考视频 ${video.name}`" @click="emit('preview', video.name, video.url)">
        <img v-if="!failedPosters.has(video.url)" :src="posterOf(video.url)" alt="" loading="lazy" @error="failedPosters.add(video.url)" />
        <Film v-else :size="15" aria-hidden="true" />
        <strong v-if="video.tag">{{ video.tag }}</strong>
        <span>{{ video.name }}</span>
      </button>
      <button type="button" class="btn btn-sm btn-ghost sv-video-remove" :disabled="busy"
        :aria-label="`移除参考视频 ${video.name}`" title="从本段移除" @click="remove(video.url)">
        <X :size="13" aria-hidden="true" />
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Film, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { uploadAPI } from '~/composables/useApi'
import { posterOf } from '~/composables/useMedia'
import { toastError } from '~/composables/useToast'
import type { FinalPromptReference } from '~/utils/scriptVideoClient'
import {
  MAX_REFERENCE_VIDEO_BYTES, normalizeScriptVideoReferenceVideos, scriptVideoReferenceKey, scriptVideoReferenceModel,
  UNSUPPORTED_REFERENCE_VIDEO, type ScriptVideoReferenceVideo,
} from '../../../backend/src/services/script-video-reference-videos'

type Videos = ScriptVideoReferenceVideo[]
const props = defineProps<{
  model?: string
  provider?: string
  references?: Videos
  delivery?: FinalPromptReference[]
  disabled: boolean
}>()
const emit = defineEmits<{
  update: [videos: Videos]
  preview: [name: string, url: string]
  uploading: [busy: boolean]
}>()
const spec = computed(() => scriptVideoReferenceModel(props.provider, props.model))
const maxVideoMB = MAX_REFERENCE_VIDEO_BYTES / 1024 / 1024
const picker = ref<HTMLInputElement>()
const progress = ref('')
const busy = computed(() => props.disabled || !!progress.value)
const failedPosters = ref(new Set<string>())
const videos = computed(() => props.references ?? [])
const rows = computed(() => videos.value.map(video => ({
  ...video,
  tag: props.delivery?.find(item => item.key === scriptVideoReferenceKey(video.url))?.tag,
})))
let mounted = true
onBeforeUnmount(() => { mounted = false })

function remove(url: string) {
  if (!busy.value) emit('update', videos.value.filter(item => item.url !== url))
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (busy.value || !spec.value || !files.length) return
  const available = spec.value.videos - videos.value.length
  if (files.length > available) return toast.warning(`本段还可添加 ${Math.max(0, available)} 段参考视频`)
  if (files.some(file => !/\.(?:mov|mp4)$/iu.test(file.name) ||
      !['', 'application/octet-stream', 'video/mp4', 'video/quicktime'].includes(file.type))) {
    return toast.warning('请选择 MP4 或 MOV 视频')
  }
  if (files.some(file => !file.size || file.size > MAX_REFERENCE_VIDEO_BYTES)) {
    return toast.warning(`参考视频不能为空，每段最大 ${maxVideoMB} MB`)
  }

  const model = spec.value
  const added: Videos = []
  emit('uploading', true)
  try {
    for (const file of files) {
      progress.value = `上传中 ${added.length + 1}/${files.length}`
      const { url } = await uploadAPI.video(file)
      if (!mounted) return
      if (props.disabled || spec.value !== model || videos.value.length + files.length > model.videos) {
        return toast.warning('本段或模型已变更，请重新添加参考视频')
      }
      const name = file.name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim().slice(0, 200).replace(/[\ud800-\udbff]$/u, '')
      added.push({ url, name })
    }
    emit('update', normalizeScriptVideoReferenceVideos([...videos.value, ...added]))
    toast.success('已加入本段参考视频，可在提示词中输入 @ 引用')
  } catch (error) {
    if (mounted) toastError(error)
  } finally {
    progress.value = ''
    if (mounted) emit('uploading', false)
  }
}
</script>

<style scoped>
.sv-video-refs { display: grid; gap: 5px; min-width: 0; color: var(--text-2); font-size: 11px; }
.sv-video-refs p { margin: 0; color: var(--warning); }
.sv-video-uploads { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 7px; }
.sv-video-uploads span { flex: 1 1 145px; line-height: 1.5; }
.sv-video-refs .btn { min-height: 24px; padding: 2px 5px; font-size: inherit; color: var(--text-1); }
.sv-video-upload, .sv-video-row { border: 1px solid var(--border); border-radius: var(--vp-corner-radius, var(--radius-sm)); }
.sv-video-row { display: flex; align-items: center; min-width: 0; padding: 2px; background: var(--surface-1); }
.sv-video-preview { flex: 1; min-width: 0; justify-content: flex-start; }
.sv-video-preview img { width: 40px; height: 26px; border-radius: var(--radius-sm); object-fit: cover; }
.sv-video-preview span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sv-video-preview strong { color: var(--accent-text); font-weight: 500; }
.sv-video-refs .sv-video-remove:hover { color: var(--action-danger); background: var(--action-danger-bg); }
</style>
