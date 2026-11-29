import { createHash } from 'node:crypto'
import { z } from 'zod'
import { scriptVideoCardSceneIds, scriptVideoShotSourceScene } from './script-video-asset-bindings.js'
import { scriptVideoAssetSourceScenes } from './script-video-asset-scenes.js'
import { episodeAssetSourceDigest } from './script-video-episode-assets.js'
import { withoutInvalidSpeechBoundaries } from './script-video-speech-planning.js'
import { isScriptVideoStylePreset, type ScriptVideoStylePreset } from './script-video-style.js'
import {
  assertScriptVideoFormal, formalFields, outlineFields, productionFields, scriptVideoVoiceDescriptionSchema,
  ScriptVideoAIError, shotFields, sourceDialogue,
} from './script-video-types.js'

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/u, '请填写稳定编号，仅使用英文字母、数字、点、下划线或连字符')
const title = z.string().trim().min(1).max(240)
const text = z.string().trim().min(1)
const sceneId = text.max(80)
const digest = z.string().regex(/^[a-f0-9]{64}$/u, '请填写 64 位小写 SHA-256 摘要')
const common = { schemaVersion: z.literal(1), projectKey: id, rulesVersion: text.max(160) }
const subjectSchema = z.strictObject({ id, name: title, kind: z.enum(['character', 'scene', 'prop', 'creature']) })
const assetSchema = z.strictObject({
  id, subjectId: id, name: title, versionLabel: text.max(120), aliases: z.array(text.max(180)).max(200).optional(),
  imagePrompt: text.max(16000), voiceDescription: scriptVideoVoiceDescriptionSchema.optional(),
})
const evidenceFields = { assetId: id, label: text.max(180), quote: text.max(160), offset: z.number().int().nonnegative(), sceneId: sceneId.optional() }
const episodeSchema = z.strictObject({
  id, number: z.number().int().positive().max(99999), title, script: text.max(300000), scriptDigest: digest,
  allowedAssetIds: z.array(id).max(10000),
  evidence: z.array(z.strictObject({ ...evidenceFields, usage: z.enum(['visual', 'speaker', 'mention']) })).max(20000),
})
const assetPackageSchema = z.strictObject({
  ...common, kind: z.literal('codex-assets'), title, genre: text.max(120), storyboardMode: z.enum(['cultivation', 'original']),
  subjects: z.array(subjectSchema).max(20000), assets: z.array(assetSchema).max(30000), episodes: z.array(episodeSchema).max(2000),
})
const outlineSchema = z.strictObject({ ...outlineFields.shape, id, assetIds: z.array(id), sourceSceneIds: z.array(sceneId) })
const shotSchema = z.strictObject({
  ...shotFields.shape, id, dialogue: text, visualAssetIds: z.array(id), speakerAssetIds: z.array(id), sceneId: sceneId.optional(),
  soundNotes: z.array(text.max(500)).max(50).optional(),
  evidence: z.array(z.strictObject({ ...evidenceFields, usage: z.enum(['visual', 'speaker']) })).max(200),
})
const styleSnapshotSchema = z.strictObject({ id: text, name: text, prefix: z.string().min(1).max(20000) })
  .refine(isScriptVideoStylePreset, '统一风格快照字段无效')
  .transform(snapshot => snapshot as ScriptVideoStylePreset)
const storyboardPackageSchema = z.strictObject({
  ...common, kind: z.literal('codex-storyboard'), episodeId: id, scriptDigest: digest,
  dependencies: z.array(z.strictObject({ assetId: id, digest })).max(10000),
  production: z.strictObject({
    ...productionFields.shape,
    characters: z.array(z.strictObject(productionFields.shape.characters.element.shape)),
    stylePreset: styleSnapshotSchema.optional(),
  }),
  outline: z.array(outlineSchema).min(1).max(1000),
  cards: z.array(z.strictObject({
    ...formalFields.shape, ...outlineSchema.shape, openingAssetIds: z.array(id).optional(), prompt: text.max(200000),
    dialogueThrough: z.strictObject({ line: z.number().int().nonnegative(), endCue: text.optional() }).optional(),
    shots: z.array(shotSchema).min(1).max(500),
  })).min(1).max(1000),
})
const packageSchema = z.discriminatedUnion('kind', [assetPackageSchema, storyboardPackageSchema])
const chineseSchemaError = z.locales.zhCN().localeError

