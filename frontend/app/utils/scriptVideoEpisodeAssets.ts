import type { buildScriptVideoAssetPackage } from '../../../backend/src/services/script-video-asset-package'

type AssetPackage = ReturnType<typeof buildScriptVideoAssetPackage>

export function scriptVideoVisibleAssetPackages<T extends { id: string; isCrowd?: boolean }>(assetPackage: AssetPackage, assets: readonly T[]) {
  const assetById = new Map(assets.map(asset => [asset.id, asset]))
  return assetPackage.subjects.flatMap(subject => {
    const versions = subject.versions.flatMap(version => {
      const asset = assetById.get(version.assetId)
      return asset ? [{ ...version, asset }] : []
    })
    if (!versions.length) return []
    if (subject.kind !== 'character' || !versions.some(v => v.asset.isCrowd)) return [{ ...subject, versions }]
    const solo = versions.filter(v => !v.asset.isCrowd)
    return [
      ...(solo.length ? [{ ...subject, versions: solo }] : []),
      { ...subject, id: solo.length ? 'crowd:' + subject.id : subject.id, kind: 'crowd', versions: versions.filter(v => v.asset.isCrowd) },
    ]
  })
}

export type ScriptVideoVisibleAssetPackage<T extends { id: string }> = ReturnType<typeof scriptVideoVisibleAssetPackages<T>>[number]

export function scriptVideoPrimaryPackageVersion<T extends { id: string; name: string }>(
  subject: ScriptVideoVisibleAssetPackage<T>,
) {
  return subject.versions.find(version => version.label === '默认' || version.asset.name === subject.name) ?? subject.versions[0]!
}

export function scriptVideoPrimaryAssetIds<T extends { id: string; name: string }>(
  packages: readonly ScriptVideoVisibleAssetPackage<T>[],
): Set<string> {
  return new Set(packages.map(subject => scriptVideoPrimaryPackageVersion(subject).assetId))
}

/** 项目资产共享存储，分集面板只展示与当前集有关联的资产；未提取且无分镜的分集不预先自动匹配其他集的老资产。 */
export function scriptVideoAssetsForEpisode<T extends { id: string; sourceEpisodes?: number[] }>(
  assets: readonly T[],
  episode: {
    number: number
    assetExtractionReady?: boolean
    assetPlan?: { assetIds: readonly string[] }
    allowedAssetIds?: readonly string[]
    cards?: readonly { assetIds?: readonly string[]; manualAssetIds?: readonly string[] }[]
  },
): T[] {
  if (episode.assetExtractionReady === false && !episode.cards?.length && !episode.allowedAssetIds?.length) {
    return assets.filter(asset => Boolean(asset.sourceEpisodes?.includes(episode.number)))
  }

  const plannedIds = episode.assetPlan?.assetIds ?? episode.allowedAssetIds
  if (plannedIds) {
    const ids = new Set(plannedIds)
    return assets.filter(asset => ids.has(asset.id))
  }

  const ids = new Set((episode.cards ?? []).flatMap(card => [...(card.assetIds ?? []), ...(card.manualAssetIds ?? [])]))
  return assets.filter(asset => ids.has(asset.id) || asset.sourceEpisodes?.includes(episode.number))
}
