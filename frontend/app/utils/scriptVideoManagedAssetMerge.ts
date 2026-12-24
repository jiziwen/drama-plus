export type ManagedAssetMergeCandidate = {
  id: string
  kind?: string
  name: string
  versionLabel?: string
  assetIdentity?: string
  subjectId?: string
  baseAssetId?: string
  aliases?: readonly string[]
}

export type OrderManagedAssetMergeOptions = {
  parentAssetId?: string
  subjectAssetIds?: readonly string[]
  primaryAssetIds?: ReadonlySet<string>
}

function normalizedStem(raw?: string): string {
  const cleaned = (raw ?? '')
    .split(/[｜|]/u, 1)[0]
    .replace(/[（(][^（）()]*[）)]/gu, '')
    .trim()
  if (!cleaned) return ''
  const head = cleaned.split(/[_＿\-－·・/／\s]/u, 1)[0]?.trim() || cleaned
  return head.normalize('NFKC').toLowerCase()
}

function assetStems(asset: ManagedAssetMergeCandidate): string[] {
  const stems = new Set<string>()
  for (const raw of [asset.assetIdentity, asset.name, ...(asset.aliases ?? [])]) {
    const stem = normalizedStem(raw)
    if (stem.length >= 2) stems.add(stem)
  }
  return [...stems]
}

function isRelatedCandidate(current: ManagedAssetMergeCandidate, candidate: ManagedAssetMergeCandidate, currentStems: readonly string[]): boolean {
  if (current.subjectId && candidate.subjectId && current.subjectId === candidate.subjectId) return true
  if (candidate.baseAssetId && candidate.baseAssetId === current.id) return true
  if (!currentStems.length) return false
  const candidateStems = assetStems(candidate)
  return currentStems.some(cur => candidateStems.some(other =>
    cur === other || (cur.length >= 2 && other.startsWith(cur)) || (other.length >= 2 && cur.startsWith(other)),
  ))
}

/**
 * 排列「合并到…」的目标资产候选（保留全部同类型资产，不删减，仅调整顺序）：
 * 0. 自己的主图（当前子资产所属主体的主图）排第 1 位并作为默认选中项；
 * 1. 参考底图（current.baseAssetId）；
 * 2. 同主体其它形态；
 * 3. 名称/主体相关的其它主资产；
 * 4. 名称/主体相关的其它子形态；
 * 5. 其它主资产；
 * 6. 其它子形态（放最后）。
 */
export function orderManagedAssetMergeCandidates<T extends ManagedAssetMergeCandidate>(
  allAssets: readonly T[],
  current: ManagedAssetMergeCandidate | undefined,
  options: OrderManagedAssetMergeOptions = {},
): T[] {
  if (!current || current.kind === 'audio') return []
  const candidates = allAssets.filter(item => item.id !== current.id && item.kind === current.kind)
  if (candidates.length <= 1) return candidates

  const parentId = options.parentAssetId && options.parentAssetId !== current.id ? options.parentAssetId : undefined
  const baseId = current.baseAssetId && current.baseAssetId !== current.id && current.baseAssetId !== parentId
    ? current.baseAssetId
    : undefined
  const siblingIds = new Set((options.subjectAssetIds ?? []).filter(id => id !== current.id))
  const primaryIds = options.primaryAssetIds
  const currentStems = assetStems(current)

  const rankOf = (item: T) => {
    if (parentId && item.id === parentId) return 0
    if (baseId && item.id === baseId) return 1
    if (siblingIds.has(item.id)) return 2
    const isPrimary = primaryIds ? primaryIds.has(item.id) : false
    if (isRelatedCandidate(current, item, currentStems)) return isPrimary ? 3 : 4
    return isPrimary ? 5 : 6
  }

  return candidates
    .map((item, index) => ({ item, index, rank: rankOf(item) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(entry => entry.item)
}

export function formatManagedAssetMergeOption(
  candidate: Pick<ManagedAssetMergeCandidate, 'id' | 'name' | 'versionLabel'>,
  options: { parentAssetId?: string } = {},
) {
  const isOwnPrimary = Boolean(options.parentAssetId && candidate.id === options.parentAssetId)
  const suffix = candidate.versionLabel
    ? (isOwnPrimary ? `（${candidate.versionLabel} · 主图）` : `（${candidate.versionLabel}）`)
    : (isOwnPrimary ? '（主图）' : '')
  return {
    value: candidate.id,
    label: `${candidate.name}${suffix}`,
  }
}