export type ScriptVideoCodexSubject = z.infer<typeof subjectSchema>
export type ScriptVideoCodexAsset = z.infer<typeof assetSchema>
export type ScriptVideoCodexEpisode = z.infer<typeof episodeSchema>
export type ScriptVideoCodexAssetPackage = z.infer<typeof assetPackageSchema>
export type ScriptVideoCodexStoryboardPackage = z.infer<typeof storyboardPackageSchema>
export type ScriptVideoCodexPackages = {
  projectKey: string
  assetPackage?: ScriptVideoCodexAssetPackage
  storyboardPackages: ScriptVideoCodexStoryboardPackage[]
}
export type ScriptVideoCodexCatalog = {
  subjects: ReadonlyMap<string, ScriptVideoCodexSubject>
  assets: ReadonlyMap<string, ScriptVideoCodexAsset>
  episodes: ReadonlyMap<string, ScriptVideoCodexEpisode>
}
export type ScriptVideoCodexPackageIssue = { code: string; path: string; message: string }

export class ScriptVideoCodexPackageError extends Error {
  readonly status = 422
  readonly code = 'CODEX_PACKAGE_INVALID'

  constructor(public readonly issues: ScriptVideoCodexPackageIssue[]) {
    super(issues[0]?.message ?? 'Codex 制作包无效。')
    this.name = 'ScriptVideoCodexPackageError'
  }
}

