import { omitScriptVideoRecapQuotes, replaceScriptVideoPromptStyle } from './script-video-format.js'
import type { ScriptVideoReferenceSettings } from './script-video-reference-settings.js'
import { annotateScriptVideoInnerOs, hasExplicitScriptVideoInnerOs, hasScriptVideoInnerOs, SCRIPT_VIDEO_INNER_OS_DIRECTION } from './script-video-inner-os.js'
import { mapScriptVideoSoundLine, scriptVideoSpeakerSeparator, speechClosers, unquotedSpeaker, withoutScriptVideoVoiceCues } from './script-video-foley.js'
import { annotateScriptVideoAssets, describeScriptVideoReferenceProblem, isScriptVideoPromptUpload, scriptVideoAudioReferences, scriptVideoMaterialEvidenceText, scriptVideoMaterialIds, scriptVideoMaterialScopes, withoutCameraOnlyScriptVideoAssets, type AssetMention, type MentionAsset } from './script-video-mentions.js'
import { normalizeScriptVideoSceneNumbers, type ScriptVideoAssetBindingRequirement } from './script-video-asset-scenes.js'
import { plainScriptVideoCameraFields, scriptVideoShotHeadings, splitScriptVideoHandoff } from './script-video-asset-scope.js'
import { declaredScriptVideoSceneName } from './script-video-scene-continuity.js'
import { declaredSceneRange } from './script-video-asset-bindings.js'
import { bindScriptVideoLighting, manualScriptVideoLightingRanges, sceneGradedStyle, type ScriptVideoLightingRange, type ScriptVideoReferenceLimits } from './script-video-lighting-delivery.js'
import { extractScriptVideoPromptDuration, resolveScriptVideoCardDuration, scriptVideoCapabilities } from './script-video-capabilities.js'
import { replaceScriptVideoFinalPromptStyle, scriptVideoPromptStylePrefix, splitScriptVideoPromptStyle, type ScriptVideoStylePreset } from './script-video-style.js'
import {
  SCRIPT_VIDEO_BLACK_REFERENCE_KEY,
  SCRIPT_VIDEO_BLACK_REFERENCE_NAME,
  SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING,
  SCRIPT_VIDEO_BLACK_REFERENCE_URL,
  scriptVideoBlackReferenceNote,
  stripScriptVideoBlackReferenceLines,
} from './script-video-black-reference.js'
import { isSeedance25Model, seedanceModelLimits } from './seedance-models.js'
import { jimengVideoModel } from './jimeng-video-models.js'
import { libtvVideoModel, LIBTV_SEEDANCE_20_MINI_MODEL } from './libtv-video-models.js'
import { aicostVideoModelCapabilities, isAicostMiniMaxH3Model, isAicostSeedance25Model } from './aicost-video-models.js'
import type { ScriptVideoVoiceMode } from './script-video-types.js'
import type { ScriptVideoPromptMode } from './video-prompt-mode.js'
import { renderScriptVideoCultivationTimeline } from './script-video-cultivation.js'
import type { ScriptVideoAssetPlan } from './script-video-asset-plan.js'
import { resolveScriptVideoFinalPromptEdit, stripUnboundScriptVideoVoiceGuideRows, type ScriptVideoFinalPromptEdit } from './script-video-final-prompt-edit.js'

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
  voiceMode?: ScriptVideoVoiceMode
}

export interface ScriptVideoDeliveryCard {
  prompt: string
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
  manuallyAdded?: true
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
}

const pictureDuties: Record<string, string> = {
  scene: '场景布局', prop: '道具形态', character: '人物造型', creature: '生物外形',
}

type ReferenceGuideRow = { tag: string; text: string }

function removeLegacyReferenceNotes(prompt: string) {
  return prompt
    .replace(/^((?:@图片\d+|图\d+|<Picture \d+>) 是 [^\r\n]+?参考图(?:（[^）\r\n]*）)?)[，,][ \t]*用于镜头[ \t]*\d+(?:、[ \t]*\d+)*(?=[。.]?[ \t]*$)/gmu, '$1')
    .replace(/((?:^|，)(?:@图片\d+|图\d+|<Picture \d+>) [^）\r\n]+?（(?:场景布局|道具形态|人物造型|生物外形|外观|画外声音来源，不安排出镜|人物外观参考，是否出镜以当前分镜为准))[，,][ \t]*用于镜头[ \t]*\d+(?:、[ \t]*\d+)*(?=）)/gmu, '$1')
    .replace(/^[^\r\n]+由模型生成音色，遵循本段的角色和表演设定，各镜保持同一音色。[ \t]*(?:\r?\n|$)/gmu, '')
}

