// ============================================================================
// 阶段 3（female-storyboard-pack 女频专属）：14 重分镜质检阈值、违禁词与心动特写门禁
// 可直接在短剧工坊修改下方语速上限、镜头密度或词表，并通过 push-skill 实时同步网页
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'

export const SKILL_PROFILE = 'female'
export const GATE_COUNT = 14
export const DEFAULT_MAX_SPEED = 6.05 // 台词每秒字数硬上限（字/秒）
export const MIN_SLOW_SPEECH_WARN = 3.8 // 女频过慢拖沓提示阈值（字/秒）
export const MIN_ACTION_CHARS = 28 // 【极速动势与拆招】最少字数防敷衍阈值
export const MIN_SHOTS_FOR_18S_SEG = 5 // >=18 秒片段最少镜头数防偷懒阈值
export const MIN_ENDING_HOLD_SEC = 0.49 // 段尾画面在最后一句声音结束后的最小留白秒数
export const MAX_SILENT_RATIO_PCT = 15.0 // 整集纯无声镜头时长占比预警阈值（%）
export const MAX_SEGMENT_ASSETS = 30 // 单段最多引用 @资产 数量（Seedance 2.5 上限）

export const QUALITY_SIG = '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质'

export const IMPACT_SIGNATURES = {
  轻碰撞: '黑白红高反差漫画冲击帧+0.05s Hitstop打击顿帧',
  重碰撞: '高反差黑白猩红放射冲击帧+0.1s强打击顿帧',
  大招爆发: '全屏黑白红硬派漫改冲击帧+高密放射状黑白速度线+0.15s极限Hitstop顿帧定格',
}

export const REQUIRED_SHOT_FIELDS = [
  '【复合运镜】：',
  '【极速动势与拆招】：',
  '【锚定特效与碰撞】：',
  '【环境反馈】：',
  '【音效】：',
  '【台词】：',
  '【信息音频】：',
]

export const MENTION_TOKEN_RE = /@([^\s，。、；：！？（）()【】「」｜·\n]+)/gu

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function extractMentionTokens(text) {
  const out = []
  for (const m of String(text || '').matchAll(MENTION_TOKEN_RE)) {
    if (m[1]) out.push(m[1])
  }
  return out
}

export function stripQuotedDialogue(ln) {
  if (ln.startsWith('【台词】：') || ln.startsWith('【信息音频】：')) {
    return ln.replace(/「.+」(?=｜|$)/gu, '')
  }
  return ln
}

export function normalizeQualityText(s) {
  return String(s || '').replace(/\*\*|\s+/gu, '')
}

export function deriveQualitySignature(styleProfile) {
  if (!styleProfile || typeof styleProfile !== 'object') return null
  if (typeof styleProfile.qualitySignature === 'string' && styleProfile.qualitySignature.trim()) {
    return styleProfile.qualitySignature.trim()
  }
  const header = normalizeQualityText(String(styleProfile.qualityHeader ?? ''))
  if (!header || header.startsWith('（沿用当前套装')) return null
  const first = header.split(/[，,]/u)[0] ?? ''
  return first.length >= 8 ? first : header.slice(0, 30)
}

