import { validateTailShotFollowsPrevBlocking } from './pack-spatial-blocking-gate.js'

export interface SegmentSceneSpanInfo {
  openingScene: string
  endingScene: string
  characters: string[]
}

export interface ParsedShotSlice {
  header: string
  body: string
  durationSec: number | null
  endSec: number | null
}

const TIME_SKIP_TAIL_RE = /(?:黑屏转场|淡入黑屏|黑屏淡出|渐黑收尾|数日后|三天后|次日清晨|次日一早|几个时辰后|多年后|回忆结束)/u
const TIME_SKIP_HEAD_RE = /^(?:【[^】]{0,20}】|\s)*(?:数日后|三天后|次日|几个时辰后|翌日|半月后|回忆起)/u
export const TAIL_PANORAMIC_CUE_RE = /正面全景|俯视全景|微俯视全景|高机位全景|同轴全景|同侧全景|全景站位|全景定格|全景收尾|大景站位|中全景定格|站位俯视|垂直俯拍|垂直俯视/u
const MECHANICAL_TAIL_ANCHOR_RE = /全景站位|全景定格|全景收尾|大景站位|同轴全景定格|承接上镜末态|站位尾帧|尾帧锚点|尾帧定格|供下一段截取/u

export function normGateSceneKey(raw: string): string {
  return String(raw || '')
    .replace(/^@+/u, '')
    .replace(/\*\*/gu, '')
    .trim()
    .normalize('NFKC')
    .replace(/[\s\-－＿·・]+/gu, '_')
    .toLowerCase()
}

