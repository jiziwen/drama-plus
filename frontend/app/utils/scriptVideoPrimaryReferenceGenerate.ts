import type { PrimaryReferenceImageSubmitPayload } from '~/components/ScriptVideoAssetPrimaryReferenceDialog.vue'

export interface PrimaryReferenceAssetLike {
  id: string
  name: string
  kind: string
  imagePrompt?: string
}

export async function runPrimaryAssetReferenceGenerate(params: {
  projectId: string
  asset: PrimaryReferenceAssetLike
  payload: PrimaryReferenceImageSubmitPayload
  saveProjectNow: (projectId: string) => Promise<unknown>
  requestGenerate: (body: {
    assetIds: [string]
    referenceImages: string[]
    prompt: string
    configId?: number
    model?: string
  }) => Promise<{ started: string[] }>
}): Promise<{ startedCount: number }> {
  const { projectId, asset, payload, saveProjectNow, requestGenerate } = params
  const previousPrompt = asset.imagePrompt
  const shouldSyncPrompt = payload.savePrompt && !!payload.prompt && payload.prompt !== (previousPrompt ?? '')
  let persistedPrompt = false

  if (shouldSyncPrompt) {
    asset.imagePrompt = payload.prompt
  }

  try {
    await saveProjectNow(projectId)
    persistedPrompt = shouldSyncPrompt
    const result = await requestGenerate({
      assetIds: [asset.id],
      referenceImages: payload.referenceImages,
      prompt: payload.prompt,
      ...(payload.configId && payload.model ? { configId: payload.configId, model: payload.model } : {}),
    })
    const startedCount = result.started.length
    if (!startedCount) {
      throw new Error('未能启动主图垫图生成，请重试')
    }
    return { startedCount }
  } catch (error) {
    if (shouldSyncPrompt) {
      asset.imagePrompt = previousPrompt
      if (persistedPrompt) {
        await saveProjectNow(projectId).catch(() => {})
      }
    }
    throw error
  }
}
