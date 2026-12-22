import { onBeforeUnmount, ref } from 'vue'
import { uploadAPI } from '~/composables/useApi'
import { prepareImageUpload } from '~/utils/prepareImageUpload'

export const MAX_ASSET_REFERENCES = 4
const MAX_FILE_BYTES = 30 * 1024 * 1024
const ACCEPTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ACCEPTED_EXT = /\.(?:png|jpe?g|webp)$/i

function isSupportedImageFile(file: File): boolean {
  if (file.type && ACCEPTED_MIME.has(file.type.toLowerCase())) return true
  if (!file.type && ACCEPTED_EXT.test(file.name)) return true
  return false
}

function hasFilePayload(event: DragEvent): boolean {
  return !!event.dataTransfer?.types && Array.from(event.dataTransfer.types).includes('Files')
}

export function useAssetReferenceUpload(options: {
  isBusy: () => boolean
  isActive: () => boolean
}) {
  const references = ref<string[]>([])
  const uploading = ref(false)
  const dragging = ref(false)
  const localError = ref('')
  const fileInput = ref<HTMLInputElement>()

  let dragDepth = 0
  let alive = true

  onBeforeUnmount(() => {
    alive = false
  })

  function reset(initial: string[] = []) {
    references.value = initial.slice(0, MAX_ASSET_REFERENCES)
    uploading.value = false
    dragging.value = false
    localError.value = ''
    dragDepth = 0
  }

  function addExistingUrl(url: string, prepend = false) {
    const clean = url.trim()
    if (!clean || options.isBusy()) return
    if (references.value.includes(clean)) {
      if (prepend && references.value[0] !== clean) {
        references.value = [clean, ...references.value.filter(item => item !== clean)]
      }
      localError.value = ''
      return
    }
    if (references.value.length >= MAX_ASSET_REFERENCES) {
      localError.value = `最多添加 ${MAX_ASSET_REFERENCES} 张参考图`
      return
    }
    references.value = prepend ? [clean, ...references.value] : [...references.value, clean]
    localError.value = ''
  }

  function makePrimary(index: number) {
    if (options.isBusy() || index <= 0 || index >= references.value.length) return
    const chosen = references.value[index]!
    references.value = [chosen, ...references.value.filter((_, i) => i !== index)]
  }

  function removeReference(index: number) {
    if (options.isBusy()) return
    references.value = references.value.filter((_, i) => i !== index)
    localError.value = ''
  }

  function openFilePicker() {
    if (options.isBusy() || references.value.length >= MAX_ASSET_REFERENCES) return
    fileInput.value?.click()
  }

  async function addFiles(files: File[]) {
    if (options.isBusy() || !files.length) return
    localError.value = ''
    const remaining = MAX_ASSET_REFERENCES - references.value.length
    if (remaining <= 0) {
      localError.value = `最多支持 ${MAX_ASSET_REFERENCES} 张参考图，请先移除已有图片`
      return
    }
    if (files.length > remaining) {
      localError.value = `最多还可添加 ${remaining} 张参考图（上限 ${MAX_ASSET_REFERENCES} 张）`
      return
    }
    for (const file of files) {
      if (!isSupportedImageFile(file)) {
        localError.value = '仅支持 PNG、JPEG、WebP 格式的参考图片'
        return
      }
      if (file.size > MAX_FILE_BYTES) {
        localError.value = '单张参考图片不能超过 30 MB'
        return
      }
    }
    uploading.value = true
    try {
      const next = [...references.value]
      for (const file of files) {
        const uploaded = await uploadAPI.image(await prepareImageUpload(file))
        if (!alive || !options.isActive()) return
        const url = uploaded.url?.trim() || uploaded.path?.trim()
        if (url && !next.includes(url)) {
          next.push(url)
          references.value = [...next]
        }
      }
    } catch (error) {
      if (alive) localError.value = error instanceof Error ? error.message : '参考图上传失败，请重试'
    } finally {
      uploading.value = false
    }
  }

  function onFileChange(event: Event) {
    const input = event.target as HTMLInputElement
    const files = [...(input.files || [])]
    input.value = ''
    void addFiles(files)
  }

  function onDragEnter(event: DragEvent) {
    if (options.isBusy() || references.value.length >= MAX_ASSET_REFERENCES || !hasFilePayload(event)) return
    dragDepth++
    dragging.value = true
  }

  function onDragOver(event: DragEvent) {
    if (options.isBusy() || references.value.length >= MAX_ASSET_REFERENCES || !hasFilePayload(event)) return
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dragging.value = true
  }

  function onDragLeave() {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dragging.value = false
  }

  function onDrop(event: DragEvent) {
    dragDepth = 0
    dragging.value = false
    if (options.isBusy() || references.value.length >= MAX_ASSET_REFERENCES) return
    const files = [...(event.dataTransfer?.files || [])]
    if (files.length) void addFiles(files)
  }

  function onPaste(event: ClipboardEvent) {
    if (options.isBusy() || references.value.length >= MAX_ASSET_REFERENCES) return
    const items = [...(event.clipboardData?.items || [])]
    const files = items
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => !!file)
    if (!files.length) return
    event.preventDefault()
    void addFiles(files)
  }

  return {
    references,
    uploading,
    dragging,
    localError,
    fileInput,
    reset,
    addExistingUrl,
    makePrimary,
    removeReference,
    openFilePicker,
    onFileChange,
    onDragEnter,
    onDragOver,
    onDragLeave,
    onDrop,
    onPaste,
  }
}
