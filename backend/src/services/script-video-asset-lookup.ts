import { isScriptVideoChibiAppearance, scriptVideoCharacterBase } from './script-video-asset-identity.js'

export interface LookupCapableAsset {
  id: string
  name: string
  kind?: string
  originalName?: string
  sourcePath?: string
  assetIdentity?: string
  aliases?: readonly string[]
  isCrowd?: boolean
}

export const ASSET_MENTION_WORD_END_RE = /[A-Za-z0-9_\-－＿·・]/u

const NUMERIC_COLLISION_SUFFIX_RE = /[-_－＿]\d+$/u
const CROWD_PAREN_SUFFIX_RE = /[（(](?:群众|群演)[）)]$/u
const DECLARATION_LINE_HEAD_RE = /^([ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:人物|角色|群众|群演|场景|背景|道具|生物|动物|音频|参考音频|音效)[】\]]?\*{0,2}[ \t]*[：:][ \t]*\*{0,2})(.*)$/u

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function normalizeAssetSearchKey(raw: string): string {
  return String(raw || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[（【\[]/gu, '(')
    .replace(/[）】\]]/gu, ')')
    .replace(/[-－＿·・]/gu, '_')
}

export function expandAssetLookupVariants(rawName: string): string[] {
  const clean = String(rawName || '').trim()
  if (!clean) return []
  const out = new Set<string>()
  const addWithParens = (val: string) => {
    if (!val) return
    out.add(val)
    const nfkc = val.normalize('NFKC')
    out.add(nfkc)
    out.add(val.replace(/\(/gu, '（').replace(/\)/gu, '）'))
    out.add(val.replace(/（/gu, '(').replace(/）/gu, ')'))
    if (nfkc !== val) {
      out.add(nfkc.replace(/\(/gu, '（').replace(/\)/gu, '）'))
    }
  }

  addWithParens(clean)

  if (!NUMERIC_COLLISION_SUFFIX_RE.test(clean)) {
    const underscoreForm = clean.replace(/[-－·・]/gu, '_')
    const hyphenForm = clean.replace(/[_＿·・]/gu, '-')
    if (underscoreForm !== clean) addWithParens(underscoreForm)
    if (hyphenForm !== clean) addWithParens(hyphenForm)
  }

  return [...out].filter(Boolean)
}

export function collectAssetLookupForms(asset: LookupCapableAsset): {
  exactVariants: string[]
  baseRoleVariants: string[]
} {
  if (asset.kind === 'audio') {
    return { exactVariants: expandAssetLookupVariants(asset.name), baseRoleVariants: [] }
  }
  const exact = new Set<string>()
  for (const v of expandAssetLookupVariants(asset.name)) exact.add(v)
  for (const alias of asset.aliases ?? []) {
    const trimmed = alias?.trim()
    if (trimmed) for (const v of expandAssetLookupVariants(trimmed)) exact.add(v)
  }
  if (asset.isCrowd && CROWD_PAREN_SUFFIX_RE.test(asset.name.trim())) {
    const crowdStem = asset.name.trim().replace(CROWD_PAREN_SUFFIX_RE, '').trim()
    if ([...crowdStem].length >= 2) {
      for (const v of expandAssetLookupVariants(crowdStem)) exact.add(v)
    }
  }

  const baseRoles = new Set<string>()
  if ((!asset.kind || asset.kind === 'character') && !isScriptVideoChibiAppearance(asset)) {
    const base = scriptVideoCharacterBase(asset).trim()
    if ([...base].length >= 2 && base !== asset.name.trim()) {
      for (const v of expandAssetLookupVariants(base)) {
        if (!exact.has(v)) baseRoles.add(v)
      }
    }
  }

  return {
    exactVariants: [...exact],
    baseRoleVariants: [...baseRoles],
  }
}

export function isAssetMentionedInPromptText(
  asset: Pick<LookupCapableAsset, 'id' | 'name' | 'kind' | 'aliases' | 'assetIdentity' | 'isCrowd'>,
  promptText: string,
): boolean {
  if (!promptText || !promptText.includes('@')) return false
  if ((asset.kind === 'character' || asset.kind === 'creature') && asset.name) {
    for (const v of expandAssetLookupVariants(asset.name)) {
      if (promptText.includes(`@音色[${v}]`)) return true
    }
  }
  const { exactVariants, baseRoleVariants } = collectAssetLookupForms(asset as LookupCapableAsset)
  for (const candidate of [...exactVariants, ...baseRoleVariants]) {
    let from = 0
    const token = `@${candidate}`
    while (from < promptText.length) {
      const idx = promptText.indexOf(token, from)
      if (idx < 0) break
      const after = promptText[idx + token.length] || ''
      if (!ASSET_MENTION_WORD_END_RE.test(after)) return true
      from = idx + token.length
    }
  }
  return false
}

function collectQuotedSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const pairs: Record<string, string> = { '「': '」', '『': '』', '“': '”', '"': '"' }
  let closer = ''
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (closer) {
      if (ch === closer) {
        spans.push([start, i + 1])
        closer = ''
      }
      continue
    }
    if (pairs[ch]) {
      closer = pairs[ch]!
      start = i
    }
  }
  return spans
}

function rewriteAtMentionsInText(text: string, oldVariants: readonly string[], newName: string): string {
  if (!text || (!text.includes('@') && !oldVariants.some(v => text.includes(v)))) return text
  const sorted = [...new Set(oldVariants)].filter(Boolean).sort((a, b) => b.length - a.length)
  if (!sorted.length) return text

  const quoted = collectQuotedSpans(text)
  const inQuotes = (pos: number) => quoted.some(([s, e]) => s <= pos && pos < e)

  const atRe = new RegExp(`(?<![A-Za-z0-9_.-])@(${sorted.map(escapeRegExp).join('|')})`, 'gu')
  let updated = ''
  let cursor = 0
  for (let m: RegExpExecArray | null; (m = atRe.exec(text));) {
    const start = m.index
    const end = atRe.lastIndex
    const after = text[end] || ''
    if (!inQuotes(start) && !ASSET_MENTION_WORD_END_RE.test(after)) {
      updated += text.slice(cursor, start) + `@${newName}`
      cursor = end
    }
  }
  updated += text.slice(cursor)

  const voiceRe = new RegExp(`@音色\\[(${sorted.map(escapeRegExp).join('|')})\\]`, 'gu')
  updated = updated.replace(voiceRe, (full, _inner, offset: number) =>
    inQuotes(offset) ? full : `@音色[${newName}]`,
  )

  // Sync bare items in structured asset declaration header lines (人物：... / 场景：... / 道具：...)
  return updated.split('\n').map((line) => {
    const headMatch = DECLARATION_LINE_HEAD_RE.exec(line)
    if (!headMatch) return line
    const prefix = headMatch[1]!
    let rest = headMatch[2]!
    for (const oldVar of sorted) {
      const bareRe = new RegExp(`(^|[、，,；;｜|\\s])(@?)${escapeRegExp(oldVar)}(?=$|[、，,；;｜|\\s。.])`, 'gu')
      rest = rest.replace(bareRe, (_m, sep: string, atSign: string) => `${sep}${atSign}${newName}`)
    }
    return prefix + rest
  }).join('\n')
}

export function syncRenamedAssetInProjectPrompts(
  project: { episodes?: Array<Record<string, any>> },
  assetId: string,
  oldNameRaw: string,
  newNameRaw: string,
): void {
  const oldName = String(oldNameRaw || '').trim()
  const newName = String(newNameRaw || '').trim()
  if (!oldName || !newName || oldName === newName || !Array.isArray(project.episodes)) return
  const oldVariants = expandAssetLookupVariants(oldName)

  for (const episode of project.episodes) {
    for (const card of episode?.cards ?? []) {
      if (typeof card.prompt === 'string' && card.prompt) {
        card.prompt = rewriteAtMentionsInText(card.prompt, oldVariants, newName)
      }
      if (typeof card.scene === 'string' && card.scene) {
        if (oldVariants.includes(card.scene.trim())) card.scene = newName
        else card.scene = rewriteAtMentionsInText(card.scene, oldVariants, newName)
      }
      if (typeof card.characters === 'string' && card.characters) {
        card.characters = rewriteAtMentionsInText(card.characters, oldVariants, newName)
      }
      if (Array.isArray(card.shots)) {
        for (const shot of card.shots) {
          if (typeof shot?.action === 'string' && shot.action) {
            shot.action = rewriteAtMentionsInText(shot.action, oldVariants, newName)
          }
          if (typeof shot?.camera === 'string' && shot.camera) {
            shot.camera = rewriteAtMentionsInText(shot.camera, oldVariants, newName)
          }
          if (typeof shot?.dialogue === 'string' && shot.dialogue) {
            shot.dialogue = rewriteAtMentionsInText(shot.dialogue, oldVariants, newName)
          }
        }
      }
      if (card.finalPromptEdit && typeof card.finalPromptEdit === 'object') {
        if (typeof card.finalPromptEdit.text === 'string') {
          card.finalPromptEdit.text = rewriteAtMentionsInText(card.finalPromptEdit.text, oldVariants, newName)
        }
        if (Array.isArray(card.finalPromptEdit.references)) {
          for (const ref of card.finalPromptEdit.references) {
            const matchesId = ref?.key === `image:${assetId}` || ref?.key === `audio:${assetId}`
            const matchesOld = typeof ref?.name === 'string' && oldVariants.includes(ref.name.trim())
            if (matchesId || matchesOld) {
              ref.name = newName
              if (ref.named && typeof ref.tag === 'string' && ref.tag.startsWith('@')) {
                ref.tag = ref.tag.startsWith('@音色[') ? `@音色[${newName}]` : `@${newName}`
              }
            }
          }
        }
      }
    }
  }
}
