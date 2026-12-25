import {
  normGateSceneKey,
  parseStoryboardShotSlices,
  type ParsedShotSlice,
  type SegmentSceneSpanInfo,
} from './pack-tail-continuity-gate.js'

const MENTION_RE = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu

export const EXPLICIT_SPATIAL_HEADER_RE =
  /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:空间站位(?:基准)?|空间与站位(?:基准)?|站位基准|空间锚点|空间调度(?:基准)?|轴线与站位)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu

export const SPATIAL_COORDINATE_CUE_RE =
  /(?:画左|画右|画面左|画面右|画中|左前|右前|左后|右后|左侧|右侧|左方|右方|左肩|右肩|左手|右手|正中|中央|中轴|深处|近端|远端|内侧|外侧|东侧|西侧|南侧|北侧|正北|正南|正东|正西|左后角|右后角|左前角|右前角|门口|门边|门内|门外|门侧|门缝|窗前|窗边|窗下|桌旁|桌前|桌左|桌右|案前|案旁|床前|床畔|床侧|榻边|榻前|刑架|水缸|木箱|柜旁|墙边|墙角|角落|前景|背景|180\s*[°度]|同轴|机位位于)/u

const RELATIVE_PAIR_CUE_RE =
  /(?:画左|画右|左侧|右侧|左前|右前|左后|右后|前景|背景|深处|对面|相对|对视|过肩|左后肩|右后肩|身旁|身侧|身前|身后|一左一右|近处)/u

const PROP_PLACEMENT_CUE_RE =
  /(?:左手|右手|双手|手持|提着|端着|握着|握稳|攥着|攥紧|举高|举着|抱着|佩戴|腰间|怀中|置于|轻置|放在|放下|摆在|搁在|立于|落在|插在|挂在|地面|地上|青砖|桌上|木桌|案上|箱内|木箱|架上|床头|榻上|墙角|水缸|手边|身旁)/u

// Forbidden vague blocking phrases from 《AI视频人物站位与空间调度 Skill》 Section 一
const VAGUE_BLOCKING_CLICHE_RE =
  /(?:(?:两个人|两人|二人|几个人|几人|众人)站在一起|一个人站在旁边|几个人面对面|(?:人物|主角)站在房间中央|(?:两个人|两人)进行交谈)/u

const TAIL_INHERIT_STATE_RE =
  /(?:承接上镜|承接前镜|延续上镜|保持上镜|维持上镜|上镜末态|前镜末态|原位|原姿|原处|原地|保持原|维持原|仍立于|仍站在|仍立在|仍位于|仍处于|仍半跪|仍跪|仍半蹲|仍蹲|仍端坐|仍跌坐|仍坐|仍躺|仍卧|仍趴|仍倚|仍受缚|仍被铁链|仍锁在|仍持|仍提|仍端|仍握|仍攥|仍置|零走动|不移位|无位移)/u

const AXIS_FLIP_RE = /(?:反打|对侧机位|背面机位|越轴|180\s*[°度]\s*反转)/gu
const NON_STANDING_POSTURE_RE = /(?:半跪|跪地|跪在|跪于|双膝跪|半蹲|蹲在|蹲于|蹲下|蹲身|跌坐|端坐|坐在|坐于|盘坐|瘫坐|躺在|躺于|卧在|趴在|倒地|伏地|蜷缩)/u
const RISE_UP_ACTION_RE = /(?:起身|站起|直起身|立起|站回)/u
const EXPLICIT_UPRIGHT_CLAIM_RE = /(?:站立|站在|立于|立在|相对而立|并肩而立|并肩站立|挺立|伫立)/u
const EXIT_SCENE_ACTION_RE = /(?:步出|走出|跨出|跑出|逃出|冲出|离开|退下|退去|消失在门外)/u

function extractHeaderMentions(prompt: string, labelPattern: string): string[] {
  const re = new RegExp(`^[ \\t]*(?:[-*+][ \\t]+)?\\*{0,2}[【\\[]?(?:${labelPattern})[】\\]]?\\*{0,2}[ \\t]*[：:][ \\t]*(.+)$`, 'mu')
  const line = re.exec(prompt)?.[1]?.trim()
  if (!line || /^(?:无|暂无|空)$/u.test(line)) return []
  return [...line.matchAll(MENTION_RE)].map(m => m[1]!.trim()).filter(Boolean)
}