function addRowsToReferenceGuide(prompt: string, added: readonly ReferenceGuideRow[], all: readonly ReferenceGuideRow[]) {
  const heading = /^参考素材[：:][ \t]*(\r?\n)/u.exec(prompt)
  if (!heading) return ['参考素材：', ...added.map(row => row.text), '', prompt].join('\n')

  const newline = heading[1]
  const afterHeading = prompt.slice(heading[0].length)
  const end = /\r?\n[ \t]*\r?\n/u.exec(afterHeading)?.index ?? afterHeading.length
  const lines = afterHeading.slice(0, end).split(/\r?\n/u)
  const ranks = new Map(all.map((row, index) => [row.tag, index]))
  for (const row of added) {
    const position = lines.findIndex(line => {
      const tag = /^(@图片\d+|图\d+|<Picture \d+>|@?视频\d+|@?音频\d+|<Audio \d+>)/u.exec(line.trimStart())?.[0]
      return tag && (ranks.get(tag) ?? Infinity) > ranks.get(row.tag)!
    })
    if (position < 0) lines.push(row.text)
    else lines.splice(position, 0, row.text)
  }
  return heading[0] + lines.join(newline) + afterHeading.slice(end)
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
  const boundaries = [0, ...card.shots.map((shot, index) => {
    elapsed += shot.duration
    return index === card.shots.length - 1 ? duration : Number((elapsed * duration / card.duration).toFixed(6))
  })]
  return body.replace(/^([ \t]*(?:总时长[ \t]*[：:]|全段)[ \t]*)\d+(?:\.\d+)?([ \t]*秒)/gmu,
    (_, label, unit) => `${label}${duration}${unit}`)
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

function voiceReferenceUrl(asset: ScriptVideoDeliveryAsset | undefined) {
  const url = asset?.voiceAudio?.url
  return (asset?.kind === 'character' || asset?.kind === 'audio') && typeof url === 'string' && url.trim() ? url : undefined
}

export function scriptVideoVoiceSource(asset: ScriptVideoDeliveryAsset | undefined) {
  if (asset?.kind === 'audio') return voiceReferenceUrl(asset)
  if (asset?.kind !== 'character') return undefined
  return voiceReferenceUrl(asset) ?? (asset.voiceMode === 'model' ? 'model' : 'reference')
}

function usesPickedAudio(mention: AssetMention, audioIds: ReadonlySet<string>, byId: ReadonlyMap<string, ScriptVideoDeliveryAsset>) {
  return !!mention.manualAudioId && audioIds.has(mention.manualAudioId) && !!voiceReferenceUrl(byId.get(mention.manualAudioId))
}

function automaticSpeakers(
  talking: ReadonlySet<string>, mentions: readonly AssetMention[],
  audioIds: ReadonlySet<string>, byId: ReadonlyMap<string, ScriptVideoDeliveryAsset>,
) {
  const picked = new Set<string>()
  const automatic = new Set<string>()
  for (const mention of mentions) {
    if (mention.usage !== 'speaker') continue
    const group = usesPickedAudio(mention, audioIds, byId) ? picked : automatic
    group.add(mention.id)
  }
  return new Set([...talking].filter(id => !picked.has(id) || automatic.has(id)))
}

function referenceAppearanceOrder(
  card: ScriptVideoDeliveryCard, body: string, mentions: readonly AssetMention[], assets: ReadonlyMap<string, ScriptVideoDeliveryAsset>,
) {
  if (card.assetPlan) return [...new Set([
    ...card.assetPlan.openingAssetIds, ...card.assetPlan.shots.flatMap(shot => shot.visualAssetIds),
  ])]

  const headings = scriptVideoShotHeadings(body)
  const opening: string[] = []
  const byShot = new Map<number, string[]>()
  for (const { hit, index, section } of scriptVideoMaterialScopes(body, headings, mentions)) {
    if (hit.usage !== 'visual' || hit.literal) continue
    let shotIndex = index
    if (shotIndex === undefined) {
      if (section?.[1]) {
        opening.push(hit.id)
        continue
      }
      // Older prompts may declare a background and its shot range in a scene heading.
      if (section?.[2] && assets.get(hit.id)?.kind === 'scene') {
        const scene = body.slice(section.index).split(/\r?\n/u, 1)[0]
        const fields = scene.slice(section[0].length).split(/[|｜]/u)
        const firstIsNumber = /^(?:(?:场次|场号)\s*:?\s*)?\d+-\d+(?:\/\d+)?$/u.test(normalizeScriptVideoSceneNumbers(fields[0].trim()))
        const locationEnd = section.index + section[0].length + fields[0].length +
          (firstIsNumber && fields[1] !== undefined ? fields[1].length + 1 : 0)
        if (hit.end > locationEnd) continue
        shotIndex = Number(declaredSceneRange(scene)?.[1] ?? 1) - 1
      } else if (!headings.length && !section) shotIndex = 0
      else continue
    }
    const ids = byShot.get(shotIndex)
    if (ids) ids.push(hit.id)
    else byShot.set(shotIndex, [hit.id])
  }
  for (const [index, shot] of card.shots.entries()) {
    if (shot.visualAssetIds?.length) byShot.set(index, [...(byShot.get(index) ?? []), ...shot.visualAssetIds])
  }
  const shots = [...byShot.keys()].sort((a, b) => a - b)
  return [...new Set([...opening, ...(card.openingAssetIds ?? []), ...shots.flatMap(index => byShot.get(index)!)])]
}

function isExplicitPromptUploadUse(hit: AssetMention) {
  return hit.explicit && !hit.literal && !hit.spoken && (hit.usage === 'visual' || hit.usage === 'audio')
}

function scopeDeliveryAssets<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], episodeAssetIds?: readonly string[],
): readonly A[] {
  if (!episodeAssetIds) return assets
  const allowed = new Set<string>([
    ...episodeAssetIds,
    ...(card.assetIds || []),
    ...(card.openingAssetIds || []),
    ...(card.manualAssetIds || []),
    ...(card.manualReferenceAssetIds || []),
    ...(card.assetPlan?.assetIds || []),
    ...(card.assetPlan?.speakerAssetIds || []),
    ...(card.assetPlan?.audioAssetIds || []),
    ...(card.shots || []).flatMap(shot => [...(shot.visualAssetIds || []), ...(shot.speakerAssetIds || [])]),
  ])
  if (card.finalPromptEdit) {
    for (const key of resolveScriptVideoFinalPromptEdit(card.finalPromptEdit, assets).keys) {
      const sep = key.indexOf(':')
      if (sep >= 0) allowed.add(key.slice(sep + 1))
    }
  }
  return assets.filter(asset => allowed.has(asset.id))
}

