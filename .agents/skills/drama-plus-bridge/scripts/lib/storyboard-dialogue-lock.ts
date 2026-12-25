import fs from 'node:fs'
import path from 'node:path'
import { validateSegmentSpatialBlocking } from './pack-spatial-blocking-gate.js'
import {
  normGateSceneKey,
  parseStoryboardShotSlices,
  TAIL_PANORAMIC_CUE_RE,
  validateSameSceneTailRuleBetweenSegments,
} from './pack-tail-continuity-gate.js'

export interface ExtractedDialogueEntry {
  segmentIndex: number
  speakerNorm: string
  isOsOrVo: boolean
  spokenNorm: string
  rawPreview: string
}

export interface ComparableSegmentUnit {
  title: string
  duration: number
  prompt: string
}

const MENTION_RE = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu
const SILENT_VALUE_RE = /^(?:无|无台词|无对白|无旁白|静音|空|none|n\/a)[。.！!；;\s]*$/iu

function normalizeSpokenVerbatim(raw: string): string {
  return raw
    .trim()
    .replace(/^[「『“"']+|[」』”"']+$/gu, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()
}

function normalizeSpeakerKey(raw: string): string {
  const clean = raw
    .replace(/^@+/u, '')
    .replace(/[（(][^）)]*[）)]/gu, '')
    .replace(/\*\*/gu, '')
    .trim()
  // Lock character identity while allowing nothing to swap speakers
  return normGateSceneKey(clean)
}

export function extractOrderedDialoguesFromSegment(prompt: string, segmentIndex = 0): ExtractedDialogueEntry[] {
  const entries: ExtractedDialogueEntry[] = []
  const lines = String(prompt || '').split(/\r?\n/u)

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    // 1) Structured storyboard tag lines: 【台词】/【对白】/【旁白】/【独白】/【角色台词】/【配音台词】
    const tagMatch = /^(?:[-*+]\s*)?\*{0,2}[【\[](台词|对白|旁白|独白|内心独白|角色台词|配音台词)[】\]]\*{0,2}\s*[：:]\s*(.+)$/u.exec(line)
    if (tagMatch) {
      const tagKind = tagMatch[1]!
      const rest = tagMatch[2]!.trim()
      if (SILENT_VALUE_RE.test(rest)) continue

      const isTagOs = /旁白|独白/u.test(tagKind) || /[(（\[【][^）)\]】]*(?:OS|内心独白|独白|旁白|画外音)[^）)\]】]*[)）】\]]/iu.test(rest)
      const speakerMention = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'｜|]+)/u.exec(rest)?.[1] || ''

      // Extract quoted speech(es) if present, otherwise pipe-delimited middle speech field
      const quoted = [...rest.matchAll(/「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"]+)"/gu)]
        .map(m => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim())
        .filter(Boolean)

      if (quoted.length > 0) {
        for (const q of quoted) {
          const spokenNorm = normalizeSpokenVerbatim(q)
          if (!spokenNorm || SILENT_VALUE_RE.test(spokenNorm)) continue
          entries.push({
            segmentIndex,
            speakerNorm: normalizeSpeakerKey(speakerMention),
            isOsOrVo: isTagOs,
            spokenNorm,
            rawPreview: q.slice(0, 60),
          })
        }
      } else {
        const parts = rest.split(/[｜|]/u).map(s => s.trim()).filter(Boolean)
        const candidate = parts.find(p =>
          !/^\d+(?:\.\d+)?\s*[-–~]\s*\d+/u.test(p)
          && !/^@/u.test(p)
          && !SILENT_VALUE_RE.test(p),
        ) ?? rest
        const spokenNorm = normalizeSpokenVerbatim(candidate)
        if (spokenNorm && !SILENT_VALUE_RE.test(spokenNorm)) {
          entries.push({
            segmentIndex,
            speakerNorm: normalizeSpeakerKey(speakerMention),
            isOsOrVo: isTagOs,
            spokenNorm,
            rawPreview: candidate.slice(0, 60),
          })
        }
      }
      continue
    }

    // 2) △Speaker（OS）：「...」 lines embedded inside storyboard prompts
    const deltaMatch = /^△\s*([^：:\n]+?)\s*[：:]\s*(.+)$/u.exec(line)
    if (deltaMatch) {
      const head = deltaMatch[1]!.trim()
      const speechRaw = deltaMatch[2]!.trim()
      if (SILENT_VALUE_RE.test(speechRaw)) continue
      const isOsOrVo = /[(（][^）)]*(?:OS|独白|旁白|画外音)[^）)]*[)）]/iu.test(head)
      const spokenNorm = normalizeSpokenVerbatim(speechRaw)
      if (!spokenNorm) continue
      entries.push({
        segmentIndex,
        speakerNorm: normalizeSpeakerKey(head),
        isOsOrVo,
        spokenNorm,
        rawPreview: speechRaw.slice(0, 60),
      })
    }
  }

  return entries
}

