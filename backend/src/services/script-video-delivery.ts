import { omitScriptVideoRecapQuotes, replaceScriptVideoPromptStyle } from './script-video-format.js'
import type { ScriptVideoReferenceSettings } from './script-video-reference-settings.js'
import { annotateScriptVideoInnerOs, hasExplicitScriptVideoInnerOs, hasScriptVideoInnerOs, SCRIPT_VIDEO_INNER_OS_DIRECTION } from './script-video-inner-os.js'
import { mapScriptVideoSoundLine, scriptVideoSpeakerSeparator, speechClosers, unquotedSpeaker, withoutScriptVideoVoiceCues } from './script-video-foley.js'
import { annotateScriptVideoAssets, describeScriptVideoReferenceProblem, isScriptVideoPromptUpload, scriptVideoAudioReferences, type AssetMention, type MentionAsset, type ScriptVideoReferenceProblem } from './script-video-mentions.js'
import { type ScriptVideoAssetBindingRequirement } from './script-video-asset-scenes.js'
import {
  ASSET_MENTION_WORD_END_RE,
  collectAssetLookupForms,
  normalizeAssetSearchKey,
} from './script-video-asset-lookup.js'
import { promptHasTailPanoramicBlocking } from './script-video-tail-blocking.js'
import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { isScriptVideoSceneQualifier } from './script-video-asset-package.js'
import { isScriptVideoNonvisualMention, scriptVideoAssetScopeRanges, scriptVideoShotHeadings, splitScriptVideoHandoff } from './script-video-asset-scope.js'
import { declaredScriptVideoSceneName } from './script-video-scene-continuity.js'
import { bindScriptVideoLighting, manualScriptVideoLightingRanges, sceneGradedStyle, type ScriptVideoLightingRange, type ScriptVideoReferenceLimits } from './script-video-lighting-delivery.js'
import { extractScriptVideoPromptDuration, resolveScriptVideoCardDuration, scriptVideoCapabilities } from './script-video-capabilities.js'
import { scriptVideoPromptStylePrefix, type ScriptVideoStylePreset } from './script-video-style.js'
import {
  SCRIPT_VIDEO_BLACK_REFERENCE_KEY,
  SCRIPT_VIDEO_BLACK_REFERENCE_NAME,
  SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING,
  SCRIPT_VIDEO_BLACK_REFERENCE_URL,
  scriptVideoBlackReferenceNote,
} from './script-video-black-reference.js'
import { isSeedance25Model, seedanceModelLimits } from './seedance-models.js'
import { jimengVideoModel } from './jimeng-video-models.js'
import { scriptVideoEditedVideoTag, scriptVideoManualVideos, type ScriptVideoReferenceVideo } from './script-video-reference-videos.js'
import { libtvVideoModel, LIBTV_SEEDANCE_20_MINI_MODEL } from './libtv-video-models.js'
import { aicostVideoModelCapabilities, isAicostMiniMaxH3Model, isAicostSeedance25Model } from './aicost-video-models.js'
import { resolveScriptVideoMentions, type ScriptVideoVoiceMode } from './script-video-types.js'
import type { ScriptVideoPromptMode } from './video-prompt-mode.js'
import { hasScriptVideoCultivationShots, renderScriptVideoCultivationTimeline } from './script-video-cultivation.js'
import type { ScriptVideoAssetPlan } from './script-video-asset-plan.js'
import { resolveScriptVideoFinalPromptEdit, splitScriptVideoDeliveryPrefix, type ScriptVideoFinalPromptEdit } from './script-video-final-prompt-edit.js'
import { scanProseDialogueAttributions, type ProseSpeakerBinding } from './script-video-prose-dialogue.js'

export type { ScriptVideoLightingRange, ScriptVideoReferenceLimits } from './script-video-lighting-delivery.js'
export type { ScriptVideoPromptMode } from './video-prompt-mode.js'

export interface ScriptVideoDeliveryAsset {
  id: string
  name: string
  kind?: string
  image: string
  originalName?: string
  sourcePath?: string
  requiresPromptMention?: true
  aliases?: string[]
  assetIdentity?: string
  voiceAudio?: { url: string; name: string; duration?: number; mimeType?: string }
  isCrowd?: boolean
  voiceMode?: ScriptVideoVoiceMode
  voiceProfile?: { gender?: string }
  voiceDescription?: { text?: string }
  imagePrompt?: string
}

export interface ScriptVideoDeliveryCard {
  prompt: string
  status?: string
  videoUrl?: string
  videoVersions?: readonly unknown[]
  finalPromptEdit?: ScriptVideoFinalPromptEdit
  duration: number
  assetIds: string[]
  assetPlan?: ScriptVideoAssetPlan['cards'][number]
  shots: ReadonlyArray<{ duration: number; camera?: string; action?: string; dialogue?: string; visualAssetIds?: string[]; speakerAssetIds?: string[] }>
  openingAssetIds?: string[]
  manualAssetIds?: string[]
  manualReferenceAssetIds?: string[]
  scene?: string
  sourceSceneIds?: string[]
  assetBindingRequirements?: ScriptVideoAssetBindingRequirement[]
  openingRecap?: string
  characters?: string
  excludedAssetIds?: string[]
  excludeBlackVideoReference?: true
  referenceVideos?: ScriptVideoReferenceVideo[]
  manuallyAdded?: true
  preservePromptFormat?: true
  referenceFrameSettings?: ScriptVideoReferenceSettings
}

export interface ScriptVideoContinuation {
  previousCardId: string
  previousEpisodeId?: string
  previousTaskId?: number
  previousVideoUrl?: string
  manualSeconds?: number
  imageUrl: string
  mode: 'first-frame' | 'reference'
}

export interface ScriptVideoDeliveryOptions {
  model?: string
  provider?: string
  /** App settings supply the layout; unspecified preserves the original inline format. */
  promptMode?: ScriptVideoPromptMode
  stylePreset?: ScriptVideoStylePreset
  cast?: readonly { name: string }[]
  episodeAssetIds?: readonly string[]
  assetNameCache?: WeakMap<MentionAsset, string[]>
  continuation?: ScriptVideoContinuation
  lightingRanges?: readonly ScriptVideoLightingRange[]
  referenceLimits?: ScriptVideoReferenceLimits
  duration?: number
  /** Show the available prompt and report unresolved materials without submitting. */
  preview?: true
  /** Submit with the references that exist, leaving missing materials as warnings. */
  allowMissingReferences?: boolean
  /** Attach the 2s black placeholder video for eligible Seedance (>10s) deliveries. */
  blackVideoReference?: boolean
  /** Reinforce 0.8–1.2s frontal/overhead panoramic tail blocking when the next segment continues in the same scene. */
  sameSceneTailBlocking?: boolean
}

const pictureDuties: Record<string, string> = {
  scene: '场景布局', prop: '道具形态', character: '人物造型', creature: '生物外形',
}