function inspectScriptVideoDelivery<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, allAssets: readonly A[], options: ScriptVideoDeliveryOptions,
) {
  const assets = scopeDeliveryAssets(card, allAssets, options.episodeAssetIds)
  const byId = new Map(allAssets.map(asset => [asset.id, asset]))
  const excluded = new Set(card.excludedAssetIds)
  const promptUploadIds = new Set(assets.filter(isScriptVideoPromptUpload).map(asset => asset.id))
  const usedPromptUploads = (mentions: readonly AssetMention[]) => new Set(promptUploadIds.size ? mentions.filter(hit =>
    promptUploadIds.has(hit.id) && !excluded.has(hit.id) && isExplicitPromptUploadUse(hit)).map(hit => hit.id) : [])
  let assetIds = card.assetIds || []
  const style = options.stylePreset && scriptVideoPromptStylePrefix(options.stylePreset)
  const prompt = typeof card.prompt === 'string' ? card.prompt : ''
  let body = options.stylePreset ? replaceScriptVideoPromptStyle(prompt, options.stylePreset) : prompt
  if (style) body = body.slice(style.length).replace(/^(?:\r?\n)+/u, '')
  const legend = assetIds.map((id, i) => `图${i + 1} = @${byId.get(id)?.name ?? ''}`).join('，')
  if (legend && body.split(/\r?\n/u, 1)[0] === legend) body = body.slice(legend.length).replace(/^\r?\n/u, '')
  const allAudioNames = scriptVideoAudioReferences(allAssets, body)
  body = annotateScriptVideoInnerOs(omitScriptVideoRecapQuotes(body, card.shots || []), {
    preserveExplicitInnerOs: true,
    referenceAudioNames: [...allAudioNames.keys()],
    speakers: [...assets.filter(asset => asset.kind === 'character').map(asset => asset.name),
      ...(options.cast?.map(role => role.name) ?? [])],
  })
  const scanOptions = {
    card, autoBind: true, characters: card.characters, cast: options.cast, excludedIds: card.excludedAssetIds,
    detectUnboundSpeakers: true, assetNameCache: options.assetNameCache, audioNames: allAudioNames,
  }
  if (card.assetPlan) {
    const plan = card.assetPlan
    const manualAdditions = [...new Set([...(card.manualAssetIds ?? []), ...(card.manualReferenceAssetIds ?? [])])]
      .filter(id => !excluded.has(id) && !promptUploadIds.has(id) && byId.has(id))
    const allowed = new Set([...plan.assetIds, ...plan.speakerAssetIds, ...plan.audioAssetIds, ...manualAdditions])
    // A newly typed upload reference can be ahead of the saved card plan.
    // Only editor uploads can resolve outside that plan, and only by explicit @.
    const scopedAssets = assets.filter(asset => allowed.has(asset.id) ||
      promptUploadIds.has(asset.id) && body.includes('@' + asset.name))
    const shots = card.shots.map((shot, index) => ({
      ...shot, visualAssetIds: plan.shots[index]?.visualAssetIds ?? [], speakerAssetIds: plan.shots[index]?.speakerAssetIds ?? [],
    }))
    const scopedCard = { ...card, assetIds: [...allowed], shots }
    const scan = annotateScriptVideoAssets(body, scopedAssets, scopedCard.assetIds, { ...scanOptions, card: scopedCard })
    if (options.promptMode === 'reference-guide' && scan.problems.some(problem => problem.type === 'unknown')) {
      const extra = annotateScriptVideoAssets(body, assets, scopedCard.assetIds, { ...scanOptions, card: scopedCard }).mentions
      const mappedStarts = new Set(scan.mentions.map(hit => hit.start))
      scan.mentions = [...scan.mentions, ...extra.filter(hit => hit.explicit && !hit.literal && !hit.spoken &&
        !allowed.has(hit.id) && !mappedStarts.has(hit.start)).map(hit => ({ ...hit, usage: 'context' as const }))]
        .sort((a, b) => a.start - b.start)
    }
    const uploads = usedPromptUploads(scan.mentions)
    for (const id of uploads) {
      if (!allowed.has(id)) scopedCard.assetIds.push(id)
    }
    const imageIds = [...new Set([
      ...plan.imageAssetIds.filter(id => !promptUploadIds.has(id) || uploads.has(id)),
      ...manualAdditions.filter(id => byId.get(id)?.kind !== 'audio' && !!byId.get(id)?.image),
      ...[...uploads].filter(id => byId.get(id)?.kind !== 'audio'),
    ])]
    const talking = new Set(plan.speakerAssetIds)
    const audioIds = new Set([
      ...plan.audioAssetIds.filter(id => !promptUploadIds.has(id) || uploads.has(id)),
      ...manualAdditions.filter(id => byId.get(id)?.kind === 'audio' && !!voiceReferenceUrl(byId.get(id))),
      ...[...uploads].filter(id => byId.get(id)?.kind === 'audio'),
    ])
    const missingVoices = [...automaticSpeakers(talking, scan.mentions, audioIds, byId)].flatMap(id => {
      const asset = byId.get(id)
      const source = scriptVideoVoiceSource(asset)
      return asset && (!source || source === 'reference') ? [asset.name] : []
    })
    const appearanceOrder = referenceAppearanceOrder(scopedCard, body, scan.mentions, byId)
    return { card: scopedCard, byId, body, style, scan, imageIds, talking, audioIds, missingVoices, appearanceOrder,
      promptUploadIds, referenceOnlyImages: new Set<string>() }
  }
  const scan = annotateScriptVideoAssets(body, assets, assetIds, scanOptions)
  const uploads = usedPromptUploads(scan.mentions)
  const materialText = scriptVideoMaterialEvidenceText(body, card.shots)
  const evidence = materialText === body ? scan : annotateScriptVideoAssets(materialText, assets, assetIds, scanOptions)
  card = withoutCameraOnlyScriptVideoAssets(card, assets, scan, materialText, evidence)
  const materials = scriptVideoMaterialIds(card, materialText, evidence)
  card = materials.card
  assetIds = card.assetIds || []
  const appearanceOrder = referenceAppearanceOrder(card, materialText, evidence.mentions, byId)
  // A character named outside verbatim speech needs an actual reference image
  // even in a recap or an offscreen attribution. Keep its narrative usage so
  // attaching the image does not turn a contextual name into an on-camera role.
  const referenceGuide = options.promptMode === 'reference-guide'
  const characterReferences = evidence.mentions.filter(hit => !hit.literal && hit.usage !== 'audio' &&
    byId.get(hit.id)?.kind === 'character' && !excluded.has(hit.id))
  const selectedImages = referenceGuide ? assetIds.filter(id => !excluded.has(id) && byId.get(id)?.kind !== 'audio') : []
  const imageIds = [...new Set([...selectedImages, ...materials.imageIds, ...characterReferences.map(hit => hit.id), ...uploads])]
    .filter(id => byId.get(id)?.kind !== 'audio' && (!promptUploadIds.has(id) || uploads.has(id)))
  const referenceOnlyImages = new Set(imageIds.filter(id => !materials.imageIds.includes(id) && !uploads.has(id)))
  const speakerIds = materials.speakerIds.filter(id => byId.get(id)?.kind !== 'audio')
  const audioIds = new Set(scan.mentions.filter(hit => hit.usage === 'audio').map(hit => hit.id))
  if (referenceGuide) {
    for (const id of excluded) audioIds.delete(id)
    for (const id of assetIds) {
      const asset = byId.get(id)
      if (!excluded.has(id) && asset?.kind === 'audio' && voiceReferenceUrl(asset)) audioIds.add(id)
    }
  }
  for (const id of audioIds) if (promptUploadIds.has(id) && !uploads.has(id)) audioIds.delete(id)
  if (card.manuallyAdded) {
    const bound = new Set(assetIds)
    return {
      card, byId, body, style, scan, referenceOnlyImages, appearanceOrder, promptUploadIds,
      imageIds: imageIds.filter(id => bound.has(id) && (referenceGuide || byId.get(id)?.image)),
      talking: new Set(speakerIds.filter(id => bound.has(id))),
      audioIds: new Set([...audioIds].filter(id => bound.has(id))),
      missingVoices: [],
    }
  }
  const talking = new Set(speakerIds)
  const missingVoices = new Set(scan.unboundSpeakers)
  for (const id of automaticSpeakers(talking, scan.mentions, audioIds, byId)) {
    const asset = byId.get(id)
    const source = scriptVideoVoiceSource(asset)
    if (asset && (!source || source === 'reference')) missingVoices.add(asset.name)
  }
  return { card, byId, body, style, scan, talking, imageIds, referenceOnlyImages, audioIds, appearanceOrder, promptUploadIds, missingVoices: [...missingVoices] }
}

