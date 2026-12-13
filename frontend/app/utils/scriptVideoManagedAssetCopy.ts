import type { PreviewAsset } from '~/utils/scriptVideoPreview'
import {
  findDuplicateManagedAsset,
  inheritPrimaryAssetVoiceFields,
  normalizeManagedAssetCreateName,
  normalizeManagedAssetLookupKey,
  validateManagedAssetCreate,
  type CreatableManagedAssetKind,
  type ExistingManagedAssetLike,
} from './scriptVideoManagedAssetCreate'

export type ManagedAssetCopyRole = 'primary' | 'child'

export type ManagedAssetCopyValidation<T extends ExistingManagedAssetLike = ExistingManagedAssetLike> =
  | { ok: true; name: string; versionLabel: string }
  | { ok: false; reason: 'empty' | 'duplicate' | 'empty_version'; message: string; conflict?: T }

/**
 * 按原资产名称往后递增数字生成全库唯一副本名（同时避开所有主资产与子资产）：
 * - 方闲 -> 方闲2 -> 方闲3
 * - 方闲2 -> 方闲3（按末尾数字递增，不拼成 方闲22）
 * - 方闲_战损 -> 方闲_战损2
 */
export function nextCopiedManagedAssetName(
  sourceName: string,
  kind: CreatableManagedAssetKind,
  existingAssets: readonly ExistingManagedAssetLike[],
): string {
  const trimmed = sourceName.trim() || '资产'
  const match = /^(.*?)(\d+)$/u.exec(trimmed)
  const hasTrailingNumber = Boolean(match && match[1]?.trim())
  const rawBase = hasTrailingNumber ? match![1]! : trimmed
  let num = hasTrailingNumber ? Number(match![2]) + 1 : 2
  if (!Number.isSafeInteger(num) || num < 2) num = 2

  for (; ; num++) {
    const suffix = String(num)
    const maxBaseLength = Math.max(1, 180 - suffix.length)
    const candidateRaw = `${rawBase.slice(0, maxBaseLength)}${suffix}`
    const normalized = normalizeManagedAssetCreateName(candidateRaw, kind) || candidateRaw
    if (!findDuplicateManagedAsset(normalized, kind, existingAssets)) {
      return normalized
    }
  }
}

/**
 * 为复制出的子资产预填不与同主体已有形态冲突的版本名称。
 */
export function nextCopiedManagedAssetVersionLabel(
  sourceLabel: string | undefined,
  usedLabels: readonly string[],
): string {
  const clean = (sourceLabel ?? '').trim()
  const baseLabel = !clean || clean === '默认' ? '变体' : clean
  const match = /^(.*?)(\d+)$/u.exec(baseLabel)
  const hasTrailingNumber = Boolean(match && match[1]?.trim())
  const rawBase = hasTrailingNumber ? match![1]! : baseLabel
  const used = new Set(usedLabels.map(label => normalizeManagedAssetLookupKey(label)).filter(Boolean))

  if (baseLabel === '变体' && !used.has(normalizeManagedAssetLookupKey(baseLabel))) {
    return baseLabel
  }

  let num = hasTrailingNumber ? Number(match![2]) + 1 : 2
  if (!Number.isSafeInteger(num) || num < 2) num = 2

  for (; ; num++) {
    const suffix = String(num)
    const maxBaseLength = Math.max(1, 180 - suffix.length)
    const candidate = `${rawBase.slice(0, maxBaseLength)}${suffix}`
    if (!used.has(normalizeManagedAssetLookupKey(candidate))) {
      return candidate
    }
  }
}

export function validateManagedAssetCopy<T extends ExistingManagedAssetLike>(params: {
  rawName?: string
  kind: CreatableManagedAssetKind
  role: ManagedAssetCopyRole
  versionLabel?: string
  existingAssets: readonly T[]
  primaryAssetIds?: ReadonlySet<string>
}): ManagedAssetCopyValidation<T> {
  const nameCheck = validateManagedAssetCreate({
    rawName: params.rawName,
    kind: params.kind,
    existingAssets: params.existingAssets,
    primaryAssetIds: params.primaryAssetIds,
  })
  if (!nameCheck.ok) {
    return nameCheck
  }
  const effectiveRole: ManagedAssetCopyRole = params.kind === 'audio' ? 'primary' : params.role
  if (effectiveRole === 'child') {
    const versionLabel = (params.versionLabel ?? '').trim()
    if (!versionLabel || versionLabel.length > 180) {
      return { ok: false, reason: 'empty_version', message: '请填写子资产版本名称' }
    }
    return { ok: true, name: nameCheck.name, versionLabel }
  }
  return { ok: true, name: nameCheck.name, versionLabel: '' }
}

/**
 * 构建复制资产副本：
 * 1. 清空原图（image: ''），等待用户修改提示词后重新生成；
 * 2. 保留提示词、关联底图与声音配置（子资产完整继承主资产声音与音色档案；独立主资产深拷贝声音参考但解绑原音色档案 ID，避免互相覆盖）；
 * 3. 清空别名、分集来源、出图任务状态等历史记录。
 */
export function buildCopiedManagedAsset(params: {
  id: string
  source: PreviewAsset
  primary: PreviewAsset
  subjectName: string
  targetSubjectId: string
  role: ManagedAssetCopyRole
  rawName: string
  versionLabel?: string
  existingAssets: readonly ExistingManagedAssetLike[]
  primaryAssetIds?: ReadonlySet<string>
}): PreviewAsset {
  const validation = validateManagedAssetCopy({
    rawName: params.rawName,
    kind: params.source.kind,
    role: params.role,
    versionLabel: params.versionLabel,
    existingAssets: params.existingAssets,
    primaryAssetIds: params.primaryAssetIds,
  })
  if (!validation.ok) {
    throw new Error(validation.message)
  }
  const subjectId = params.targetSubjectId.trim()
  if (!subjectId || subjectId.length > 180) {
    throw new Error('资产主体标识无效')
  }
  const effectiveRole: ManagedAssetCopyRole = params.source.kind === 'audio' ? 'primary' : params.role
  if (params.source.kind === 'audio') {
    return {
      id: params.id,
      subjectId,
      name: validation.name,
      kind: 'audio',
      image: '',
    }
  }

  const voiceFields = effectiveRole === 'child'
    ? inheritPrimaryAssetVoiceFields(params.primary)
    : ((params.source.kind === 'character' || params.source.kind === 'creature') ? {
        ...(params.source.voiceAudio && { voiceAudio: { ...params.source.voiceAudio } }),
        ...(params.source.voiceMode && { voiceMode: params.source.voiceMode }),
        ...(params.source.voiceDescription && { voiceDescription: { ...params.source.voiceDescription } }),
      } : {})

  const copied: PreviewAsset = {
    id: params.id,
    subjectId,
    name: validation.name,
    kind: params.source.kind,
    ...(params.source.isCrowd && { isCrowd: true }),
    image: '',
    imagePrompt: params.source.imagePrompt ?? '',
    ...(params.source.baseAssetId && params.source.baseAssetId !== params.id && { baseAssetId: params.source.baseAssetId }),
    ...voiceFields,
  }

  if (effectiveRole === 'child') {
    copied.versionLabel = validation.versionLabel
    copied.assetIdentity = `${params.subjectName}｜${validation.versionLabel}`
  }

  return copied
}