function hasUnnegatedAxisFlip(text: string): string | null {
  for (const m of text.matchAll(AXIS_FLIP_RE)) {
    const idx = m.index ?? 0
    const before = text.slice(Math.max(0, idx - 10), idx)
    if (/(?:不|禁|严禁|勿|无|非|未|零|避免)\s*$/u.test(before)) continue
    return m[0]!
  }
  return null
}

function containsAssetMention(text: string, rawAssetName: string): boolean {
  const target = normGateSceneKey(rawAssetName)
  if (!target) return false
  for (const m of text.matchAll(MENTION_RE)) {
    const tok = normGateSceneKey(m[1]!)
    if (tok === target || tok.startsWith(target)) return true
  }
  return false
}

function extractAttributedClausesByCharacter(
  text: string,
  knownCharacters: readonly string[],
): Map<string, string[]> {
  const byNorm = new Map<string, string>()
  for (const c of knownCharacters) {
    const k = normGateSceneKey(c)
    if (k && !byNorm.has(k)) byNorm.set(k, k)
  }
  const result = new Map<string, string[]>()
  for (const k of byNorm.keys()) result.set(k, [])
  if (byNorm.size === 0) return result

  const sortedKeys = [...byNorm.keys()].sort((a, b) => b.length - a.length)
  const matchKnownChar = (rawTok: string): string | null => {
    const nk = normGateSceneKey(rawTok)
    if (byNorm.has(nk)) return nk
    return sortedKeys.find(k => nk.startsWith(k)) ?? null
  }

  for (const sentence of text.split(/[。！？；;\n]/u)) {
    let activeSubject: string | null = null
    for (const rawClause of sentence.split(/[，,]/u)) {
      const clause = rawClause.trim()
      if (!clause) continue

      let clauseSubject: string | null = null
      for (const m of clause.matchAll(MENTION_RE)) {
        const matchedKey = matchKnownChar(m[1]!)
        if (!matchedKey) continue
        const idx = m.index ?? 0
        const before = clause.slice(Math.max(0, idx - 6), idx)
        // Skip prepositional object mentions such as "在 @十七 身前" / "望向 @十七"
        if (/(?:在|于|朝|向|距|离|对|替|给|帮|被|把|将)\s*$/u.test(before)) continue
        clauseSubject = matchedKey
        break
      }

      const effectiveSubject = clauseSubject ?? activeSubject
      if (clauseSubject) activeSubject = clauseSubject
      if (effectiveSubject) {
        result.get(effectiveSubject)!.push(clause)
      }
    }
  }

  return result
}

export function validateSegmentSpatialBlocking(params: {
  segLabel: string
  prompt: string
  shots: readonly ParsedShotSlice[]
  checkSpatialAnchor?: boolean
  checkVagueCliche?: boolean
}): string[] {
  const errors: string[] = []
  const { segLabel, prompt, shots } = params
  if (params.checkVagueCliche !== false) {
    const vagueHit = VAGUE_BLOCKING_CLICHE_RE.exec(prompt)
    if (vagueHit) {
      errors.push(
        `${segLabel} 出现了空间调度禁用模糊描述「${vagueHit[0]}」（违反《AI视频人物站位与空间调度 Skill》第一章），必须替换为明确的空间坐标、人物间距、身体/头部/视线朝向与姿态`,
      )
    }
  }
  if (params.checkSpatialAnchor === false) return errors
  if (shots.length === 0 && prompt.length < 100) return errors

  const hasSpatialHeader = EXPLICIT_SPATIAL_HEADER_RE.test(prompt)

  const firstShotIdx = shots.length > 0 ? prompt.indexOf(shots[0]!.header) : -1
  const headerAndEarlyShots = firstShotIdx >= 0
    ? `${prompt.slice(0, firstShotIdx)}\n${shots.slice(0, 2).map(s => s.body).join('\n')}`
    : prompt

  if (!hasSpatialHeader && !SPATIAL_COORDINATE_CUE_RE.test(headerAndEarlyShots)) {
    errors.push(
      `${segLabel} 缺少资产参考站位与空间坐标锚定（未写出「空间站位基准：...」，且开场镜头无画左/画右、场景参照物方位或 180° 机位侧描述），模型生视频会自由乱排站位！请对照场景资产补齐空间站位基准`,
    )
  }

  const declaredChars = extractHeaderMentions(prompt, '人物|角色')
  if (declaredChars.length >= 2 && !hasSpatialHeader && !RELATIVE_PAIR_CUE_RE.test(prompt)) {
    errors.push(
      `${segLabel} 同段出场 ${declaredChars.length} 名人物（${declaredChars.slice(0, 3).map(c => `@${c}`).join('、')}），但未交代多人相对空间站位（如画左/画右、前景/深处或相对场景参照物方位）`,
    )
  }

  const declaredProps = extractHeaderMentions(prompt, '道具')
  if (declaredProps.length > 0) {
    const spatialHeaderLine = EXPLICIT_SPATIAL_HEADER_RE.exec(prompt)?.[1] || ''
    const bodyWithoutPropHeader = `${spatialHeaderLine}\n${shots.length > 0 ? shots.map(s => s.body).join('\n') : prompt.replace(/^[ \t]*\*{0,2}[【\[]?道具[】\]]?\*{0,2}[ \t]*[：:].*$/gmu, '')}`
    for (const prop of declaredProps) {
      if (!containsAssetMention(bodyWithoutPropHeader, prop)) {
        errors.push(`${segLabel} 头部声明了道具「@${prop}」，但空间站位基准与各镜头正文中均未交代「@${prop}」的持握归属或放置坐标`)
      }
    }
    if (!PROP_PLACEMENT_CUE_RE.test(bodyWithoutPropHeader)) {
      errors.push(
        `${segLabel} 声明了道具（${declaredProps.map(p => `@${p}`).join('、')}），但未写明由谁左/右手持握或置于场景具体何处，极易导致道具随机漂移`,
      )
    }
  }

  return errors
}