export function scriptVideoCodexAssetDigest(asset: ScriptVideoCodexAsset) {
  const { id, subjectId, name, versionLabel, aliases, imagePrompt, voiceDescription } = asset
  const voice = voiceDescription ? [voiceDescription.text, voiceDescription.sourceLabel ?? ''] : null
  const fields = [id, subjectId, name, versionLabel, [...new Set(aliases ?? [])].sort(), imagePrompt, voice]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

function diagnostics() {
  const issues: ScriptVideoCodexPackageIssue[] = []
  return {
    add(code: string, path: string, message: string) {
      if (issues.length < 150) issues.push({ code, path, message })
    },
    requireValid() {
      if (issues.length) throw new ScriptVideoCodexPackageError(issues)
    },
  }
}
type Report = ReturnType<typeof diagnostics>['add']

function unique(values: string[], path: string, add: Report) {
  const seen = new Set<string>()
  for (const [index, value] of values.entries()) {
    if (seen.has(value)) add('DUPLICATE_ID', `${path}[${index}]`, `编号「${value}」重复。`)
    seen.add(value)
  }
  return seen
}

export function scriptVideoCodexCatalogOf(pack: ScriptVideoCodexAssetPackage): ScriptVideoCodexCatalog {
  return {
    subjects: new Map(pack.subjects.map(item => [item.id, item])),
    assets: new Map(pack.assets.map(item => [item.id, item])),
    episodes: new Map(pack.episodes.map(item => [item.id, item])),
  }
}

type Evidence = z.infer<typeof episodeSchema>['evidence'][number]
type Scenes = ReturnType<typeof scriptVideoAssetSourceScenes>

function checkEvidence(item: Evidence, script: string, scenes: Scenes, path: string, add: Report) {
  const end = item.offset + item.quote.length
  if (script.slice(item.offset, end) !== item.quote)
    add('SOURCE_QUOTE_MISMATCH', path, '引句与该位置的原剧本不一致。')
  if (scenes.length || item.sceneId) {
    if (!scenes.some(scene => scene.id === item.sceneId && item.offset >= scene.start && end <= scene.end))
      add('SOURCE_SCENE_MISMATCH', path, '原文位置与场次编号不一致。')
  }
}

function checkEpisode(episode: ScriptVideoCodexEpisode, path: string, add: Report) {
  if (episodeAssetSourceDigest(episode.script) !== episode.scriptDigest)
    add('SCRIPT_DIGEST_MISMATCH', `${path}.scriptDigest`, `第 ${episode.number} 集正文摘要与剧本不一致。`)
  const allowed = unique(episode.allowedAssetIds, `${path}.allowedAssetIds`, add)
  const scenes = scriptVideoAssetSourceScenes(episode.script)
  const used = new Set<string>()
  for (const [index, item] of episode.evidence.entries()) {
    const evidencePath = `${path}.evidence[${index}]`
    checkEvidence(item, episode.script, scenes, evidencePath, add)
    if (item.usage === 'mention') continue
    used.add(item.assetId)
    if (!allowed.has(item.assetId)) add('ASSET_OUTSIDE_EPISODE', evidencePath, `资产「${item.assetId}」未列入本集可用资产。`)
  }
  for (const [index, assetId] of episode.allowedAssetIds.entries()) {
    if (!used.has(assetId)) add('ASSET_EVIDENCE_MISSING', `${path}.allowedAssetIds[${index}]`, `资产「${assetId}」缺少本集入画或发声依据。`)
  }
}

export function parseScriptVideoCodexPackages(files: unknown[]): ScriptVideoCodexPackages {
  const { add, requireValid } = diagnostics()
  let projectKey = ''
  let assetPackage: ScriptVideoCodexAssetPackage | undefined
  const storyboardPackages: ScriptVideoCodexStoryboardPackage[] = []
  const seenEpisodes = new Set<string>()
  if (!Array.isArray(files) || !files.length || files.length > 2001)
    throw new ScriptVideoCodexPackageError([{ code: 'PACKAGE_COUNT', path: 'packages', message: '请选择一份资产包或至少一份分镜包，每批最多 2001 份。' }])
  for (const [index, file] of files.entries()) {
    const path = `packages[${index}]`
    const parsed = packageSchema.safeParse(file, { error: chineseSchemaError })
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const suffix = issue.path.map(part => typeof part === 'number' ? `[${part}]` : `.${String(part)}`).join('')
        const message = issue.code === 'unrecognized_keys' ? '包含未定义字段 ' + issue.keys.join('、')
          : issue.path[0] === 'kind' ? '请提供 Codex 项目资产包或分集分镜包。'
          : issue.path[0] === 'schemaVersion' ? '当前仅支持第 1 版制作包。' : issue.message
        add('PACKAGE_FORMAT', path + suffix, message)
      }
      continue
    }
    const pack = parsed.data
    projectKey ||= pack.projectKey
    if (pack.projectKey !== projectKey) add('PROJECT_MISMATCH', `${path}.projectKey`, '同一批制作包须来自同一个项目。')
    if (pack.kind === 'codex-assets') {
      if (assetPackage) add('ASSET_PACKAGE_DUPLICATE', path, '每批只接收一份项目资产包。')
      assetPackage = pack
      if (!(pack.subjects.length || pack.assets.length || pack.episodes.length)) add('EMPTY_ASSET_PACKAGE', path, '资产包须包含本次交付的资产、主体或分集。')
      unique(pack.subjects.map(item => item.id), `${path}.subjects`, add)
      unique(pack.assets.map(item => item.id), `${path}.assets`, add)
      unique(pack.episodes.map(item => item.id), `${path}.episodes`, add)
      unique(pack.episodes.map(item => String(item.number)), `${path}.episodes.number`, add)
      pack.episodes.forEach((episode, at) => checkEpisode(episode, `${path}.episodes[${at}]`, add))
    } else {
      if (seenEpisodes.has(pack.episodeId)) add('STORYBOARD_DUPLICATE', path, `分集「${pack.episodeId}」有两份分镜包。`)
      seenEpisodes.add(pack.episodeId)
      storyboardPackages.push(pack)
      checkStoryboardStructure(pack, path, add)
    }
  }
  requireValid()
  return { projectKey, assetPackage, storyboardPackages }
}

function checkStoryboardStructure(pack: ScriptVideoCodexStoryboardPackage, path: string, add: Report) {
  unique(pack.dependencies.map(item => item.assetId), `${path}.dependencies`, add)
  unique(pack.outline.map(item => item.id), `${path}.outline`, add)
  unique(pack.cards.map(item => item.id), `${path}.cards`, add)
  if (pack.cards.length !== pack.outline.length || pack.cards.some((card, index) => card.id !== pack.outline[index]?.id))
    add('OUTLINE_CARD_MISMATCH', `${path}.outline`, '大纲和正式片段的编号及顺序须一致。')
  try {
    assertScriptVideoFormal({ script: '', assets: [], production: pack.production,
      cards: pack.cards.map(card => ({ ...card, status: 'draft', version: 1 })) })
  } catch (error) {
    if (!(error instanceof ScriptVideoAIError)) throw error
    for (const issue of error.issues) add(issue.code, `${path}.cards`, issue.message)
  }
}