const STRUCTURED_STORYBOARD_LINE = /^(?:(?:#{1,6}[ \t]+)?\[?镜头\s*\d+\]?|[（(]\s*\d+(?:\.\d+)?\s*[s秒]|\d+(?:\.\d+)?\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:秒|s)[｜|]|(?:[-*+][ \t]+)?(?:\*{1,2})?(?:画面|动作|运镜|机位|台词|对白|音效|声效|配音|特效基准|固定画风与光影提示词|空间站位基准|剧情承接|人物锚点|场景锚点|站位俯视|第[一二三四五六七八九十\d]+阶段|【配音指令】|【台词】|【信息音频】|【复合运镜】|【极速动势|【锚定特效|【受击反馈|【环境反馈】|【音效】|【声效】|【系统界面)|(?:[-*+][ \t]+)?(?:\*{1,2})?(?:人物|场景|道具|生物)(?:\*{1,2})?[：:]|承上|←承上|衔接|→|第\d+集)/u

function formatCustomReferenceGuideLine(tag: string, beforeRaw: string, afterRaw: string): string | undefined {
  const before = beforeRaw.trim().replace(/[：:]$/u, '').trim()
  const after = afterRaw.trim()
  if (!before && !after) return undefined
  if (!before) return /^[：:，,。；;]/u.test(after) ? `${tag}${after}` : `${tag} ${after}`
  if (!after) return `${tag} ${before}`
  return /^[，,。；;：:]/u.test(after) ? `${tag} ${before}${after}` : `${tag} ${before}：${after}`
}

type ReferenceGuideRow = { tag: string; text: string }

function removeLegacyReferenceNotes(prompt: string) {
  return prompt
    .replace(/^((?:@图片\d+|图\d+|<Picture \d+>) 是 [^\r\n]+?参考图(?:（[^）\r\n]*）)?)[，,][ \t]*用于镜头[ \t]*\d+(?:、[ \t]*\d+)*(?=[。.]?[ \t]*$)/gmu, '$1')
    .replace(/((?:^|，)(?:@图片\d+|图\d+|<Picture \d+>) [^）\r\n]+?（(?:场景布局|道具形态|人物造型|生物外形|外观|画外声音来源，不安排出镜|人物外观参考，是否出镜以当前分镜为准))[，,][ \t]*用于镜头[ \t]*\d+(?:、[ \t]*\d+)*(?=）)/gmu, '$1')
    .replace(/^[^\r\n]+由模型生成音色，遵循本段的角色和表演设定，各镜保持同一音色。[ \t]*(?:\r?\n|$)/gmu, '')
}

function injectInlineDubbingVoice(line: string, voiceTags: readonly string[]): string {
  const match = /^([ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?【配音指令】(?:\*{1,2})?(?:[：:][ \t]*|[ \t]+))(.+)$/u.exec(line)
  if (!match) return line
  const missing = voiceTags.filter(tag => tag && !line.includes(tag))
  if (!missing.length) return line
  const parts = match[2]!.split('｜')
  const suffix = missing.map(tag => `音色参考${tag}`).join('，')
  if (parts.length >= 5) {
    parts[3] = parts[3]!.trimEnd() + '，' + suffix
    return match[1]! + parts.join('｜')
  }
  if (parts.length === 4) {
    parts[2] = parts[2]!.trimEnd() + '，' + suffix
    return match[1]! + parts.join('｜')
  }
  parts[0] = parts[0]!.trimEnd() + ' ' + missing.join(' ')
  return match[1]! + parts.join('｜')
}

const referenceKindOrder = ['scene', 'character', 'creature', 'prop']

export function sortScriptVideoReferenceAssets(
  ids: readonly string[], assets: readonly Pick<ScriptVideoDeliveryAsset, 'id' | 'kind'>[], appearanceOrder: readonly string[] = [],
) {
  const kinds = new Map(assets.map(asset => {
    const index = referenceKindOrder.indexOf(asset.kind ?? '')
    return [asset.id, index < 0 ? referenceKindOrder.length : index]
  }))
  const appearances = new Map([...new Set(appearanceOrder)].map((id, index) => [id, index]))
  return [...ids].sort((a, b) => (kinds.get(a) ?? referenceKindOrder.length) - (kinds.get(b) ?? referenceKindOrder.length) ||
    (appearances.get(a) ?? appearanceOrder.length) - (appearances.get(b) ?? appearanceOrder.length))
}
const shotHeading = /^镜头\s+(\d+)[（(](\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)秒[）)]$/gmu
const shotBoundary = /(?=^镜头[ \t]*\d+[^\r\n]*$)/mu
const actionField = /^画面与动作[：:]/u
const cameraField = /^景别(?:[／/]机位[／/]运动)?[：:]/u
const soundField = /^(?:对白[ \t]*[／/][ \t]*音效|对白|台词)[：:][ \t]*/u
const legacyShotBody = new RegExp([cameraField.source, actionField.source, soundField.source].join('|'), 'mu')
const soundEffect = /^(?:音效|拟音|环境音|环境声|动作音)$/u
const leadingMovement = /^[ \t]*(?:迈步|走向|走到|走上|走近|起身|起步|上前|向前|前移|出列|跑向|冲向)/u

function retimeShotText(body: string, card: ScriptVideoDeliveryCard, duration: number) {
  let elapsed = 0
  const total = Number(duration.toFixed(1))
  const boundaries = [0, ...card.shots.map((shot, index) => {
    elapsed += shot.duration
    return index === card.shots.length - 1 ? total : Number((elapsed * duration / card.duration).toFixed(1))
  })]
  return body.replace(/^([ \t]*(?:总时长[ \t]*[：:]|全段)[ \t]*)\d+(?:\.\d+)?([ \t]*秒)/gmu,
    (_, label, unit) => `${label}${total}${unit}`)
    .replace(/^[ \t]*镜头[ \t]*(\d+)[ \t]*[（(][ \t]*\d+(?:\.\d+)?[ \t]*(?:秒|s)?[ \t]*[–—-][ \t]*\d+(?:\.\d+)?[ \t]*(?:秒|s)[ \t]*[）)][ \t]*$/gmu,
      (heading, number: string) => {
        const index = Number(number)
        if (index < 1 || index >= boundaries.length) return heading
        return `镜头 ${number}（${boundaries[index - 1]}-${boundaries[index]}秒）`
      })
}

/** Use shot action to resolve first appearance. Camera notes may name later
 * subjects before the shot actually shows them, and the cast list is not a shot. */
function seedanceVisualOrder(body: string, visual: readonly AssetMention[]) {
  let offset = 0
  const order: string[] = []
  for (const block of body.split(shotBoundary)) {
    const start = offset
    offset += block.length
    if (!/^镜头[ \t]*\d+/u.test(block)) continue
    const actions = [...block.matchAll(/^画面与动作[：:][^\r\n]*/gmu)]
    const inAction = (position: number) => actions.some(action =>
      action.index! <= position - start && position - start < action.index! + action[0].length)
    const mentions = visual.filter(item => start <= item.start && item.start < offset)
    order.push(...mentions.filter(item => inAction(item.start)).map(item => item.id), ...mentions.map(item => item.id))
  }
  return order.length ? order : visual.map(item => item.id)
}

type SeedanceSoundContext = {
  audioOnlySpeakers: readonly string[]
  visualSpeakerNames: readonly string[]
  hasMultipleCharacters: boolean
  vocalizationShots: ReadonlySet<number>
  shotSpeakers?: ReadonlyMap<number, { audioOnly: Set<string>; visible: Set<string> }>
}
type ShotSound = { hasInnerVoice: boolean; onCameraSpeakers: Set<string>; hasOnScreenSpeech: boolean; hasVocalization: boolean }

function seedanceShotText(body: string, duration: number, context: SeedanceSoundContext) {
  const headings = [...body.matchAll(shotHeading)]
  // Seedance 2.5 uses whole seconds. Round shared boundaries together, and keep
  // shot order alone if rounding would collapse a shot or the timeline is invalid.
  const secondsFit = headings.length > 0 && Number.isInteger(duration) &&
    headings.every((m, i) => Math.round(+m[3]) > Math.round(+m[2]) &&
      (i ? +m[2] === +headings[i - 1][3] : +m[2] === 0)) &&
    +headings[headings.length - 1][3] === duration
  const blocks = body.replace(shotHeading, (_, n, start, end) =>
    secondsFit ? `镜头${n}（${Math.round(Number(start))}-${Math.round(Number(end))}秒）` : `镜头${n}`)
    .replace(/^←承上[：:]/gmu, '开场画面：')
    .replace(/^→衔接[：:]/gmu, '末镜停在：')
    .replace(/^独立生成[：:]/gmu, '本段事件：')
    .split(shotBoundary).map(block => renderSeedanceShot(block, context))
  const text = blocks.map((block, index) => {
    const next = blocks[index + 1]
    const [nextSpeaker] = next?.sound.onCameraSpeakers || []
    if (context.hasMultipleCharacters && next?.sound.onCameraSpeakers.size === 1 &&
        block.isShot && !block.hasVocalization && !block.sound.hasOnScreenSpeech && !block.sound.hasInnerVoice && block.actionIndex >= 0) {
      const action = block.lines[block.actionIndex]
      if (action.split(nextSpeaker).slice(1).some(part => leadingMovement.test(part))) {
        block.lines[block.actionIndex] += ` ${nextSpeaker}是该动作的主体，沿用对应参考图的脸、发型和服装，由同一人接续下一镜。`
      }
    }
    return block.lines.join('\n')
  }).join('')
  return { text, hasInnerVoice: blocks.some(block => block.sound.hasInnerVoice) }
}

function renderSeedanceShot(block: string, context: SeedanceSoundContext) {
  let inDialogue = false
  const shotNumber = /^镜头[ \t]*(\d+)/u.exec(block)?.[1]
  const isShot = shotNumber !== undefined
  const speakers = isShot ? context.shotSpeakers?.get(Number(shotNumber)) : undefined
  if (context.shotSpeakers && isShot) context = { ...context,
    audioOnlySpeakers: [...(speakers?.audioOnly ?? [])], visualSpeakerNames: [...(speakers?.visible ?? [])] }
  const hasVocalization = isShot && context.vocalizationShots.has(Number(shotNumber))
  const sound: ShotSound = { hasInnerVoice: false, onCameraSpeakers: new Set(), hasOnScreenSpeech: false, hasVocalization }
  const lines = block.split(/\r?\n/u).map(line => {
    const heading = soundField.exec(line)
    if (heading) {
      inDialogue = true
      return heading[0] + soundText(line.slice(heading[0].length), context, sound)
    }
    if (!line.trim() || /^(?:镜头\s*\d|开场画面|末镜停在|景别|画面与动作|场景|人物|本段事件)/u.test(line)) inDialogue = false
    const attribution = /^[^：:]+[：:]/u.exec(line)?.[0] || ''
    const handwritten = /^@图片\d+[^：:]+[：:][ \t]*[“「『"{]/u.test(line) ||
      isNamedVisualSpeaker(attribution, context) && /^[“「『"{]/u.test(line.slice(attribution.length).trimStart()) ||
      hasScriptVideoInnerOs(attribution) || isAudioOnlySpeaker(attribution, context.audioOnlySpeakers)
    return inDialogue || handwritten ? soundText(line, context, sound) : line
  })
  const actionIndex = lines.findIndex(line => actionField.test(line))
  if (isShot) {
    if (context.hasMultipleCharacters && sound.onCameraSpeakers.size === 1 && actionIndex >= 0) {
      const [speaker] = sound.onCameraSpeakers
      lines[actionIndex] += hasVocalization
        ? ` ${speaker}保持对应参考图的造型，说出本镜标注的台词。`
        : ` ${speaker}保持对应参考图的造型，是本镜画内发声者。其他在画人物按本镜安排动作，嘴唇闭合。`
    }
  }
  return { lines, sound, isShot, hasVocalization, actionIndex }
}

function isAudioOnlySpeaker(attribution: string, names: readonly string[]) {
  const label = attribution.trimStart()
  return names.some(name => label.startsWith(name) && /^(?:\s|[（(【\[：:]|$)/u.test(label.slice(name.length)))
}

function isNamedVisualSpeaker(attribution: string, context: SeedanceSoundContext) {
  const label = attribution.trimStart()
  return context.visualSpeakerNames.some(name => label.startsWith(name) &&
    /^(?:\s|[（(【\[：:]|$)/u.test(label.slice(name.length)))
}

function soundText(line: string, context: SeedanceSoundContext, sound: ShotSound): string {
  return mapScriptVideoSoundLine(line, part => renderSpeech(part, context, sound), cue => {
    const labelled = /^[\p{L}]+[ \t]*[：:][ \t]*(.*)$/u.exec(cue)
    if (!labelled) return cue
    const words = labelled[1]
    const closer = speechClosers[words[0]] ?? (words.startsWith('<') ? '>' : undefined)
    const content = closer && words.endsWith(closer) ? words.slice(1, -1) : words
    return '<' + content + '>'
  })
}

function renderSpeech(line: string, context: SeedanceSoundContext, sound: ShotSound): string {
  // Split cues only outside the quotation holding the original spoken words.
  return line.replace(/(^|[;；][ \t]*|(?<=[”」』"}])[ \t，,。.!！？?]*)([^;；：:“”「」『』"{}]+?)[：:][ \t]*(?:“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"]*)"|\{([^}]*)\}|([^;；]+))/gu,
    (_match, sep: string, speaker: string, ...parts: string[]) => {
      const speech = parts.slice(0, 6).find(part => part !== undefined) || ''
      // A bare sound direction can precede a real speaker on the same line.
      // Preserve the direction, then format only the attributed speech.
      if (sound.hasVocalization) {
        for (const pause of speaker.matchAll(/[，,。.!！？?][ \t]*/gu)) {
          const next = pause.index + pause[0].length
          const label = speaker.slice(next)
          if (!/^@图片\d+/u.test(label) && !isNamedVisualSpeaker(label, context) &&
            !isAudioOnlySpeaker(label, context.audioOnlySpeakers)) continue
          if (!unquotedSpeaker.test(label + '：')) continue
          sep += speaker.slice(0, next)
          speaker = hasScriptVideoInnerOs(label)
            ? annotateScriptVideoInnerOs(label + '：', { preserveExplicitInnerOs: true }).slice(0, -1) : label
          break
        }
      }
      if (soundEffect.test(speaker.trim())) return sep + '<' + speech.replace(/^<(.*)>$/u, '$1') + '>'
      const explicitInnerOs = hasExplicitScriptVideoInnerOs(speaker)
      if (explicitInnerOs || speaker.includes(SCRIPT_VIDEO_INNER_OS_DIRECTION)) {
        const label = explicitInnerOs ? speaker.trim()
          : annotateScriptVideoInnerOs(speaker + '：').slice(0, -1).replace(SCRIPT_VIDEO_INNER_OS_DIRECTION, '').trim() + SCRIPT_VIDEO_INNER_OS_DIRECTION
        sound.hasInnerVoice = true
        return `${sep}${label} ：“${speech}”`
      }
      const offscreen = /(?:V\.?O\.?|O\.?V\.?)[）)】\]]|画外|旁白|只闻其声/iu.test(speaker)
      const labels = withoutScriptVideoVoiceCues(speaker).split(/[【（(\[]/u, 1)[0].split(scriptVideoSpeakerSeparator)
      for (const label of labels) {
        if (offscreen || isAudioOnlySpeaker(label.trimEnd(), context.audioOnlySpeakers)) continue
        sound.hasOnScreenSpeech = true
        const onCamera = /^\s*(@图片\d+.+)/u.exec(label)?.[1].trimEnd() ||
          (isNamedVisualSpeaker(label, context) ? label.trim() : undefined)
        if (onCamera) sound.onCameraSpeakers.add(onCamera)
      }
      if (!/^\s*(?:@图片\d+|旁白|画外音|心声)/u.test(speaker) &&
        !isNamedVisualSpeaker(speaker, context) &&
        !labels.some(label => isAudioOnlySpeaker(label.trimEnd(), context.audioOnlySpeakers))) return _match
      return sep + speaker + '：{' + speech + '}'
    })
}

function screenTextNotes(body: string): string {
  const carriers = new Set<string>()
  for (const field of body.matchAll(/^画面与动作[：:]([^\n\r]*)/gmu)) {
    for (const m of field[1].matchAll(/(圣旨|诏书|牌匾|匾额|系统面板|系统界面|手机屏幕|屏幕|门牌|路牌)[^。！？；;：:\n]{0,18}?(?:显示出?|写着|写有|题着|刻着|文字为|字幕为|浮现)(?:文字|字样|一行字)?[：:\s]*[“「『"〖]/gu)) {
      if (!/(?:禁止|不许|不得|不应|不可|不再|不会|不)\s*(?:显示|写|刻|浮现)/u.test(m[0])) carriers.add(m[1])
    }
  }
  return carriers.size ? '只在' + [...carriers].join('、') + '上呈现本段指定文字，无额外对白字幕。' : ''
}

function isVoiceAssetKind(kind?: string): kind is 'character' | 'creature' {
  return kind === 'character' || kind === 'creature'
}

function voiceReferenceUrl(asset: ScriptVideoDeliveryAsset | undefined) {
  const url = asset?.voiceAudio?.url
  return (isVoiceAssetKind(asset?.kind) || asset?.kind === 'audio') && typeof url === 'string' && url.trim() ? url : undefined
}

export function scriptVideoVoiceSource(asset: ScriptVideoDeliveryAsset | undefined) {
  if (asset?.kind === 'audio') return voiceReferenceUrl(asset)
  if (!isVoiceAssetKind(asset?.kind)) return undefined
  return voiceReferenceUrl(asset) ?? (asset.isCrowd || asset.voiceMode === 'model' ? 'model' : 'reference')
}

function usesPickedAudio(mention: AssetMention, audioIds: ReadonlySet<string>, byId: ReadonlyMap<string, ScriptVideoDeliveryAsset>) {
  return !!mention.manualAudioId && audioIds.has(mention.manualAudioId) && !!voiceReferenceUrl(byId.get(mention.manualAudioId))
}

function usesDeclaredAudio(mention: ExplicitMention, audioIds: ReadonlySet<string>, byId: ReadonlyMap<string, ScriptVideoDeliveryAsset>) {
  return !!mention.declaredAudioId && audioIds.has(mention.declaredAudioId) && !!voiceReferenceUrl(byId.get(mention.declaredAudioId))
}

function automaticSpeakers(
  talking: ReadonlySet<string>, mentions: readonly ExplicitMention[],
  audioIds: ReadonlySet<string>, byId: ReadonlyMap<string, ScriptVideoDeliveryAsset>,
  proseSpeakers: readonly ProseSpeakerBinding[] = [],
) {
  const picked = new Set<string>()
  const automatic = new Set<string>()
  for (const mention of mentions) {
    if (mention.usage !== 'speaker') continue
    const group = usesPickedAudio(mention, audioIds, byId) || usesDeclaredAudio(mention, audioIds, byId) ? picked : automatic
    group.add(mention.id)
  }
  for (const ps of proseSpeakers) {
    const usesDeclared = !!ps.audioId && audioIds.has(ps.audioId) && !!voiceReferenceUrl(byId.get(ps.audioId))
    ;(usesDeclared ? picked : automatic).add(ps.characterId)
  }
  return new Set([...talking].filter(id => !picked.has(id) || automatic.has(id)))
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function quotedDialogueSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const match of text.matchAll(/“[^”\r\n]*”|「[^」\r\n]*」|『[^』\r\n]*』|"[^"\r\n]*"/gu)) {
    spans.push([match.index!, match.index! + match[0].length])
  }
  return spans
}

function isInsideSpans(offset: number, spans: readonly [number, number][]) {
  for (const [start, end] of spans) {
    if (offset < start) return false
    if (offset < end) return true
  }
  return false
}

function isBodyOnlyFinalPromptEdit(edit?: ScriptVideoFinalPromptEdit): boolean {
  return Boolean(edit && (edit.bodyOnly === true || !edit.text.trim()))
}

/** 仅用于旧版全量「素材说明置前」编辑稿（当时正文去掉了 @）：
 *  只为旧稿 references 中明确记录过的素材名恢复 @，绝不扫描全项目任意裸名。 */
function restoreLegacyReferenceGuideAtMarkers<A extends ScriptVideoDeliveryAsset>(
  body: string,
  savedEdit: ScriptVideoFinalPromptEdit,
  byId: ReadonlyMap<string, A>,
): string {
  const names = [...new Set(
    savedEdit.references
      .filter(ref => !ref.named && ref.key.startsWith('image:'))
      .flatMap(ref => {
        const asset = byId.get(ref.key.slice(6))
        return [asset?.name, ref.name].filter((value): value is string => Boolean(value && value.trim()))
      }),
  )].sort((a, b) => b.length - a.length)
  if (!names.length) return body
  const quoted = quotedDialogueSpans(body)
  const matcher = new RegExp(names.map(escapeRegExp).join('|'), 'gu')
  let result = ''
  let cursor = 0
  for (const match of body.matchAll(matcher)) {
    const start = match.index!
    const end = start + match[0].length
    const name = match[0]
    if (isInsideSpans(start, quoted)) continue
    const prev = body[start - 1] || ''
    const next = body[end] || ''
    if (prev === '@') continue
    if (/[A-Za-z0-9_-]/u.test(prev) && /^[A-Za-z0-9_-]/u.test(name)) continue
    if (/[A-Za-z0-9_-]$/u.test(name) && /[A-Za-z0-9_-]/u.test(next)) continue
    result += body.slice(cursor, start) + '@' + name
    cursor = end
  }
  return result + body.slice(cursor)
}

type ExplicitMention = AssetMention & {
  inDubbingInstruction?: true
  declaredAudioId?: string
  inInlineVoiceMarker?: true
  voiceOnlyMarker?: true
}

interface InlineVoiceMarker {
  start: number
  end: number
  label: '对白' | '内心OS' | '旁白'
  speakerIds: string[]
  audioIds: string[]
  voiceOnly: boolean
}
type NamedSpan = { start: number; end: number; id: string; kind: 'image' | 'audio' }

function replacePreservingNamedSpans(
  text: string,
  spans: readonly NamedSpan[],
  pattern: RegExp,
  replacement: string | ((match: RegExpMatchArray) => string) = '',
): { text: string; spans: NamedSpan[] } {
  let result = ''
  let cursor = 0
  const edits: Array<{ start: number; end: number; repLen: number; delta: number }> = []
  for (const match of text.matchAll(pattern)) {
    const start = match.index!
    const end = start + match[0].length
    const rep = typeof replacement === 'function' ? replacement(match) : replacement
    result += text.slice(cursor, start) + rep
    edits.push({ start, end, repLen: rep.length, delta: rep.length - (end - start) })
    cursor = end
  }
  if (!edits.length) return { text, spans: [...spans] }
  result += text.slice(cursor)
  const nextSpans: NamedSpan[] = []
  for (const span of spans) {
    let shiftStart = 0
    let shiftEnd = 0
    let dropped = false
    for (const edit of edits) {
      if (edit.end <= span.start) {
        shiftStart += edit.delta
        shiftEnd += edit.delta
      } else if (edit.start >= span.end) {
        break
      } else if (edit.start <= span.start && edit.end >= span.end) {
        dropped = true
        break
      } else {
        if (edit.start < span.start) shiftStart += (edit.start + edit.repLen) - span.start
        if (edit.end <= span.end) shiftEnd += edit.delta
        else shiftEnd += (edit.start + edit.repLen) - span.end
      }
    }
    const start = span.start + shiftStart
    const end = span.end + shiftEnd
    if (!dropped && end > start) nextSpans.push({ ...span, start, end })
  }
  return { text: result, spans: nextSpans }
}

function normalizeBodyFromFinalPromptEdit<A extends ScriptVideoDeliveryAsset>(
  savedEdit: ScriptVideoFinalPromptEdit,
  assets: readonly A[],
  options: ScriptVideoDeliveryOptions,
  videos?: ScriptVideoReferenceVideo[],
): { body: string; namedSpans: NamedSpan[]; isEmpty: boolean } {
  const byId = new Map(assets.map(asset => [asset.id, asset]))
  const rawText = removeLegacyReferenceNotes(savedEdit.text)
  if (!rawText.trim()) return { body: '', namedSpans: [], isEmpty: true }

  const bodyOnly = isBodyOnlyFinalPromptEdit(savedEdit)
  let workingText = rawText
  if (!bodyOnly) {
    const stripped = splitScriptVideoDeliveryPrefix(rawText, {
      stylePreset: options.stylePreset,
      transformStyle: prefix => sceneGradedStyle(prefix, options.lightingRanges ?? []),
    }).body
      .replace(/^[ \t]*[^\n]+的(?:角色|对白|配音)音色参考(?:@?音频\d+|@?图\d+|<Audio \d+>)，只参考音色，不照搬音频中的内容。[ \t]*(?:\n|$)/gmu, '')
      .replace(/\n{3,}/gu, '\n\n')
      .trimStart()
    const isLegacyReferenceGuide = savedEdit.promptMode === 'reference-guide' || /^参考素材[：:][ \t]*\r?\n/u.test(savedEdit.text)
    workingText = isLegacyReferenceGuide ? restoreLegacyReferenceGuideAtMarkers(stripped, savedEdit, byId) : stripped
  }

  const resolved = resolveScriptVideoFinalPromptEdit({ ...savedEdit, text: workingText }, assets)
  const allAudioNames = scriptVideoAudioReferences(assets)
  const namesByAudio = new Map([...allAudioNames].map(([name, asset]) => [asset.id, name]))
  const namedSpans: NamedSpan[] = []
  let bodyBuilder = ''
  for (let index = 0; index < resolved.parts.length; index++) {
    const { text, binding, named } = resolved.parts[index]!
    if (!binding) {
      bodyBuilder += text
      continue
    }
    const sep = binding.key.indexOf(':')
    const kind = sep >= 0 ? binding.key.slice(0, sep) : ''
    const id = sep >= 0 ? binding.key.slice(sep + 1) : ''
    if (kind === 'video') {
      bodyBuilder += scriptVideoEditedVideoTag(videos, binding.key)
      continue
    }
    if (named) {
      if (kind === 'image' && id) {
        const cleanTag = `@${byId.get(id)?.name ?? binding.name}`
        const start = bodyBuilder.length
        bodyBuilder += cleanTag
        namedSpans.push({ start, end: bodyBuilder.length, id, kind: 'image' })
      } else if (kind === 'audio' && id) {
        const start = bodyBuilder.length
        bodyBuilder += text
        namedSpans.push({ start, end: bodyBuilder.length, id, kind: 'audio' })
      } else {
        bodyBuilder += text
      }
      continue
    }
    if (kind === 'image' && id) {
      const name = byId.get(id)?.name ?? binding.name
      const nextText = resolved.parts[index + 1]?.text ?? ''
      const start = bodyBuilder.length
      if (nextText.startsWith(name)) {
        bodyBuilder += '@'
        namedSpans.push({ start, end: start + 1 + name.length, id, kind: 'image' })
      } else {
        bodyBuilder += `@${name}`
        namedSpans.push({ start, end: bodyBuilder.length, id, kind: 'image' })
      }
      continue
    }
    if (kind === 'audio' && id) {
      const asset = byId.get(id)
      const followsVoiceHint = /(?:[，,][ \t]*)?音色参考[ \t]*$/u.test(bodyBuilder)
      if (followsVoiceHint) {
        bodyBuilder = bodyBuilder.replace(/(?:[，,][ \t]*)?音色参考[ \t]*$/u, '')
        continue
      }
      if (asset?.kind === 'audio') {
        const audioName = namesByAudio.get(id) ?? asset.name
        const start = bodyBuilder.length
        bodyBuilder += `@${audioName}`
        namedSpans.push({ start, end: bodyBuilder.length, id, kind: 'audio' })
      } else {
        bodyBuilder = bodyBuilder.replace(/[ \t]+$/u, '')
      }
    }
  }
  let cleaned = replacePreservingNamedSpans(bodyBuilder, namedSpans, /[（(][ \t]*[）)](?=[ \t]*(?:[：:]|[“「『"]))|[（(][ \t]*音色参考[ \t]*(?:@音频\d+|<Audio \d+>)[ \t]*[）)](?=[ \t]*(?:[：:]|[“「『"]))|[，,][ \t]*音色参考[ \t]*(?=[｜|\r\n]|$)/gu)
  // Restore rendered inline voice markers `（角色名对白/内心OS/旁白）` back to canonical `【对白/OS/旁白：@角色名】` for clean idempotent round-trip
  const voiceAssetByName = new Map(
    assets
      .filter(asset => isVoiceAssetKind(asset.kind))
      .map(asset => [asset.name, asset] as const),
  )
  cleaned = replacePreservingNamedSpans(
    cleaned.text,
    cleaned.spans,
    /（([^（）\r\n]{1,120}?)(对白|内心OS|旁白)）(?=[ \t]*(?:[：:]|[“「『"]))/gu,
    match => {
      const full = match[0]
      const namesRaw = match[1] ?? ''
      const rawKind = match[2] ?? ''
      const parts = namesRaw.split('、').map(s => s.trim()).filter(Boolean)
      if (!parts.length || !parts.every(name => voiceAssetByName.has(name))) return full
      const tagKind = rawKind === '内心OS' ? 'OS' : rawKind
      return `【${tagKind}：${parts.map(name => `@${name}`).join(' 、')}】`
    },
  )
  cleaned = replacePreservingNamedSpans(cleaned.text, cleaned.spans, /[ \t]+(?:@音频\d+|<Audio \d+>)(?=(?:\s*(?:\([^)\n]*\)|（[^）\n]*）|【[^】\n]*】))*\s*[：:])/gu)
  cleaned = replacePreservingNamedSpans(cleaned.text, cleaned.spans, /[ \t]+(?=[：:])/gu)
  return { body: cleaned.text, namedSpans: cleaned.spans, isEmpty: !cleaned.text.trim() }
}

const NON_DIALOGUE_LINE = /^[ \t]*(?:(?:#{1,6}[ \t]+)?[【\[]?镜头[ \t]*\d|[（(]\d+(?:\.\d+)?[ \t]*[–—-][ \t]*\d+(?:\.\d+)?[ \t]*(?:秒|s)[）)]|\d+(?:\.\d+)?[ \t]*[-–—~至到][ \t]*\d+(?:\.\d+)?[ \t]*(?:秒|s)[ \t]*[｜|][ \t]*(?:站位俯视|俯视|全景|定格)|(?:[-*+][ \t]+)?(?:\*{1,2})?(?:←承上|→承下|→衔接|【复合运镜】|【极速动势[^】]*】|【锚定特效[^】]*】|【受击反馈[^】]*】|【环境反馈】|【音效】|【声效】|【系统界面[^】]*】)|(?:[-*+][ \t]+)?(?:\*{1,2})?(?:末镜停在|开场画面|剧情承接|人物锚点|场景锚点|空间站位(?:基准)?|站位基准|站位俯视|固定画风与光影提示词|画风与画质|场景(?:[一二三四五六七八九十\d]+)?|人物|道具|生物|角色设定|总时长|时间合计|特效基准|独立生成|本段事件|声音设定|运镜|景别|机位|镜头运动|动作|画面与动作|画面|情绪提示|音效|声效)(?:\*{1,2})?[ \t]*[：:])/u
const DIALOGUE_SPEAKER_FOLLOW = /^(?:[ \t]*(?:【[^】\r\n]*】|（[^）\r\n]*）|\([^)\r\n]*\)|\[[^\]\r\n]*\]|内心独白|内心OS|内心|心声|OS|画外音|旁白|说|问|道|答|[^\s@，,。.!！？?；;：:（）()【】\[\]「」『』“”"'｜|]{1,6}(?:说|问|道|答|喊|笑|叹|哼|唤|语|声)))*[ \t]*[：:][ \t]*(?:(?:（[^）\r\n]*）|\([^)\r\n]*\)|【[^】\r\n]*】)[ \t]*)*[「“"『\{]/u
const DUBBING_INSTRUCTION_LINE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?【配音指令】(?:\*{1,2})?(?:[：:][ \t]*|[ \t]+)(.+)$/u
const BRACKETED_DIALOGUE_LINE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?【(台词|信息音频)】(?:\*{1,2})?(?:[：:][ \t]*|[ \t]+)(.+)$/u
const INLINE_VOICE_MARKER_RE = /[【\[][ \t]*(对白|台词|说话|开口|齐声|内心[ \t]*O\.?S\.?|O\.?S\.?|内心旁白|内心独白|心声|旁白|画外音|画外对白|O\.?V\.?|V\.?O\.?)[ \t]*(?:[：:][ \t]*|[ \t]+)([^】\]\r\n]+?)[ \t]*[】\]]/giu
const SILENT_DUBBING = /^(?:无台词|无对白|无对话|无声|沉默|静默|无)[。！？.!?]?$/u
const LEADING_TIME_RANGE_TOKEN = /^\d+(?:\.\d+)?\s*(?:s|秒)?(?:\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:s|秒)?)?$/iu
const UNKNOWN_AT_TOKEN = /^[^\s@，,。.!！？?；;：:（）()【】\[\]「」『』“”"'|｜]+/u

function splitTopLevelSegments(
  text: string,
  isDelimiter: (ch: string) => boolean,
): Array<{ start: number; end: number; text: string }> {
  const segments: Array<{ start: number; end: number; text: string }> = []
  let parenDepth = 0
  let quoteCloser = ''
  let segStart = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoteCloser) {
      if (ch === quoteCloser) quoteCloser = ''
      continue
    }
    if (ch === '「') { quoteCloser = '」'; continue }
    if (ch === '『') { quoteCloser = '』'; continue }
    if (ch === '“') { quoteCloser = '”'; continue }
    if (ch === '"') { quoteCloser = '"'; continue }
    if (ch === '（' || ch === '(' || ch === '【' || ch === '[') { parenDepth++; continue }
    if (ch === '）' || ch === ')' || ch === '】' || ch === ']') { parenDepth = Math.max(0, parenDepth - 1); continue }
    if (parenDepth === 0 && isDelimiter(ch)) {
      segments.push({ start: segStart, end: i, text: text.slice(segStart, i) })
      segStart = i + 1
    }
  }
  segments.push({ start: segStart, end: text.length, text: text.slice(segStart) })
  return segments
}

function collectBracketedDialogueSpeakerRanges(content: string, contentStart: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const clauses = splitTopLevelSegments(content, ch => ch === '；' || ch === ';')
  for (const clause of clauses) {
    const trimmed = clause.text.trim()
    if (!trimmed || SILENT_DUBBING.test(trimmed)) continue
    const pipes = splitTopLevelSegments(clause.text, ch => ch === '｜' || ch === '|')
    if (pipes.length >= 2) {
      const firstTrimmed = pipes[0]!.text.trim()
      const speakerSeg = LEADING_TIME_RANGE_TOKEN.test(firstTrimmed) ? pipes[1]! : pipes[0]!
      ranges.push([
        contentStart + clause.start + speakerSeg.start,
        contentStart + clause.start + speakerSeg.end,
      ])
      continue
    }
    const colonParts = splitTopLevelSegments(clause.text, ch => ch === '：' || ch === ':')
    const headEnd = colonParts.length >= 2
      ? colonParts[0]!.end
      : (() => {
          const quoteIdx = clause.text.search(/[「『“"]/u)
          return quoteIdx >= 0 ? quoteIdx : clause.text.length
        })()
    if (headEnd > 0) {
      ranges.push([contentStart + clause.start, contentStart + clause.start + headEnd])
    }
  }
  return ranges
}

function buildMentionIndex<A extends ScriptVideoDeliveryAsset>(allAssets: readonly A[], body: string) {
  const byId = new Map(allAssets.map(asset => [asset.id, asset]))
  const audioNames = scriptVideoAudioReferences(allAssets, body)
  const visualByName = new Map<string, A[]>()
  const baseRoleByName = new Map<string, A[]>()
  const registerInto = (map: Map<string, A[]>, name: string, asset: A) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const list = map.get(trimmed)
    if (!list) map.set(trimmed, [asset])
    else if (!list.some(item => item.id === asset.id)) list.push(asset)
  }
  for (const asset of allAssets) {
    if (asset.kind === 'audio') continue
    const { exactVariants, baseRoleVariants } = collectAssetLookupForms(asset)
    for (const v of exactVariants) registerInto(visualByName, v, asset)
    for (const base of baseRoleVariants) registerInto(baseRoleByName, base, asset)
  }

  const allNames = [...new Set([...audioNames.keys(), ...visualByName.keys(), ...baseRoleByName.keys()])]
    .sort((a, b) => b.length - a.length)
  const nameAlternation = allNames.length ? allNames.map(escapeRegExp).join('|') + '|' : ''
  const longerNames = new Map<string, string[]>()
  const promptUploadIds = new Set(allAssets.filter(isScriptVideoPromptUpload).map(asset => asset.id))
  return { byId, audioNames, visualByName, baseRoleByName, nameAlternation, longerNames, promptUploadIds }
}

/** 统一扫描显式 @ 以及已绑定的完整名称（跳过引号内的台词原文）。
 *  手写分镜可以通过 declaredImages 传入已核对的清单和画面素材。
 *  角色音频在【配音指令】、【台词】、【信息音频】和对白说话人处匹配。 */
function scanExplicitAtMentions<A extends ScriptVideoDeliveryAsset>(
  body: string,
  allAssets: readonly A[],
  preferredIds: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
  namedSpans: readonly NamedSpan[] = [],
  index?: ReturnType<typeof buildMentionIndex<A>>,
  declaredImages: readonly { asset: A; spelling: string }[] = [],
) {
  // 显式音色名由当前正文决定，不能沿用其他片段的音色列表。
  const cached = index && !body.includes('@音色[') ? index : undefined
  const { byId, audioNames, visualByName, baseRoleByName, nameAlternation } = cached ?? buildMentionIndex(allAssets, body)
  const quoted = quotedDialogueSpans(body)
  const spanByStart = new Map(namedSpans.map(span => [span.start, span]))
  const mentions: ExplicitMention[] = []
  const problems: ScriptVideoReferenceProblem[] = []
  const problemsByKey = new Map<string, ScriptVideoReferenceProblem>()
  const addProblem = (key: string, problem: ScriptVideoReferenceProblem) => {
    const prior = problemsByKey.get(key)
    if (prior) {
      const occurrences = prior.occurrences ??= [{ start: prior.start, end: prior.end }]
      occurrences.push({ start: problem.start, end: problem.end })
    } else {
      problemsByKey.set(key, problem)
      problems.push(problem)
    }
  }

  const matcher = new RegExp(`(?<![A-Za-z0-9_.-])@(${nameAlternation}${UNKNOWN_AT_TOKEN.source.slice(1)})`, 'gu')
  for (let match: RegExpExecArray | null; (match = matcher.exec(body));) {
    const start = match.index
    const end = matcher.lastIndex
    const rawName = match[1]!
    if (isInsideSpans(start, quoted)) continue

    const pinned = spanByStart.get(start)
    if (pinned && pinned.end <= body.length) {
      const asset = byId.get(pinned.id)
      if (asset && !excluded.has(asset.id)) {
        const pinnedEnd = Math.max(end, pinned.end)
        mentions.push({
          id: asset.id,
          name: asset.name,
          start,
          end: pinnedEnd,
          explicit: true,
          spoken: false,
          literal: false,
          usage: pinned.kind === 'audio' ? 'audio' : 'visual',
        })
        matcher.lastIndex = pinnedEnd
        continue
      }
    }

    const nextChar = body[end] || ''
    const invalidEnd = ASSET_MENTION_WORD_END_RE.test(nextChar)

    if (!invalidEnd) {
      const audioAsset = audioNames.get(rawName)
      if (audioAsset) {
        if (!excluded.has(audioAsset.id)) {
          mentions.push({
            id: audioAsset.id,
            name: audioAsset.name,
            start,
            end,
            explicit: true,
            spoken: false,
            literal: false,
            usage: 'audio',
          })
        }
        continue
      }
      const directCandidates = visualByName.get(rawName)
      const fallbackRoleCandidates = directCandidates?.length ? undefined : baseRoleByName.get(rawName)
      const candidates = directCandidates?.length ? directCandidates : fallbackRoleCandidates
      if (candidates?.length) {
        const active = candidates.filter(asset => !excluded.has(asset.id))
        if (!active.length) continue
        const exact = active.filter(asset => asset.name === rawName)
        let pool = exact.length ? exact : active
        if (pool.length > 1) {
          const preferred = pool.filter(asset => preferredIds.has(asset.id))
          if (preferred.length === 1) pool = preferred
          else if (preferred.length > 1) pool = preferred
        }
        if (pool.length === 1) {
          const asset = pool[0]!
          mentions.push({
            id: asset.id,
            name: asset.name,
            start,
            end,
            explicit: true,
            spoken: false,
            literal: false,
            usage: 'visual',
          })
          continue
        }
        const candidateIds = pool.map(asset => asset.id)
        const key = JSON.stringify([true, rawName, [...candidateIds].sort()])
        addProblem(key, {
          type: 'ambiguous',
          name: rawName,
          start,
          end,
          candidateIds,
          candidates: [...new Set(pool.map(asset => asset.name))],
        })
        continue
      }
    }

    const fullToken = UNKNOWN_AT_TOKEN.exec(body.slice(start + 1))?.[0] || rawName
    const tokenEnd = start + 1 + fullToken.length
    if (!/^(?:图片|音频|视频)\d+$/u.test(fullToken)) {
      addProblem('@' + fullToken, { type: 'unknown', name: '@' + fullToken, start, end: tokenEnd })
    }
    matcher.lastIndex = Math.max(end, tokenEnd)
  }

  // 新建的手写引用和已有显式引用共用引号、词界与最长名称保护。
  const explicitBoundByExactName = new Map<string, A | 'ambiguous'>()
  const registerExplicitBound = (asset: A | undefined, spelling = asset?.name) => {
    if (!asset || !spelling || asset.kind === 'audio' || excluded.has(asset.id)) return
    const trimmed = spelling.trim()
    if ([...trimmed].length < 2) return
    const prior = explicitBoundByExactName.get(trimmed)
    if (!prior) explicitBoundByExactName.set(trimmed, asset)
    else if (prior !== 'ambiguous' && prior.id !== asset.id) explicitBoundByExactName.set(trimmed, 'ambiguous')
  }
  for (const hit of mentions) {
    const asset = byId.get(hit.id)
    if (hit.usage !== 'audio') {
      registerExplicitBound(asset)
      if (hit.explicit && body[hit.start] === '@') {
        const spelling = body.slice(hit.start + 1, hit.end)
        if (spelling && spelling !== asset?.name) registerExplicitBound(asset, spelling)
      }
    }
  }
  for (const { asset, spelling } of declaredImages) {
    registerExplicitBound(asset)
    if (spelling !== asset.name) registerExplicitBound(asset, spelling)
  }
  const uniqueBoundByName = new Map<string, A>()
  for (const [name, entry] of explicitBoundByExactName) {
    if (entry !== 'ambiguous') uniqueBoundByName.set(name, entry)
  }
  if (uniqueBoundByName.size) {
    const boundNames = [...uniqueBoundByName.keys()]
    const minBoundLen = Math.min(...boundNames.map(name => name.length))
    // 把项目中更长的其他资产名也放入最长优先正则，避免短名截断未绑定的更长造型名
    const blockingNames = new Set<string>()
    if (cached) {
      for (const name of boundNames) {
        let longer = cached.longerNames.get(name)
        if (!longer) {
          longer = allAssets.flatMap(a => [a.name, ...(a.aliases ?? [])])
            .map(s => s.trim()).filter(s => s.length > name.length && s.includes(name))
          cached.longerNames.set(name, longer)
        }
        for (const candidate of longer) if (!uniqueBoundByName.has(candidate)) blockingNames.add(candidate)
      }
    } else for (const asset of allAssets) {
      for (const candidate of [asset.name, ...(asset.aliases ?? [])]) {
        const trimmed = candidate?.trim()
        if (!trimmed || trimmed.length <= minBoundLen || uniqueBoundByName.has(trimmed)) continue
        if (boundNames.some(boundName => trimmed.length > boundName.length && trimmed.includes(boundName))) {
          blockingNames.add(trimmed)
        }
      }
    }
    const barePatterns = [...boundNames, ...blockingNames].sort((a, b) => b.length - a.length)
    const occupiedSpans: Array<[number, number]> = [
      ...mentions.map(hit => [hit.start, hit.end] as [number, number]),
      ...problems.flatMap(problem => (problem.occurrences ?? [problem]).map(occ => [occ.start, occ.end] as [number, number])),
    ].sort((a, b) => a[0] - b[0])
    const overlapsOccupied = (start: number, end: number) => {
      for (const [occStart, occEnd] of occupiedSpans) {
        if (occEnd <= start) continue
        if (occStart >= end) return false
        return true
      }
      return false
    }
    const bareMatcher = new RegExp(barePatterns.map(escapeRegExp).join('|'), 'gu')
    for (let match: RegExpExecArray | null; (match = bareMatcher.exec(body));) {
      const start = match.index
      const end = bareMatcher.lastIndex
      const matched = match[0]!
      const asset = uniqueBoundByName.get(matched)
      if (!asset) continue
      if (isInsideSpans(start, quoted) || overlapsOccupied(start, end)) continue
      const prev = body[start - 1] || ''
      const next = body[end] || ''
      if (prev === '@') continue
      if (/[_\-－＿]/u.test(prev) || (/[_\-－＿]/u.test(next) && /[\p{L}\p{N}]/u.test(body[end + 1] || ''))) continue
      if (/[A-Za-z0-9_-]/u.test(prev) && /^[A-Za-z0-9_-]/u.test(matched)) continue
      if (/[A-Za-z0-9_-]$/u.test(matched) && /[A-Za-z0-9_-]/u.test(next)) continue
      if (/(?:@图片|图|<Picture )\d+$/u.test(body.slice(Math.max(0, start - 16), start))) continue
      mentions.push({
        id: asset.id,
        name: asset.name,
        start,
        end,
        explicit: false,
        spoken: false,
        literal: false,
        usage: 'visual',
      })
    }
    mentions.sort((a, b) => a.start - b.start)
  }

  // 识别非对话行中显式声明的角色音色绑定（如「@角色 的音色参考@音色[角色]」）
  const declaredAudioByCharacterId = new Map<string, string>()
  for (const lineMatch of body.matchAll(/[^\r\n]+/gu)) {
    const line = lineMatch[0]
    const lineStart = lineMatch.index!
    const lineEnd = lineStart + line.length
    if (DUBBING_INSTRUCTION_LINE.test(line) || BRACKETED_DIALOGUE_LINE.test(line)) continue
    const lineMentions = mentions.filter(hit => hit.start >= lineStart && hit.end <= lineEnd)
    if (lineMentions.length < 2) continue
    for (let i = 0; i < lineMentions.length - 1; i++) {
      const hit = lineMentions[i]!
      const nextHit = lineMentions[i + 1]!
      if (hit.usage !== 'visual' || !isVoiceAssetKind(byId.get(hit.id)?.kind)) continue
      if (nextHit.usage !== 'audio' || !voiceReferenceUrl(byId.get(nextHit.id))) continue
      const between = body.slice(hit.end, nextHit.start)
      if (/^[ \t]*(?:的?(?:角色|对白|配音)?(?:音色|声音)(?:参考|使用|采用|沿用|为)?|音色参考|声音参考)[ \t]*(?:[：:][ \t]*)?$/u.test(between)) {
        declaredAudioByCharacterId.set(hit.id, nextHit.id)
      }
    }
  }

  // 音频匹配：仅在【配音指令】、【台词】、【信息音频】、行内显式音频标记【对白/OS/旁白：@角色】与对白说话人位置将角色标记为 speaker
  const inlineVoiceMarkers: InlineVoiceMarker[] = []
  const activeCardVoiceByBase = new Map<string, A>()
  for (const hit of mentions) {
    if (hit.usage === 'audio' || excluded.has(hit.id)) continue
    const asset = byId.get(hit.id)
    if (!asset || !isVoiceAssetKind(asset.kind)) continue
    activeCardVoiceByBase.set(asset.name, asset)
    const base = scriptVideoCharacterBase(asset).replace(/V\d+$/u, '').trim()
    if (base) activeCardVoiceByBase.set(base, asset)
  }
  const activeCardVoiceTerms = [...activeCardVoiceByBase.keys()]
    .filter(term => [...term].length >= 2)
    .sort((a, b) => b.length - a.length)

  for (const lineMatch of body.matchAll(/[^\r\n]+/gu)) {
    const line = lineMatch[0]
    const lineStart = lineMatch.index!
    const lineEnd = lineStart + line.length
    const lineMentions = mentions.filter(hit => hit.start >= lineStart && hit.end <= lineEnd)
    if (!lineMentions.length && !/[【\[]/u.test(line)) continue

    const dubbingMatch = DUBBING_INSTRUCTION_LINE.exec(line)
    if (dubbingMatch) {
      const content = dubbingMatch[1]!
      if (SILENT_DUBBING.test(content.trim())) continue
      const contentStart = lineStart + line.length - content.length
      const pipes = splitTopLevelSegments(content, ch => ch === '｜' || ch === '|')
      const speakerSeg = pipes.length >= 2 && LEADING_TIME_RANGE_TOKEN.test(pipes[0]!.text.trim())
        ? pipes[1]!
        : pipes[0]!
      const speakerStart = contentStart + speakerSeg.start
      const speakerEnd = pipes.length >= 2 ? contentStart + speakerSeg.end : lineEnd
      const lineSpeakers: ExplicitMention[] = []
      let lastSpeaker: ExplicitMention | undefined
      for (const hit of lineMentions) {
        if (hit.start >= speakerStart && hit.end <= speakerEnd) {
          if (hit.usage === 'visual' && isVoiceAssetKind(byId.get(hit.id)?.kind)) {
            hit.usage = 'speaker'
            if (pipes.length < 2 || !LEADING_TIME_RANGE_TOKEN.test(pipes[0]!.text.trim())) {
              hit.inDubbingInstruction = true
            }
            lastSpeaker = hit
            lineSpeakers.push(hit)
          } else if (hit.usage === 'audio' && lastSpeaker) {
            lastSpeaker.manualAudioId = hit.id
          }
        } else if (hit.end > speakerEnd && hit.usage === 'audio' && lastSpeaker) {
          const beforeHit = body.slice(speakerEnd, hit.start)
          if (/(?:音色参考|声音参考|沿用|使用)[ \t]*$/u.test(beforeHit)) {
            lastSpeaker.manualAudioId = hit.id
          }
        }
      }
      for (const speaker of lineSpeakers) {
        if (!speaker.manualAudioId && declaredAudioByCharacterId.has(speaker.id)) {
          speaker.declaredAudioId = declaredAudioByCharacterId.get(speaker.id)
        }
      }
      continue
    }

    const bracketedDialogueMatch = BRACKETED_DIALOGUE_LINE.exec(line)
    if (bracketedDialogueMatch) {
      const content = bracketedDialogueMatch[2]!
      if (SILENT_DUBBING.test(content.trim())) continue
      const contentStart = lineStart + line.length - content.length
      const speakerRanges = collectBracketedDialogueSpeakerRanges(content, contentStart)
      if (!speakerRanges.length) continue
      const lineSpeakers: ExplicitMention[] = []
      for (const [rangeStart, rangeEnd] of speakerRanges) {
        let lastSpeaker: ExplicitMention | undefined
        for (const hit of lineMentions) {
          if (hit.start >= rangeStart && hit.end <= rangeEnd) {
            if (hit.usage === 'visual' && isVoiceAssetKind(byId.get(hit.id)?.kind)) {
              hit.usage = 'speaker'
              lastSpeaker = hit
              lineSpeakers.push(hit)
            } else if (hit.usage === 'audio' && lastSpeaker) {
              lastSpeaker.manualAudioId = hit.id
            }
          } else if (hit.start >= rangeEnd && hit.usage === 'audio' && lastSpeaker) {
            const beforeHit = body.slice(rangeEnd, hit.start)
            if (/(?:音色参考|声音参考|沿用|使用)[ \t]*$/u.test(beforeHit)) {
              lastSpeaker.manualAudioId = hit.id
            }
          }
        }
      }
      for (const speaker of lineSpeakers) {
        if (!speaker.manualAudioId && declaredAudioByCharacterId.has(speaker.id)) {
          speaker.declaredAudioId = declaredAudioByCharacterId.get(speaker.id)
        }
      }
      continue
    }

    if (NON_DIALOGUE_LINE.test(line)) continue

    // 行内显式发声标记：`【对白：@角色】` / `【OS：@角色】` / `【旁白：@角色】`（可含多说话人或显式音色资产）
    for (const markerMatch of line.matchAll(INLINE_VOICE_MARKER_RE)) {
      const mStart = lineStart + markerMatch.index!
      const mEnd = mStart + markerMatch[0].length
      if (isInsideSpans(mStart, quoted)) continue
      const rawKind = markerMatch[1]!.trim()
      const innerRaw = markerMatch[2]!.trim()
      const label: InlineVoiceMarker['label'] = /^(?:内心|o\.?s\.?|心声)/iu.test(rawKind)
        ? '内心OS'
        : /^(?:旁白|画外|o\.?v\.?|v\.?o\.?)/iu.test(rawKind)
          ? '旁白'
          : '对白'
      const voiceOnly = label === '旁白'
      const insideHits = lineMentions.filter(hit => hit.start >= mStart && hit.end <= mEnd)
      const speakerIds: string[] = []
      const markerAudioIds: string[] = []
      let lastSpeaker: ExplicitMention | undefined
      for (const hit of insideHits) {
        if (hit.usage === 'visual' && isVoiceAssetKind(byId.get(hit.id)?.kind)) {
          hit.usage = 'speaker'
          hit.inInlineVoiceMarker = true
          if (voiceOnly) hit.voiceOnlyMarker = true
          if (!speakerIds.includes(hit.id)) speakerIds.push(hit.id)
          lastSpeaker = hit
        } else if (hit.usage === 'audio') {
          hit.inInlineVoiceMarker = true
          if (lastSpeaker) lastSpeaker.manualAudioId = hit.id
          if (!markerAudioIds.includes(hit.id)) markerAudioIds.push(hit.id)
        }
      }
      for (const hit of insideHits) {
        if (hit.usage === 'speaker' && !hit.manualAudioId && declaredAudioByCharacterId.has(hit.id)) {
          hit.declaredAudioId = declaredAudioByCharacterId.get(hit.id)
        }
      }
      // Bare name fallback inside explicit marker (`【OS：十七】` when `@十七_...` is active in this card)
      if (!speakerIds.length && !markerAudioIds.length && activeCardVoiceTerms.length) {
        for (const piece of innerRaw.split(/[、，,\/／+＋&\s]+/u).map(s => s.replace(/^@/u, '').trim()).filter(Boolean)) {
          const matchedAsset = activeCardVoiceByBase.get(piece)
          if (matchedAsset && !excluded.has(matchedAsset.id) && !speakerIds.includes(matchedAsset.id)) {
            speakerIds.push(matchedAsset.id)
          }
        }
      }
      if (speakerIds.length || markerAudioIds.length) {
        inlineVoiceMarkers.push({
          start: mStart,
          end: mEnd,
          label,
          speakerIds,
          audioIds: markerAudioIds,
          voiceOnly,
        })
      }
    }

    for (let i = 0; i < lineMentions.length; i++) {
      const hit = lineMentions[i]!
      if (hit.inInlineVoiceMarker) continue
      if (hit.usage !== 'visual' || !isVoiceAssetKind(byId.get(hit.id)?.kind)) continue
      const nextHit = lineMentions[i + 1]
      const betweenAudio = nextHit?.usage === 'audio' ? body.slice(hit.end, nextHit.start) : ''
      const adjacentAudio = nextHit?.usage === 'audio' &&
        /^(?:[ \t]*(?:【[^】\r\n]*】|（[^）\r\n]*）|\([^)\r\n]*\)|\[[^\]\r\n]*\]))*[ \t]*$/u.test(betweenAudio)
        ? nextHit : undefined
      const afterPos = adjacentAudio ? adjacentAudio.end : hit.end
      const tail = body.slice(afterPos, lineEnd)
      const follow = DIALOGUE_SPEAKER_FOLLOW.exec(tail)
      if (!follow) continue
      const cuePart = (adjacentAudio ? betweenAudio : '') + follow[0]
      const innerOs = hasScriptVideoInnerOs(cuePart)
      if (!innerOs && /未出声|不出声|无声|静默|沉默/u.test(cuePart)) continue
      hit.usage = 'speaker'
      if (adjacentAudio) hit.manualAudioId = adjacentAudio.id
      else if (declaredAudioByCharacterId.has(hit.id)) hit.declaredAudioId = declaredAudioByCharacterId.get(hit.id)
    }
  }

  const proseSpeakers: ProseSpeakerBinding[] = scanProseDialogueAttributions({
    body,
    mentions,
    byId,
    excluded,
    declaredAudioByCharacterId,
    nonDialogueLineRe: NON_DIALOGUE_LINE,
    dubbingLineRe: DUBBING_INSTRUCTION_LINE,
    bracketedDialogueLineRe: BRACKETED_DIALOGUE_LINE,
    inlineVoiceMarkerSpans: inlineVoiceMarkers.map(m => ({ start: m.start, end: m.end })),
  })

  return {
    text: body,
    mentions,
    proseSpeakers,
    inlineVoiceMarkers,
    cameraMentions: [] as { id: string; start: number }[],
    cameraUploadOffsets: new Set<number>(),
    assetIds: [...new Set(mentions.map(hit => hit.id))],
    contextAssetIds: [] as string[],
    problems,
    unknown: problems.filter(problem => problem.type === 'unknown').map(problem => problem.name),
    ambiguous: problems.filter(problem => problem.type === 'ambiguous').map(problem => problem.name),
    unboundSpeakers: [] as string[],
  }
}

function scanCardMentions<A extends ScriptVideoDeliveryAsset>(
  body: string, card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions,
  excluded: ReadonlySet<string>, { namedSpans, index, declaredImages }: {
    namedSpans?: readonly NamedSpan[]; index?: ReturnType<typeof buildMentionIndex<A>>; declaredImages?: readonly { asset: A; spelling: string }[]
  } = {},
) {
  const preferredIds = new Set([
    ...(card.manualAssetIds ?? []), ...(card.manualReferenceAssetIds ?? []),
    ...(card.assetIds ?? []), ...(options.episodeAssetIds ?? []),
  ])
  // Numbered video tags are already bound to attachments, not project asset names.
  const scanBody = card.referenceVideos?.length ? body.replace(/@(?=视频\d+)/gu, ' ') : body
  const scan = scanExplicitAtMentions(scanBody, assets, preferredIds, excluded, namedSpans, index, declaredImages)
  return { scan, preferredIds }
}

const declarationKinds = new Map([
  ['道具', 'prop'], ['人物', 'character'], ['角色', 'character'], ['群众', 'crowd'], ['群演', 'crowd'],
  ['场景', 'scene'], ['背景', 'scene'], ['生物', 'creature'], ['动物', 'creature'],
  ['音频', 'audio'], ['参考音频', 'audio'], ['音频素材', 'audio'], ['音效', 'audio'],
])

function assetDeclarations(text: string, misplaced: Set<number>) {
  const items: { label: string; kind: string; start?: number }[] = []
  const collect = (value: string, kind: string, offset?: number) => {
    for (const item of splitTopLevelSegments(value, ch => /[、，,；;｜|]/u.test(ch))) {
      let label = item.text.trim().replace(/[。.]$/u, '').trimEnd()
      // 「人物：造型名@、下一位」的 @ 落在了名字后面。仅记录清单内紧贴分隔符的位置，
      // 等完整名称唯一匹配后再移动，保留行尾正在输入的 @ 和未识别的条目。
      if (offset !== undefined && item.end < value.length && item.text.endsWith('@') && !label.startsWith('@')) {
        misplaced.add(offset + item.end - 1)
        label = label.slice(0, -1)
      }
      if (label && !label.startsWith('@')) items.push({ label, kind,
        start: offset === undefined ? undefined : offset + item.start + item.text.indexOf(label) })
    }
  }
  for (const { 0: line, index } of text.matchAll(/[^\r\n]+/gu)) {
    const plain = line.trimStart().replace(/^(?:[-*+][ \t]+)?\*{0,2}/u, '')
    const field = /^[【\[]?([\p{Script=Han}]{2,4})[】\]]?\*{0,2}[ \t]*[：:][ \t]*\*{0,2}(.*)$/u.exec(plain)
    if (field) {
      const kind = declarationKinds.get(field[1]!)
      if (kind) collect(field[2]!, kind, index + line.length - field[2]!.length)
      continue
    }
    // 「分镜编号 | 场次 | 时长 | 场景 · 人物清单 | 事件」，不把剧情概述当成清单。
    if (!/^(?:分镜|片段|(?:第\s*\d+\s*集[ \t·.\-—]*)?第\s*\d+\s*段)/u.test(plain)) continue
    const columns = splitTopLevelSegments(plain, ch => ch === '|' || ch === '｜')
    const duration = columns.findIndex(col => /^\s*\d+(?:\.\d+)?\s*(?:秒|s)\s*$/iu.test(col.text))
    const names = duration > 0 && columns[duration + 1]?.text.trim()
    if (!names) continue
    const pair = names.split(/[ \t]+·[ \t]+/u)
    if (pair.length === 2) {
      collect(pair[0]!, 'scene')
      collect(pair[1]!.replace(/[ \t]+vs[ \t]+|[&＆]/giu, '、'), 'character')
    }
  }
  return items
}

// 从右往左剥离完整的括号说明。先尝试「白狐（幼年）（远景）」，再尝试「白狐（幼年）」。
function* declarationSpellings(label: string, kind: string) {
  yield label
  let depth = 0, close = 0
  for (let i = label.length - 1; i > 0; i--) {
    const ch = label[i]
    if (ch === '）' || ch === ')') {
      if (!depth) close = i
      depth++
    } else if (!depth) {
      if (ch !== ' ' && ch !== '\t') break
    } else if (ch === '（' || ch === '(') {
      depth--
      if (depth) continue
      const prefix = label.slice(0, i).trimEnd()
      // 「城门（夜）」不能退化成「城门」，以免选中白天的底图。
      if (kind === 'scene' && isScriptVideoSceneQualifier(label.slice(i + 1, close))) return
      yield prefix
    }
  }
}

// 手写分镜中，独立的画面或动作行可以补充清单中没列出的资产。跳过梗概、说明、声音和对白。
function manualVisualRanges(text: string, assets: readonly ScriptVideoDeliveryAsset[]): [number, number][] {
  const ranges: [number, number][] = []
  const scopes = scriptVideoAssetScopeRanges(text)
  const structured = STRUCTURED_STORYBOARD_LINE.test(text.trimStart()) || /(?:^|\n)\s*(?:【[^】]+】|[\p{Script=Han}]{2,6})[：:]/u.test(text)
  for (const { 0: line, index } of text.matchAll(/[^\r\n]+/gu)) {
    // 转场说明只认「切入【完整场景名】角色造型」这样的明确标注，不扫描下一段故事概述。
    if (/^\s*→?(?:承下|衔接|转场)/u.test(line)) {
      for (const match of line.matchAll(/【@?([^】\r\n]+)】/gu)) {
        const scene = match[1]!
        if (!assets.some(a => a.kind === 'scene' && a.name === scene)) continue
        const end = index + match.index + match[0].length
        const actorLength = assets.reduce((length, asset) =>
          asset.kind === 'character' && asset.name.length > length && text.startsWith(asset.name, end)
            ? asset.name.length : length, 0)
        ranges.push([end - scene.length - 1, end + actorLength])
      }
      continue
    }
    const visual = /^\s*(?:[-*+]\s+)?\**(?:[【\[]?(?:画面与动作|画面|动作|运镜|复合运镜|极速动势与拆招|锚定特效与碰撞|环境反馈|开场画面|补充镜头指示)[】\]]?\**\s*[：:]|[【\[]?镜头\s*\d+[】\]]?)/u.exec(line)
    if (!visual && (structured || /^\s*(?:[←→]|分镜|片段|第\s*\d+\s*[集段]|[^：:\r\n]{1,12}[：:])/u.test(line))) continue
    const start = index + (visual?.[0].length ?? 0)
    const end = index + line.length
    if (start < end && !scopes.some(span => span.start <= start && start < span.end)) ranges.push([start, end])
  }
  return ranges
}

// 清单按类型和全名选择项目资产，不限本集。画面只接受唯一的原名，不以角色简称推断造型。
function manualAssetCandidates(text: string, assets: readonly ScriptVideoDeliveryAsset[], includeBody: boolean) {
  const misplaced = new Set<number>()
  const items = assetDeclarations(text, misplaced)
  const visualRanges = includeBody ? manualVisualRanges(text, assets) : []
  const declaredImages: { asset: ScriptVideoDeliveryAsset; spelling: string }[] = []
  const exactFields: ExplicitMention[] = []
  const bodyOnlyIds = new Set<string>()
  const result = { declaredImages, exactFields, bodyOnlyIds, visualRanges, misplaced }
  if (!items.length && !visualRanges.length) return result

  const exact = new Map<string, ScriptVideoDeliveryAsset | null>()
  const variants = new Map<string, ScriptVideoDeliveryAsset | null>()
  const roles = new Map<string, ScriptVideoDeliveryAsset | null>()
  const key = (name: string) => normalizeAssetSearchKey(name)
  const add = (map: typeof exact, name: string, asset: ScriptVideoDeliveryAsset) => {
    if (!name) return
    const prior = map.get(name)
    map.set(name, prior === undefined || prior?.id === asset.id ? asset : null)
  }
  for (const asset of assets) {
    const name = asset.name.trim()
    add(exact, name, asset)
    add(variants, key(name), asset)
    if (asset.kind === 'character') add(roles, key(scriptVideoCharacterBase(asset)), asset)
    for (const alias of asset.aliases ?? []) add(variants, key(alias.trim()), asset)
    if (asset.isCrowd) add(variants, key(name).replace(/\(群众\)$/u, ''), asset)
  }
  for (const { label, kind, start } of items) {
    for (const spelling of declarationSpellings(label, kind)) {
      const normalized = key(spelling)
      const asset = exact.has(spelling) ? exact.get(spelling) : variants.get(normalized)
      if (asset === undefined) continue
      // 旧造型可能把角色本名记作别名。已有多个造型时，不能仅凭本名选中它。
      if (!exact.has(spelling) && roles.has(normalized) && roles.get(normalized) !== asset) break
      if (asset && (asset.kind === kind || kind === 'crowd' && asset.kind === 'character' && asset.isCrowd) &&
          exact.get(asset.name.trim()) === asset && !isScriptVideoPromptUpload(asset)) {
        // 音频和单字只在明确的清单位置建立引用，不把它们扩大到叙述中的普通词。
        if (kind === 'audio' || [...spelling].length < 2) {
          if (start !== undefined) exactFields.push({
            id: asset.id, name: asset.name, start, end: start + spelling.length, explicit: false,
            spoken: false, literal: false, usage: kind === 'audio' ? 'audio' : 'visual',
          })
        } else declaredImages.push({ asset, spelling })
      }
      break
    }
  }
  if (visualRanges.length) {
    const listed = declaredImages.map(item => item.asset)
    const declared = new Set(listed.map(asset => asset.id))
    const visual = visualRanges.map(([start, end]) => text.slice(start, end)).join('\n')
    for (const [spelling, asset] of exact) {
      if (!asset || declared.has(asset.id) || asset.kind === 'audio' || !visual.includes(spelling) ||
          [...spelling].length < 2 || isScriptVideoPromptUpload(asset)) continue
      // 清单明确指定了另一种形态，不能用省略修饰的词再引入同一主体的默认形态。
      if (listed.some(other => other.kind === asset.kind &&
          other.name.startsWith(spelling) && /^[（(_·-]/u.test(other.name.slice(spelling.length)))) continue
      declaredImages.push({ asset, spelling })
      bodyOnlyIds.add(asset.id)
    }
  }
  return result
}

function missingAssetMentions(
  text: string, card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions,
  includeDeclarations: boolean, recovering: boolean,
) {
  const candidates = includeDeclarations ? manualAssetCandidates(text, assets, !!card.manuallyAdded) : undefined
  if (!candidates?.declaredImages.length && !candidates?.exactFields.length && (recovering || !text.includes('@'))) return []
  const excluded = new Set(card.excludedAssetIds)
  const { scan } = scanCardMentions(text, card, assets, options, excluded, { declaredImages: candidates?.declaredImages })
  const bound = new Set(scan.mentions.filter(hit => hit.explicit && hit.usage !== 'audio').map(hit => hit.id))
  const hits = scan.mentions.filter(hit => {
    if (hit.explicit || hit.literal || hit.usage === 'audio') return false
    if (bound.has(hit.id)) return !recovering
    if (!candidates?.bodyOnlyIds.has(hit.id)) return true
    return isInsideSpans(hit.start, candidates.visualRanges) && !isScriptVideoNonvisualMention(text, hit.start, hit.end) &&
      !/^(?:的)?(?:画里|画中|画像|照片里|照片中)/u.test(text.slice(hit.end))
  })
  if (candidates?.exactFields.length) {
    const quoted = quotedDialogueSpans(text)
    for (const hit of candidates.exactFields) {
      if (excluded.has(hit.id) || isInsideSpans(hit.start, quoted) ||
          scan.mentions.some(m => m.start < hit.end && m.end > hit.start)) continue
      hits.push(hit)
    }
    hits.sort((a, b) => a.start - b.start)
  }
  for (const hit of hits) if (candidates?.misplaced.has(hit.end)) hit.end++
  return hits
}

// 编辑时保留原始偏移，不作风格或镜头格式转换。预览着色时仅查已绑定的重复项。
export function repeatedScriptVideoImageMentions(
  text: string, card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions = {},
  includeDeclarations = false,
) {
  return missingAssetMentions(text, card, assets, options, includeDeclarations, false)
}

// 原稿和最终正文独立保存。恢复只补缺失的首次绑定，保留已绑定素材有意省掉的个别 @，
// 也不把原稿已引用而在最终正文中取消的素材加回去。
export function recoverableManualAssetMentions(card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[]) {
  const edit = card.finalPromptEdit
  if (!card.manuallyAdded || card.assetPlan || card.preservePromptFormat || !assets.length ||
      (card.status && card.status !== 'draft') || card.videoUrl || card.videoVersions?.length ||
      typeof card.prompt !== 'string' || (edit && !edit.bodyOnly)) return []
  const text = edit?.text ?? card.prompt
  if (!text?.trim()) return []
  const hits = missingAssetMentions(text, card, assets, {}, true, true)
  if (!edit || !hits.length) return hits
  const protectedKeys = new Set(edit.references?.map(ref => ref.key))
  if (card.prompt.includes('@')) {
    const { scan } = scanCardMentions(card.prompt, card, assets, {}, new Set(card.excludedAssetIds))
    for (const hit of scan.mentions) if (hit.explicit)
      protectedKeys.add((hit.usage === 'audio' ? 'audio:' : 'image:') + hit.id)
  }
  return hits.filter(hit => !protectedKeys.has((hit.usage === 'audio' ? 'audio:' : 'image:') + hit.id))
}

export function recoverManualAssetReferences(card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[]) {
  const text = card.finalPromptEdit?.text ?? card.prompt
  let cursor = 0, output = ''
  for (const hit of recoverableManualAssetMentions(card, assets)) {
    output += text.slice(cursor, hit.start) + '@' + hit.name
    cursor = hit.end
  }
  if (cursor) return output + text.slice(cursor)
}

function inspectScriptVideoDelivery<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, allAssets: readonly A[], options: ScriptVideoDeliveryOptions,
  index?: ReturnType<typeof buildMentionIndex<A>>,
) {
  const restored = recoverManualAssetReferences(card, allAssets)
  if (restored) card = card.finalPromptEdit
    ? { ...card, finalPromptEdit: { ...card.finalPromptEdit, text: restored } }
    : { ...card, prompt: restored }
  const byId = index?.byId ?? new Map(allAssets.map(asset => [asset.id, asset]))
  const excluded = new Set(card.excludedAssetIds)
  const promptUploadIds = index?.promptUploadIds ?? new Set(allAssets.filter(isScriptVideoPromptUpload).map(asset => asset.id))
  const style = options.stylePreset ? scriptVideoPromptStylePrefix(options.stylePreset) : ''

  let body = ''
  let namedSpans: NamedSpan[] = []
  let isEditedBody = false
  if (card.finalPromptEdit) {
    isEditedBody = true
    const normalized = normalizeBodyFromFinalPromptEdit(card.finalPromptEdit, allAssets, options, card.referenceVideos)
    if (normalized.isEmpty) {
      const { scan: emptyScan } = scanCardMentions('', card, allAssets, options, excluded)
      return {
        card: { ...card, assetPlan: undefined, shots: [], openingAssetIds: undefined, assetIds: [] },
        byId, body: '', style, scan: emptyScan,
        talking: new Set<string>(), imageIds: [] as string[], referenceOnlyImages: new Set<string>(),
        audioIds: new Set<string>(), missingVoices: [] as string[], appearanceOrder: [] as string[],
        promptUploadIds, isEditedBody: true, isEmptyEdit: true,
      }
    }
    body = normalized.body
    namedSpans = normalized.namedSpans
  } else {
    const prompt = typeof card.prompt === 'string' ? card.prompt : ''
    if (card.preservePromptFormat) {
      body = prompt
    } else {
      body = options.stylePreset ? replaceScriptVideoPromptStyle(prompt, options.stylePreset) : prompt
      if (style) body = body.slice(style.length).replace(/^(?:\r?\n)+/u, '')
      const legend = (card.assetIds || []).map((id, i) => `图${i + 1} = @${byId.get(id)?.name ?? ''}`).join('，')
      if (legend && body.split(/\r?\n/u, 1)[0] === legend) body = body.slice(legend.length).replace(/^\r?\n/u, '')
      const allAudioNames = scriptVideoAudioReferences(allAssets, body)
      body = annotateScriptVideoInnerOs(omitScriptVideoRecapQuotes(body, card.shots || []), {
        preserveExplicitInnerOs: true,
        referenceAudioNames: [...allAudioNames.keys()],
        speakers: [...allAssets.filter(asset => isVoiceAssetKind(asset.kind)).map(asset => asset.name),
          ...(options.cast?.map(role => role.name) ?? [])],
      })
      const needsStructuredRecovery = !card.manuallyAdded && Array.isArray(card.shots) && card.shots.length > 0 && (
        !body.includes('@')
        || (/^对白[／/]音效[：:]/mu.test(body) && card.shots.some(s => (s?.speakerAssetIds?.length ?? 0) > 0))
      )
      if (needsStructuredRecovery) {
        const allowedSet = options.episodeAssetIds
          ? new Set([
              ...options.episodeAssetIds,
              ...(card.assetIds ?? []),
              ...(card.manualAssetIds ?? []),
              ...(card.manualReferenceAssetIds ?? []),
            ])
          : null
        const scopedAssets = allowedSet ? allAssets.filter(a => allowedSet.has(a.id)) : allAssets
        const recovered = annotateScriptVideoAssets(body, scopedAssets, card.assetIds ?? [], {
          card,
          characters: card.characters,
          cast: options.cast,
          excludedIds: card.excludedAssetIds,
          autoBind: true,
          assetNameCache: options.assetNameCache,
        })
        if (recovered.problems.length > 0 && !options.preview && !options.allowMissingReferences) {
          throw new Error(describeScriptVideoReferenceProblem(body, recovered.problems[0]!))
        }
        body = recovered.text
      }
    }
  }

  const { scan, preferredIds } = scanCardMentions(body, card, allAssets, options, excluded, { namedSpans, index })
  const explicitImageIds = [...new Set(
    scan.mentions
      .filter(hit => hit.usage !== 'audio' && !hit.voiceOnlyMarker && byId.get(hit.id)?.kind !== 'audio' && !excluded.has(hit.id))
      .map(hit => hit.id),
  )]
  const manualAdditions = [...new Set(card.manualAssetIds ?? [])]
    .filter(id => !excluded.has(id) && !promptUploadIds.has(id) && byId.has(id))
  const emptyManualCardIds = !isEditedBody && card.manuallyAdded && !body.trim()
    ? (card.assetIds ?? []).filter(id => !excluded.has(id) && !promptUploadIds.has(id) && byId.has(id))
    : []
  // Old scene headers can have a background already resolved into a shot
  // without an @ marker in the saved prompt.
  const savedSceneIds = !isEditedBody && !card.preservePromptFormat && /^场景[：:]/mu.test(body) &&
    !/^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?(?:【配音指令】|【台词】|【信息音频】)(?:\*{1,2})?[：:]/mu.test(body) && !hasScriptVideoCultivationShots(card.shots)
    ? card.shots.flatMap(shot => (shot.visualAssetIds ?? []).filter(id =>
      preferredIds.has(id) && !excluded.has(id) && byId.get(id)?.kind === 'scene'))
    : []
  const imageIds = [...new Set([
    ...explicitImageIds,
    ...savedSceneIds,
    ...manualAdditions.filter(id => byId.get(id)?.kind !== 'audio'),
    ...emptyManualCardIds.filter(id => byId.get(id)?.kind !== 'audio'),
  ])]
  const talking = new Set([
    ...scan.mentions
      .filter(hit => hit.usage === 'speaker' && !excluded.has(hit.id) && isVoiceAssetKind(byId.get(hit.id)?.kind))
      .map(hit => hit.id),
    ...scan.inlineVoiceMarkers
      .flatMap(m => m.speakerIds)
      .filter(id => !excluded.has(id) && isVoiceAssetKind(byId.get(id)?.kind)),
    ...scan.proseSpeakers
      .filter(ps => !excluded.has(ps.characterId) && isVoiceAssetKind(byId.get(ps.characterId)?.kind))
      .map(ps => ps.characterId),
  ])
  const explicitAudioIds = scan.mentions
    .filter(hit => hit.usage === 'audio' && !excluded.has(hit.id))
    .map(hit => hit.id)
  const audioIds = new Set([
    ...explicitAudioIds,
    ...manualAdditions.filter(id => byId.get(id)?.kind === 'audio' && Boolean(voiceReferenceUrl(byId.get(id)))),
    ...emptyManualCardIds.filter(id => byId.get(id)?.kind === 'audio' && Boolean(voiceReferenceUrl(byId.get(id)))),
  ])
  const missingVoices = card.manuallyAdded ? [] : [...automaticSpeakers(talking, scan.mentions, audioIds, byId, scan.proseSpeakers)].flatMap(id => {
    const asset = byId.get(id)
    const source = scriptVideoVoiceSource(asset)
    return asset && (!source || source === 'reference') ? [asset.name] : []
  })
  const appearanceOrder = explicitImageIds
  return {
    card: { ...card, assetIds: [...new Set([...imageIds, ...talking, ...audioIds])] },
    byId, body, style, scan, talking, imageIds, referenceOnlyImages: new Set<string>(),
    audioIds, missingVoices, appearanceOrder, promptUploadIds, isEditedBody, isEmptyEdit: false,
  }
}

function inspectScriptVideoDeliveryWithEdit<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions,
  _includeEditedSpeakers = true,
  index?: ReturnType<typeof buildMentionIndex<A>>,
) {
  return inspectScriptVideoDelivery(card, assets, options, index)
}

export function getScriptVideoMaterialUse(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions = {},
) {
  const { body, imageIds, talking, audioIds, scan, missingVoices, appearanceOrder } = inspectScriptVideoDeliveryWithEdit(card, assets, options)
  const speakers = [...talking]
  const mentionedIds = new Set([...scan.contextAssetIds, ...scan.mentions.map(hit => hit.id)])
  const contextIds = [...mentionedIds].filter(id => !imageIds.includes(id) && !talking.has(id) && !audioIds.has(id))
  return { imageIds, speakerIds: speakers, audioIds: [...audioIds], contextIds,
    missingVoices: missingScriptVideoVoices(card, assets, options, body, missingVoices), appearanceOrder }
}

export function getScriptVideoMissingVoices(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions = {},
) {
  const { body, missingVoices } = inspectScriptVideoDelivery(card, assets, options)
  return missingScriptVideoVoices(card, assets, options, body, missingVoices)
}

function missingScriptVideoVoices(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[],
  options: ScriptVideoDeliveryOptions, body: string, known: readonly string[],
) {
  // Validate older attributed dialogue without implicitly adding an attachment.
  if (card.manuallyAdded || card.finalPromptEdit || !/^对白[／/]音效[：:]/mu.test(body)) return [...known]
  const { unboundSpeakers } = annotateScriptVideoAssets(body, assets, card.assetIds, {
    card, cast: options.cast, excludedIds: card.excludedAssetIds, detectUnboundSpeakers: true,
    assetNameCache: options.assetNameCache,
  })
  return [...new Set([...known, ...unboundSpeakers])]
}

function voiceAssetIds(
  card: ScriptVideoDeliveryCard, body: string, automatic: ReadonlySet<string>, talking: ReadonlySet<string>,
  visual: readonly string[], speakingOnly: boolean, referenceOnlyImages: ReadonlySet<string>,
) {
  const legacyVisualVoices = !speakingOnly && !card.finalPromptEdit && !card.manuallyAdded &&
    !card.shots.some(shot => typeof shot.dialogue === 'string') &&
    !/^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?(?:对白[／/]音效|【配音指令】|【台词】|【信息音频】)(?:\*{1,2})?[：:]/mu.test(body)
  return legacyVisualVoices
    ? [...new Set([...visual.filter(id => !talking.has(id) && !referenceOnlyImages.has(id)), ...automatic])]
    : [...automatic]
}

// 仅在一次不可变资产快照的扫描期内复用，避免每个分镜都为整剧重新编排名称。
export function createScriptVideoVoiceInputReader(assets: readonly ScriptVideoDeliveryAsset[]) {
  const index = buildMentionIndex(assets, '')
  return (card: ScriptVideoDeliveryCard, options: ScriptVideoDeliveryOptions) =>
    getScriptVideoVoiceInputs(card, assets, options, true, index)
}

/** Compare provider voice inputs. Legacy render digests omit speakers added in the final prompt. */
export function getScriptVideoVoiceInputs(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions,
  includeEditedSpeakers = true,
  index?: ReturnType<typeof buildMentionIndex<ScriptVideoDeliveryAsset>>,
) {
  // Old outline cards can be missing shots and bindings.
  const source = {
    ...card,
    assetIds: Array.isArray(card.assetIds) ? card.assetIds : [],
    shots: Array.isArray(card.shots)
      ? card.shots.filter(shot => shot && (shot.dialogue == null || typeof shot.dialogue === 'string'))
      : [],
  }
  const { byId, body, imageIds, referenceOnlyImages, talking, audioIds, scan } =
    inspectScriptVideoDeliveryWithEdit(source, assets, options, includeEditedSpeakers, index)
  const inputByAsset = new Map<string, string>()
  const automatic = automaticSpeakers(talking, scan.mentions, audioIds, byId, scan.proseSpeakers)
  const { seedance25 } = scriptVideoDeliveryTags(options)
  for (const id of [...voiceAssetIds(source, body, automatic, talking, imageIds,
    seedance25 || options.promptMode === 'reference-guide', referenceOnlyImages), ...audioIds]) {
    const asset = byId.get(id)
    const input = talking.has(id) ? scriptVideoVoiceSource(asset) : voiceReferenceUrl(asset)
    if (input) inputByAsset.set(id, input)
  }
  return inputByAsset
}

export function scriptVideoDeliveryTags(options: Pick<ScriptVideoDeliveryOptions, 'model' | 'provider'>) {
  const model = options.model || ''
  const usesAicost = options.provider?.toLowerCase() === 'aicost'
  const jimeng = options.provider === 'jimeng' ? jimengVideoModel(model) : undefined
  const aicost = usesAicost ? aicostVideoModelCapabilities(model) : null
  const seedance25 = options.provider === 'libtv' && model !== LIBTV_SEEDANCE_20_MINI_MODEL && Boolean(libtvVideoModel(model)) ||
    aicost?.version === '2.5' || isSeedance25Model(model) || (!model && !options.provider)
  const minimax = options.provider === 'minimax' || model === 'wf-minimax-h3' || (usesAicost && isAicostMiniMaxH3Model(model)) || (!options.provider && /^minimax-h3/iu.test(model))
  const wan = options.provider === 'aliyun' || (usesAicost && /^wan3\.0-/iu.test(model)) || (!options.provider && /^wan3\.0-video/iu.test(model))
  const imageTag = (index: number) => minimax ? `<Picture ${index}>` : wan ? `图${index}` : `@图片${index}`
  const videoTag = (index: number) => `@视频${index}`
  const audioTag = (index: number) => minimax ? `<Audio ${index}>` : jimeng || options.provider === 'libtv' || options.provider === 'updream' || seedance25 ? `@音频${index}` : `音频${index}`
  return { aicostSeedance20: aicost?.version === '2.0', seedance25, minimax, imageTag, videoTag, audioTag }
}

function orderedVisualIds(card: ScriptVideoDeliveryCard, body: string, visual: readonly AssetMention[], activeImages: ReadonlySet<string>, seedance25: boolean) {
  return [...new Set([
    ...(seedance25 ? seedanceVisualOrder(body, visual) : []),
    ...card.assetIds.filter(id => activeImages.has(id)), ...activeImages,
  ])]
}

function groupReferenceVoices<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, body: string, automatic: ReadonlySet<string>, talking: ReadonlySet<string>,
  orderedIds: readonly string[], byId: ReadonlyMap<string, A>, seedance25: boolean, audioIds: ReadonlySet<string>,
  referenceOnlyImages: ReadonlySet<string>,
) {
  const groups = new Map<string, { asset: A; roles: A[] }>()
  for (const id of new Set([...voiceAssetIds(card, body, automatic, talking, orderedIds, seedance25, referenceOnlyImages), ...audioIds])) {
    const asset = byId.get(id)
    const url = voiceReferenceUrl(asset)
    if (!asset || !url) continue
    const group = groups.get(url)
    if (group) group.roles.push(asset)
    else groups.set(url, { asset, roles: [asset] })
  }
  return [...groups.values()]
}

/** Audio numbers in the editor follow the same attachment order as delivery. */
export function getScriptVideoPromptVoices<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions = {},
) {
  const { byId, body, scan, talking, imageIds, referenceOnlyImages, audioIds } =
    inspectScriptVideoDeliveryWithEdit(card, assets, options)
  const { seedance25 } = scriptVideoDeliveryTags(options)
  const activeImages = new Set(imageIds)
  const visual = scan.mentions.filter(mention => mention.usage === 'visual' && activeImages.has(mention.id))
  const ordered = orderedVisualIds(card, body, visual, activeImages, seedance25)
  const automatic = automaticSpeakers(talking, scan.mentions, audioIds, byId, scan.proseSpeakers)
  return groupReferenceVoices(card, body, automatic, talking, ordered, byId,
    seedance25 || options.promptMode === 'reference-guide', audioIds, referenceOnlyImages)
}

export function buildScriptVideoDelivery<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions = {},
): {
  prompt: string
  editableBody: string
  bodyStart: number
  images: A[]
  videos: { key: string; name: string; url: string }[]
  voices: { asset: A; roles: A[] }[]
  missingVoices: string[]
  imageBindings: { assetId: string; index: number }[]
  openingFrame: (ScriptVideoContinuation & { imageIndex?: number }) | undefined
  warnings?: string[]
  lightingImages: string[]
  lightingRanges: ScriptVideoLightingRange[]
} {
  const model = options.model || ''
  const preserveFormat = card.preservePromptFormat === true
  const referenceGuide = options.promptMode === 'reference-guide'
  const originalShotCount = card.shots.length
  const rawCardAssetIds = card.assetIds || []
  const { aicostSeedance20, seedance25, minimax, imageTag, videoTag, audioTag } = scriptVideoDeliveryTags(options)
  const { card: effectiveCard, byId, body, style, scan, talking, imageIds, referenceOnlyImages, audioIds,
    missingVoices: knownMissingVoices, appearanceOrder, isEditedBody, isEmptyEdit } =
    inspectScriptVideoDelivery(card, assets, options)
  if (isEmptyEdit) {
    return {
      prompt: '',
      editableBody: '',
      bodyStart: 0,
      images: [],
      videos: [],
      voices: [],
      missingVoices: [],
      imageBindings: [],
      openingFrame: undefined,
      lightingImages: [],
      lightingRanges: [],
    }
  }
  const warnings = new Set<string>()
  const missingVoices = missingScriptVideoVoices(card, assets, options, body, knownMissingVoices)
  card = effectiveCard
  const unavailable = new Set<string>()
  const activeImages = new Set(imageIds)
  function referenceIssue(message: string, _missing = false) {
    if (!options.preview && !options.allowMissingReferences) throw new Error(message)
    warnings.add(message)
  }
  if (options.preview && !isEditedBody) for (const id of rawCardAssetIds) {
    if (!byId.has(id)) warnings.add('分镜绑定的资产已不存在：' + id)
  }
  if (!card.manuallyAdded && !isEditedBody) {
    for (const problem of scan.problems) {
      referenceIssue(describeScriptVideoReferenceProblem(body, problem), problem.type === 'unknown')
    }
  }
  for (const id of activeImages) {
    const targetAsset = byId.get(id)
    if (!targetAsset?.image) {
      const msg = targetAsset
        ? (options.preview
            ? `资产「@${targetAsset.name}」已匹配成功，但尚未生成或上传参考图，提示词中暂保留原名`
            : '找不到分镜绑定的资产或图片：' + targetAsset.name)
        : '找不到分镜绑定的资产或图片：' + id
      referenceIssue(msg, true)
      unavailable.add(id)
      activeImages.delete(id)
    }
  }
  for (const id of audioIds) {
    if (!voiceReferenceUrl(byId.get(id))) referenceIssue('找不到分镜绑定的音频：' + (byId.get(id)?.name || id), true)
  }
  const visual = scan.mentions.filter(mention => (mention.usage === 'visual' || mention.usage === 'speaker') && activeImages.has(mention.id))
  const voiceOrder = orderedVisualIds(card, body, visual, activeImages, seedance25)
  const voiceMentions = scan.mentions
  const automatic = automaticSpeakers(talking, voiceMentions, audioIds, byId, scan.proseSpeakers)
  const voices = groupReferenceVoices(card, body, automatic, talking, voiceOrder, byId,
    seedance25 || referenceGuide, audioIds, referenceOnlyImages)
  const orderedIds = sortScriptVideoReferenceAssets([...activeImages], assets, appearanceOrder)
  const audioByAssetId = new Map(voices.flatMap(({ roles }, i) => roles.map(asset => [asset.id, audioTag(i + 1)] as const)))
  const voiceGroups = voices.map(({ roles }) => ({ roles, speakers: voiceSpeakers(roles) }))
  const speakerVoiceCount = new Map<string, number>()
  if (referenceGuide) for (const { speakers } of voiceGroups) {
    for (const speaker of speakers) {
      speakerVoiceCount.set(speaker.id, (speakerVoiceCount.get(speaker.id) ?? 0) + 1)
    }
  }
  if (!orderedIds.length && voices.length && (minimax || options.provider === 'volcengine' && seedanceModelLimits(model)?.version === '2.0')) {
    const speaker = [...talking, ...voices.flatMap(voice => voice.roles.map(asset => asset.id))]
      .map(id => byId.get(id)).find(asset => asset?.kind === 'character' && asset.image)
    if (speaker) orderedIds.push(speaker.id)
  }
  const ordered = orderedIds.flatMap(id => {
    const asset = byId.get(id)
    if (asset?.image) return [asset]
    referenceIssue('找不到分镜绑定的资产或图片：' + (asset?.name || id), true)
    unavailable.add(id)
    return []
  })
  const includedImageIds = new Set(ordered.map(asset => asset.id))
  const images: A[] = []
  const indexByImage = new Map<string, number>()
  for (const asset of ordered) {
    if (indexByImage.has(asset.image)) continue
    images.push(asset)
    indexByImage.set(asset.image, images.length)
  }

  function missingMarkerOffsets(problems?: typeof scan.problems) {
    if (options.allowMissingReferences && problems?.length) {
      return new Set(problems.flatMap(problem =>
        (problem.occurrences ?? [problem]).map(({ start }) => start)))
    }
  }
  function omitMissingMarkers(text: string, start: number, markers?: ReadonlySet<number>) {
    return markers?.size ? text.replace(/@/gu, (marker, offset) => markers.has(start + offset) ? '' : marker) : text
  }

  const customGuideTextByAssetId = new Map<string, string>()
  const liftedSpans: Array<{ start: number; end: number }> = []
  const liftedMentions = new Set<ExplicitMention>()
  if (referenceGuide && scan.mentions.length) {
    for (const lineMatch of body.matchAll(/[^\r\n]+/gu)) {
      const line = lineMatch[0]
      const lineStart = lineMatch.index!
      const lineEnd = lineStart + line.length
      if (STRUCTURED_STORYBOARD_LINE.test(line.trim())) continue
      const lineMentions = scan.mentions.filter(hit => hit.start >= lineStart && hit.end <= lineEnd)
      if (lineMentions.length !== 1) continue
      const hit = lineMentions[0]!
      const asset = byId.get(hit.id)
      if (!asset || hit.usage !== 'visual' || !isScriptVideoPromptUpload(asset) || !includedImageIds.has(asset.id)) continue
      const index = indexByImage.get(asset.image)
      if (!index) continue
      const formatted = formatCustomReferenceGuideLine(
        imageTag(index),
        body.slice(lineStart, hit.start),
        body.slice(hit.end, lineEnd),
      )
      if (!formatted) continue
      const prior = customGuideTextByAssetId.get(asset.id)
      if (!prior) {
        customGuideTextByAssetId.set(asset.id, formatted)
      } else {
        const extra = formatted.slice(imageTag(index).length).trim().replace(/^[：:，,]/u, '').trim()
        if (extra) customGuideTextByAssetId.set(asset.id, `${prior.replace(/[。；;]+$/u, '')}；${extra}`)
      }
      let spanEnd = lineEnd
      if (body[spanEnd] === '\r' && body[spanEnd + 1] === '\n') spanEnd += 2
      else if (body[spanEnd] === '\n' || body[spanEnd] === '\r') spanEnd += 1
      liftedSpans.push({ start: lineStart, end: spanEnd })
      liftedMentions.add(hit)
    }
  }
  function appendWithoutLifted(text: string, from: number, to: number) {
    if (!liftedSpans.length) return text + omitMissingMarkers(body.slice(from, to), from, missingMarkers)
    let pos = from
    for (const span of liftedSpans) {
      if (span.end <= pos) continue
      if (span.start >= to) break
      if (span.start > pos) text += omitMissingMarkers(body.slice(pos, span.start), pos, missingMarkers)
      pos = Math.max(pos, span.end)
    }
    if (pos < to) text += omitMissingMarkers(body.slice(pos, to), pos, missingMarkers)
    return text
  }

  const proseInsertions = !referenceGuide
    ? [...scan.proseSpeakers]
        .map(ps => {
          const effectiveAudioId = ps.audioId && audioIds.has(ps.audioId) ? ps.audioId : ps.characterId
          const voiceTag = audioByAssetId.get(effectiveAudioId) ?? audioByAssetId.get(ps.characterId)
          return voiceTag ? { insertAt: ps.insertAt, voiceTag } : undefined
        })
        .filter((item): item is { insertAt: number; voiceTag: string } => Boolean(item))
        .sort((a, b) => a.insertAt - b.insertAt)
    : []
  let proseIdx = 0
  function appendInlineSlice(from: number, to: number): string {
    if (!proseInsertions.length || proseIdx >= proseInsertions.length) {
      return omitMissingMarkers(body.slice(from, to), from, missingMarkers)
    }
    let chunk = ''
    let pos = from
    while (proseIdx < proseInsertions.length && proseInsertions[proseIdx]!.insertAt <= to) {
      const ins = proseInsertions[proseIdx]!
      proseIdx++
      if (ins.insertAt < pos) continue
      chunk += omitMissingMarkers(body.slice(pos, ins.insertAt), pos, missingMarkers)
      const tail = (output + chunk).slice(-48)
      const sinceLastQuote = tail.split(/[”」』"。\r\n]/u).at(-1) ?? ''
      if (!sinceLastQuote.includes(ins.voiceTag)) {
        chunk += `（音色参考${ins.voiceTag}）`
      }
      pos = ins.insertAt
    }
    if (pos < to) chunk += omitMissingMarkers(body.slice(pos, to), pos, missingMarkers)
    return chunk
  }

  const renderedVoiceMarkers = [...scan.inlineVoiceMarkers]
    .sort((a, b) => a.start - b.start)
    .map(marker => {
      const insideMentions = scan.mentions.filter(hit => hit.start >= marker.start && hit.end <= marker.end)
      const names = [...new Set(
        marker.speakerIds
          .map(id => byId.get(id)?.name)
          .filter((name): name is string => Boolean(name)),
      )]
      const tags: string[] = []
      const pushTag = (tag?: string) => {
        if (tag && !tags.includes(tag)) tags.push(tag)
      }
      for (const sid of marker.speakerIds) {
        const hit = insideMentions.find(m => m.id === sid && m.usage === 'speaker')
        const pickedAudioId = hit?.manualAudioId && audioIds.has(hit.manualAudioId)
          ? hit.manualAudioId
          : hit?.declaredAudioId && audioIds.has(hit.declaredAudioId)
            ? hit.declaredAudioId
            : sid
        pushTag(audioByAssetId.get(pickedAudioId) ?? audioByAssetId.get(sid))
      }
      for (const aid of marker.audioIds) {
        pushTag(audioByAssetId.get(aid))
      }
      const rendered = referenceGuide
        ? (names.length ? `（${names.join('、')}${marker.label}）` : `（${marker.label}）`)
        : names.length && tags.length
          ? `（${names.join('、')}${marker.label}，音色参考${tags.join('、')}）`
          : names.length
            ? `（${names.join('、')}${marker.label}）`
            : tags.length
              ? `（${marker.label}，音色参考${tags.join('、')}）`
              : body.slice(marker.start, marker.end)
      return { start: marker.start, end: marker.end, rendered }
    })

  let markerIdx = 0
  let cursor = 0
  let outputCursor = 0
  let output = ''
  let canonicalBody = ''
  const missingMarkers = missingMarkerOffsets(scan.problems)
  const audioOnlySpeakers = new Set<string>()
  const visualSpeakerNames = new Set<string>()
  const dubbingVoicesByLineStart = new Map<number, string[]>()
  let previousMention: ExplicitMention | undefined

  const appendOutputText = (from: number, to: number) => {
    if (to <= from) return
    if (referenceGuide) output = appendWithoutLifted(output, from, to)
    else output += appendInlineSlice(from, to)
  }
  const flushVoiceMarkersBefore = (limitOffset: number) => {
    while (markerIdx < renderedVoiceMarkers.length && renderedVoiceMarkers[markerIdx]!.end <= limitOffset) {
      const mk = renderedVoiceMarkers[markerIdx]!
      markerIdx++
      if (mk.start < outputCursor) continue
      appendOutputText(outputCursor, mk.start)
      output += mk.rendered
      outputCursor = mk.end
    }
  }

  for (const mention of scan.mentions) {
    const { start, end, id, usage, inDubbingInstruction, inInlineVoiceMarker } = mention
    const asset = byId.get(id)!
    const originalText = body.slice(start, end)
    const surface = originalText.replace(/^@/u, '')
    const imageIndex = includedImageIds.has(id) ? indexByImage.get(asset.image) : undefined
    if (usage === 'speaker' && !imageIndex) {
      audioOnlySpeakers.add(surface)
      audioOnlySpeakers.add('@' + surface)
    }
    if (referenceGuide && imageIndex && isVoiceAssetKind(asset.kind) && !unavailable.has(id)) {
      visualSpeakerNames.add('@' + surface)
      visualSpeakerNames.add(surface)
    }
    const effectiveAudioId = mention.declaredAudioId && audioIds.has(mention.declaredAudioId) ? mention.declaredAudioId : id
    const voiceTag = audioByAssetId.get(effectiveAudioId) ?? audioByAssetId.get(id)
    const pickedSpeaker = usage === 'audio' && previousMention?.manualAudioId === id ? previousMention.id : undefined

    // 规范编辑正文：始终保留显式 @ 资产名（包括行内【对白/OS/旁白：@角色】），不区分置前/逐处
    canonicalBody += body.slice(cursor, start) + originalText

    if (inInlineVoiceMarker) {
      cursor = end
      previousMention = mention
      continue
    }

    flushVoiceMarkersBefore(start)
    const sliceFrom = outputCursor
    const precedingText = referenceGuide
      ? omitMissingMarkers(body.slice(sliceFrom, start), sliceFrom, missingMarkers)
      : appendInlineSlice(sliceFrom, start)

    if (liftedMentions.has(mention)) {
      output = appendWithoutLifted(output, sliceFrom, start)
    } else if (referenceGuide) {
      const roleVoice = usage === 'audio' && isVoiceAssetKind(asset.kind)
      const speaker = pickedSpeaker ?? (roleVoice && previousMention?.id === id ? id : undefined)
      if (speaker && voiceTag && /^[ \t]*$/u.test(precedingText)) {
        if ((speakerVoiceCount.get(speaker) ?? 0) > 1 ||
            automatic.has(speaker) && scriptVideoVoiceSource(byId.get(speaker)) === 'model') {
          output += roleVoice ? `（使用${asset.name}的音色）` : `（使用${surface}音色）`
        }
      } else if (roleVoice) {
        output = appendWithoutLifted(output, sliceFrom, start) + `${asset.name}的音色`
      } else {
        output = appendWithoutLifted(output, sliceFrom, start) + surface
      }
    } else {
      const rendered = !options.allowMissingReferences && unavailable.has(id) ? originalText
        : usage === 'audio' ? voiceTag ?? (options.allowMissingReferences && !voiceReferenceUrl(asset) ? surface : originalText)
        : imageIndex ? imageTag(imageIndex) + surface : originalText
      const needsInlineVoice = usage === 'speaker' && voiceTag && !usesPickedAudio(mention, audioIds, byId)
      if (needsInlineVoice && inDubbingInstruction) {
        const lineStart = (output + precedingText).lastIndexOf('\n') + 1
        const tags = dubbingVoicesByLineStart.get(lineStart) ?? []
        if (!tags.includes(voiceTag)) tags.push(voiceTag)
        dubbingVoicesByLineStart.set(lineStart, tags)
      }
      const inlineVoice = needsInlineVoice && !inDubbingInstruction ? ' ' + voiceTag : ''
      const separator = pickedSpeaker && !precedingText ? ' ' : ''
      output += precedingText + separator + rendered + inlineVoice
    }
    cursor = end
    outputCursor = end
    previousMention = mention
  }
  canonicalBody += body.slice(cursor)
  flushVoiceMarkersBefore(body.length)
  appendOutputText(outputCursor, body.length)
  if (liftedSpans.length) {
    output = output.replace(/\n{3,}/gu, '\n\n').replace(/^\n+|\n+$/gu, '')
  }
  if (!referenceGuide && dubbingVoicesByLineStart.size) {
    let lineOffset = 0
    output = output.split('\n').map(line => {
      const tags = dubbingVoicesByLineStart.get(lineOffset)
      lineOffset += line.length + 1
      return tags?.length ? injectInlineDubbingVoice(line, tags) : line
    }).join('\n')
  }
  canonicalBody = splitScriptVideoHandoff(canonicalBody).body
  output = splitScriptVideoHandoff(output).body

  const imageGuideRows = ordered.flatMap(asset => {
    const index = indexByImage.get(asset.image)!
    const tag = imageTag(index)
    if (!referenceGuide && !seedance25) return []
    if (isScriptVideoPromptUpload(asset)) {
      const text = referenceGuide
        ? (customGuideTextByAssetId.get(asset.id) ?? `${tag} 是 ${asset.name} 参考图。`)
        : `${tag} ${asset.name}（参考图）`
      return [{ assetId: asset.id, tag, text }]
    }
    const duty = pictureDuties[asset.kind || ''] || '外观'
    const text = referenceGuide
      ? `${tag} 是 ${asset.name} 的${duty}参考图。`
      : `${tag} ${asset.name}（${duty}）`
    return [{ assetId: asset.id, tag, text }]
  })
  const header = imageGuideRows.map(row => row.text).join(referenceGuide ? '\n' : '，')
  const hasMultipleCharacters = images.filter(asset => asset.kind === 'character').length > 1
  const duration = options.duration ?? resolveScriptVideoCardDuration(card)
  const promptDuration = extractScriptVideoPromptDuration(card.prompt, card.duration)
  if (!isEditedBody && !card.manuallyAdded && duration !== card.duration && (promptDuration === undefined || Math.abs(promptDuration - duration) > 1e-8)) {
    output = retimeShotText(output, card, duration)
    canonicalBody = retimeShotText(canonicalBody, card, duration)
  }
  const isStageContinuousPrompt = /(?:^|\r?\n)[ \t]*(?:\*{0,2})(?:第[一二三四五六七八九十\d]+阶段|阶段[一二三四五六七八九十\d]+)(?:\*{0,2})[ \t]*(?:[：:]|[ \t]*$)/mu.test(body)
    && !/(?:^|\r?\n)[ \t]*镜头[ \t]*\d+/mu.test(body)
  const canonicalCultivation = isEditedBody || preserveFormat || isStageContinuousPrompt ? undefined : renderScriptVideoCultivationTimeline(canonicalBody)
  const editableBody = (canonicalCultivation ?? canonicalBody).trim()
  const cultivationTimeline = isEditedBody || preserveFormat || isStageContinuousPrompt ? undefined : renderScriptVideoCultivationTimeline(output)
  if (cultivationTimeline) output = cultivationTimeline
  else if (!isEditedBody && !preserveFormat && !isStageContinuousPrompt && seedance25) {
    const rendered = seedanceShotText(output, duration, {
      audioOnlySpeakers: [...audioOnlySpeakers], visualSpeakerNames: [...visualSpeakerNames], hasMultipleCharacters, vocalizationShots: new Set(),
    })
    output = rendered.text
  } else if (!isEditedBody && !preserveFormat && !isStageContinuousPrompt && (aicostSeedance20 || seedanceModelLimits(model)?.version === '2.0')) output = output.replace(shotHeading, '镜头$1')
  const castContinuity = (referenceGuide && images.some(asset => asset.kind === 'character') || seedance25 && hasMultipleCharacters)
    ? '各角色沿用各自参考图的脸、发型和服装。各镜的走位、动作与画内对白由该镜指定的人物完成。'
    : ''
  function voiceSpeakers(roles: A[]) {
    const ids = new Set(roles.map(asset => asset.id))
    const picks = voiceMentions.filter(mention => mention.usage === 'speaker' &&
      (mention.manualAudioId && ids.has(mention.manualAudioId) ||
        mention.declaredAudioId && ids.has(mention.declaredAudioId)))
    const prosePicks = scan.proseSpeakers.filter(ps => ps.audioId && ids.has(ps.audioId))
    const picked = [
      ...picks.flatMap(mention => {
        const asset = byId.get(mention.id)
        return isVoiceAssetKind(asset?.kind) ? [asset] : []
      }),
      ...prosePicks.flatMap(ps => {
        const asset = byId.get(ps.characterId)
        return isVoiceAssetKind(asset?.kind) ? [asset] : []
      }),
    ]
    const owners = roles.filter(asset => isVoiceAssetKind(asset.kind) &&
      (automatic.has(asset.id) || (
        !picks.some(mention => (mention.manualAudioId ?? mention.declaredAudioId) === asset.id)
        && !prosePicks.some(ps => ps.audioId === asset.id)
      )))
    return [...new Map([...owners, ...picked].map(asset => [asset.id, asset])).values()]
  }
  const voiceGuideRows = referenceGuide ? voiceGroups.map(({ roles, speakers }, i): ReferenceGuideRow => {
    const names = (speakers.length ? speakers : roles).map(asset => asset.name).join('、')
    const pickedAudioNames = roles.filter(asset => asset.kind === 'audio').map(asset => asset.name)
    const pickedNames = speakers.length && pickedAudioNames.length ? '（声音素材：' + pickedAudioNames.join('、') + '）' : ''
    const tag = audioTag(i + 1)
    const text = speakers.length
      ? `${tag} 是 ${names} 的配音音色参考${pickedNames}，只参考音色，不照搬音频中的内容。`
      : `${tag} 是 ${names} 的声音参考，按本段标注使用。`
    return { tag, text }
  }) : []
  const voiceText = referenceGuide ? voiceGuideRows.map(row => row.text).join('\n') : ''

  const sceneHeading = /^场景[：:]([^\r\n]*)/mu.exec(body)
  const declaredScene = declaredScriptVideoSceneName(sceneHeading?.[1])
  const sceneMentions = visual.filter(mention => byId.get(mention.id)?.kind === 'scene')
  const anchor = sceneHeading && declaredScene && sceneMentions.find(mention =>
    mention.name.normalize('NFKC') === declaredScene &&
    mention.start >= sceneHeading.index && mention.end <= sceneHeading.index + sceneHeading[0].length)
  const space = anchor && sceneMentions.every(mention => mention.id === anchor.id)
    ? '本段全程在' + (referenceGuide ? '' : imageTag(indexByImage.get(byId.get(anchor.id)!.image)!)) + anchor.name + '，机位和景别随分镜变化，拍摄空间保持一致。'
    : ''
  const continuation = options.continuation
  const openingFrame = continuation && {
    ...continuation,
    imageIndex: continuation.mode === 'reference' ? images.length + 1 : undefined,
  }
  const selectedFrame = openingFrame?.manualSeconds !== undefined ? '从上一段成片手动选取的续接画面。' : '从上一段成片尾镜选取的续接画面。'
  const opening = openingFrame && (openingFrame.imageIndex
    ? `以${imageTag(openingFrame.imageIndex)}作为本段首帧，这是${selectedFrame}`
    : '本次提交的首帧是' + selectedFrame) + '开场保持该帧的构图、机位、角色站位和道具状态，接着完成当前动作，再按本段分镜继续。'
  const limits = options.referenceLimits ?? (options.provider && options.provider !== 'comfyui'
    ? scriptVideoCapabilities(options.provider, model) ?? undefined : undefined)
  const usedUrls = new Set(images.map(asset => asset.image))
  if (openingFrame?.imageUrl) usedUrls.add(openingFrame.imageUrl)
  const manualLightingSlots = new Set(
    manualScriptVideoLightingRanges(options.lightingRanges, card.referenceFrameSettings)
      .map(range => range.imageUrl)
      .filter(url => !usedUrls.has(url)),
  ).size
  const usedBase = images.length + Number(!!openingFrame?.imageIndex) + voices.length
  const maxTotal = limits?.maxTotalReferences ?? Infinity
  const manualVideos = scriptVideoManualVideos(card.referenceVideos, options, warnings)
  const wantsBlackVideo = !manualVideos.length && options.blackVideoReference && card.excludeBlackVideoReference !== true
  const includeBlackVideo = wantsBlackVideo && usedBase + manualLightingSlots + 1 <= maxTotal
  if (wantsBlackVideo && !includeBlackVideo) warnings.add(SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING)
  const videos = includeBlackVideo
    ? [{ key: SCRIPT_VIDEO_BLACK_REFERENCE_KEY, name: SCRIPT_VIDEO_BLACK_REFERENCE_NAME, url: SCRIPT_VIDEO_BLACK_REFERENCE_URL }]
    : manualVideos
  const lighting = bindScriptVideoLighting(options.lightingRanges ?? [], isEditedBody ? originalShotCount : card.shots.length, images, voices.length + videos.length, openingFrame, limits, imageTag, card.referenceFrameSettings)
  const frameGuideRows = referenceGuide ? [
    ...(openingFrame?.imageIndex ? [{ tag: imageTag(openingFrame.imageIndex), text: `${imageTag(openingFrame.imageIndex)} 是续接参考图。` }] : []),
    ...lighting.lightingImages.flatMap((url, index) => {
      const range = lighting.lightingRanges.find(range => range.imageUrl === url)
      if (range?.frameId) return []
      const sceneName = range?.sceneName
      const tag = imageTag(images.length + Number(!!openingFrame?.imageIndex) + index + 1)
      return { tag, text: `${tag} 是${sceneName || '同场'}的光线与影调参考图。` }
    }),
  ] : []
  const blackVideoTag = videoTag(1)
  const blackVideoNote = scriptVideoBlackReferenceNote(blackVideoTag)
  const videoGuide = includeBlackVideo ? blackVideoNote : manualVideos.map((_, i) => `${videoTag(i + 1)} 是本段参考视频。`).join('\n')
  const bodyAlreadyHasStyleHeader = preserveFormat && (
    Boolean(style && body.includes(style.slice(0, Math.min(24, style.length)).trim()))
    || /(?:【画面质量】|【画质与风格】|【全局\s*LOOK|画风与画质[：:]|8K\s*(?:3D\s*CG|影视级仿真人)|ARRI\s+ALEXA|真人实拍摄影质感|东方古装真人实拍摄影质感)/iu.test(body.slice(0, 600))
  )
  const styleInstructions = !bodyAlreadyHasStyleHeader && style ? sceneGradedStyle(style, lighting.lightingRanges) : ''
  const hasRealGuide = Boolean(header || frameGuideRows.length || voiceText)
  const guide = [header, ...frameGuideRows.map(row => row.text), voiceText, videoGuide].filter(Boolean).join('\n')
  const prefix = referenceGuide
    ? [guide && '参考素材：\n' + guide,
      hasRealGuide && '请同时参考以上素材，保持人物形象、人物音色、场景、道具和画面的连续性。',
      castContinuity, opening, space, lighting.prompt, styleInstructions]
    : [styleInstructions, header, includeBlackVideo ? blackVideoNote : '', opening, castContinuity, space, lighting.prompt]
  const prefixParts = prefix.filter(Boolean)
  const tailBlockingSafeguard = options.sameSceneTailBlocking && !promptHasTailPanoramicBlocking(output)
    ? '【段尾站位收尾】：本段最后 0.8–1.2 秒（计入本段总时长内，单段总时长严禁超过 30 秒）画面平稳落幅在当前场景的正面全景（或微俯视全景）站位，清晰展现当前在场人物与关键道具的相对位置与朝向，无黑屏淡出、无剧烈运动模糊。'
    : ''
  const bodyParts = [seedance25 && screenTextNotes(body), output, tailBlockingSafeguard].filter(Boolean)
  const prefixText = prefixParts.join('\n\n')
  const bodyText = bodyParts.join('\n\n')
  const prompt = [prefixText, bodyText].filter(Boolean).join('\n\n').trim()
  const bodyStart = prefixText && bodyText ? prefixText.length + 2 : 0
  const imageBindings = ordered.map(asset => ({ assetId: asset.id, index: indexByImage.get(asset.image)! }))
  return { prompt, editableBody, bodyStart, images, videos, voices, missingVoices, imageBindings, openingFrame,
    ...(warnings.size && { warnings: [...warnings] }),
    lightingImages: lighting.lightingImages, lightingRanges: lighting.lightingRanges }
}