export function validateTailShotFollowsPrevBlocking(params: {
  curLabel: string
  curPrompt: string
  curSpan: SegmentSceneSpanInfo
  shots: readonly ParsedShotSlice[]
  nextLabel?: string
  nextPrompt?: string
}): string[] {
  const errors: string[] = []
  const { curLabel, curPrompt, curSpan, shots } = params
  if (shots.length < 2) return errors

  const prevShot = shots[shots.length - 2]!
  const lastShot = shots[shots.length - 1]!

  // 1) Forbid axis flip / reverse angle on the 1-second tail panoramic shot
  const flipHit = hasUnnegatedAxisFlip(lastShot.body)
  if (flipHit) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜严禁切换反打或越轴机位（检测到「${flipHit}」），必须与上一镜保持同一 180° 轴线侧同轴拉/切全景，否则画左画右会瞬间对调`,
    )
  }

  // 2) Require explicit inheritance of previous shot end-state + concrete spatial anchor
  if (!TAIL_INHERIT_STATE_RE.test(lastShot.body)) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜未显式锁死上一镜末态（缺少「承接上镜末态 / 仍保持原位原姿」等延续锚定），视频模型会在最后 1 秒重新排站位！请写明【承接上镜末态】并逐一固定在场人物与道具在上一镜结束瞬间的原位置与原姿态`,
    )
    return errors
  }
  if (!SPATIAL_COORDINATE_CUE_RE.test(lastShot.body)) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜缺少具体空间参照物或画左/画右坐标，请写清人物与道具相对「@${curSpan.endingScene}」固定陈设的方位`,
    )
  }

  const prevAttr = extractAttributedClausesByCharacter(prevShot.body, curSpan.characters)
  const lastAttr = extractAttributedClausesByCharacter(lastShot.body, curSpan.characters)

  // 3) Check in-scene character presence continuity between prevShot and lastShot
  if (curSpan.characters.length > 0) {
    const priorShotsText = shots.slice(0, -1).map(s => s.body).join('\n')
    for (const charName of curSpan.characters) {
      const charKey = normGateSceneKey(charName)
      const inPrev = containsAssetMention(prevShot.body, charName)
      const inLast = containsAssetMention(lastShot.body, charName)
      const inAnyPrior = containsAssetMention(priorShotsText, charName)

      if (!inAnyPrior && inLast) {
        errors.push(
          `${curLabel} 最后 1 秒全景尾镜凭空出现了前序镜头未登场的「@${charName}」，尾镜只能定格前序已在场人物`,
        )
      } else if (inPrev && !inLast) {
        const charPrevClauses = (prevAttr.get(charKey) ?? []).join('；')
        if (!EXIT_SCENE_ACTION_RE.test(charPrevClauses)) {
          errors.push(
            `${curLabel} 上一镜仍在场的「@${charName}」在最后 1 秒全景尾镜中未交代位置，会导致末秒人物蒸发或站位跳变`,
          )
        }
      }
    }
  }

  // 4) Prevent posture reset trap (e.g. crouching/kneeling/sitting in prevShot -> "站立/站在" in 1s tail shot)
  if (NON_STANDING_POSTURE_RE.test(prevShot.body) && !RISE_UP_ACTION_RE.test(prevShot.body) && !RISE_UP_ACTION_RE.test(lastShot.body)) {
    if (curSpan.characters.length >= 2) {
      for (const charName of curSpan.characters) {
        const charKey = normGateSceneKey(charName)
        const prevClauses = (prevAttr.get(charKey) ?? []).join('；')
        if (!prevClauses || !NON_STANDING_POSTURE_RE.test(prevClauses) || RISE_UP_ACTION_RE.test(prevClauses)) continue
        const lastClauses = (lastAttr.get(charKey) ?? []).join('；')
        if (lastClauses && EXPLICIT_UPRIGHT_CLAIM_RE.test(lastClauses)) {
          errors.push(
            `${curLabel} 末秒姿态突变穿帮：「@${charName}」在上一镜处于非站立姿态（蹲/跪/坐/卧且未起身），但最后 1 秒尾镜却写成了站立态，会导致末秒人物突然弹起！请保持原姿定格`,
          )
        }
      }
    } else if (EXPLICIT_UPRIGHT_CLAIM_RE.test(lastShot.body) || !NON_STANDING_POSTURE_RE.test(lastShot.body)) {
      errors.push(
        `${curLabel} 末秒姿态突变穿帮：上一镜人物处于蹲/跪/坐/卧等非站立姿态且未起身，但最后 1 秒全景尾镜未保留该姿态（或误写为站立/站在），会导致最后一秒人物突然弹起变站位`,
      )
    }
  }

  // 5) Prevent placed-down prop from teleporting back into hands in the last 1 second
  const declaredProps = extractHeaderMentions(curPrompt, '道具')
  for (const prop of declaredProps) {
    let lastPropShotBody = ''
    for (let i = shots.length - 2; i >= 0; i--) {
      if (containsAssetMention(shots[i]!.body, prop)) {
        lastPropShotBody = shots[i]!.body
        break
      }
    }
    if (!lastPropShotBody) continue
    const placedDown = /(?:置于|轻置|放在|放下|搁在|摆在)/u.test(lastPropShotBody) && !/(?:提起|拿起|端起|拾起|抓起)/u.test(lastPropShotBody)
    if (placedDown) {
      const propLastClauses = lastShot.body
        .split(/[，,。；;\n]/u)
        .filter(c => containsAssetMention(c, prop))
        .join('；')
      if (/(?:手持|提着|端着|握着|举着|左手持|右手持|左手提|右手提)/u.test(propLastClauses)) {
        errors.push(
          `${curLabel} 末秒道具位置跳变：道具「@${prop}」在前序镜头已放下且未重新拿起，但最后 1 秒尾镜却写成了手持/提着，请改为仍置于原落点`,
        )
      }
    }
  }

  // 6) Cross-segment handoff: same-scene next segment Shot 1 must not jump upright without a rising action
  if (params.nextPrompt) {
    const nextShots = parseStoryboardShotSlices(params.nextPrompt)
    if (nextShots.length > 0) {
      const nextShot1 = nextShots[0]!.body
      const allNonStandingInTail = NON_STANDING_POSTURE_RE.test(lastShot.body) && !EXPLICIT_UPRIGHT_CLAIM_RE.test(lastShot.body)
      if (allNonStandingInTail && EXPLICIT_UPRIGHT_CLAIM_RE.test(nextShot1) && !RISE_UP_ACTION_RE.test(nextShot1)) {
        errors.push(
          `跨段首尾站位穿帮：${curLabel} 最后 1 秒尾镜人物仍处于蹲/跪/坐/卧态，但 ${params.nextLabel || '下一段'} 第 1 镜未写「起身」过渡就直接写成站立态，会导致两段衔接处瞬移`,
        )
      }
    }
  }

  return errors
}