export function validateScriptVideoCodexCatalog(catalog: ScriptVideoCodexCatalog) {
  const { add, requireValid } = diagnostics()
  unique([...catalog.episodes.values()].map(episode => String(episode.number)), 'episodes.number', add)
  for (const asset of catalog.assets.values()) {
    const subject = catalog.subjects.get(asset.subjectId)
    if (!subject) add('SUBJECT_MISSING', `assets.${asset.id}.subjectId`, `子资产「${asset.name}」引用了缺失的主体「${asset.subjectId}」。`)
    else if (asset.voiceDescription && subject.kind !== 'character')
      add('VOICE_ASSET_KIND', `assets.${asset.id}.voiceDescription`, '试音说明只用于角色子资产。')
  }
  for (const episode of catalog.episodes.values()) {
    for (const [index, item] of episode.evidence.entries()) {
      const path = `episodes.${episode.id}.evidence[${index}]`
      const asset = catalog.assets.get(item.assetId)
      if (!asset) add('ASSET_MISSING', path, `第 ${episode.number} 集引用了缺失的子资产「${item.assetId}」。`)
      else if (item.usage === 'speaker' && catalog.subjects.get(asset.subjectId)?.kind !== 'character')
        add('SPEAKER_ASSET_KIND', path, `「${asset.name}」的资产类型不能用作说话人。`)
    }
  }
  requireValid()
}

