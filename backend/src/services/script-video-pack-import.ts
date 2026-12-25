import { stripCharacterLayout } from './script-video-asset-image-prompt.js'
import { applyTransferLinks } from './script-video-asset-transfer.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getAbsolutePath, saveUploadedFile } from '../utils/storage.js'
import { episodeAssetSourceDigest } from './script-video-episode-assets.js'
import { reconcileImportedPackEpisodeAssets } from './script-video-pack-episode-assets.js'
import { cardHasGeneratedVideo, mergeImportedEpisodeCards } from './script-video-pack-card-merge.js'
import { createPackVideoImporter } from './script-video-pack-videos.js'
import { inheritScriptVideoSubjectVoices } from './script-video-project-voices.js'
import {
  applyPackVoiceFields,
  buildImportedPackCard,
  linkPackBaseAssets,
  resolveAssetIdByNameOrIdentity,
  resolvePackStylePreset,
} from './script-video-pack-fields.js'
import {
  normalizePackKey,
  normalizeZipPath,
  PACK_AUDIO_MIME,
  parseDramaPackJsonInput,
  parseDramaPackUpload,
  validateDramaPackSemantics,
  type DramaPack,
  type DramaPackAsset,
  type DramaPackConflictPolicy,
  type ParsedDramaPack,
} from './script-video-pack-parser.js'
import {
  makeScriptVideoEpisode,
  ScriptVideoStoreError,
  type ScriptVideoProject,
  type ScriptVideoStore,
} from './script-video-store.js'
import type { ScriptVideoCard, ScriptVideoProduction, ScriptVideoStylePreset } from './script-video-types.js'
import { isScriptVideoVoiceAssetKind } from './script-video-voice-profile.js'

export {
  parseDramaPackJsonInput,
  parseDramaPackUpload,
  type DramaPack,
  type DramaPackAsset,
  type DramaPackConflictPolicy,
  type ParsedDramaPack,
}

export type DramaPackPreview = {
  schema: 'drama-pack-v1'
  projectTitle?: string
  stylePresetName?: string
  assets: {
    total: number
    createCount: number
    reuseCount: number
    bundledImageCount: number
    bundledAudioCount: number
    items: Array<{
      name: string
      kind: DramaPackAsset['kind']
      assetIdentity?: string
      baseAssetName?: string
      isPlaceholder?: boolean
      action: 'create' | 'reuse'
      existingId?: string
      hasExistingImage: boolean
      hasBundledImage: boolean
      hasBundledAudio: boolean
    }>
  }
  episodes: Array<{
    number: number
    title: string
    action: 'create' | 'update' | 'skip'
    segmentCount: number
    totalDuration: number
    hasExistingVideos: boolean
    existingEpisodeId?: string
  }>
  warnings: string[]
}

export type DramaPackCommitSummary = {
  linkedEpisodes?: number
  createdAssets: number
  reusedAssets: number
  uploadedImages: number
  uploadedAudios: number
  createdEpisodes: number
  updatedEpisodes: number
  skippedEpisodes: number
  importedSegments: number
  importedEpisodeIds: string[]
  warnings: string[]
}

function splitIdentity(identity?: string): { subjectId?: string; versionLabel?: string } {
  if (!identity) return {}
  const sep = identity.includes('｜') ? '｜' : identity.includes('|') ? '|' : ''
  if (!sep) return {}
  const idx = identity.indexOf(sep)
  const left = identity.slice(0, idx).trim()
  const right = identity.slice(idx + 1).trim()
  if (!left || !right) return {}
  return { subjectId: `subject-${normalizePackKey(left)}`, versionLabel: right }
}

function findMatchingAsset(existingAssets: readonly any[], incoming: DramaPackAsset) {
  const incomingIdentity = incoming.assetIdentity ? normalizePackKey(incoming.assetIdentity) : ''
  const incomingName = normalizePackKey(incoming.name)
  if (incomingIdentity) {
    const byIdentity = existingAssets.find(asset =>
      asset.kind === incoming.kind &&
      typeof asset.assetIdentity === 'string' &&
      normalizePackKey(asset.assetIdentity) === incomingIdentity,
    )
    if (byIdentity) return byIdentity
  }
  return existingAssets.find(asset =>
    asset.kind === incoming.kind && normalizePackKey(String(asset.name || '')) === incomingName,
  )
}

