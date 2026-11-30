import { scriptVideoAudioReferences, type MentionAsset } from './script-video-mentions.js'

export type ScriptVideoFinalPromptBinding = { tag: string; key: string; name: string; named?: true }
export type ScriptVideoFinalPromptEdit = { text: string; references: ScriptVideoFinalPromptBinding[] }
export const SCRIPT_VIDEO_FINAL_PROMPT_TEXT_LIMIT = 50_000

type ResolvedPart = { text: string; binding?: Pick<ScriptVideoFinalPromptBinding, 'key' | 'name'>; named?: boolean }

const referenceKey = /^(?:(?:image|audio):[A-Za-z0-9_-]{1,100}|continuation|lighting:[1-9]\d{0,3})$/u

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
  return { text: input.text, references }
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
  const kept = rows.replace(/^[ \t]*(@?音频\d+|<Audio \d+>) (?:是 [^\r\n]+ 的(?:配音音色参考(?:（声音素材：[^\r\n]+）)?，只参考音色，不照搬音频中的内容|声音参考，按本段标注使用)|也用于 [^\r\n]+ 的配音音色)。[ \t]*(?:\r?\n|$)/gmu,
    (line, tag: string) => boundTags.has(tag) ? line : '')
  if (kept === rows) return prompt
  const body = prompt.slice(heading.length + rows.length)
  return kept ? heading + kept + body : body.replace(/^(?:[ \t]*\r?\n)+/u, '')
}
