import { annotateScriptVideoAssets, type MentionAsset } from '../../../../../backend/src/services/script-video-mentions.js'
import type { DialogueItem, EpisodeCard, EpisodeDocument, ProjectAsset } from './types.js'

const SHOT_HEADER_RE = /^\[镜头\s*(\d+)\]\s*(\d+(?:\.\d+)?)\s*[-–—~～]\s*(\d+(?:\.\d+)?)\s*s?\b/u
const DIALOGUE_LINE_RE = /^[ \t]*【(台词|信息音频)】[：:]\s*(.*)$/u
const TIME_RANGE_RE = /^(\d+(?:\.\d+)?)\s*[-–—~～]\s*(\d+(?:\.\d+)?)\s*s?\s*[｜|]\s*(.*)$/u
const SFX_LINE_RE = /^([ \t]*【音效】[：:])(.*)$/gmu
const COMBAT_SIGNAL_RE = /流血|鲜血|血迹|重伤|厮杀|酷刑|断骨|刀伤|剑伤|呕血|吐血|血泊|烈日暴晒/u
const HEADER_SWEAT_RE = /人物皮肤纹理、发丝动态、汗渍\/血渍附着超写实/gu
const HEADER_SWEAT_CLEAN = '人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍'
const PLACEHOLDER_RE = /[（(]待填[）)]/gu

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export type ParsedShotBlock = {
  shotNumber: number
  start: number
  end: number
  bodyLines: string[]
}

export function splitHeaderAndShots(prompt: string): { header: string; shotsBody: string; shots: ParsedShotBlock[] } {
  const lines = prompt.replace(/\r\n?/gu, '\n').split('\n')
  const firstShotIdx = lines.findIndex(line => SHOT_HEADER_RE.test(line.trim()))
  if (firstShotIdx < 0) return { header: prompt, shotsBody: '', shots: [] }
  const header = lines.slice(0, firstShotIdx).join('\n')
  const shotsBody = lines.slice(firstShotIdx).join('\n')
  const shots: ParsedShotBlock[] = []
  let current: ParsedShotBlock | null = null
  for (const line of lines.slice(firstShotIdx)) {
    const m = SHOT_HEADER_RE.exec(line.trim())
    if (m) {
      current = {
        shotNumber: Number(m[1]),
        start: Number(m[2]),
        end: Number(m[3]),
        bodyLines: [line],
      }
      shots.push(current)
    } else if (current) {
      current.bodyLines.push(line)
    }
  }
  return { header, shotsBody, shots }
}

/** Detect exact `@AssetName｜` or `@AssetName|` missing-space collisions against known asset names. */
export function findAssetPipeSpacingViolations(prompt: string, assets: readonly ProjectAsset[]): string[] {
  const names = assets.map(a => a.name).filter(Boolean).sort((a, b) => b.length - a.length)
  if (!names.length) return []
  const re = new RegExp(`@(${names.map(escapeRegex).join('|')})([｜|])`, 'gu')
  const hits: string[] = []
  for (const m of prompt.matchAll(re)) hits.push(`@${m[1]}${m[2]}`)
  return [...new Set(hits)]
}

/** Detect assets bound in header (`人物`/`道具`/`场景`) that have 0 appearances inside `[镜头1..N]`. */
export function findGhostHeaderAssets(prompt: string, assets: readonly ProjectAsset[], cardAssetIds?: readonly string[]): ProjectAsset[] {
  const { header, shotsBody } = splitHeaderAndShots(prompt)
  if (!header.trim() || !shotsBody.trim()) return []
  const byId = new Map(assets.map(a => [a.id, a]))
  const headerMentions = annotateScriptVideoAssets(header, assets as MentionAsset[], cardAssetIds).mentions
  const bodyIds = new Set(annotateScriptVideoAssets(shotsBody, assets as MentionAsset[], cardAssetIds).mentions.map(m => m.id))
  const ghosts: ProjectAsset[] = []
  const seen = new Set<string>()
  for (const hit of headerMentions) {
    if (!hit.explicit || bodyIds.has(hit.id) || seen.has(hit.id)) continue
    const asset = byId.get(hit.id)
    if (!asset || asset.kind === 'scene' || asset.kind === 'audio') continue
    seen.add(hit.id)
    ghosts.push(asset)
  }
  return ghosts
}