export function validateScriptVideoCodexStoryboards(parsed: ScriptVideoCodexPackages, catalog: ScriptVideoCodexCatalog) {
  const { add, requireValid } = diagnostics()
  for (const pack of parsed.storyboardPackages) {
    const path = `storyboards.${pack.episodeId}`
    const episode = catalog.episodes.get(pack.episodeId)
    if (!episode) {
      add('EPISODE_MISSING', path, `找不到分集「${pack.episodeId}」，请先导入该集的资产包。`)
      continue
    }
    if (episode.scriptDigest !== pack.scriptDigest)
      add('SCRIPT_DIGEST_MISMATCH', `${path}.scriptDigest`, `分镜使用的剧本与第 ${episode.number} 集本次导入的剧本版本不一致。`)
    const allowed = new Set(episode.allowedAssetIds)
    const scenes = scriptVideoAssetSourceScenes(episode.script)
    const sceneIds = new Set(scenes.map(scene => scene.id))
    const sourceUses = new Set(episode.evidence.map(item => JSON.stringify([item.assetId, item.usage, item.sceneId])))
    const hasSpeechBoundaries = pack.cards.some(card => card.dialogueThrough !== undefined)
    const checkedBoundaries = hasSpeechBoundaries ? withoutInvalidSpeechBoundaries(sourceDialogue(episode.script, true), pack.cards) : pack.cards
    const dependencies = new Map(pack.dependencies.map(item => [item.assetId, item.digest]))
    const used = new Set<string>()
    const checkIds = (ids: string[], at: string, usage?: 'speaker') => {
      unique(ids, at, add)
      ids.forEach((assetId, index) => {
        const key = `${at}[${index}]`
        const asset = catalog.assets.get(assetId)
        used.add(assetId)
        if (!asset) add('ASSET_MISSING', key, `第 ${episode.number} 集分镜引用了缺失的子资产「${assetId}」。`)
        else if (!allowed.has(assetId)) add('ASSET_OUTSIDE_EPISODE', key, `子资产「${asset.name}」未列入第 ${episode.number} 集可用资产。`)
        else if (usage === 'speaker' && catalog.subjects.get(asset.subjectId)?.kind !== 'character')
          add('SPEAKER_ASSET_KIND', key, `「${asset.name}」的资产类型不能用作说话人。`)
      })
    }
    const checkSceneIds = (ids: string[], at: string) => {
      unique(ids, at, add)
      ids.forEach((scene, index) => {
        if (!sceneIds.has(scene)) add('SCENE_MISSING', `${at}[${index}]`, `场次「${scene}」不在本集原剧本。`)
      })
    }
    for (const [index, item] of pack.outline.entries()) {
      checkIds(item.assetIds, `${path}.outline[${index}].assetIds`)
      checkSceneIds(item.sourceSceneIds, `${path}.outline[${index}].sourceSceneIds`)
    }
    for (const [index, card] of pack.cards.entries()) {
      const at = `${path}.cards[${index}]`
      const resolvedCardScenes = scriptVideoCardSceneIds(card, scenes)
      if (card.dialogueThrough && !checkedBoundaries[index].dialogueThrough)
        add('DIALOGUE_BOUNDARY_INVALID', `${at}.dialogueThrough`, '对白落点超出原文、引句无法唯一定位或位于上一段落点之前。')
      const overrideCount = card.shots.reduce((count, shot) => count + shot.visualAssetIds.length + shot.speakerAssetIds.length, 0)
      if (overrideCount > 1000)
        add('SHOT_BINDINGS_LIMIT', `${at}.shots`, '该片段的逐镜资产绑定超过 1000 项，请拆分片段。')
      checkIds(card.assetIds, `${at}.assetIds`)
      checkSceneIds(card.sourceSceneIds, `${at}.sourceSceneIds`)
      checkIds(card.openingAssetIds ?? [], `${at}.openingAssetIds`)
      for (const assetId of card.openingAssetIds ?? []) {
        if (!card.assetIds.includes(assetId)) add('CARD_ASSET_MISSING', `${at}.openingAssetIds`, `开场资产「${assetId}」须列入该片段资产。`)
      }
      for (const [shotIndex, shot] of card.shots.entries()) {
        const shotPath = `${at}.shots[${shotIndex}]`
        checkIds(shot.visualAssetIds, `${shotPath}.visualAssetIds`)
        checkIds(shot.speakerAssetIds, `${shotPath}.speakerAssetIds`, 'speaker')
        if ((sceneIds.size > 0 || shot.sceneId) && (!shot.sceneId || !card.sourceSceneIds.includes(shot.sceneId)))
          add('SHOT_SCENE_MISMATCH', `${shotPath}.sceneId`, '镜头须指定该片段所列的原文场次。')
        else if (shot.sceneId && scriptVideoShotSourceScene(card, shotIndex, resolvedCardScenes) !== shot.sceneId)
          add('SHOT_SCENE_PLAN_MISMATCH', `${shotPath}.sceneId`, '镜头登记的场次与片段的场景说明不符，请核对场号和镜头区间。')
        const uses = new Set<string>()
        for (const [evidenceIndex, item] of shot.evidence.entries()) {
          const evidencePath = `${shotPath}.evidence[${evidenceIndex}]`
          checkEvidence(item, episode.script, scenes, evidencePath, add)
          if (item.sceneId !== shot.sceneId) add('SHOT_EVIDENCE_SCENE_MISMATCH', evidencePath, '镜头依据须来自镜头对应的场次。')
          if (!sourceUses.has(JSON.stringify([item.assetId, item.usage, item.sceneId])))
            add('ASSET_OUTSIDE_SCENE', evidencePath, `本集资产包未记录子资产「${item.assetId}」在该场的对应入画或发声用途。`)
          const ids = item.usage === 'visual' ? shot.visualAssetIds : shot.speakerAssetIds
          if (!ids.includes(item.assetId)) add('SHOT_EVIDENCE_UNBOUND', evidencePath, `引句中的子资产「${item.assetId}」未绑定到该镜头的对应画面或声音。`)
          uses.add(`${item.usage}/${item.assetId}`)
        }
        for (const [usage, ids] of [['visual', shot.visualAssetIds], ['speaker', shot.speakerAssetIds]] as const) {
          for (const assetId of ids) {
            if (!card.assetIds.includes(assetId)) add('CARD_ASSET_MISSING', shotPath, `镜头中的子资产「${assetId}」须列入该片段资产。`)
            if (!uses.has(`${usage}/${assetId}`)) add('SHOT_EVIDENCE_MISSING', shotPath, `镜头中的子资产「${assetId}」缺少对应原文依据。`)
          }
        }
      }
    }
    for (const id of used) {
      const asset = catalog.assets.get(id)
      if (!dependencies.has(id)) add('DEPENDENCY_MISSING', `${path}.dependencies`, `分镜未声明子资产「${id}」的版本。`)
      else if (asset && scriptVideoCodexAssetDigest(asset) !== dependencies.get(id))
        add('ASSET_DIGEST_MISMATCH', `${path}.dependencies`, `「${asset.name}」的版本与分镜不一致。`)
    }
    for (const id of dependencies.keys()) {
      if (!used.has(id)) add('DEPENDENCY_UNUSED', `${path}.dependencies`, `分镜未使用子资产「${id}」。`)
    }
  }
  requireValid()
}