function inspectScriptVideoDeliveryWithEdit<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions,
  includeEditedSpeakers = true,
) {
  const source = inspectScriptVideoDelivery(card, assets, options)
  const savedEdit = card.finalPromptEdit
  const edit = savedEdit && resolveScriptVideoFinalPromptEdit({ ...savedEdit, text: removeLegacyReferenceNotes(savedEdit.text) }, assets)
  if (!edit) return { ...source, edit, explicitImageIds: undefined, explicitAudioIds: undefined, editedSpeakerMentions: [] }

  const excluded = new Set(card.excludedAssetIds)
  const explicitImageIds = new Set<string>(), explicitAudioIds = new Set<string>()
  for (const key of edit.keys) {
    const separator = key.indexOf(':')
    if (separator < 0) continue
    const type = key.slice(0, separator), id = key.slice(separator + 1)
    const asset = source.byId.get(id)
    if (!asset || excluded.has(id)) continue
    if (type === 'image' && asset.kind !== 'audio' && asset.image) explicitImageIds.add(id)
    if (type === 'audio' && voiceReferenceUrl(asset)) explicitAudioIds.add(id)
  }
  const imageIds = source.imageIds.filter(id => !excluded.has(id) &&
    (!source.promptUploadIds.has(id) || explicitImageIds.has(id)))
  const audioIds = new Set([...source.audioIds].filter(id => !excluded.has(id) &&
    (!source.promptUploadIds.has(id) || explicitAudioIds.has(id))))
  for (const id of explicitAudioIds) audioIds.add(id)

  const roles = new Set([...explicitImageIds].filter(id => includeEditedSpeakers && !source.talking.has(id) &&
    source.byId.get(id)?.kind === 'character' && !!voiceReferenceUrl(source.byId.get(id))))
  const talking = new Set(source.talking)
  const editedSpeakerMentions: AssetMention[] = []
  if (roles.size) {
    const allAudioNames = scriptVideoAudioReferences(assets)
    const namesByAudio = new Map([...allAudioNames].map(([name, asset]) => [asset.id, name]))
    // Match editable dialogue as named references even after a prior preview numbered its attachments.
    const dialogueText = edit.parts.map(({ text, binding, named }, index) => {
      if (!binding) return text
      const id = binding.key.slice(6)
      if (binding.key.startsWith('image:') && roles.has(id)) {
        return named || !edit.parts[index + 1]?.text.startsWith(binding.name) ? '@' + binding.name : '@'
      }
      const audioName = binding.key.startsWith('audio:') && audioIds.has(id) && namesByAudio.get(id)
      return audioName ? '@' + audioName : text
    }).join('').replace(/^[ \t]*【配音指令】[：:][ \t]*([^｜|\r\n]+)[｜|][^\r\n]*?[｜|][ \t]*(「[^\r\n]+」)[ \t]*$/gmu,
      '对白／音效：$1：$2')
    const available = assets.filter(asset => roles.has(asset.id) || source.talking.has(asset.id) || audioIds.has(asset.id))
    const scan = annotateScriptVideoAssets(dialogueText, available, [...roles, ...source.talking], {
      cast: options.cast, assetNameCache: options.assetNameCache, audioNames: allAudioNames,
    })
    for (const mention of scan.mentions) {
      if (mention.usage !== 'speaker' || !roles.has(mention.id)) continue
      talking.add(mention.id)
      editedSpeakerMentions.push(mention)
    }
  }
  return { ...source, edit, explicitImageIds, explicitAudioIds,
    imageIds: [...new Set([...imageIds, ...explicitImageIds])],
    audioIds, talking, editedSpeakerMentions,
    referenceOnlyImages: new Set([...source.referenceOnlyImages, ...[...explicitImageIds].filter(id => !imageIds.includes(id))]),
  }
}

export function getScriptVideoMaterialUse(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions = {},
) {
  const { imageIds, talking, audioIds, scan, missingVoices, appearanceOrder } = inspectScriptVideoDeliveryWithEdit(card, assets, options)
  const speakers = [...talking]
  const mentionedIds = new Set([...scan.contextAssetIds, ...scan.mentions.map(hit => hit.id)])
  const contextIds = [...mentionedIds].filter(id => !imageIds.includes(id) && !talking.has(id) && !audioIds.has(id))
  return { imageIds, speakerIds: speakers, audioIds: [...audioIds], contextIds, missingVoices, appearanceOrder }
}

export function getScriptVideoMissingVoices(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions = {},
) {
  return inspectScriptVideoDelivery(card, assets, options).missingVoices
}

function voiceAssetIds(
  card: ScriptVideoDeliveryCard, body: string, automatic: ReadonlySet<string>, talking: ReadonlySet<string>,
  visual: readonly string[], seedance25: boolean, referenceOnlyImages: ReadonlySet<string>,
) {
  const knownDialogue = card.shots.some(shot => typeof shot.dialogue === 'string') || /^对白[／/]音效[：:]/mu.test(body)
  const includeVisualVoices = !seedance25 && !knownDialogue
  return [...new Set([...visual, ...automatic])].filter(id => automatic.has(id) ||
    includeVisualVoices && !talking.has(id) && !referenceOnlyImages.has(id))
}