export type PrecleanResult = {
  prompt: string
  changes: string[]
  ghostHeaderAssetNames: string[]
}

/** Deterministic V2.14 / V3.0 mechanical pre-clean (never trims valid Seedance 2.5 in-shot assets). */
export function precleanCardPrompt(prompt: string, assets: readonly ProjectAsset[], cardAssetIds?: readonly string[]): PrecleanResult {
  let text = prompt.replace(/\r\n?/gu, '\n')
  const changes: string[] = []

  // 1. Fix `@AssetName｜` missing space before pipe.
  const names = assets.map(a => a.name).filter(Boolean).sort((a, b) => b.length - a.length)
  if (names.length) {
    const pipeRe = new RegExp(`@(${names.map(escapeRegex).join('|')})([｜|])`, 'gu')
    let pipeFixes = 0
    text = text.replace(pipeRe, (_full, name: string, pipe: string) => {
      pipeFixes++
      return `@${name} ${pipe}`
    })
    if (pipeFixes > 0) changes.push(`补齐 ${pipeFixes} 处 @资产｜ 空格`)
  }

  // 2. Remove template placeholders like `（待填）`.
  if (PLACEHOLDER_RE.test(text)) {
    text = text.replace(PLACEHOLDER_RE, '')
    changes.push('清理模板残留（待填）占位符')
  }

  // 3. Clean non-combat global header `汗渍/血渍` trigger words.
  const { shotsBody } = splitHeaderAndShots(text)
  if (HEADER_SWEAT_RE.test(text) && !COMBAT_SIGNAL_RE.test(shotsBody)) {
    text = text.replace(HEADER_SWEAT_RE, HEADER_SWEAT_CLEAN)
    changes.push('非战斗段清洗头部常驻「汗渍/血渍」防流泪触发词')
  }

  // 4. Strip quotation marks inside `【音效】` lines (prevents accidental spoken subtitles).
  let sfxQuoteFixes = 0
  text = text.replace(SFX_LINE_RE, (_full, prefix: string, rest: string) => {
    if (!/[「」『』“”"]/u.test(rest)) return `${prefix}${rest}`
    sfxQuoteFixes++
    return `${prefix}${rest.replace(/[「」『』“”"]/gu, '')}`
  })
  if (sfxQuoteFixes > 0) changes.push(`清理 ${sfxQuoteFixes} 行【音效】中的多余引号`)

  // 5. Report header-only 0-appearance ghost assets (characters/props only; keep scenes untouched).
  const ghosts = findGhostHeaderAssets(text, assets, cardAssetIds)
  return {
    prompt: text,
    changes,
    ghostHeaderAssetNames: ghosts.map(g => g.name),
  }
}

export function extractCardDialogues(card: EpisodeCard, cardIndex: number): DialogueItem[] {
  const { shots } = splitHeaderAndShots(card.prompt || '')
  const items: DialogueItem[] = []
  const lastShotNumber = shots.length ? shots[shots.length - 1]!.shotNumber : -1

  for (const shot of shots) {
    let lineSeq = 0
    for (const rawLine of shot.bodyLines) {
      const m = DIALOGUE_LINE_RE.exec(rawLine)
      if (!m) continue
      const label = m[1]
      const content = m[2].trim()
      if (!content || /^无[。.]?$/u.test(content)) continue
      lineSeq++
      const lineType = label === '信息音频' ? 'info_audio' : 'dialogue'
      let lineStart: number | null = null
      let lineEnd: number | null = null
      let rest = content
      const tm = TIME_RANGE_RE.exec(content)
      if (tm) {
        lineStart = Number(tm[1])
        lineEnd = Number(tm[2])
        rest = tm[3].trim()
      }
      const parts = rest.split(/[｜|]/u).map(p => p.trim()).filter(Boolean)
      let speakerRaw = ''
      let spokenText = rest
      if (parts.length >= 2) {
        speakerRaw = parts[0]!
        spokenText = parts[1]!
      } else if (parts.length === 1) {
        spokenText = parts[0]!
      }
      const isOs = /内心独白|\/OS|\bOS\b|画外音|旁白/iu.test(speakerRaw) || /内心独白|\/OS|\bOS\b/iu.test(rest)
      const endHoldSec = lineEnd !== null ? Number((shot.end - lineEnd).toFixed(3)) : null
      items.push({
        id: `seg${String(cardIndex + 1).padStart(2, '0')}_shot${String(shot.shotNumber).padStart(2, '0')}_${lineType === 'info_audio' ? 'i' : 'd'}${lineSeq}`,
        cardId: card.id,
        cardIndex: cardIndex + 1,
        shotNumber: shot.shotNumber,
        shotStart: shot.start,
        shotEnd: shot.end,
        lineType,
        lineStart,
        lineEnd,
        speakerRaw,
        text: spokenText,
        isOs,
        isFinalShot: shot.shotNumber === lastShotNumber,
        isLastLineInCard: false,
        endHoldSec,
      })
    }
  }

  if (items.length > 0) items[items.length - 1]!.isLastLineInCard = true
  return items
}

export function extractEpisodeDialogues(episode: EpisodeDocument): DialogueItem[] {
  return episode.cards.flatMap((card, idx) => extractCardDialogues(card, idx))
}

export function computeCardTimingStats(prompt: string): {
  totalDurationSec: number | null
  finalShotEndSec: number | null
  lastDialogueEndSec: number | null
  endingHoldSec: number | null
  timelineErrors: string[]
} {
  const { shots } = splitHeaderAndShots(prompt)
  if (!shots.length) {
    return { totalDurationSec: null, finalShotEndSec: null, lastDialogueEndSec: null, endingHoldSec: null, timelineErrors: ['未解析到任何 [镜头N] 时间轴'] }
  }
  const timelineErrors: string[] = []
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]!
    if (!(s.end > s.start)) timelineErrors.push(`[镜头${s.shotNumber}] 结束时间(${s.end}s) 未大于开始时间(${s.start}s)`)
    if (i > 0) {
      const prev = shots[i - 1]!
      if (Math.abs(s.start - prev.end) > 0.15) {
        timelineErrors.push(`[镜头${prev.shotNumber}] 结束(${prev.end}s) 与 [镜头${s.shotNumber}] 开始(${s.start}s) 存在时间轴断层`)
      }
    }
  }
  const finalShot = shots[shots.length - 1]!
  const dialogues = extractCardDialogues({ id: 'tmp', prompt, version: 0 }, 0)
  const finalShotLines = dialogues.filter(d => d.shotNumber === finalShot.shotNumber && d.lineEnd !== null)
  const lastLine = finalShotLines.length ? finalShotLines[finalShotLines.length - 1]! : null
  const lastDialogueEndSec = lastLine?.lineEnd ?? null
  const endingHoldSec = lastDialogueEndSec !== null ? Number((finalShot.end - lastDialogueEndSec).toFixed(3)) : null
  return {
    totalDurationSec: finalShot.end,
    finalShotEndSec: finalShot.end,
    lastDialogueEndSec,
    endingHoldSec,
    timelineErrors,
  }
}

