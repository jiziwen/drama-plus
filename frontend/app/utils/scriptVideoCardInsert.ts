import type { PreviewAsset, PreviewCard } from '~/utils/scriptVideoPreview'

export type SegmentInsertPosition =
  | { mode: 'end' }
  | { mode: 'before'; cardId: string }
  | { mode: 'after'; cardId: string }

/**
 * 构建手动插入的新分镜片段。
 * 优先沿用相邻目标分镜已绑定的场景资产，否则回落到项目首个场景资产。
 */
export function buildInsertedSegmentCard(params: {
  id: string
  assets: readonly PreviewAsset[]
  referenceCard?: Pick<PreviewCard, 'assetIds'>
}): PreviewCard {
  const { id, assets, referenceCard } = params
  const sceneIds = new Set(assets.filter(a => a.kind === 'scene').map(a => a.id))
  const inheritedScene = (referenceCard?.assetIds ?? []).find(assetId => sceneIds.has(assetId))
  const fallbackScene = assets.find(a => a.kind === 'scene')?.id
  const assetIds = inheritedScene ? [inheritedScene] : fallbackScene ? [fallbackScene] : []

  return {
    id,
    title: '新的片段',
    duration: 5,
    summary: '',
    assetIds,
    shots: [
      {
        id: `${id}-shot`,
        duration: 5,
        camera: '',
        action: '',
        dialogue: '',
      },
    ],
    prompt: '',
    combat: false,
    status: 'draft',
    version: 1,
    manuallyAdded: true,
  }
}

export function insertSegmentCardAt<T extends { id: string }>(
  cards: readonly T[],
  newCard: T,
  position: SegmentInsertPosition,
): { nextCards: T[]; insertIndex: number } {
  const nextCards = [...cards]
  let insertIndex = nextCards.length
  if (position.mode === 'before') {
    const idx = nextCards.findIndex(item => item.id === position.cardId)
    insertIndex = idx >= 0 ? idx : 0
  } else if (position.mode === 'after') {
    const idx = nextCards.findIndex(item => item.id === position.cardId)
    insertIndex = idx >= 0 ? idx + 1 : nextCards.length
  }
  nextCards.splice(insertIndex, 0, newCard)
  return { nextCards, insertIndex }
}