/** Compare provider voice inputs. Legacy render digests omit speakers added in the final prompt. */
export function getScriptVideoVoiceInputs(
  card: ScriptVideoDeliveryCard, assets: readonly ScriptVideoDeliveryAsset[], options: ScriptVideoDeliveryOptions,
  includeEditedSpeakers = true,
) {
  // Old outline cards can be missing shots and bindings.
  const source = {
    ...card,
    assetIds: Array.isArray(card.assetIds) ? card.assetIds : [],
    shots: Array.isArray(card.shots)
      ? card.shots.filter(shot => shot && (shot.dialogue == null || typeof shot.dialogue === 'string'))
      : [],
  }
  const { byId, body, imageIds, referenceOnlyImages, talking, audioIds, scan, editedSpeakerMentions } =
    inspectScriptVideoDeliveryWithEdit(source, assets, options, includeEditedSpeakers)
  const model = options.model || ''
  const seedance25 = options.provider ? scriptVideoDeliveryTags(options).seedance25
    : isSeedance25Model(model) || isAicostSeedance25Model(model)
  const inputByAsset = new Map<string, string>()
  const automatic = automaticSpeakers(talking, [...scan.mentions, ...editedSpeakerMentions], audioIds, byId)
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
  const audioTag = (index: number) => minimax ? `<Audio ${index}>` : jimeng || options.provider === 'libtv' || seedance25 ? `@音频${index}` : `音频${index}`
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
  const { byId, body, scan, talking, imageIds, referenceOnlyImages, audioIds, editedSpeakerMentions } =
    inspectScriptVideoDeliveryWithEdit(card, assets, options)
  const { seedance25 } = scriptVideoDeliveryTags(options)
  const activeImages = new Set(imageIds)
  const visual = scan.mentions.filter(mention => mention.usage === 'visual' && activeImages.has(mention.id))
  const ordered = orderedVisualIds(card, body, visual, activeImages, seedance25)
  const automatic = automaticSpeakers(talking, [...scan.mentions, ...editedSpeakerMentions], audioIds, byId)
  return groupReferenceVoices(card, body, automatic, talking, ordered, byId,
    seedance25 || options.promptMode === 'reference-guide', audioIds, referenceOnlyImages)
}