function isEmptyStarterEpisode(project: ScriptVideoProject) {
  if (project.episodes.length !== 1) return undefined
  const ep = project.episodes[0]
  if (!ep) return undefined
  const blankScript = !String(ep.script || '').trim() && !String(ep.confirmedScript || '').trim()
  const noCards = !Array.isArray(ep.cards) || ep.cards.length === 0
  const noTasks = !Array.isArray(ep.tasks) || ep.tasks.length === 0
  return blankScript && noCards && noTasks ? ep : undefined
}

function buildPackProduction(
  project: ScriptVideoProject,
  assets: readonly any[],
  episodeAssetIds: readonly string[],
  stylePresetOverride?: ScriptVideoStylePreset,
): ScriptVideoProduction {
  const allowed = new Set(episodeAssetIds)
  const characters = assets
    .filter(asset => isScriptVideoVoiceAssetKind(asset.kind) && allowed.has(asset.id))
    .slice(0, 40)
    .map(asset => ({
      name: String(asset.name),
      appearance: String(asset.assetIdentity || asset.name),
      voice: asset.voiceAudio?.name
        ? `已绑定参考音频：${asset.voiceAudio.name}`
        : asset.voiceDescription?.text || '沿用项目声音设定',
    }))
  const effectiveStyle = stylePresetOverride ?? project.settings?.stylePreset
  return {
    coreRhythm: '外部剧作包（Drama Pack v1）导入，按预设镜头与总时长执行。',
    visualSpecs: '遵循外部制作包正文与 @资产名 引用，保持风格一致。',
    shotRhythm: '按单段最多 30 秒及自然剧情断点编排。',
    dialogueRules: '严格保留外部制作包配音指令与台词原句。',
    interfaceRules: '无额外系统界面改写。',
    costumeRules: '按已绑定项目资产原名引用。',
    sceneAndCamera: '严格按分镜正文机位、构图与空间连贯性执行。',
    soundAndEditing: '严格按分镜正文音效与配音标注执行。',
    continuityReview: '段间衔接由各段首尾镜状态与尾帧参考衔接。',
    characters,
    ...(effectiveStyle && { stylePreset: effectiveStyle }),
  }
}

