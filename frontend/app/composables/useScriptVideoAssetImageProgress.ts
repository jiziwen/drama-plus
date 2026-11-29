import { computed, type Ref } from 'vue'
import type { PreviewAsset } from '../utils/scriptVideoPreview'

type ImageAsset = Pick<PreviewAsset, 'id' | 'imageStatus' | 'imageBatchId'>
type Project = { id: string; assets: readonly ImageAsset[] }

export function useScriptVideoAssetImageProgress(project: Readonly<Ref<Project>>, submissions: ReadonlySet<string>) {
  return computed(() => {
    const { id: projectId, assets } = project.value
    const batchId = assets.find(asset => asset.imageStatus === 'generating' && asset.imageBatchId)?.imageBatchId
      ?? assets.find(asset => asset.imageBatchId)?.imageBatchId
    let running = 0, succeeded = 0, failed = 0, waitingForImage = 0, submitting = 0
    for (const asset of assets) {
      if (submissions.has(`${projectId}/${asset.id}`)) submitting++
      if (asset.imageStatus === 'generating') running++
      else if (!batchId || asset.imageBatchId !== batchId) continue
      else if (asset.imageStatus === 'completed') succeeded++
      else if (asset.imageStatus === 'failed') failed++
      else if (asset.imageStatus === 'delivery_pending') waitingForImage++
    }
    const settled = succeeded + failed + waitingForImage
    const total = settled + running
    return total || submitting ? { total, settled, running, succeeded, failed, waitingForImage, submitting } : null
  })
}
