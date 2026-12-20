import { scriptVideoAudioReferences, type MentionAsset } from './script-video-mentions.js'
import { splitScriptVideoPromptStyle, type ScriptVideoStylePreset } from './script-video-style.js'

export type ScriptVideoFinalPromptBinding = { tag: string; key: string; name: string; named?: true }
export type ScriptVideoFinalPromptEdit = {
  text: string
  references: ScriptVideoFinalPromptBinding[]
  promptMode?: 'reference-guide' | 'inline'
  bodyOnly?: true
}
export const SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT = 50_000

type ResolvedPart = { text: string; binding?: Pick<ScriptVideoFinalPromptBinding, 'key' | 'name'>; named?: boolean }

const referenceKey = /^(?:(?:image|video|audio):[A-Za-z0-9_-]{1,100}|continuation|lighting:[1-9]\d{0,3}|frame:frame-[A-Za-z0-9_-]{1,80})$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(value)
}

export function normalizeScriptVideoFinalPromptEdit(input: unknown): ScriptVideoFinalPromptEdit | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input) || typeof input.text !== 'string' ||
      input.text.length > SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT || input.text.includes('\0') || !Array.isArray(input.references) || input.references.length > 500) {
    throw new Error('最终提示词编辑内容无效')
  }
  const tags = new Set<string>()
  const keys = new Set<string>()
  const references = Array.from(input.references, (reference: unknown) => {
    if (!isRecord(reference) || !isLabel(reference.tag) || reference.tag.trim() !== reference.tag || !isLabel(reference.name) ||
        typeof reference.key !== 'string' || !referenceKey.test(reference.key) ||
        tags.has(reference.tag) || (reference.named === undefined ? keys.has(reference.key) :
          reference.named !== true || !reference.tag.startsWith('@') || !/^(?:image|audio):/u.test(reference.key)))
      throw new Error('最终提示词的参考素材无效或重复')
    tags.add(reference.tag)
    if (!reference.named) keys.add(reference.key)
    return { tag: reference.tag, key: reference.key, name: reference.name, ...(reference.named === true && { named: true as const }) }
  })
  const promptMode = input.promptMode === 'reference-guide' || input.promptMode === 'inline'
    ? input.promptMode : undefined
  const bodyOnly = input.bodyOnly === true ? true as const : undefined
  return { text: input.text, references, ...(promptMode && { promptMode }), ...(bodyOnly && { bodyOnly }) }
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function resolveScriptVideoFinalPromptEdit(edit: ScriptVideoFinalPromptEdit, assets: readonly MentionAsset[]) {
  const captured = new Map(edit.references.map(({ tag, key, name, named }) => [tag, { binding: { key, name }, named }]))
  const byName = new Map<string, { key: string; name: string }>()
  const ambiguous = new Set<string>()
  function addNamed(spelling: string, asset: MentionAsset, kind: 'image' | 'audio') {
    const tag = `@${spelling}`
    if (!isLabel(spelling) || !edit.text.includes(tag) || captured.has(tag)) return
    const binding = { key: `${kind}:${asset.id}`, name: spelling }
    const previous = byName.get(tag)
    if (previous && previous.key !== binding.key) ambiguous.add(tag)
    else byName.set(tag, binding)
  }
  if (edit.text.includes('@')) {
    for (const asset of assets) {
      const kind = asset.kind === 'audio' ? 'audio' : 'image'
      for (const name of [asset.name, ...(asset.aliases ?? [])]) addNamed(name, asset, kind)
    }
    for (const [name, asset] of scriptVideoAudioReferences(assets, edit.text)) addNamed(name, asset, 'audio')
  }

  const parts: ResolvedPart[] = []
  const keys = new Set<string>()
  const longestFirst = (left: string, right: string) => right.length - left.length
  const tags = [
    ...edit.references.filter(reference => !reference.named).map(reference => reference.tag).sort(longestFirst),
    ...[...edit.references.filter(reference => reference.named).map(reference => reference.tag), ...byName.keys()].sort(longestFirst),
  ]
  if (!tags.length) return { parts: [{ text: edit.text }], keys }
  const pattern = tags.map(tag => {
    const prefix = tag.startsWith('@') ? '' : '(?<!@)'
    let suffix = /\d$/u.test(tag) ? '(?![0-9])' : ''
    if (byName.has(tag) || captured.get(tag)?.named) {
      if (/[A-Za-z0-9_-]$/u.test(tag)) suffix = '(?![A-Za-z0-9_-])'
      else if (tag.startsWith('@音色[')) suffix = '(?!-[0-9])'
    }
    return `${prefix}${escapeRegExp(tag)}${suffix}`
  }).join('|')
  let last = 0
  for (const match of edit.text.matchAll(new RegExp(pattern, 'gu'))) {
    const tag = match[0]
    if (ambiguous.has(tag)) continue
    const selected = captured.get(tag)
    const binding = selected?.binding ?? byName.get(tag)!
    if (match.index > last) parts.push({ text: edit.text.slice(last, match.index) })
    parts.push({ text: tag, binding, ...(selected?.named || byName.has(tag) ? { named: true } : {}) })
    keys.add(binding.key)
    last = match.index + tag.length
  }
  if (last < edit.text.length) parts.push({ text: edit.text.slice(last) })
  return { parts, keys }
}