export function previewDramaPackImport(
  project: ScriptVideoProject,
  parsed: ParsedDramaPack,
  options: { conflictPolicy?: DramaPackConflictPolicy } = {},
): DramaPackPreview {
  const conflictPolicy: DramaPackConflictPolicy = options.conflictPolicy === 'skip' ? 'skip' : 'update'
  const warnings = validateDramaPackSemantics(parsed)
  const resolvedStyle = resolvePackStylePreset(parsed.pack.project?.stylePreset)
  const assetItems = parsed.pack.assets.map(incoming => {
    const matched = findMatchingAsset(project.assets, incoming)
    const isPlaceholder = incoming.kind !== 'audio' && !incoming.imageFile && !incoming.imagePrompt?.trim()
    if (incoming.kind === 'audio' && !incoming.audioFile && !matched) {
      warnings.push(`独立音频资产「${incoming.name}」未随包附带音频文件且项目中不存在同名音频，导入时将跳过新建（建议导出 .zip 携带音频）`)
    }
    return {
      name: incoming.name,
      kind: incoming.kind,
      ...(incoming.assetIdentity && { assetIdentity: incoming.assetIdentity }),
      ...(incoming.baseAssetName && { baseAssetName: incoming.baseAssetName }),
      ...(isPlaceholder && { isPlaceholder: true }),
      action: matched ? ('reuse' as const) : ('create' as const),
      existingId: matched?.id,
      hasExistingImage: Boolean(matched?.image || matched?.voiceAudio?.url),
      hasBundledImage: Boolean(incoming.imageFile),
      hasBundledAudio: Boolean(incoming.audioFile),
    }
  })

  const starter = isEmptyStarterEpisode(project)
  const episodes = parsed.pack.episodes.map(ep => {
    const existing = project.episodes.find(item => item.number === ep.number && item.id !== starter?.id)
    const hasExistingVideos = Boolean(existing?.cards?.some((card: any) => cardHasGeneratedVideo(card)))
    const action = !existing
      ? ('create' as const)
      : conflictPolicy === 'skip' ? ('skip' as const) : ('update' as const)
    if (action === 'update' && hasExistingVideos) {
      warnings.push(`第 ${ep.number} 集含已生成视频的分镜段，更新时将自动保留已有视频与该段提示词不被重置`)
    }
    return {
      number: ep.number,
      title: ep.title,
      action,
      segmentCount: ep.segments.length,
      totalDuration: ep.segments.reduce((sum, seg) => sum + seg.duration, 0),
      hasExistingVideos,
      ...(existing && { existingEpisodeId: existing.id }),
    }
  })

  return {
    schema: 'drama-pack-v1',
    ...(parsed.pack.project?.title && { projectTitle: parsed.pack.project.title }),
    ...(resolvedStyle?.name && { stylePresetName: resolvedStyle.name }),
    assets: {
      total: assetItems.length,
      createCount: assetItems.filter(item => item.action === 'create').length,
      reuseCount: assetItems.filter(item => item.action === 'reuse').length,
      bundledImageCount: assetItems.filter(item => item.hasBundledImage).length,
      bundledAudioCount: assetItems.filter(item => item.hasBundledAudio).length,
      items: assetItems,
    },
    episodes,
    warnings,
  }
}

