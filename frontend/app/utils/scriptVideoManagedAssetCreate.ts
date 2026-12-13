import type { PreviewAsset } from '~/utils/scriptVideoPreview'

export type CreatableManagedAssetKind = PreviewAsset['kind'] | 'crowd'

export type ExistingManagedAssetLike = Pick<PreviewAsset, 'id' | 'name' | 'kind'>

export const CREATABLE_MANAGED_ASSET_OPTIONS: ReadonlyArray<{
  value: CreatableManagedAssetKind
  label: string
}> = [
  { value: 'character', label: '角色' },
  { value: 'crowd', label: '群众' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'creature', label: '生物' },
  { value: 'audio', label: '音频' },
]

export function isCreatableManagedAssetKind(value: unknown): value is CreatableManagedAssetKind {
  return typeof value === 'string' && CREATABLE_MANAGED_ASSET_OPTIONS.some(option => option.value === value)
}

export function resolveInitialManagedAssetKind(activeTabKind?: string): CreatableManagedAssetKind {
  return isCreatableManagedAssetKind(activeTabKind) ? activeTabKind : 'character'
}

export function creatableManagedAssetLabel(kind: string): string {
  return CREATABLE_MANAGED_ASSET_OPTIONS.find(option => option.value === kind)?.label ?? '资产'
}

export function normalizeManagedAssetCreateName(
  rawName: string | undefined,
  kind: CreatableManagedAssetKind,
): string {
  const cleaned = (rawName ?? '')
    .replaceAll('@', kind === 'audio' ? ' ' : '＠')
    .trim()
    .slice(0, 180)
    .trim()
  if (!cleaned) return ''
  if (kind === 'audio' && /^(?:音频|图片)\s*\d/u.test(cleaned.normalize('NFKC'))) {
    return `素材-${cleaned}`.slice(0, 180)
  }
  return cleaned
}

export function normalizeManagedAssetLookupKey(name: string): string {
  return name.normalize('NFKC').replaceAll('@', '＠').trim().toLowerCase()
}

export function findDuplicateManagedAsset<T extends ExistingManagedAssetLike>(
  rawName: string | undefined,
  kind: CreatableManagedAssetKind,
  existingAssets: readonly T[],
): T | undefined {
  const candidate = normalizeManagedAssetCreateName(rawName, kind)
  if (!candidate) return undefined
  const candidateKey = normalizeManagedAssetLookupKey(candidate)
  const rawKey = normalizeManagedAssetLookupKey(rawName ?? '')
  return existingAssets.find((asset) => {
    const existingKey = normalizeManagedAssetLookupKey(asset.name)
    return Boolean(existingKey) && (existingKey === candidateKey || (Boolean(rawKey) && existingKey === rawKey))
  })
}

export function formatDuplicateManagedAssetMessage(
  conflict: ExistingManagedAssetLike,
  primaryAssetIds?: ReadonlySet<string>,
): string {
  const roleLabel = primaryAssetIds ? (primaryAssetIds.has(conflict.id) ? '主资产' : '子资产') : '资产'
  const kindText = creatableManagedAssetLabel(conflict.kind)
  return `已存在同名${roleLabel}「${conflict.name}」（${kindText}），资产不能同名`
}

export type ManagedAssetCreateValidation<T extends ExistingManagedAssetLike = ExistingManagedAssetLike> =
  | { ok: true; name: string }
  | { ok: false; reason: 'empty' | 'duplicate'; message: string; conflict?: T }

export function validateManagedAssetCreate<T extends ExistingManagedAssetLike>(params: {
  rawName?: string
  kind: CreatableManagedAssetKind
  existingAssets: readonly T[]
  primaryAssetIds?: ReadonlySet<string>
}): ManagedAssetCreateValidation<T> {
  const name = normalizeManagedAssetCreateName(params.rawName, params.kind)
  if (!name) {
    return { ok: false, reason: 'empty', message: '请输入资产名称' }
  }
  const conflict = findDuplicateManagedAsset(params.rawName, params.kind, params.existingAssets)
  if (conflict) {
    return {
      ok: false,
      reason: 'duplicate',
      message: formatDuplicateManagedAssetMessage(conflict, params.primaryAssetIds),
      conflict,
    }
  }
  return { ok: true, name }
}

/**
 * 手动新建的资产始终作为独立主资产建档（分配独立 subjectId，避免因角色前缀或场景后缀被自动归并为其他资产的子资产）。
 */
export function createManagedPlaceholderAsset(params: {
  id: string
  subjectId: string
  kind: CreatableManagedAssetKind
  rawName: string
  existingAssets: readonly ExistingManagedAssetLike[]
  primaryAssetIds?: ReadonlySet<string>
}): PreviewAsset {
  const validation = validateManagedAssetCreate({
    rawName: params.rawName,
    kind: params.kind,
    existingAssets: params.existingAssets,
    primaryAssetIds: params.primaryAssetIds,
  })
  if (!validation.ok) {
    throw new Error(validation.message)
  }
  const subjectId = params.subjectId.trim()
  if (!subjectId || subjectId.length > 180) {
    throw new Error('主资产主体标识无效')
  }
  if (params.kind === 'audio') {
    return {
      id: params.id,
      subjectId,
      name: validation.name,
      kind: 'audio',
      image: '',
    }
  }
  return {
    id: params.id,
    subjectId,
    name: validation.name,
    kind: params.kind === 'crowd' ? 'character' : params.kind,
    ...(params.kind === 'crowd' && { isCrowd: true }),
    image: '',
    imagePrompt: '',
  }
}

export function insertCreatedManagedAsset<T extends PreviewAsset>(assets: T[], created: T): void {
  assets.unshift(created)
}

/**
 * 角色与生物生成/添加子资产时，继承主资产的声音配置（参考音频、音色模式、声音描述与共享音色档案）。
 */
export function inheritPrimaryAssetVoiceFields(
  primary: Pick<PreviewAsset, 'kind' | 'isCrowd' | 'voiceAudio' | 'voiceMode' | 'voiceDescription' | 'voiceProfile'>,
): Partial<Pick<PreviewAsset, 'isCrowd' | 'voiceAudio' | 'voiceMode' | 'voiceDescription' | 'voiceProfile'>> {
  if (primary.isCrowd) return { isCrowd: true }
  if (primary.kind !== 'character' && primary.kind !== 'creature') return {}
  return {
    ...(primary.voiceAudio && { voiceAudio: { ...primary.voiceAudio } }),
    ...(primary.voiceMode && { voiceMode: primary.voiceMode }),
    ...(primary.voiceDescription && { voiceDescription: { ...primary.voiceDescription } }),
    ...(primary.voiceProfile && { voiceProfile: JSON.parse(JSON.stringify(primary.voiceProfile)) }),
  }
}