export function scriptVideoFinalPromptAssetIds(edit: ScriptVideoFinalPromptEdit, assets: readonly MentionAsset[]) {
  return [...resolveScriptVideoFinalPromptEdit(edit, assets).keys].flatMap(key =>
    key.startsWith('image:') || key.startsWith('audio:') ? [key.slice(6)] : [])
}

export function stripUnboundScriptVideoVoiceGuideRows(prompt: string, boundTags: ReadonlySet<string>) {
  const heading = /^参考素材[：:][ \t]*\r?\n/u.exec(prompt)?.[0]
  if (!heading) return prompt
  const rows = /^(?:[^\r\n]+(?:\r?\n|$))*/u.exec(prompt.slice(heading.length))?.[0] ?? ''
  const kept = rows.replace(/^[ \t]*(\[@音频\d+\]|@?音频\d+|<Audio \d+>) (?:是 [^\r\n]+ 的(?:配音音色参考(?:（声音素材：[^\r\n]+）)?，只参考音色，不照搬音频中的内容|声音参考，按本段标注使用)|也用于 [^\r\n]+ 的配音音色)。[ \t]*(?:\r?\n|$)/gmu,
    (line, tag: string) => boundTags.has(tag) || tag.startsWith('[') && boundTags.has(tag.slice(1, -1)) ? line : '')
  if (kept === rows) return prompt
  const body = prompt.slice(heading.length + rows.length)
  return kept ? heading + kept + body : body.replace(/^(?:[ \t]*\r?\n)+/u, '')
}

type DeliveryReferenceLike = { key?: string; tag?: string }

/** 编辑区展示同步（方案 A）：当用户手写了命名 @资产名 时，保留正文中的 @资产名 高亮，
 *  仅同步最新序号引用与顶部「参考素材：」清单；复制/提交视频模型时仍使用交付编译稿。 */
