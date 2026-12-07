import { ref, shallowRef, watch, type Ref } from 'vue'
import { scriptVideoRequest } from '~/utils/scriptVideoClient'
import type { CrossProjectImageLibrary } from '~/utils/scriptVideoCrossProjectImages'

const EMPTY_LIBRARY: CrossProjectImageLibrary = { projects: [], items: [] }

export function useScriptVideoCrossProjectImages(groupRevision?: Ref<number>) {
  const library = shallowRef<CrossProjectImageLibrary>(EMPTY_LIBRARY)
  const loading = ref(false)
  const error = ref('')
  let requestVersion = 0

  async function loadLibrary() {
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    try {
      const data = await scriptVideoRequest<CrossProjectImageLibrary>('/asset-image-library')
      if (version !== requestVersion) return
      library.value = {
        projects: Array.isArray(data?.projects) ? data.projects : [],
        items: Array.isArray(data?.items) ? data.items : [],
      }
    } catch (err) {
      if (version !== requestVersion) return
      error.value = err instanceof Error ? err.message : '读取跨项目资产图库失败'
    } finally {
      if (version === requestVersion) loading.value = false
    }
  }

  if (groupRevision) {
    watch(groupRevision, () => {
      requestVersion++
      loading.value = false
      error.value = ''
      library.value = EMPTY_LIBRARY
    })
  }

  return {
    crossProjectImageLibrary: library,
    crossProjectImageLibraryLoading: loading,
    crossProjectImageLibraryError: error,
    loadCrossProjectImageLibrary: loadLibrary,
  }
}