export function checkGate1ZeroMarkdown(body, axisNotes) {
  const errors = []
  const mdChecks = [
    ['bold **', /\*\*/gmu],
    ['heading #', /^#{1,6}\s/gmu],
    ['codeblock ```', /```/gmu],
    ['backtick `', /`/gmu],
    ['bullet - ', /^- /gmu],
    ['quote > ', /^> /gmu],
  ]
  for (const [label, pat] of mdChecks) {
    const hits = [...body.matchAll(pat)]
    if (hits.length > 0) errors.push(`[Gate1-Markdown] Found ${hits.length} '${label}' violation(s) in draft.`)
    if (axisNotes && [...axisNotes.matchAll(pat)].length > 0) {
      errors.push(`[Gate1-Markdown] Found '${label}' in axis-notes file.`)
    }
  }
  return errors
}

const EYE_TEAR_GLOW_RE = /眼底血丝|眼中血丝|红血丝|眼眶泛红|眼眶发红|面部汗珠|晶莹汗珠|眼角生理泪光|眼角泪光|热泪盈眶|双目放光|瞳孔骤燃|眼中精光|眼睛一亮|眼底寒芒|瞳孔亮起|瞳孔反光/u

export function checkGate2ForbiddenVocab(body, activeStyleName, forbiddenStyleTerms) {
  const errors = []
  const lines = body.split(/\r?\n/u)
  lines.forEach((ln, idx) => {
    const lineNo = idx + 1
    const chk = stripQuotedDialogue(ln)
    if (/化作|化为|变成/u.test(chk)) errors.push(`[Gate2-EntityTransform] Line ${lineNo} has forbidden '化作/化为/变成': ${ln.slice(0, 90)}`)
    if (/男声|女声|音色/u.test(chk)) errors.push(`[Gate2-VoiceTag] Line ${lineNo} has forbidden voice label: ${ln.slice(0, 90)}`)
    if (/水墨飞白|泼墨|宣纸质感|雾山五行/u.test(chk)) errors.push(`[Gate2-InkStyle] Line ${lineNo} has forbidden ink-style term: ${ln.slice(0, 90)}`)
    if (/向前冲|向后退|面朝前方|面朝后方|向左躲|向右躲/u.test(chk)) errors.push(`[Gate2-RelativeDir] Line ${lineNo} has forbidden relative direction word: ${ln.slice(0, 90)}`)
    if (/(?<![自非])主角|对手/u.test(chk)) errors.push(`[Gate2-PronounAlias] Line ${lineNo} uses forbidden alias '主角/对手': ${ln.slice(0, 90)}`)
    const mEye = EYE_TEAR_GLOW_RE.exec(chk)
    if (mEye) errors.push(`[Gate2-EyeTearGlow] Line ${lineNo} has Seedance blood-tear/glow-eye trigger '${mEye[0]}': ${ln.slice(0, 90)}`)
    if (forbiddenStyleTerms.length > 0) {
      const posChk = chk.replace(/(?:不使用|严禁出现|禁用|禁止|绝不|无|零)[^，。；\n]{0,18}/gu, '')
      for (const term of forbiddenStyleTerms) {
        if (posChk.includes(term)) {
          errors.push(`[Gate2-StyleViolation] Line ${lineNo} violates locked style '${activeStyleName}' with forbidden term '${term}': ${ln.slice(0, 90)}`)
          break
        }
      }
    }
  })
  return errors
}

const VFX_FACE_LEAK_RE = /眼底|眼眶|血丝|红血丝|泪光|泪痕|泪水|汗珠|黑眼圈|疲惫神态|神态|表情|面色|脸色|苍白|发红|泛红|青筋|眼神光|瞳孔反光|眼角/u
const SILENT_MOUTH_RE = /沉声开口|张口喊|高声宣读|开口说道|低声说道|开口道|脱口而出|张嘴喊/u
const MOUTH_CLOSED_RE = /双唇紧闭|闭唇|紧闭双唇|不开口/u
const OS_OPEN_MOUTH_RE = /张了张嘴|嘴唇微颤|微张双唇|张口/u
const SFX_FAKE_RE = /补刀声|吐槽声|挑衅声|打脸声|震撼声/u
const SINGLE_LOOK_AT_RE = /(?:看向|望向|锁向|瞪向|扫向|盯向|转向|瞄向|瞥向|凝视|注视|朝向)[^，。；\n]{0,36}@([^\s，。、；：！？（）()【】「」｜·\n]+)/gu

export function checkShotCraftGates8And10And11(params) {
  const { snum, sn, sb, camTxt, actTxt, allowComicImpact, activeStyleName, charAssets, hasDlg, hasLiveDlg, hasOsDlg, hasInfo } = params
  const errors = []

  const mVfx = /^【锚定特效与碰撞】：([^\n]+)/mu.exec(sb)
  if (mVfx) {
    const vfxTxt = mVfx[1]
    if (!allowComicImpact) {
      if (/冲击帧\+|触发轻碰撞|触发重碰撞|触发大招/u.test(vfxTxt)) {
        errors.push(`[Gate8-LiveActionNoComicImpact] Seg ${snum} Shot ${sn}: locked style '${activeStyleName}' forbids comic impact frames; use real-camera shake/slow-mo/physical debris.`)
      }
    } else {
      if (vfxTxt.includes('触发轻碰撞') && !vfxTxt.includes(IMPACT_SIGNATURES.轻碰撞)) errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 轻碰撞 triggered without full mandatory parameters.`)
      if (vfxTxt.includes('触发重碰撞') && !vfxTxt.includes(IMPACT_SIGNATURES.重碰撞)) errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 重碰撞 triggered without full mandatory parameters.`)
      if (vfxTxt.includes('触发大招') && !vfxTxt.includes(IMPACT_SIGNATURES.大招爆发)) errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 大招爆发 triggered without full mandatory parameters.`)
    }
    const vfxLeak = VFX_FACE_LEAK_RE.exec(vfxTxt)
    if (vfxLeak) {
      errors.push(`[Gate11-VfxFaceLeak] Seg ${snum} Shot ${sn}: 【锚定特效与碰撞】 must only describe pure lighting/particles/combat impact, forbidden face/eye/expression term '${vfxLeak[0]}'.`)
    }
  }

  const mSfx = /^【音效】：([^\n]+)/mu.exec(sb)
  if (mSfx) {
    const sfxTxt = mSfx[1]
    if (/@[^\s，。、；：！？（）()【】「」｜·\n]+/u.test(sfxTxt)) errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 must not contain @asset tag: ${sfxTxt.slice(0, 80)}`)
    if (/[「」“”"]/u.test(sfxTxt)) errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 must not contain quotes: ${sfxTxt.slice(0, 80)}`)
    const mFake = SFX_FAKE_RE.exec(sfxTxt)
    if (mFake) errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 has non-physical term '${mFake[0]}'.`)
  }

  const shotHdrLine = sb.split(/\r?\n/u)[0] ?? ''
  const camScope = `${shotHdrLine} ${camTxt}`
  const isSingleClose = /单人|面部近景|特写|中近景|近景/u.test(camScope)
    && !/过肩|前景|双人|三人|多人|同框|全景|中景|对峙|群像|双主/u.test(camScope)

  if (isSingleClose && actTxt) {
    const camChars = extractMentionTokens(camTxt).filter(a => charAssets.has(a))
    const actChars = extractMentionTokens(actTxt).filter(a => charAssets.has(a))
    const primaryChar = camChars[0] ?? actChars[0] ?? null
    for (const mLook of actTxt.matchAll(SINGLE_LOOK_AT_RE)) {
      const targetA = mLook[1]
      if (charAssets.has(targetA) && targetA !== primaryChar) {
        errors.push(`[Gate11-SingleShotOffscreenLook] Seg ${snum} Shot ${sn}: single-subject shot must not reference off-screen '@${targetA}' via gaze/look; use camera-relative wording like '目光越过镜头左侧落向铁门方向'.`)
      }
    }
  }

  if (!hasDlg && !hasInfo) {
    const mSm = SILENT_MOUTH_RE.exec(actTxt)
    if (mSm) errors.push(`[Gate10-SilentMouth] Seg ${snum} Shot ${sn}: silent shot action contains speaking verb '${mSm[0]}'.`)
  } else if (!hasLiveDlg && (hasOsDlg || hasInfo)) {
    const shotHasChar = extractMentionTokens(`${camTxt} ${actTxt}`).some(a => charAssets.has(a))
    if (shotHasChar) {
      if (!MOUTH_CLOSED_RE.test(actTxt)) {
        errors.push(`[Gate10-OSMouthClosed] Seg ${snum} Shot ${sn}: OS/off-screen/info-audio shot with visible character must explicitly state '双唇紧闭不开口说话' in 【极速动势与拆招】.`)
      }
      const mOm = OS_OPEN_MOUTH_RE.exec(actTxt)
      if (mOm) errors.push(`[Gate10-OSMouthClosed] Seg ${snum} Shot ${sn}: OS/info-audio shot must not contain open-mouth phrase '${mOm[0]}'.`)
    }
  }

  return errors
}

// ----------------------------------------------------------------------------
// 女频专属门禁 Gate 13（心动触碰微表情特写）、Gate 14（机位相对坐标）、Gate 15（节奏预警）
// ----------------------------------------------------------------------------

const ROMANCE_TOUCH_RE = /指尖[^，。；\n]{0,6}(?:擦过|碰到|触到|相触|相碰|轻触|划过)|指腹[^，。；\n]{0,12}(?:落在|拭去|擦去|擦过|轻触|抚过)|不经意[^，。；\n]{0,8}(?:擦过|触碰|碰到|相触|相碰)|手背相碰|手指相触|掌心相贴|掌心[^，。；\n]{0,8}擦过|(?:擦去|拭去)[^，。；\n]{0,12}唇角|扶住[^，。；\n]{0,10}(?:腰|肩)|揽住[^，。；\n]{0,8}腰|(?:跌进|撞进|扑进|跌入)[^，。；\n]{0,10}怀|额头相抵|鼻尖几乎相触|呼吸交缠|四目相对/u
const ROMANCE_CLOSEUP_CAM_RE = /特写|大特写|微距|面部近景/u
const ROMANCE_REACTION_RE = /薄红|红晕|粉晕|绯色|耳尖|耳廓|耳根|睫毛|长睫|眼睫|目光怔|视线[^，。；\n]{0,6}(?:错开|移开|垂落|躲闪)|瞳孔微微|喉结|呼吸[^，。；\n]{0,4}(?:一滞|骤停|微促)|咬住下唇|轻咬下唇|唇角[^，。；\n]{0,8}(?:上扬|抿)/u
const ROMANCE_FORBIDDEN_RE = /满脸通红|面红耳赤|脸红得|涨红|红透|血红|通红|眼里有光|眼含星光|眸中星光|眸光潋滟|眼波流光/u

export function checkGate13RomanceCloseups(shotBlocks, snum) {
  const errs = []
  const parsed = []
  for (const sb of shotBlocks) {
    const ms = /^\[镜头(\d+)\]/u.exec(sb)
    if (!ms) continue
    const sn = Number.parseInt(ms[1], 10)
    const hdr = sb.split(/\r?\n/u)[0] ?? ''
    const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb)
    const mAct = /^【极速动势与拆招】：([^\n]+)/mu.exec(sb)
    const cam = `${hdr} ${mCam?.[1] ?? ''}`
    const act = mAct?.[1] ?? ''
    parsed.push({ sn, cam, act })
    const bad = ROMANCE_FORBIDDEN_RE.exec(act)
    if (bad) {
      errs.push(`[Gate13-RomanceOverdose] Seg ${snum} Shot ${sn}: '${bad[0]}' renders as heavy red/glowing eyes; use subtle wording like '两颊浮起极淡自然薄红 / 耳尖悄然泛起淡淡薄红 / 目光怔住半拍'.`)
    }
  }
  for (let idx = 0; idx < parsed.length; idx++) {
    const { sn, act } = parsed[idx]
    const mTouch = ROMANCE_TOUCH_RE.exec(act)
    if (!mTouch) continue
    const windowSlice = parsed.slice(idx, idx + 4)
    const hasReaction = windowSlice.some(s2 => ROMANCE_CLOSEUP_CAM_RE.test(s2.cam) && ROMANCE_REACTION_RE.test(s2.act))
    if (!hasReaction) {
      errs.push(`[Gate13-RomanceCloseup] Seg ${snum} Shot ${sn}: romantic touch '${mTouch[0]}' must be followed (same or next 3 shots) by a single-subject close-up reaction (脸颊薄红/耳尖薄红/睫毛轻颤/目光怔住/喉结滚动) in 【极速动势与拆招】.`)
    }
  }
  return errs
}

const SCREEN_BRACKET_RE = /【画面[^】\n]{1,6}】/gu
const SCREEN_PLAIN_RE = /画面(?:左侧|右侧|左边|右边|中左|中右)/gu
const CAM_FACING_RE = /朝向|面朝|正对|背对|对准/u

export function checkGate14CameraRelative(shotBlocks, snum) {
  const errors = []
  const warnings = []
  for (const sb of shotBlocks) {
    const ms = /^\[镜头(\d+)\]/u.exec(sb)
    if (!ms) continue
    const sn = Number.parseInt(ms[1], 10)
    for (const m of sb.matchAll(SCREEN_BRACKET_RE)) {
      errors.push(`[Gate14-ScreenCoord] Seg ${snum} Shot ${sn}: bracket screen coordinate '${m[0]}' causes flat PPT staging; describe positions relative to the camera and scene landmarks instead.`)
    }
    const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb)
    const cam = mCam?.[1] ?? ''
    if (cam && !(cam.includes('机位') && CAM_FACING_RE.test(cam))) {
      errors.push(`[Gate14-CameraAnchor] Seg ${snum} Shot ${sn}: 【复合运镜】 must open with a camera anchor ('机位位于<地标/某人身后>，离地约X米，朝向<地标>').`)
    }
    const plain = [...sb.matchAll(SCREEN_PLAIN_RE)].map(m => m[0])
    if (plain.length > 0) warnings.push(`[Gate14-ScreenWord] Seg ${snum} Shot ${sn}: uses '${plain[0]}' (${plain.length}x); prefer camera-relative wording.`)
  }
  if (shotBlocks.length > 0) {
    const last = shotBlocks[shotBlocks.length - 1]
    const ml = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)/u.exec(last)
    const silent = last.includes('【台词】：无。') && last.includes('【信息音频】：无。')
    if (ml && silent && Number.parseFloat(ml[4]) >= 1.8 && /僵立|对望|定格|空镜|环顾|伫立|静立|凝望/u.test(ml[5])) {
      warnings.push(`[Gate14-FillerShot] Seg ${snum} Shot ${ml[1]}: silent tail shot '${ml[5].trim()}' (${ml[4]}s) looks like filler; merge the ending hold into the last meaningful shot.`)
    }
  }
  return { errors, warnings }
}

const SLOW_WORD_RE = /缓缓|缓慢|慢慢|一点点|一点一点|渐渐|徐徐|悠悠|良久|久久/gu
const SLOWMO_OK_RE = /0\.[3-7]x|慢镜|升格|心动|心跳/u

export function checkGate15Pacing(shotBlocks, snum) {
  const warns = []
  let slowHits = 0
  for (const sb of shotBlocks) {
    const ml = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)/u.exec(sb)
    if (!ml) continue
    const sn = Number.parseInt(ml[1], 10)
    const du = Number.parseFloat(ml[4])
    const title = ml[5]
    const body = stripQuotedDialogue(
      sb.split(/\r?\n/u).filter(ln => ln.startsWith('【复合运镜】') || ln.startsWith('【极速动势与拆招】')).join('\n'),
    )
    const slowOk = SLOWMO_OK_RE.test(sb)
    if (!slowOk) slowHits += [...body.matchAll(SLOW_WORD_RE)].length
    if (du > 3.5 && !slowOk) warns.push(`[Gate15-LongShot] Seg ${snum} Shot ${sn}: '${title.trim()}' lasts ${du}s (>3.5s); split it or tighten to 1.8–3.2s.`)
  }
  const spans = []
  for (const sb of shotBlocks) {
    for (const m of sb.matchAll(/^【(?:台词|信息音频)】：([\d.]+)[–-]([\d.]+)s/gmu)) {
      spans.push([Number.parseFloat(m[1]), Number.parseFloat(m[2])])
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (let idx = 0; idx + 1 < spans.length; idx++) {
    const a2 = spans[idx][1]
    const b1 = spans[idx + 1][0]
    if (b1 - a2 > 1.0) {
      warns.push(`[Gate15-NarrationGap] Seg ${snum}: ${(b1 - a2).toFixed(1)}s silence between voice lines (${a2}s→${b1}s); keep OS/dialogue flowing like voice-over (gap ≤ 0.4s).`)
    }
  }
  if (slowHits >= 3) {
    warns.push(`[Gate15-SlowWords] Seg ${snum}: ${slowHits} slow-motion words (缓缓/慢慢/一点点/渐渐...) outside slow-mo shots; rewrite as brisk verbs.`)
  }
  return warns
}

function extractSegScenes(rawSeg) {
  const m = /^场景：([^\n]+)$/mu.exec(String(rawSeg || ''))
  if (!m) return []
  return extractMentionTokens(m[1])
}

function peekNextEpFirstScene(epNum, opts) {
  if (!opts || !Number.isFinite(epNum)) return null
  const nextPad = `ep${String(epNum + 1).padStart(3, '0')}`
  const candidates = []
  if (opts.outDir) candidates.push(path.join(path.resolve(opts.outDir), '_episodes_src', `${nextPad}.txt`))
  if (opts.scriptPath) {
    const dir = path.dirname(path.resolve(opts.scriptPath))
    candidates.push(path.join(dir, `${nextPad}.md`), path.join(dir, `${nextPad}.txt`))
  }
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue
    const txt = fs.readFileSync(fp, 'utf8')
    const m = /^\*{0,2}场景\*{0,2}[：:]\s*([^\r\n]+)/mu.exec(txt)
    if (m) return m[1].split(/[、，,→]|->/u)[0].replace(/^@+/u, '').trim() || null
  }
  return null
}

export function checkSameSceneTailPanoramicGate(shotBlocks, snum, ctx) {
  if (!ctx || !Array.isArray(ctx.rawSegs) || !shotBlocks.length) return []
  const curScenes = extractSegScenes(ctx.rawSegs[ctx.segIdx])
  const endingScene = curScenes.length ? curScenes[curScenes.length - 1] : null
  if (!endingScene) return []
  let nextOpeningScene = null
  if (ctx.segIdx + 1 < ctx.rawSegs.length) {
    const nextScenes = extractSegScenes(ctx.rawSegs[ctx.segIdx + 1])
    nextOpeningScene = nextScenes[0] ?? null
  } else {
    nextOpeningScene = peekNextEpFirstScene(ctx.epNum, ctx.opts)
  }
  if (!nextOpeningScene || endingScene !== nextOpeningScene) return []
  const lastShot = shotBlocks[shotBlocks.length - 1]
  const mShot = /^\[镜头\d+\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s/u.exec(lastShot)
  const endSec = mShot ? Number.parseFloat(mShot[2]) : null
  const durSec = mShot ? Number.parseFloat(mShot[3]) : null
  if (endSec !== null && endSec > 30.005) {
    return [`[Gate-SameSceneTailWide] Seg ${snum}: tail panoramic shot ends at ${endSec}s (> 30.0s hard cap); the 0.8–1.2s blocking window must fit inside <= 30.0s total duration.`]
  }
  if (/淡入黑屏|黑屏淡出|渐黑/u.test(lastShot)) {
    return [`[Gate-SameSceneTailWide] Seg ${snum}: next segment continues in '@${nextOpeningScene}', so final shot must not fade to black.`]
  }
  if (!/正面全景|俯视全景|微俯视全景|高机位全景|全景站位|全景定格|全景收尾/u.test(lastShot)) {
    return [`[Gate-SameSceneTailWide] Seg ${snum}: next segment opens in the same scene '@${nextOpeningScene}'; final shot must be a standalone 0.8–1.2s '正面全景' or '微俯视全景' spatial blocking shot for next-segment reference frame.`]
  }
  if (durSec !== null && (durSec < 0.79 || durSec > 1.21)) {
    return [`[Gate-SameSceneTailWide] Seg ${snum}: next segment opens in the same scene '@${nextOpeningScene}'; tail panoramic anchor must be a standalone final shot of 0.8–1.2s (got ${durSec}s; do not merge into the preceding dialogue/moving shot).`]
  }
  if (!(lastShot.includes('【台词】：无。') && lastShot.includes('【信息音频】：无。'))) {
    return [`[Gate-SameSceneTailWide] Seg ${snum}: next segment opens in the same scene '@${nextOpeningScene}'; standalone 0.8–1.2s tail panoramic shot must be silent ('【台词】：无。' and '【信息音频】：无。') so the final frame stays clean and steady.`]
  }
  return []
}

export function runProfileSegmentGates(shotBlocks, snum, ctx) {
  const errors = [
    ...checkGate13RomanceCloseups(shotBlocks, snum),
    ...checkSameSceneTailPanoramicGate(shotBlocks, snum, ctx),
  ]
  const g14 = checkGate14CameraRelative(shotBlocks, snum)
  errors.push(...g14.errors)
  const warnings = [...g14.warnings, ...checkGate15Pacing(shotBlocks, snum)]
  return { errors, warnings }
}