export function syncScriptVideoFinalPromptEditDisplay(
  edit: ScriptVideoFinalPromptEdit,
  delivery: {
    prompt: string
    images?: ReadonlyArray<DeliveryReferenceLike>
    audios?: ReadonlyArray<DeliveryReferenceLike>
    videos?: ReadonlyArray<DeliveryReferenceLike>
  },
  assets: readonly MentionAsset[],
  promptMode: 'reference-guide' | 'inline' = 'reference-guide',
): string {
  const editText = edit.text.replace(/\r\n?/gu, '\n')
  const deliveredText = delivery.prompt.replace(/\r\n?/gu, '\n')
  if (!editText.trim()) return editText
  if (edit.bodyOnly) {
    const resolved = resolveScriptVideoFinalPromptEdit({ ...edit, text: editText }, assets)
    const currentTags = new Map<string, string>()
    for (const item of [...(delivery.images ?? []), ...(delivery.audios ?? []), ...(delivery.videos ?? [])]) {
      if (item.key && item.tag) currentTags.set(item.key, item.tag)
    }
    return resolved.parts.map(({ text: chunk, binding, named }, index) => {
      if (!binding || named) return chunk
      const latestTag = currentTags.get(binding.key)
      if (latestTag) return latestTag
      return resolved.parts[index + 1]?.text.startsWith(binding.name) ? '' : binding.name
    }).join('')
  }
  const resolved = resolveScriptVideoFinalPromptEdit({ ...edit, text: editText }, assets)
  if (!resolved.parts.some(part => part.named)) return deliveredText

  const currentTags = new Map<string, string>()
  for (const item of [...(delivery.images ?? []), ...(delivery.audios ?? []), ...(delivery.videos ?? [])]) {
    if (item.key && item.tag) currentTags.set(item.key, item.tag)
  }

  let text = resolved.parts.map(({ text: chunk, binding, named }, index) => {
    if (!binding || named) return chunk
    const latestTag = currentTags.get(binding.key)
    if (latestTag) return latestTag
    return resolved.parts[index + 1]?.text.startsWith(binding.name) ? '' : binding.name
  }).join('')

  if (promptMode === 'reference-guide') {
    const extractGuide = (source: string) => {
      const heading = /^参考素材[：:][ \t]*\n/u.exec(source)
      if (!heading) return undefined
      const after = source.slice(heading[0].length)
      const end = /\n[ \t]*\n/u.exec(after)?.index ?? after.length
      const rows = after.slice(0, end).split('\n').filter(line => line.trim())
      return { heading: heading[0], rows, rest: after.slice(end) }
    }
    const deliveredGuide = extractGuide(deliveredText)
    if (deliveredGuide?.rows.length) {
      const tagOf = (line: string) =>
        /^(\[@(?:图片|音频|视频)\d+\]|@图片\d+|图\d+|<Picture \d+>|@?音频\d+|<Audio \d+>|@?视频\d+)/u.exec(line.trimStart())?.[1]
      const editGuide = extractGuide(text)
      if (!editGuide) {
        text = `参考素材：\n${deliveredGuide.rows.join('\n')}\n\n${text}`
      } else {
        const activeTags = new Set(deliveredGuide.rows.map(tagOf).filter((tag): tag is string => !!tag))
        const keptRows = editGuide.rows.filter(row => {
          const tag = tagOf(row)
          return !tag || activeTags.has(tag)
        })
        const presentTags = new Set(keptRows.map(tagOf).filter((tag): tag is string => !!tag))
        const presentLines = new Set(keptRows.map(row => row.trim()))
        const ranks = new Map(deliveredGuide.rows.map((row, idx) => [tagOf(row) ?? row.trim(), idx]))
        for (const row of deliveredGuide.rows) {
          const tag = tagOf(row)
          const normalizedRow = row.trim()
          if (tag && presentTags.has(tag)) continue
          if (!tag && presentLines.has(normalizedRow)) continue
          const rank = ranks.get(tag ?? normalizedRow) ?? Infinity
          const position = keptRows.findIndex(existing => {
            const existingTag = tagOf(existing)
            return existingTag && (ranks.get(existingTag) ?? Infinity) > rank
          })
          if (position < 0) keptRows.push(row)
          else keptRows.splice(position, 0, row)
          if (tag) presentTags.add(tag)
          presentLines.add(normalizedRow)
        }
        text = editGuide.heading + keptRows.join('\n') + editGuide.rest
      }
    }
  }
  return text
}

const REFERENCE_GUIDE_HEADING = /^参考素材[：:][ \t]*\n/u
const CONTINUITY_BOILERPLATE = /^请同时参考以上素材，保持人物形象、(?:人物音色|人物衣着)、场景、道具和画面的连续性。[ \t]*(?:\n|$)/u
const CAST_CONTINUITY_BOILERPLATE = /^各角色沿用各自参考图的脸、发型和服装。各镜的走位、动作与画内对白由该镜指定的人物完成。[ \t]*(?:\n|$)/u
const BLACK_VIDEO_BOILERPLATE = /^(?:@?视频\d+|@?图\d+|<Video \d+>) 为纯黑占位视频，不参与本段视频制作，请完全忽略其画面、(?:运镜|动作)与声音。[ \t]*(?:\n|$)/u
const OPENING_FRAME_BOILERPLATE = /^(?:以(?:\[@图片\d+\]|@?图片\d+|@?图\d+|图\d+|<Picture \d+>)作为(?:本段首帧，这是从上一段成片[^\n]+开场保持该帧的构图、机位、角色站位和道具状态，接着完成当前动作，再按本段分镜继续。|尾帧参考。)|本次提交的首帧是从上一段成片[^\n]+开场保持该帧的构图、机位、角色站位和道具状态，接着完成当前动作，再按本段分镜继续。)[ \t]*(?:\n|$)/u
const SPACE_CONTINUITY_BOILERPLATE = /^本段全程在[^\n]+，机位和景别随分镜变化，拍摄空间保持一致。[ \t]*(?:\n|$)/u
const LIGHTING_PLAN_HEADING = /^分镜光线与影调（[^）\n]+）[：:][ \t]*\n/u
const FRAME_INSTRUCTIONS_HEADING = /^连续性参考：\n(?=(?:\[@图片\d+\]|@?图片\d+|@?图\d+|<Picture \d+>|本次提交的首帧) )/u
const INLINE_IMAGE_HEADER_PARAGRAPH = /^(?:(?:\[@图片\d+\]|@?图片\d+|@?图\d+|图\d+|<Picture \d+>)(?:\s+[^\n（）]+（[^（）\n]+）|\s+是\s+[^\n。]+参考图(?:（[^（）\n]+）)?。))(?:，(?:\[@图片\d+\]|@?图片\d+|@?图\d+|图\d+|<Picture \d+>)(?:\s+[^\n（）]+（[^（）\n]+）|\s+是\s+[^\n。]+参考图(?:（[^（）\n]+）)?。))*$/u
const INLINE_VOICE_LINE = /^[^\n]+的(?:角色|对白|配音)音色参考(?:\[@音频\d+\]|@?音频\d+|@?图\d+|<Audio \d+>)，只参考音色，不照搬音频中的内容。[ \t]*$/u