export function buildScriptVideoDelivery<A extends ScriptVideoDeliveryAsset>(
  card: ScriptVideoDeliveryCard, assets: readonly A[], options: ScriptVideoDeliveryOptions = {},
) {
  const model = options.model || ''
  const referenceGuide = options.promptMode === 'reference-guide'
  const { aicostSeedance20, seedance25, minimax, imageTag, videoTag, audioTag } = scriptVideoDeliveryTags(options)
  const { card: effectiveCard, byId, body, style, scan, talking, imageIds, referenceOnlyImages, audioIds,
    missingVoices, appearanceOrder, promptUploadIds, edit, explicitImageIds, explicitAudioIds, editedSpeakerMentions } =
    inspectScriptVideoDeliveryWithEdit(card, assets, options)
  card = effectiveCard
  const warnings = new Set<string>()
  const unavailable = new Set<string>()
  const activeImages = new Set(imageIds)
  function referenceIssue(message: string, _missing = false) {
    if (!options.preview && !options.allowMissingReferences) throw new Error(message)
    warnings.add(message)
  }
  if (options.preview) for (const id of card.assetIds || []) {
    if (!byId.has(id)) warnings.add('分镜绑定的资产已不存在：' + id)
  }
  for (const issue of card.assetPlan?.issues ?? []) referenceIssue(issue.message, issue.code === 'ASSET_PLAN_MISSING')
  if (!card.manuallyAdded) {
    if (!card.assetPlan) for (const problem of scan.problems) {
      referenceIssue(describeScriptVideoReferenceProblem(body, problem), problem.type === 'unknown')
    }
    const boundIds = new Set(card.assetIds)
    if (referenceGuide) for (const id of activeImages) {
      if (boundIds.has(id) || explicitImageIds?.has(id)) continue
      referenceIssue('@' + (byId.get(id)?.name || id) + ' 尚未绑定该卡素材')
      unavailable.add(id)
      activeImages.delete(id)
      talking.delete(id)
    }
    for (const m of scan.mentions) {
      const editedReference = m.usage === 'audio' ? explicitAudioIds?.has(m.id) : explicitImageIds?.has(m.id)
      if (m.explicit && ((m.usage === 'visual' || m.usage === 'context' && !m.literal) && activeImages.has(m.id) || m.usage === 'speaker' && talking.has(m.id) || m.usage === 'audio' && audioIds.has(m.id)) && !boundIds.has(m.id) && !editedReference) {
        referenceIssue('@' + m.name + ' 尚未绑定该卡素材')
        unavailable.add(m.id)
        activeImages.delete(m.id)
        talking.delete(m.id)
        audioIds.delete(m.id)
      }
    }
  }
  for (const id of activeImages) {
    if (!byId.get(id)?.image) {
      referenceIssue('找不到分镜绑定的资产或图片：' + (byId.get(id)?.name || id), true)
      unavailable.add(id)
      activeImages.delete(id)
    }
  }
  for (const id of audioIds) {
    if (!voiceReferenceUrl(byId.get(id))) referenceIssue('找不到分镜绑定的音频：' + (byId.get(id)?.name || id), true)
  }
  const visual = scan.mentions.filter(mention => mention.usage === 'visual' && activeImages.has(mention.id))
  const voiceOrder = card.assetPlan ? [...activeImages] : orderedVisualIds(card, body, visual, activeImages, seedance25)
  const voiceMentions = [...scan.mentions, ...editedSpeakerMentions]
  const automatic = automaticSpeakers(talking, voiceMentions, audioIds, byId)
  const voices = groupReferenceVoices(card, body, automatic, talking, voiceOrder, byId,
    seedance25 || referenceGuide, audioIds, referenceOnlyImages)
  const selectedIds = card.assetPlan ? [...(card.manualAssetIds ?? []), ...(card.manualReferenceAssetIds ?? [])] : card.assetIds
  const candidateIds = new Set([...selectedIds.filter(id => activeImages.has(id)), ...activeImages])
  const orderedIds = sortScriptVideoReferenceAssets([...candidateIds], assets, appearanceOrder)
  const audioByAssetId = new Map(voices.flatMap(({ roles }, i) => roles.map(asset => [asset.id, audioTag(i + 1)] as const)))
  const voiceGroups = voices.map(({ roles }) => ({ roles, speakers: voiceSpeakers(roles) }))
  const speakerVoiceCount = new Map<string, number>()
  if (referenceGuide) for (const { speakers } of voiceGroups) {
    for (const speaker of speakers) {
      speakerVoiceCount.set(speaker.id, (speakerVoiceCount.get(speaker.id) ?? 0) + 1)
    }
  }
  // Providers which require a visual reference alongside audio can anchor an
  // audio-only clip to one speaker image without staging that speaker on camera.
  if (!card.assetPlan && !orderedIds.length && voices.length && (minimax || options.provider === 'volcengine' && seedanceModelLimits(model)?.version === '2.0')) {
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
  let cursor = 0, output = ''
  const missingMarkers = missingMarkerOffsets(scan.problems)
  const inlineUploadTags = new Set<number>()
  const audioOnlySpeakers = new Set<string>()
  const visualSpeakerNames = new Set<string>()
  const vocalizations = scan.mentions.filter(mention => mention.vocalization)
  const vocalizingRoles = new Set(vocalizations.map(mention => mention.id))
  const vocalizationShots = new Set<number>()
  const planHeadings = card.assetPlan ? scriptVideoShotHeadings(body) : []
  const shotSpeakers = card.assetPlan ? new Map<number, { audioOnly: Set<string>; visible: Set<string> }>() : undefined
  let planHeading = -1
  if (seedance25 && vocalizations.length) {
    const headings = scriptVideoShotHeadings(body).reverse()
    for (const mention of vocalizations) {
      const shot = headings.find(heading => heading.start <= mention.start)
      if (shot) vocalizationShots.add(shot.index + 1)
    }
  }
  let previousMention: AssetMention | undefined
  for (const mention of scan.mentions) {
    const { start, end, id, spoken, usage, vocalization } = mention
    const asset = byId.get(id)!
    const originalText = body.slice(start, end)
    const surface = originalText.replace(/^@/u, '')
    const precedingText = omitMissingMarkers(body.slice(cursor, start), cursor, missingMarkers)
    while (planHeading + 1 < planHeadings.length && planHeadings[planHeading + 1].start <= start) planHeading++
    const heading = planHeadings[planHeading]
    const shotPlan = heading && card.assetPlan?.shots[heading.index]
    const promptUpload = promptUploadIds.has(id)
    const explicitUpload = promptUpload && isExplicitPromptUploadUse(mention)
    const manualVisual = usage === 'visual' && mention.explicit && (explicitUpload || card.manualReferenceAssetIds?.includes(id))
    const visibleHere = !card.assetPlan || manualVisual || (usage === 'visual' || usage === 'speaker') && (shotPlan
      ? shotPlan.visualAssetIds.includes(id) : card.assetPlan.openingAssetIds.includes(id))
    const imageIndex = includedImageIds.has(id) && visibleHere && (!promptUpload || explicitUpload) ? indexByImage.get(asset.image) : undefined
    const names = shotSpeakers && shotPlan && heading ? (shotSpeakers.get(heading.index + 1) ?? { audioOnly: new Set<string>(), visible: new Set<string>() }) : undefined
    if (names) shotSpeakers!.set(heading.index + 1, names)
    if (usage === 'speaker' && !vocalization && (!imageIndex || referenceOnlyImages.has(id))) {
      const audioOnly = names?.audioOnly ?? audioOnlySpeakers
      audioOnly.add(surface)
      if (imageIndex && !referenceGuide) audioOnly.add(imageTag(imageIndex) + surface)
    }
    if (referenceGuide && imageIndex && asset.kind === 'character' && !mention.literal && !unavailable.has(id)) {
      (names?.visible ?? visualSpeakerNames).add(surface)
    }
    const usesVoiceHere = explicitUpload || !shotPlan || usage === 'speaker' && shotPlan.speakerAssetIds.includes(id) ||
      usage === 'audio' && (shotPlan.audioAssetIds.includes(id) || card.manualAssetIds?.includes(id))
    const voiceTag = usesVoiceHere && (!promptUpload || explicitUpload) ? audioByAssetId.get(id) : undefined
    const pickedSpeaker = usage === 'audio' && previousMention?.manualAudioId === id ? previousMention.id : undefined
    if (referenceGuide) {
      const roleVoice = usage === 'audio' && asset.kind === 'character'
      // Legacy free-form lines can place the dialogue field after the action on the same line.
      const speaker = pickedSpeaker ?? (roleVoice && previousMention?.id === id ? id : undefined)
      if (speaker && voiceTag && /^[ \t]*$/u.test(precedingText)) {
        // A name distinguishes an explicitly selected take when this speaker uses more than one voice.
        if ((speakerVoiceCount.get(speaker) ?? 0) > 1 ||
            automatic.has(speaker) && scriptVideoVoiceSource(byId.get(speaker)) === 'model') {
          output += roleVoice ? `（使用${asset.name}的音色）` : `（使用${surface}音色）`
        }
      } else {
        output += precedingText + (mention.literal && spoken ? originalText : roleVoice ? `${asset.name}的音色` : surface)
      }
    } else {
      const rendered = mention.literal && (spoken || usage !== 'context') || !options.allowMissingReferences && unavailable.has(id) ? originalText
        : usage === 'audio' ? voiceTag ?? (options.allowMissingReferences && !voiceReferenceUrl(asset) ? surface : originalText)
        : (usage !== 'context' || !mention.literal) && imageIndex ? imageTag(imageIndex) + surface : surface
      const inlineVoice = usage === 'speaker' && voiceTag && (!spoken || vocalization)
        && !usesPickedAudio(mention, audioIds, byId) ? ' ' + voiceTag : ''
      const separator = pickedSpeaker && !precedingText ? ' ' : ''
      if (explicitUpload && (imageIndex || voiceTag) && !unavailable.has(id) && rendered.startsWith('@'))
        inlineUploadTags.add(output.length + precedingText.length + separator.length)
      output += precedingText + separator + rendered + inlineVoice
    }
    cursor = end
    previousMention = mention
  }
  output = splitScriptVideoHandoff(plainScriptVideoCameraFields(output + omitMissingMarkers(body.slice(cursor), cursor, missingMarkers), undefined, inlineUploadTags)).body

  const namedImageIds = new Set(edit?.parts.flatMap(({ named, binding }) =>
    named && binding?.key.startsWith('image:') ? [binding.key.slice(6)] : []) ?? [])
  const imageGuideRows = ordered.flatMap(asset => {
    const referenceOnly = referenceOnlyImages.has(asset.id) && !namedImageIds.has(asset.id)
    const voiceOnly = referenceOnly && talking.has(asset.id) || !activeImages.has(asset.id)
    if (!card.assetPlan && !referenceGuide && !seedance25 && !voiceOnly && !referenceOnly) return []
    const duty = voiceOnly ? '画外声音来源，不安排出镜' : referenceOnly
      ? '人物外观参考，是否出镜以当前分镜为准' : pictureDuties[asset.kind || ''] || '外观'
    const index = indexByImage.get(asset.image)!
    const tag = imageTag(index)
    const text = referenceGuide
      ? `${tag} 是 ${asset.name} 的${pictureDuties[asset.kind || ''] || '外观'}参考图${voiceOnly ? '（画外声音来源，不安排出镜）' : referenceOnly ? '（是否出镜以当前分镜为准）' : ''}。`
      : `${tag} ${asset.name}（${duty}）`
    return [{ assetId: asset.id, tag, text }]
  })
  const header = imageGuideRows.map(row => row.text).join(referenceGuide ? '\n' : '，')
  let hasInnerVoice = seedance25 && output.includes(SCRIPT_VIDEO_INNER_OS_DIRECTION)
  const hasMultipleCharacters = images.filter(asset => asset.kind === 'character').length > 1
  const duration = options.duration ?? resolveScriptVideoCardDuration(card)
  const promptDuration = extractScriptVideoPromptDuration(card.prompt, card.duration)
  if (!card.manuallyAdded && duration !== card.duration && (promptDuration === undefined || Math.abs(promptDuration - duration) > 1e-8)) {
    output = retimeShotText(output, card, duration)
  }
  const cultivationTimeline = renderScriptVideoCultivationTimeline(output)
  if (cultivationTimeline) output = cultivationTimeline
  else if (seedance25) {
    const rendered = seedanceShotText(output, duration, {
      audioOnlySpeakers: [...audioOnlySpeakers], visualSpeakerNames: [...visualSpeakerNames], hasMultipleCharacters, vocalizationShots, shotSpeakers,
    })
    output = rendered.text
    hasInnerVoice ||= rendered.hasInnerVoice
  } else if (aicostSeedance20 || seedanceModelLimits(model)?.version === '2.0') output = output.replace(shotHeading, '镜头$1')
  const castContinuity = (referenceGuide && images.some(asset => asset.kind === 'character') || seedance25 && hasMultipleCharacters)
    ? '各角色沿用各自参考图的脸、发型和服装。各镜的走位、动作与画内对白由该镜指定的人物完成。'
    : ''
  const voiceLabel = (asset: A) => {
    const index = indexByImage.get(asset.image)
    return index ? imageTag(index) + asset.name : asset.name
  }
  function voiceSpeakers(roles: A[]) {
    const ids = new Set(roles.map(asset => asset.id))
    const picks = voiceMentions.filter(mention => mention.usage === 'speaker' && mention.manualAudioId && ids.has(mention.manualAudioId))
    const picked = picks.flatMap(mention => {
      const asset = byId.get(mention.id)
      return asset?.kind === 'character' ? [asset] : []
    })
    const owners = roles.filter(asset => asset.kind === 'character' &&
      (automatic.has(asset.id) || !picks.some(mention => mention.manualAudioId === asset.id)))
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
  const referenceVoiceText = referenceGuide ? voiceGuideRows.map(row => row.text) : voiceGroups.flatMap(({ speakers }, i) => speakers.map(asset =>
    `${voiceLabel(asset)}的${hasInnerVoice || vocalizingRoles.has(asset.id) ? '角色' : '对白'}音色参考${audioTag(i + 1)}，只参考音色，不照搬音频中的内容。`,
  ))
  const voiceText = referenceVoiceText.join('\n')
  if (voiceText && !referenceGuide) {
    const firstShot = output.search(cultivationTimeline ? /^(?:[（(]\d+(?:\.\d+)?[–—-]\d+(?:\.\d+)?秒[）)]|【\d+(?:\.\d+)?s-)/mu : shotBoundary)
    const insertion = firstShot < 0 ? Math.max(0, output.search(legacyShotBody)) : firstShot
    const header = output.slice(0, insertion)
    const separator = header && !/(?:\r?\n){2}$/u.test(header) ? '\n' : ''
    output = header + separator + voiceText + '\n\n' + output.slice(insertion)
  }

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
  // Custom ComfyUI workflows can reuse a model label with a different count.
  // Their server-filtered ranges are authoritative when previewing a snapshot.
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
  const includeBlackVideo = Boolean(options.blackVideoReference) && usedBase + manualLightingSlots + 1 <= maxTotal
  if (options.blackVideoReference && !includeBlackVideo) warnings.add(SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING)
  const videos = includeBlackVideo
    ? [{ key: SCRIPT_VIDEO_BLACK_REFERENCE_KEY, name: SCRIPT_VIDEO_BLACK_REFERENCE_NAME, url: SCRIPT_VIDEO_BLACK_REFERENCE_URL }]
    : []
  const lighting = bindScriptVideoLighting(options.lightingRanges ?? [], card.shots.length, images, voices.length + videos.length, openingFrame, limits, imageTag, card.referenceFrameSettings)
  const frameGuideRows = referenceGuide ? [
    ...(openingFrame?.imageIndex ? [{ tag: imageTag(openingFrame.imageIndex), text: `${imageTag(openingFrame.imageIndex)} 是续接参考图。` }] : []),
    ...lighting.lightingImages.map((url, index) => {
      const sceneName = lighting.lightingRanges.find(range => range.imageUrl === url)?.sceneName
      const tag = imageTag(images.length + Number(!!openingFrame?.imageIndex) + index + 1)
      return { tag, text: `${tag} 是${sceneName || '同场'}的光线与影调参考图。` }
    }),
  ] : []
  const blackVideoTag = videoTag(1)
  const blackVideoNote = scriptVideoBlackReferenceNote(blackVideoTag)
  const blackVideoGuideRows = includeBlackVideo ? [{ tag: blackVideoTag, text: blackVideoNote }] : []
  const styleInstructions = style && sceneGradedStyle(style, lighting.lightingRanges)
  const hasRealGuide = Boolean(header || frameGuideRows.length || voiceText)
  const guide = [header, ...frameGuideRows.map(row => row.text), ...blackVideoGuideRows.map(row => row.text), voiceText].filter(Boolean).join('\n')
  const prefix = referenceGuide
    ? [guide && '参考素材：\n' + guide,
      hasRealGuide && '请同时参考以上素材，保持人物形象、人物音色、场景、道具和画面的连续性。',
      castContinuity, opening, space, lighting.prompt, styleInstructions]
    : [styleInstructions, header, includeBlackVideo ? blackVideoNote : '', opening, castContinuity, space, lighting.prompt]
  let prompt = [...prefix,
    seedance25 && screenTextNotes(body), output]
    .filter(Boolean).join('\n\n').trim()
  const imageBindings = ordered.map(asset => ({ assetId: asset.id, index: indexByImage.get(asset.image)! }))
  if (edit && card.finalPromptEdit) {
    const currentTags = new Map<string, string>(imageBindings.map(({ assetId, index }) => [`image:${assetId}`, imageTag(index)]))
    if (includeBlackVideo) currentTags.set(SCRIPT_VIDEO_BLACK_REFERENCE_KEY, blackVideoTag)
    for (const [id, tag] of audioByAssetId) currentTags.set(`audio:${id}`, tag)
    const openingIndex = openingFrame?.imageIndex
    const lightingIndices = new Map(indexByImage)
    if (openingFrame && openingIndex) {
      currentTags.set('continuation', imageTag(openingIndex))
      lightingIndices.set(openingFrame.imageUrl, openingIndex)
    }
    lighting.lightingImages.forEach((url, index) => lightingIndices.set(url, images.length + Number(!!openingIndex) + index + 1))
    for (const { imageUrl, startShot } of lighting.lightingRanges) {
      const index = imageUrl && lightingIndices.get(imageUrl)
      if (index) currentTags.set(`lighting:${startShot}`, imageTag(index))
    }
    const editedBase = removeLegacyReferenceNotes(card.finalPromptEdit.text)
    const editedText = includeBlackVideo ? editedBase : stripScriptVideoBlackReferenceLines(editedBase)
    const capturedAudioTags = new Set(card.finalPromptEdit.references.filter(reference =>
      reference.key.startsWith('audio:') && currentTags.has(reference.key)).map(reference => reference.tag))
    const editText = stripUnboundScriptVideoVoiceGuideRows(editedText, capturedAudioTags)
    const finalEdit = editText === editedBase ? edit : resolveScriptVideoFinalPromptEdit({ ...card.finalPromptEdit, text: editText }, assets)
    const editScan = (referenceGuide || options.allowMissingReferences)
      ? annotateScriptVideoAssets(editText, assets, card.assetIds, { autoBind: true }) : undefined
    const literalStarts = new Set(editScan?.mentions.filter(hit => hit.literal && hit.spoken).map(hit => hit.start))
    const missingEditMarkers = missingMarkerOffsets(editScan?.problems)
    const guideMatch = /^参考素材[：:][ \t]*(?:\r?\n)(?:[^\r\n]+(?:\r?\n|$))*/u.exec(editText)
    const guideEnd = guideMatch?.[0].length ?? 0
    const convertedNamedTags = new Set<string>()
    let editOffset = 0
    prompt = finalEdit.parts.map(({ text, binding, named }, index) => {
      const start = editOffset
      editOffset += text.length
      if (!binding) return omitMissingMarkers(text, start, missingEditMarkers)
      const tag = currentTags.get(binding.key)
      if (!tag && binding.key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY) return ''
      if (referenceGuide && named && (literalStarts.has(start) || start < guideEnd && (tag || !options.allowMissingReferences))) return text
      if (referenceGuide && named && start >= guideEnd && !literalStarts.has(start)) {
        if (tag) convertedNamedTags.add(tag)
        else warnings.add(`最终提示词中的参考素材「${binding.name}」当前不可用。`)
        return binding.key.startsWith('audio:') ? `${binding.name}的音色` : binding.name
      }
      if (tag) return named && binding.key.startsWith('image:') ? tag + binding.name : tag
      warnings.add(`最终提示词中的参考素材「${binding.name}」当前不可用。`)
      return finalEdit.parts[index + 1]?.text.startsWith(binding.name) ? '' : binding.name
    }).join('')
    if (options.stylePreset) {
      prompt = replaceScriptVideoFinalPromptStyle(prompt, options.stylePreset, undefined,
        prefix => sceneGradedStyle(prefix, lighting.lightingRanges))
    }
    const hasBlackVideoMention = includeBlackVideo && new RegExp(`(?:^|[^\\d])${blackVideoTag.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![0-9])`, 'u').test(prompt)
    const editedSpeakers = new Set(editedSpeakerMentions.map(mention => mention.id))
    if (referenceGuide && prompt.trim()) {
      // Captured references may have been deliberately omitted from the text.
      const guideText = /^参考素材[：:][ \t]*(?:\r?\n)(?:[^\r\n]+(?:\r?\n|$))*/u.exec(prompt)?.[0] ?? ''
      const presentTags = new Set([...currentTags.values()].filter(tag => {
        const escaped = tag.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        return new RegExp(escaped + '(?![0-9])', 'u').test(guideText)
      }))
      const knownTags = new Set([...card.finalPromptEdit.references.map(reference => reference.key), ...finalEdit.keys]
        .map(key => currentTags.get(key)))
      for (const tag of presentTags) knownTags.add(tag)
      const added = [
        ...imageGuideRows.filter(row => !presentTags.has(row.tag) && (convertedNamedTags.has(row.tag) || !knownTags.has(row.tag) && !promptUploadIds.has(row.assetId))),
        ...(includeBlackVideo && !presentTags.has(blackVideoTag) && !hasBlackVideoMention ? blackVideoGuideRows : []),
        ...voiceGuideRows.filter((row, index) => !presentTags.has(row.tag) && (convertedNamedTags.has(row.tag) || !knownTags.has(row.tag) &&
          voices[index].roles.some(asset => !promptUploadIds.has(asset.id)))),
      ]
      const existingRows = guideText.split(/\r?\n/u)
      const sharedVoices = voiceGroups.flatMap(({ speakers }, index) => {
        const tag = audioTag(index + 1)
        if (!presentTags.has(tag)) return []
        const addedSpeakers = speakers.filter(asset => editedSpeakers.has(asset.id) &&
          !existingRows.some(row => row.includes(tag + ' ') && row.includes(asset.name)))
        return addedSpeakers.length ? [{ tag, text: `${tag} 也用于 ${addedSpeakers.map(asset => asset.name).join('、')} 的配音音色。` }] : []
      })
      added.push(...sharedVoices)
      if (added.length) prompt = addRowsToReferenceGuide(prompt, added, [...imageGuideRows, ...frameGuideRows, ...blackVideoGuideRows, ...voiceGuideRows])
    } else if (prompt.trim()) {
      if (editedSpeakers.size) {
        const notes = voiceGroups.flatMap(({ speakers }, index) => speakers.filter(asset => editedSpeakers.has(asset.id) &&
          automatic.has(asset.id) && !finalEdit.keys.has(`audio:${asset.id}`)).map(asset =>
          `${asset.name}的配音音色参考${audioTag(index + 1)}，只参考音色，不照搬音频中的内容。`))
          .filter(note => !prompt.includes(note))
        if (notes.length) prompt = [...notes, '', prompt].join('\n')
      }
      if (includeBlackVideo && !hasBlackVideoMention) {
        const split = splitScriptVideoPromptStyle(prompt, options.stylePreset,
          value => sceneGradedStyle(value, lighting.lightingRanges))
        prompt = split.prefix
          ? `${split.prefix}${blackVideoNote}\n\n${split.body}`
          : `${blackVideoNote}\n\n${prompt}`
      }
    }
  }
  return { prompt, images, videos, voices, missingVoices, imageBindings, openingFrame,
    ...(warnings.size && { warnings: [...warnings] }),
    lightingImages: lighting.lightingImages, lightingRanges: lighting.lightingRanges }
}