export function assertZeroDialogueMutationBetweenPrompts(
  beforePrompt: string,
  afterPrompt: string,
  label = '分镜片段',
): { dialogueCount: number } {
  const beforeList = extractOrderedDialoguesFromSegment(beforePrompt, 1)
  const afterList = extractOrderedDialoguesFromSegment(afterPrompt, 1)

  if (beforeList.length !== afterList.length) {
    throw new Error(
      `[剧情/台词保护锁拦截] ${label} 台词/OS 句数发生变化（修前 ${beforeList.length} 句 vs 修后 ${afterList.length} 句）！反穿帮调整唯一铁律：严禁增删、合并或漏掉任何一句台词`,
    )
  }

  for (let i = 0; i < beforeList.length; i++) {
    const b = beforeList[i]!
    const a = afterList[i]!
    if (b.spokenNorm !== a.spokenNorm) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词正文被改动！反穿帮只准调整站位与镜头衔接，严禁改动台词一字一句：\n  修前：「${b.rawPreview}」\n  修后：「${a.rawPreview}」`,
      )
    }
    if (b.speakerNorm && a.speakerNorm && b.speakerNorm !== a.speakerNorm) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词「${b.rawPreview}」的说话人被篡改（${b.speakerNorm} -> ${a.speakerNorm}）`,
      )
    }
    if (b.isOsOrVo !== a.isOsOrVo) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词「${b.rawPreview}」的口播/内心OS属性被篡改`,
      )
    }
  }

  return { dialogueCount: afterList.length }
}

export function parseComparableSegmentsFromContent(rawContent: string, hintExt = ''): ComparableSegmentUnit[] {
  const trimmed = rawContent.trim()
  if (!trimmed) throw new Error('分镜文件内容为空')

  if (hintExt === '.json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      return parsed.map((s: any, i) => ({
        title: String(s?.title || `第${i + 1}段`),
        duration: Number(s?.duration) || 15,
        prompt: String(s?.prompt || ''),
      }))
    }
    const obj = parsed as Record<string, any>
    if (Array.isArray(obj.segments)) {
      return obj.segments.map((s: any, i: number) => ({
        title: String(s?.title || `第${i + 1}段`),
        duration: Number(s?.duration) || 15,
        prompt: String(s?.prompt || ''),
      }))
    }
    if (Array.isArray(obj.episodes)) {
      const out: ComparableSegmentUnit[] = []
      for (const ep of obj.episodes) {
        const epNum = Number(ep?.number) || 1
        for (const [sIdx, s] of (ep?.segments ?? []).entries()) {
          out.push({
            title: `第${epNum}集-第${sIdx + 1}段（${String(s?.title || '')}）`,
            duration: Number(s?.duration) || 15,
            prompt: String(s?.prompt || ''),
          })
        }
      }
      return out
    }
  }

  // Plaintext / Markdown draft format: split on segment headers like "第1集-第1段｜18.2秒｜..." or "### 分镜1（15秒）"
  const segHeaderRe = /^(?:###?\s*)?(?:第\s*\d+\s*集\s*[-·]\s*第\s*\d+\s*段[^\n]*|分镜\s*\d+\s*[（(｜|][^\n]*)/gmu
  const matches = [...trimmed.matchAll(segHeaderRe)]
  if (matches.length === 0) {
    return [{ title: '第1段', duration: 15, prompt: trimmed }]
  }
  return matches.map((m, idx) => {
    const start = m.index!
    const end = idx + 1 < matches.length ? matches[idx + 1]!.index! : trimmed.length
    const head = m[0]!.trim()
    const durMatch = /(\d+(?:\.\d+)?)\s*(?:秒|s)\b/iu.exec(head)
    return {
      title: head.slice(0, 48),
      duration: durMatch ? Number.parseFloat(durMatch[1]!) : 15,
      prompt: trimmed.slice(start, end).trim(),
    }
  })
}

function countNonTailPlotShots(prompt: string): number {
  const shots = parseStoryboardShotSlices(prompt)
  if (shots.length <= 1) return shots.length
  const last = shots[shots.length - 1]!
  const isSilent1sTail =
    last.durationSec !== null
    && last.durationSec >= 0.75
    && last.durationSec <= 1.55
    && TAIL_PANORAMIC_CUE_RE.test(last.body)
    && extractOrderedDialoguesFromSegment(last.body).length === 0
  return isSilent1sTail ? shots.length - 1 : shots.length
}

function extractDeclaredCharacterSet(prompt: string): Set<string> {
  const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:人物|角色)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(prompt)?.[1]
  if (!line) return new Set()
  return new Set([...line.matchAll(MENTION_RE)].map(m => normGateSceneKey(m[1]!)).filter(Boolean))
}

export function verifyBlockingFixFiles(params: {
  beforePath: string
  afterPath: string
}): {
  ok: true
  segmentCount: number
  verifiedDialogueLines: number
  beforePath: string
  afterPath: string
} {
  const absBefore = path.resolve(params.beforePath)
  const absAfter = path.resolve(params.afterPath)
  if (!fs.existsSync(absBefore)) throw new Error(`未找到修前初稿文件：${absBefore}`)
  if (!fs.existsSync(absAfter)) throw new Error(`未找到修穿帮后文件：${absAfter}`)

  const beforeSegs = parseComparableSegmentsFromContent(fs.readFileSync(absBefore, 'utf8'), path.extname(absBefore).toLowerCase())
  const afterSegs = parseComparableSegmentsFromContent(fs.readFileSync(absAfter, 'utf8'), path.extname(absAfter).toLowerCase())

  if (beforeSegs.length !== afterSegs.length) {
    throw new Error(
      `[剧情/台词保护锁拦截] 分镜段落数量被改变（修前 ${beforeSegs.length} 段 vs 修后 ${afterSegs.length} 段）！反穿帮子 Agent 严禁合并、删减或拆分原有分镜段落`,
    )
  }

  const knownScenesNorm = new Set<string>()
  for (const s of afterSegs) {
    const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(s.prompt)?.[1]
    if (line) {
      for (const m of line.matchAll(MENTION_RE)) knownScenesNorm.add(normGateSceneKey(m[1]!))
    }
  }

  let verifiedDialogueLines = 0
  const gateErrors: string[] = []

  for (let i = 0; i < afterSegs.length; i++) {
    const bSeg = beforeSegs[i]!
    const aSeg = afterSegs[i]!
    const label = `第 ${i + 1} 段（${aSeg.title}）`

    const { dialogueCount } = assertZeroDialogueMutationBetweenPrompts(bSeg.prompt, aSeg.prompt, label)
    verifiedDialogueLines += dialogueCount

    // Plot structure lock: cannot collapse plot beats or drop declared main characters of the segment
    const bPlotShots = countNonTailPlotShots(bSeg.prompt)
    const aPlotShots = countNonTailPlotShots(aSeg.prompt)
    if (bPlotShots >= 2 && aPlotShots < bPlotShots) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 原有剧情镜头被删减合并（修前 ${bPlotShots} 个剧情镜 -> 修后 ${aPlotShots} 个剧情镜），反穿帮严禁删减剧情动作节拍`,
      )
    }

    const bChars = extractDeclaredCharacterSet(bSeg.prompt)
    const aChars = extractDeclaredCharacterSet(aSeg.prompt)
    for (const c of bChars) {
      if (!aChars.has(c)) {
        throw new Error(`[剧情/台词保护锁拦截] ${label} 原有出场人物「${c}」在修穿帮后被删掉，严禁删改出场角色`)
      }
    }

    const shots = parseStoryboardShotSlices(aSeg.prompt)
    gateErrors.push(...validateSegmentSpatialBlocking({ segLabel: label, prompt: aSeg.prompt, shots }))
    const nextSeg = i + 1 < afterSegs.length ? afterSegs[i + 1] : undefined
    gateErrors.push(...validateSameSceneTailRuleBetweenSegments({
      curLabel: label,
      curDuration: aSeg.duration,
      curPrompt: aSeg.prompt,
      nextLabel: nextSeg ? `第 ${i + 2} 段` : undefined,
      nextPrompt: nextSeg?.prompt,
      knownScenesNorm,
    }))
  }

  if (gateErrors.length > 0) {
    throw new Error(`修穿帮后分镜仍未通过空间站位与末 1 秒连戏硬门禁（共 ${gateErrors.length} 处）：\n- ${gateErrors.join('\n- ')}`)
  }

  return {
    ok: true,
    segmentCount: afterSegs.length,
    verifiedDialogueLines,
    beforePath: absBefore,
    afterPath: absAfter,
  }
}