export async function commitDramaPackImport(
  store: ScriptVideoStore,
  projectId: string,
  parsed: ParsedDramaPack,
  options: {
    conflictPolicy?: DramaPackConflictPolicy
    overwriteExistingMedia?: boolean
    transfer?: { overwriteIds: Set<string>; restoreLinks: boolean }
  } = {},
): Promise<{ project: ScriptVideoProject; summary: DramaPackCommitSummary }> {
  const conflictPolicy: DramaPackConflictPolicy = options.conflictPolicy === 'skip' ? 'skip' : 'update'
  const transfer = options.transfer
  if (transfer && (parsed.pack.episodes.length || !parsed.pack.assets.length)) {
    throw new ScriptVideoStoreError('请选择仅含资产的 ZIP 数据包')
  }
  const warnings = validateDramaPackSemantics(parsed)

  const uploadedPaths: string[] = []
  const restoreVideos = createPackVideoImporter(parsed, uploadedPaths)
  const savedImages = new Map<string, string>()
  const savedAudios = new Map<string, { url: string; name: string; mimeType?: string }>()

  try {
    return await store.mutate(projectId, async record => {
      const { project, jobs } = record
      const targets = new Map<DramaPackAsset, ScriptVideoProject['assets'][number]>()
      for (const asset of parsed.pack.assets) {
        const current = transfer && findMatchingAsset(project.assets, asset)
        const keep = current && !transfer?.overwriteIds.has(current.id)
        if (asset.imageFile && !(keep && current.image)) {
          const key = normalizeZipPath(asset.imageFile)
          if (!savedImages.has(key)) {
            const media = parsed.mediaFiles.get(key)!
            const rel = await saveUploadedFile(media.data, 'uploads', media.fileName)
            uploadedPaths.push(rel)
            savedImages.set(key, `/${rel}`)
          }
        }
        if (asset.audioFile && !(keep && current.voiceAudio)) {
          const key = normalizeZipPath(asset.audioFile)
          if (!savedAudios.has(key)) {
            const media = parsed.mediaFiles.get(key)!
            const ext = path.extname(media.fileName).toLowerCase()
            const rel = await saveUploadedFile(media.data, 'uploads', media.fileName)
            uploadedPaths.push(rel)
            savedAudios.set(key, {
              url: `/${rel}`,
              name: media.fileName,
              ...(PACK_AUDIO_MIME[ext] && { mimeType: PACK_AUDIO_MIME[ext] }),
            })
          }
        }
      }

      const starter = isEmptyStarterEpisode(project)

      const packStylePreset = resolvePackStylePreset(parsed.pack.project?.stylePreset)
      if (!transfer && packStylePreset) {
        project.settings = { ...(project.settings || {}), stylePreset: packStylePreset }
      }

      for (const ep of parsed.pack.episodes) {
        const existing = project.episodes.find(item => item.number === ep.number && item.id !== starter?.id)
        if (!existing || conflictPolicy === 'skip') continue
        const busyJob = jobs.some(job => job.episodeId === existing.id && (job.status === 'queued' || job.status === 'running'))
        const busyTask = existing.tasks?.some((task: any) => task.status === 'processing')
        if (busyJob || busyTask) {
          throw new ScriptVideoStoreError(`第 ${ep.number} 集当前有正在运行的生成任务，请等待结束后再导入覆盖`, 409, 'PROJECT_BUSY')
        }
      }

      let createdAssets = 0
      let reusedAssets = 0
      let uploadedImages = 0
      let uploadedAudios = 0
      const packNameToId = new Map<string, string>()

      for (const incoming of parsed.pack.assets) {
        const bundledImageUrl = incoming.imageFile ? savedImages.get(normalizeZipPath(incoming.imageFile)) : undefined
        const bundledAudio = incoming.audioFile ? savedAudios.get(normalizeZipPath(incoming.audioFile)) : undefined
        const identityParts = splitIdentity(incoming.assetIdentity)
        const existing = findMatchingAsset(project.assets, incoming)
        const nameKey = normalizePackKey(incoming.name)
        const kindNameKey = `${incoming.kind}:${nameKey}`

        if (existing) {
          const overwriteExistingMedia = transfer ? transfer.overwriteIds.has(existing.id) : options.overwriteExistingMedia === true
          if (transfer && overwriteExistingMedia) {
            if (incoming.voiceDescription) delete existing.voiceDescription
            if (incoming.voiceProfile) delete existing.voiceProfile
            if (incoming.confirmedVoiceAge) delete existing.confirmedVoiceAge
            if (incoming.voiceMode && !existing.voiceAudio) delete existing.voiceMode
          }
          if (existing.kind === 'character' && incoming.isCrowd) existing.isCrowd = true
          targets.set(incoming, existing)
          reusedAssets++
          if (incoming.kind !== 'audio') {
            if (incoming.imagePrompt?.trim() && (!existing.imagePrompt || (transfer ? overwriteExistingMedia : !existing.image))) {
              existing.imagePrompt = incoming.imagePrompt.trim()
            }
            if (bundledImageUrl && (!existing.image || overwriteExistingMedia)) {
              existing.image = bundledImageUrl
              existing.imageStatus = 'completed'
              delete existing.imageError
              uploadedImages++
            } else if (!existing.image && !existing.imageStatus) {
              existing.imageStatus = 'pending'
            }
          }
          if (existing.isCrowd && existing.imagePrompt) existing.imagePrompt = stripCharacterLayout(existing.imagePrompt)
          if (incoming.assetIdentity && !existing.assetIdentity) existing.assetIdentity = incoming.assetIdentity
          if (identityParts.subjectId && !existing.subjectId) existing.subjectId = identityParts.subjectId
          if (identityParts.versionLabel && !existing.versionLabel) existing.versionLabel = identityParts.versionLabel
          if (incoming.aliases?.length) {
            existing.aliases = [...new Set([...(existing.aliases || []), ...incoming.aliases])]
          }
          if (applyPackVoiceFields(existing, incoming, bundledAudio, overwriteExistingMedia).uploadedAudio) {
            uploadedAudios++
          }
          packNameToId.set(nameKey, existing.id)
          packNameToId.set(kindNameKey, existing.id)
        } else {
          if (incoming.kind === 'audio' && !bundledAudio) {
            warnings.push(`跳过新建无音频文件的独立音频资产「${incoming.name}」`)
            continue
          }
          createdAssets++
          const id = `asset-${randomUUID()}`
          const created: Record<string, any> = {
            id,
            name: incoming.name,
            kind: incoming.kind,
            ...(incoming.kind === 'character' && incoming.isCrowd && { isCrowd: true }),
            image: bundledImageUrl || '',
            ...(incoming.kind !== 'audio' && {
              imagePrompt: incoming.isCrowd && incoming.kind === 'character' ? stripCharacterLayout(incoming.imagePrompt?.trim() ?? '') : incoming.imagePrompt?.trim() ?? '',
              imageStatus: bundledImageUrl ? 'completed' : 'pending',
            }),
            ...(incoming.assetIdentity && { assetIdentity: incoming.assetIdentity }),
            ...identityParts,
            ...(incoming.aliases?.length && { aliases: [...new Set(incoming.aliases)] }),
            sourceEpisodes: [],
          }
          if (bundledImageUrl) uploadedImages++
          if (applyPackVoiceFields(created, incoming, bundledAudio, true).uploadedAudio) {
            uploadedAudios++
          }
          project.assets.push(created)
          targets.set(incoming, created)
          packNameToId.set(nameKey, id)
          packNameToId.set(kindNameKey, id)
        }
      }

      // Second pass: resolve cross-asset baseAssetName -> baseAssetId links.
      const baseRows = transfer ? parsed.pack.assets.filter(row => {
        const target = targets.get(row)
        return target && (!target.baseAssetId || transfer.overwriteIds.has(target.id))
      }) : parsed.pack.assets
      linkPackBaseAssets(baseRows, packNameToId, project.assets, warnings)
      project.assets = inheritScriptVideoSubjectVoices(project.assets)
      const isPureAssetStagePack = !transfer && parsed.pack.episodes.length === 0 && parsed.pack.assets.length > 0
      const linkedEpisodes = (transfer?.restoreLinks || isPureAssetStagePack)
        ? applyTransferLinks(project, parsed.pack, targets)
        : 0

      const resolveAssetIdsByNames = (names?: readonly string[]) => {
        const ids: string[] = []
        for (const name of names || []) {
          const id = resolveAssetIdByNameOrIdentity(name, packNameToId, project.assets)
          if (id) ids.push(id)
        }
        return ids
      }

      const bundledAssetIds = new Set(packNameToId.values())
      let createdEpisodes = 0
      let updatedEpisodes = 0
      let skippedEpisodes = 0
      let importedSegments = 0
      const importedEpisodeIds: string[] = []
      let starterConsumed = false

      for (const incomingEp of parsed.pack.episodes) {
        let target = project.episodes.find(item => item.number === incomingEp.number && item.id !== starter?.id)
        if (target && conflictPolicy === 'skip') {
          skippedEpisodes++
          continue
        }
        const isExistingUpdate = Boolean(target)
        if (target) {
          updatedEpisodes++
        } else if (starter && !starterConsumed) {
          target = starter
          starterConsumed = true
          createdEpisodes++
        } else {
          target = makeScriptVideoEpisode()
          project.episodes.push(target)
          createdEpisodes++
        }

        const incomingScript = incomingEp.script.trim()
        const prevScript = isExistingUpdate ? String(target.script || '').trim() : ''
        const preserveExistingScript = isExistingUpdate && !incomingScript && Boolean(prevScript)
        const scriptText = preserveExistingScript ? prevScript : incomingScript
        const hasSegments = incomingEp.segments.length > 0
        const preserveExistingCards = isExistingUpdate && !hasSegments && Array.isArray(target.cards) && target.cards.length > 0
        const prevAssetDigest = isExistingUpdate ? target.assetSourceDigest : undefined
        const prevAssetReady = Boolean(prevScript && prevAssetDigest && prevAssetDigest === episodeAssetSourceDigest(prevScript))

        target.number = incomingEp.number
        target.title = incomingEp.title.trim() || target.title
        target.script = scriptText
        target.confirmedScript = scriptText
        target.confirmed = Boolean(scriptText) || hasSegments || preserveExistingCards
        if (!preserveExistingCards) {
          target.outlineConfirmed = hasSegments
          target.stage = hasSegments ? 'production' : 'materials'
        }
        target.storyboardMode = incomingEp.storyboardMode || target.storyboardMode || 'original'

        const episodeAssetSet = new Set<string>(resolveAssetIdsByNames(incomingEp.assetNames))
        const builtCards: ScriptVideoCard[] = []
        for (const [idx, seg] of incomingEp.segments.entries()) {
          const card = buildImportedPackCard(seg, idx, incomingEp.number, packNameToId, project.assets, resolveAssetIdsByNames, warnings)
          await restoreVideos(seg, card)
          builtCards.push(card)
        }
        const mergedEpisodeCards = !preserveExistingCards && isExistingUpdate
          ? mergeImportedEpisodeCards({
              episodeNumber: incomingEp.number,
              prevCards: target.cards,
              prevSelectedCardId: target.selectedCardId,
              prevTasks: target.tasks,
              incomingCards: builtCards,
              overwriteExistingMedia: options.overwriteExistingMedia,
              warnings,
            })
          : undefined
        const cards = mergedEpisodeCards ? mergedEpisodeCards.cards : builtCards
        for (const card of cards) {
          for (const id of card.assetIds) episodeAssetSet.add(id)
        }

        const resolvedAssetIds = [...episodeAssetSet]
        const referencedNames = [
          ...(incomingEp.assetNames ?? []),
          ...incomingEp.segments.flatMap(seg => [
            ...(seg.assetNames ?? []), ...(seg.manualAssetNames ?? []), ...(seg.manualReferenceAssetNames ?? []),
            ...(seg.assetOverrides ?? []).map(override => override.assetName),
          ]),
        ]
        const epStylePreset = resolvePackStylePreset(incomingEp.stylePreset)
        target.production = hasSegments
          ? buildPackProduction(project, project.assets, resolvedAssetIds, epStylePreset)
          : (epStylePreset ? { ...(target.production || {}), stylePreset: epStylePreset } : target.production)
        if (!preserveExistingCards) {
          target.cards = cards
          target.selectedCardId = mergedEpisodeCards ? mergedEpisodeCards.selectedCardId : (cards[0]?.id || '')
          target.tasks = mergedEpisodeCards ? mergedEpisodeCards.tasks : []
        }

        reconcileImportedPackEpisodeAssets({
          episode: target,
          scriptText,
          hasSegments: hasSegments || preserveExistingCards,
          explicitAssetNames: incomingEp.assetNames,
          sourceDigest: incomingEp.assetSourceDigest,
          bundledReferences: referencedNames.every(name => packNameToId.has(normalizePackKey(name))),
          bundledAssetIds,
          resolvedAssetIds,
          projectAssets: project.assets,
        })
        if (preserveExistingScript && prevAssetReady && parsed.pack.assets.length === 0) {
          target.assetExtractionReady = true
          if (prevAssetDigest) target.assetSourceDigest = prevAssetDigest
        }
        importedSegments += cards.length
        importedEpisodeIds.push(target.id)
      }

      if (!transfer) project.episodes.sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0))
      if (importedEpisodeIds.length) project.episodeId = importedEpisodeIds[0]

      const summary: DramaPackCommitSummary = {
        ...(transfer && { linkedEpisodes }),
        createdAssets,
        reusedAssets,
        uploadedImages,
        uploadedAudios,
        createdEpisodes,
        updatedEpisodes,
        skippedEpisodes,
        importedSegments,
        importedEpisodeIds,
        warnings,
      }
      return { result: { project, summary }, documentChanged: true }
    })
  } catch (error) {
    for (const rel of uploadedPaths) {
      await fs.rm(getAbsolutePath(rel), { force: true }).catch(() => {})
    }
    throw error
  }
}