export function buildRadioPlayMarkdown(episode: EpisodeDocument, checklist: DialogueItem[]): string {
  const lines: string[] = [
    `# 第 ${episode.number ?? '?'} 集「盲听广播剧」纯台词质检清单`,
    '',
    '> 用途：请**不要想象画面**，只像听广播剧一样逐句出声默读。',
    '> 重点抓：电报体/生造缩略词/省主语导致指代不清/读起来硌牙的残句/段尾话说完立刻戛然而止。',
    '',
  ]
  let currentCard = -1
  for (const item of checklist) {
    if (item.cardIndex !== currentCard) {
      currentCard = item.cardIndex
      const card = episode.cards[currentCard - 1]
      lines.push(`## 第 ${currentCard} 段${card?.title ? ` · ${card.title}` : ''}`)
    }
    const timeTag = item.lineStart !== null && item.lineEnd !== null
      ? `${item.lineStart}-${item.lineEnd}s (镜末 ${item.shotEnd}s${item.isLastLineInCard && item.endHoldSec !== null ? `, 段尾留白 ${item.endHoldSec}s` : ''})`
      : `镜${item.shotNumber}`
    const kindTag = item.lineType === 'info_audio' ? '[信息音频]' : item.isOs ? '[OS]' : ''
    lines.push(`- \`${item.id}\` | ${timeTag} | ${kindTag}${item.speakerRaw || '未标说话人'}：${item.text}`)
  }
  return lines.join('\n') + '\n'
}