export function parseStoryboardShotSlices(prompt: string): ParsedShotSlice[] {
  const text = String(prompt || '').trim()
  if (!text) return []
  const shotHeaderRe = /^(?:[-*+]\s*)?\*{0,2}(?:\[镜头\s*\d+\][^\n]*|镜头\s*\d+\s*[（(【\[][^\n]+|\[\d{1,2}:\d{2}(?:\.\d+)?\s*[-–~]\s*\d{1,2}:\d{2}(?:\.\d+)?\][^\n]*|\[\d+(?:\.\d+)?s?\s*[-–~]\s*\d+(?:\.\d+)?s\][^\n]*|Shot\s*\d+\b[^\n]*)/gimu
  const matches = [...text.matchAll(shotHeaderRe)]
  if (matches.length === 0) return []

  return matches.map((m, idx) => {
    const startIdx = m.index!
    const endIdx = idx + 1 < matches.length ? matches[idx + 1]!.index! : text.length
    const header = m[0]!.trim()
    const body = text.slice(startIdx, endIdx).trim()

    let durationSec: number | null = null
    let endSec: number | null = null

    const pipeFmt = /(\d+(?:\.\d+)?)\s*[–\-~]\s*(\d+(?:\.\d+)?)s?\s*[｜|]\s*(\d+(?:\.\d+)?)s/iu.exec(header)
    if (pipeFmt) {
      endSec = Number.parseFloat(pipeFmt[2]!)
      durationSec = Number.parseFloat(pipeFmt[3]!)
    } else {
      const rangeSec = /(\d+(?:\.\d+)?)s?\s*[–\-~至到]\s*(\d+(?:\.\d+)?)s/iu.exec(header)
      if (rangeSec) {
        const s = Number.parseFloat(rangeSec[1]!)
        const e = Number.parseFloat(rangeSec[2]!)
        if (e >= s) {
          endSec = e
          durationSec = Number((e - s).toFixed(3))
        }
      } else {
        const mmss = /\[(\d{1,2}):(\d{2}(?:\.\d+)?)\s*[-–~]\s*(\d{1,2}):(\d{2}(?:\.\d+)?)\]/u.exec(header)
        if (mmss) {
          const s = Number.parseInt(mmss[1]!, 10) * 60 + Number.parseFloat(mmss[2]!)
          const e = Number.parseInt(mmss[3]!, 10) * 60 + Number.parseFloat(mmss[4]!)
          if (e >= s) {
            endSec = e
            durationSec = Number((e - s).toFixed(3))
          }
        }
      }
    }

    return { header, body, durationSec, endSec }
  })
}

function looksLikeSceneToken(token: string, knownScenesNorm: ReadonlySet<string>): boolean {
  const k = normGateSceneKey(token)
  if (knownScenesNorm.has(k)) return true
  return /(?:_(?:室内|室外|院内|院外|门外|内景|外景|日|夜|白天|清晨|黄昏|傍晚)|(?:牢房|走廊|院落|小院|卧房|杂物房|大殿|书房|客栈|街道|山林|渡口|广场|厨房|偏殿|密室))$/u.test(token)
}

export function extractSegmentSceneSpan(
  prompt: string,
  knownScenesNorm: ReadonlySet<string>,
): SegmentSceneSpanInfo {
  const text = String(prompt || '').trim()
  const mentionRe = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu

  const sceneLine = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景锚点|场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(text)?.[1]
  let openingScene = ''
  let endingScene = ''

  if (sceneLine) {
    const lineTokens = [...sceneLine.matchAll(mentionRe)].map(m => m[1]!.trim()).filter(Boolean)
    if (lineTokens.length === 1) {
      openingScene = lineTokens[0]!
      endingScene = lineTokens[0]!
    } else if (lineTokens.length >= 2) {
      openingScene = lineTokens[0]!
      endingScene = lineTokens[lineTokens.length - 1]!
    } else {
      const plainParts = sceneLine
        .split(/[；;→]|->|切入|切换至|切换到|转入/u)
        .map(s => s.replace(/[（(][^）)]*[）)]/gu, '').replace(/^@+/u, '').trim())
        .filter(Boolean)
      if (plainParts.length > 0) {
        openingScene = plainParts[0]!
        endingScene = plainParts[plainParts.length - 1]!
      }
    }
  }

  const shots = parseStoryboardShotSlices(text)
  if (shots.length > 0) {
    const shotSceneMentions: Array<{ shotIdx: number; scene: string }> = []
    shots.forEach((shot, sIdx) => {
      for (const m of shot.body.matchAll(mentionRe)) {
        const tok = m[1]!.trim()
        if (looksLikeSceneToken(tok, knownScenesNorm)) {
          shotSceneMentions.push({ shotIdx: sIdx, scene: tok })
        }
      }
    })
    if (shotSceneMentions.length > 0) {
      if (!openingScene) openingScene = shotSceneMentions[0]!.scene
      for (let i = shotSceneMentions.length - 1; i >= 0; i--) {
        const cand = shotSceneMentions[i]!
        const shotBody = shots[cand.shotIdx]!.body
        const idx = shotBody.lastIndexOf(`@${cand.scene}`)
        const before = idx >= 0 ? shotBody.slice(Math.max(0, idx - 10), idx) : ''
        if (!/(?:严禁出现|禁止出现|不出现|不含)\s*$/u.test(before)) {
          if (!endingScene || (openingScene && normGateSceneKey(cand.scene) !== normGateSceneKey(openingScene) && sceneLine?.includes(cand.scene))) {
            endingScene = cand.scene
          }
          break
        }
      }
    }
  }

  if (!openingScene || !endingScene) {
    const allScenes = [...text.matchAll(mentionRe)]
      .map(m => m[1]!.trim())
      .filter(tok => looksLikeSceneToken(tok, knownScenesNorm))
    if (allScenes.length > 0) {
      if (!openingScene) openingScene = allScenes[0]!
      if (!endingScene) endingScene = allScenes[allScenes.length - 1]!
    }
  }

  const charLine = /^[ \t]*\*{0,2}[【\[]?(?:人物锚点|人物)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(text)?.[1]
  const characters = charLine
    ? [...charLine.matchAll(mentionRe)].map(m => m[1]!.trim())
    : []

  return { openingScene, endingScene, characters }
}

function lastShotHasSpokenDialogue(shotBody: string): boolean {
  if (/【台词】[：:]\s*无[。.]?/u.test(shotBody)) return false
  if (/【台词】[：:]\s*(?!无)\S+/u.test(shotBody)) return true
  if (/【配音指令】[：:]\s*(?!无)\S+/u.test(shotBody)) return true
  return false
}

export function validateSameSceneTailRuleBetweenSegments(params: {
  curLabel: string
  curDuration: number
  curPrompt: string
  nextLabel?: string
  nextPrompt?: string
  nextEpisodeOpeningScene?: string
  knownScenesNorm: ReadonlySet<string>
}): string[] {
  const errors: string[] = []
  const curSpan = extractSegmentSceneSpan(params.curPrompt, params.knownScenesNorm)
  if (!curSpan.endingScene) return errors

  let nextOpeningScene = ''
  let hasDiscontinuityJump = TIME_SKIP_TAIL_RE.test(params.curPrompt.slice(-300))

  if (params.nextPrompt) {
    const nextSpan = extractSegmentSceneSpan(params.nextPrompt, params.knownScenesNorm)
    nextOpeningScene = nextSpan.openingScene
    if (TIME_SKIP_HEAD_RE.test(params.nextPrompt.slice(0, 260))) {
      hasDiscontinuityJump = true
    }
  } else if (params.nextEpisodeOpeningScene) {
    nextOpeningScene = params.nextEpisodeOpeningScene
  }

  const sameBoundaryScene = Boolean(
    nextOpeningScene && normGateSceneKey(curSpan.endingScene) === normGateSceneKey(nextOpeningScene),
  )
  const requiresTail1s = sameBoundaryScene && !hasDiscontinuityJump

  const shots = parseStoryboardShotSlices(params.curPrompt)
  if (shots.length === 0) return errors
  const lastShot = shots[shots.length - 1]!

  if (requiresTail1s) {
    if (params.curDuration > 30.005 || (lastShot.endSec !== null && lastShot.endSec > 30.005)) {
      errors.push(
        `${params.curLabel} 与 ${params.nextLabel || '下一段'} 在同场景「@${curSpan.endingScene}」连戏：段尾 1 秒全景站位镜头必须包含在 ≤ 30 秒总时长内，当前超出 30 秒上限`,
      )
    }
    if (/淡入黑屏|黑屏淡出|渐黑/u.test(lastShot.body)) {
      errors.push(
        `${params.curLabel} 结尾场景为「@${curSpan.endingScene}」，${params.nextLabel || '下一段'}开场同为「@${nextOpeningScene}」连戏，最后一镜严禁黑屏淡出`,
      )
    }
    if (!TAIL_PANORAMIC_CUE_RE.test(lastShot.body)) {
      errors.push(
        `${params.curLabel} 结尾场景为「@${curSpan.endingScene}」，${params.nextLabel || '下一段'}开场同为「@${nextOpeningScene}」连续有戏：最后一镜必须单拆为约 1 秒（0.8–1.5s）无台词的「正面全景/微俯视全景」站位镜头，供下一段截取尾帧连戏`,
      )
      return errors
    }
    if (lastShot.durationSec !== null && (lastShot.durationSec < 0.75 || lastShot.durationSec > 1.55)) {
      errors.push(
        `${params.curLabel} 同场景连戏「@${curSpan.endingScene}」的最后一个全景站位尾镜时长须为约 1 秒（0.8–1.5s 独立镜头），当前最后一镜为 ${lastShot.durationSec}s（严禁把尾帧站位混进前一个长镜头里）`,
      )
    }
    if (lastShotHasSpokenDialogue(lastShot.body)) {
      errors.push(
        `${params.curLabel} 同场景连戏「@${curSpan.endingScene}」的最后 1 秒全景站位尾镜必须保持无声（「【台词】：无。」），防止截取尾帧时人物张嘴半截`,
      )
    }
    if (errors.length === 0) {
      errors.push(...validateTailShotFollowsPrevBlocking({
        curLabel: params.curLabel,
        curPrompt: params.curPrompt,
        curSpan,
        shots,
        nextLabel: params.nextLabel,
        nextPrompt: params.nextPrompt,
      }))
    }
  } else {
    const isShortTail = lastShot.durationSec !== null && lastShot.durationSec >= 0.75 && lastShot.durationSec <= 1.55
    const isSilent = !lastShotHasSpokenDialogue(lastShot.body)
    if (shots.length >= 2 && isShortTail && isSilent && MECHANICAL_TAIL_ANCHOR_RE.test(lastShot.body)) {
      const targetDesc = nextOpeningScene
        ? `下一段开场已切换至「@${nextOpeningScene}」（与本段结尾「@${curSpan.endingScene}」非同场景连戏）`
        : `后续无同场景「@${curSpan.endingScene}」连戏片段`
      errors.push(
        `${params.curLabel} ${targetDesc}，不需要最后 1 秒全景站位尾帧！请删除末尾机械硬塞的 ${lastShot.durationSec}s 全景站位/定格尾镜，改为正常剧情动作或情绪卡点收尾`,
      )
    }
  }

  return errors
}