function consumeParagraph(text: string): { paragraph: string; nextIndex: number } {
  const blank = /\n[ \t]*\n/u.exec(text)
  if (!blank) return { paragraph: text, nextIndex: text.length }
  let nextIndex = blank.index + blank[0].length
  while (text[nextIndex] === '\n' || text[nextIndex] === ' ' || text[nextIndex] === '\t') nextIndex++
  return { paragraph: text.slice(0, blank.index), nextIndex }
}

/** 将视频交付提示词拆分为「系统自动前置前缀」与「可编辑分镜正文」，
 *  确保编辑区不堆叠参考素材清单、连续性说明、光线说明与风格前缀，只在「最终提示词」中完整呈现。 */
export function splitScriptVideoDeliveryPrefix(
  prompt: string,
  options?: {
    stylePreset?: ScriptVideoStylePreset
    transformStyle?: (prefix: string) => string
  },
): { prefix: string; body: string; bodyStart: number } {
  const normalized = prompt.replace(/\r\n?/gu, '\n')
  let cursor = 0
  const advanceWhitespace = () => {
    while (cursor < normalized.length && (normalized[cursor] === '\n' || normalized[cursor] === ' ' || normalized[cursor] === '\t')) {
      cursor++
    }
  }
  for (let guard = 0; guard < 16 && cursor < normalized.length; guard++) {
    const remaining = normalized.slice(cursor)
    if (REFERENCE_GUIDE_HEADING.test(remaining) || LIGHTING_PLAN_HEADING.test(remaining) || FRAME_INSTRUCTIONS_HEADING.test(remaining)) {
      cursor += consumeParagraph(remaining).nextIndex
      continue
    }
    const fixedMatch = CONTINUITY_BOILERPLATE.exec(remaining)
      ?? CAST_CONTINUITY_BOILERPLATE.exec(remaining)
      ?? BLACK_VIDEO_BOILERPLATE.exec(remaining)
      ?? OPENING_FRAME_BOILERPLATE.exec(remaining)
      ?? SPACE_CONTINUITY_BOILERPLATE.exec(remaining)
    if (fixedMatch) {
      cursor += fixedMatch[0].length
      advanceWhitespace()
      continue
    }
    const { paragraph, nextIndex } = consumeParagraph(remaining)
    const trimmedParagraph = paragraph.trim()
    if (trimmedParagraph) {
      if (INLINE_IMAGE_HEADER_PARAGRAPH.test(trimmedParagraph)) {
        cursor += nextIndex
        continue
      }
      const lines = trimmedParagraph.split('\n').map(line => line.trim()).filter(Boolean)
      if (lines.length > 0 && lines.every(line => INLINE_VOICE_LINE.test(line))) {
        cursor += nextIndex
        continue
      }
    }
    if (options?.stylePreset) {
      const styleSplit = splitScriptVideoPromptStyle(remaining, options.stylePreset, options.transformStyle)
      if (styleSplit.prefix.length > 0) {
        cursor += styleSplit.prefix.length
        advanceWhitespace()
        continue
      }
    }
    break
  }
  if (cursor >= normalized.length) {
    // 绝不把仅含前缀或纯自定义文本的提示词裁成空正文导致无法编辑
    return { prefix: '', body: normalized, bodyStart: 0 }
  }
  return {
    prefix: normalized.slice(0, cursor),
    body: normalized.slice(cursor),
    bodyStart: cursor,
  }
}
