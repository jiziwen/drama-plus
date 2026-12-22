import fs from 'node:fs'
import path from 'node:path'
import { escapeRegExp } from './stage1-rules.js'
import {
  finalAuditStoryboards,
  loadProjectAssetsWhitelist,
  mergeAllStoryboardPacks,
  normalizeAssetPipeSpacing,
  parseStandardScriptForQc,
  safeStoryboardFilename,
} from './stage3-audit-and-io.js'
import {
  checkGate13RomanceCloseups,
  checkGate14CameraRelative,
  checkGate15Pacing,
  checkGate1ZeroMarkdown,
  checkGate2ForbiddenVocab,
  checkShotCraftGates8And10And11,
  deriveQualitySignature,
  extractMentionTokens,
  normalizeQualityText,
  QUALITY_SIG,
  REQUIRED_SHOT_FIELDS,
} from './stage3-qc-gates.js'

export { finalAuditStoryboards, mergeAllStoryboardPacks, normalizeAssetPipeSpacing, parseStandardScriptForQc }
export type StoryboardQcProfile = 'female' | 'fengzi'

export interface StoryboardEpisodeQcOptions {
  profile?: StoryboardQcProfile
  dramaName?: string
  outDir: string
  ep: number
  draftPath: string
  axisPath?: string
  scriptPath?: string
  title?: string
  extraAssets?: string[]
  projectAssetsPath?: string
  maxSpeed?: number
  outTxtPath?: string
  outJsonPath?: string
}

export function qcAndBuildStoryboardEpisode(opts: StoryboardEpisodeQcOptions) {
  const profile: StoryboardQcProfile = opts.profile ?? 'female'
  const isFemale = profile === 'female'
  const maxSpeed = opts.maxSpeed ?? (isFemale ? 6.05 : 6.5)
  const outDir = path.resolve(opts.outDir)
  const epNum = opts.ep
  const dramaName = opts.dramaName?.trim() || '短剧'

  const scriptPath = opts.scriptPath
    ? path.resolve(opts.scriptPath)
    : path.join(outDir, '_episodes_src', `ep${String(epNum).padStart(3, '0')}.txt`)
  if (!fs.existsSync(scriptPath)) throw new Error(`[FATAL] Script file not found: ${scriptPath}`)

  const scriptRaw = fs.readFileSync(scriptPath, 'utf8').replace(/^\uFEFF/u, '')
  const parsed = parseStandardScriptForQc(scriptRaw)
  const epTitle = opts.title?.trim() || parsed.epTitle || `第${epNum}集`
  const fullTitle = epTitle.startsWith(`第${epNum}集`) ? epTitle : `第${epNum}集·${epTitle}`

  let usingProjectAssets = false
  let whitelist = new Set(parsed.whitelist)
  let charAssets = new Set(parsed.charAssets)
  let sceneAssets = new Set<string>()
  let styleProfile: Record<string, unknown> | null = null

  if (opts.projectAssetsPath) {
    const paPath = path.resolve(opts.projectAssetsPath)
    if (!fs.existsSync(paPath)) throw new Error(`[FATAL] --project-assets file not found: ${paPath}`)
    const loaded = loadProjectAssetsWhitelist(paPath)
    styleProfile = loaded.styleProfile
    if (loaded.whitelist.size > 0) {
      usingProjectAssets = true
      whitelist = loaded.whitelist
      charAssets = loaded.charAssets
      sceneAssets = loaded.sceneAssets
    }
  }

  const activeQualitySig = deriveQualitySignature(styleProfile) || QUALITY_SIG
  const activeStyleName = typeof styleProfile?.name === 'string' && styleProfile.name.trim()
    ? styleProfile.name.trim()
    : '3D 漫剧'
  const allowComicImpact = styleProfile && typeof styleProfile.allowComicImpactFrames === 'boolean'
    ? styleProfile.allowComicImpactFrames
    : true
  const forbiddenStyleTerms = Array.isArray(styleProfile?.forbiddenTerms)
    ? (styleProfile!.forbiddenTerms as unknown[]).map(t => String(t).trim()).filter(Boolean)
    : []

  for (const ea of opts.extraAssets ?? []) {
    const clean = ea.trim().replace(/^@+/u, '')
    if (clean) whitelist.add(clean)
  }

  const draftPath = path.resolve(opts.draftPath)
  if (!fs.existsSync(draftPath)) throw new Error(`[FATAL] Draft file not found: ${draftPath}`)

  let body = fs.readFileSync(draftPath, 'utf8').replace(/^\uFEFF/u, '').trim()
  const leadIdx = body.indexOf('←承上：')
  if (leadIdx >= 0) body = body.slice(leadIdx).trim()
  else throw new Error("[FATAL] Draft contains no segment starting with '←承上：'.")

  let axisNotes = ''
  if (opts.axisPath) {
    const apPath = path.resolve(opts.axisPath)
    if (fs.existsSync(apPath)) axisNotes = fs.readFileSync(apPath, 'utf8').replace(/^\uFEFF/u, '').trim()
  }

  const rawSegs = body.split(/(?=←承上：)/gu).map(s => s.trim()).filter(Boolean)
  const errors: string[] = []
  const warnings: string[] = []

  errors.push(...checkGate1ZeroMarkdown(body, axisNotes))
  errors.push(...checkGate2ForbiddenVocab(body, activeStyleName, forbiddenStyleTerms))

  const foundAssets: string[] = []
  for (const a of extractMentionTokens(body)) {
    if (!foundAssets.includes(a)) foundAssets.push(a)
  }
  const unknown = foundAssets.filter(a => !whitelist.has(a))
  if (unknown.length > 0) {
    const srcLabel = usingProjectAssets ? 'project asset library (--project-assets)' : `ep${String(epNum).padStart(3, '0')} script whitelist`
    errors.push(`[Gate3-UnknownAsset] Found @assets not in ${srcLabel}: [${unknown.map(u => `'${u}'`).join(', ')}] | Allowed: [${[...whitelist].sort().map(u => `'${u}'`).join(', ')}]`)
  }

  let totalDur = 0
  let totalSilent = 0
  let totalShots = 0
  const extractedSpoken: Array<{ snum: number; sn: number; kind: string; spk: string; text: string }> = []
  const packSegments: Array<Record<string, unknown>> = []
  const tocEntries: string[] = []

  rawSegs.forEach((raw, segIdx) => {
    const expectedNum = segIdx + 1
    const hdrRe = new RegExp(`^第${epNum}集-第(\\d+)段｜([\\d.]+)秒｜([^｜\\n]+)｜([^\\n]+)$`, 'mu')
    const mHdr = hdrRe.exec(raw)
    if (!mHdr) {
      errors.push(`[Gate4-Header] Segment #${expectedNum} missing valid '第${epNum}集-第Y段｜XX.X秒｜场景 · 角色｜核心卖点' line.`)
      return
    }
    const snum = Number.parseInt(mHdr[1]!, 10)
    const sdur = Number.parseFloat(mHdr[2]!)
    const shortTitle = mHdr[4]!.trim()
    tocEntries.push(mHdr[0].trim())

    if (snum !== expectedNum) errors.push(`[Gate4-Order] Expected segment ${expectedNum}, got ${snum}.`)
    if (sdur < 10.0 || sdur > 30.0) errors.push(`[Gate4-DurationLimit] Seg ${snum} duration ${sdur}s outside [10.0, 30.0]s.`)
    if (!normalizeQualityText(raw).includes(normalizeQualityText(activeQualitySig))) {
      errors.push(`[Gate4-QualityLine] Seg ${snum} missing mandatory '${activeStyleName}' quality header signature '${activeQualitySig}'.`)
    }
    for (const reqHdr of ['场景：', '人物：', '道具：', '特效基准：']) {
      if (!new RegExp(`^${escapeRegExp(reqHdr)}`, 'mu').test(raw)) {
        errors.push(`[Gate4-SegMeta] Seg ${snum} missing header field '${reqHdr}'.`)
      }
    }

    const shots = [...raw.matchAll(/^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^\n]+)$/gmu)]
    if (!shots.length) {
      errors.push(`[Gate4-Shots] Seg ${snum} has no valid '[镜头X] a–bs｜cs｜标题｜运镜' headers.`)
      return
    }
    if (sdur >= 18.0 && shots.length < 5) {
      errors.push(`[Gate6-Density] Seg ${snum} (${sdur.toFixed(1)}s) has only ${shots.length} shots (<5 anti-laziness minimum).`)
    }

    let prevEnd = 0
    let shotSum = 0
    shots.forEach((sh, idx) => {
      const shIdx = idx + 1
      const n = Number.parseInt(sh[1]!, 10)
      const st = Number.parseFloat(sh[2]!)
      const en = Number.parseFloat(sh[3]!)
      const du = Number.parseFloat(sh[4]!)
      if (n !== shIdx) errors.push(`[Gate4-ShotNum] Seg ${snum}: expected [镜头${shIdx}], got [镜头${n}].`)
      if (Math.abs(st - prevEnd) > 0.011) errors.push(`[Gate4-TimeGap] Seg ${snum} Shot ${n}: starts at ${st}s, previous ended at ${prevEnd}s.`)
      if (Math.abs((en - st) - du) > 0.011) errors.push(`[Gate4-ShotDur] Seg ${snum} Shot ${n}: ${en}-${st}=${(en - st).toFixed(1)}s != declared ${du}s.`)
      if (du > 6.5) warnings.push(`[Gate6-LongShot] Seg ${snum} Shot ${n} is ${du.toFixed(1)}s (>6.5s); verify narrative justification.`)
      prevEnd = en
      shotSum += du
    })
    totalShots += shots.length

    if (Math.abs(shotSum - sdur) > 0.011) {
      errors.push(`[Gate4-SumMismatch] Seg ${snum}: shots sum ${shotSum.toFixed(1)}s != declared ${sdur.toFixed(1)}s.`)
    }
    const mFooter = /^时间合计：([^\n]+)=\s*([\d.]+)秒整$/mu.exec(raw)
    if (!mFooter || Math.abs(Number.parseFloat(mFooter[2]!) - sdur) > 0.011) {
      errors.push(`[Gate4-FooterSum] Seg ${snum}: missing or mismatched '时间合计：... = ${sdur.toFixed(1)}秒整'.`)
    } else {
      const nums = [...mFooter[1]!.matchAll(/[\d.]+/gu)].map(m => Number.parseFloat(m[0]))
      const fSum = nums.reduce((a, b) => a + b, 0)
      if (Math.abs(fSum - sdur) > 0.011) {
        errors.push(`[Gate4-FooterMath] Seg ${snum}: footer expression sums to ${fSum.toFixed(1)}s != ${sdur.toFixed(1)}s.`)
      }
    }

    totalDur += sdur
    const shotBlocks = raw.split(/(?=^\[镜头\d+\])/gmu).slice(1)
    let segLastSpokenEnd: number | null = null
    const segShotsBody = shotBlocks.join('\n')

    if (isFemale) {
      errors.push(...checkGate13RomanceCloseups(shotBlocks, snum))
      const g14 = checkGate14CameraRelative(shotBlocks, snum)
      errors.push(...g14.errors)
      warnings.push(...g14.warnings)
      warnings.push(...checkGate15Pacing(shotBlocks, snum))
    }

    const headerPart = raw.split('[镜头1]', 1)[0] ?? ''
    const headerDeclared: string[] = []
    for (const hln of headerPart.split(/\r?\n/u)) {
      if (hln.startsWith('人物：') || hln.startsWith('道具：')) {
        for (const a of extractMentionTokens(hln)) {
          if (!headerDeclared.includes(a) && !sceneAssets.has(a)) headerDeclared.push(a)
        }
      }
    }
    const shotsAssetsSet = new Set(extractMentionTokens(segShotsBody))
    for (const ha of headerDeclared) {
      if (!shotsAssetsSet.has(ha)) {
        errors.push(`[Gate11-GhostHeaderAsset] Seg ${snum}: header declares '@${ha}' with 0 appearances in [镜头1..N] (remove unused ghost asset).`)
      }
    }

    for (const sb of shotBlocks) {
      const ms = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s/u.exec(sb)
      if (!ms) continue
      const sn = Number.parseInt(ms[1]!, 10)
      const shSt = Number.parseFloat(ms[2]!)
      const shEn = Number.parseFloat(ms[3]!)
      const shDu = Number.parseFloat(ms[4]!)

      for (const rf of REQUIRED_SHOT_FIELDS) {
        if (!sb.includes(rf)) errors.push(`[Gate4-ShotField] Seg ${snum} Shot ${sn} missing required field '${rf}'.`)
      }

      const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb)
      const camTxt = mCam?.[1]?.trim() ?? ''
      const mAct = /^【极速动势与拆招】：([^\n]+)/mu.exec(sb)
      const actTxt = mAct?.[1]?.trim() ?? ''
      if (mAct && actTxt.length < 28) {
        errors.push(`[Gate6-ThinAction] Seg ${snum} Shot ${sn} action description too short (${actTxt.length} chars < 28).`)
      }

      let hasDlg = false
      let hasLiveDlg = false
      let hasOsDlg = false
      let hasInfo = false
      const shotSpoken: Array<{ t1: number; t2: number; snum: number; sn: number; kind: string; spk: string; text: string }> = []

      for (const ln of sb.split(/\r?\n/u)) {
        if (ln.startsWith('【台词】：')) {
          if (ln.trim() === '【台词】：无。') continue
          hasDlg = true
          const mt = /^【台词】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln)
          if (!mt) {
            errors.push(`[Gate5-DialogueFmt] Seg ${snum} Shot ${sn}: malformed 【台词】 line: ${ln}`)
            continue
          }
          const t1 = Number.parseFloat(mt[1]!)
          const t2 = Number.parseFloat(mt[2]!)
          const spk = mt[3]!
          const dtxt = mt[4]!
          if (/内心独白|OS|画外音|旁白/u.test(spk)) hasOsDlg = true
          else hasLiveDlg = true
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2
          shotSpoken.push({ t1, t2, snum, sn, kind: 'DLG', spk, text: dtxt })
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) {
            errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: dialogue ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`)
          }
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99.0
          if (spd > maxSpeed) {
            errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`)
          } else if (isFemale && hanCount >= 6 && spd < 3.8) {
            warnings.push(`[Gate15-SlowSpeech] Seg ${snum} Shot ${sn}: ${spd.toFixed(2)} c/s (<3.8) drags; target 4.0–6.0 c/s | 「${dtxt}」`)
          }
          if (isFemale && /语速偏快|语速极快|语速很快|飞快说出/u.test(ln)) {
            warnings.push(`[Gate15-RushCue] Seg ${snum} Shot ${sn}: avoid '语速偏快/语速极快' in voice cue (causes Seedance to over-accelerate past 6 c/s); control pacing via timestamps only.`)
          }
        } else if (ln.startsWith('【信息音频】：')) {
          if (ln.trim() === '【信息音频】：无。') continue
          hasInfo = true
          const mt = /^【信息音频】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln)
          if (!mt) {
            errors.push(`[Gate5-InfoFmt] Seg ${snum} Shot ${sn}: malformed 【信息音频】 line: ${ln}`)
            continue
          }
          const t1 = Number.parseFloat(mt[1]!)
          const t2 = Number.parseFloat(mt[2]!)
          const spk = mt[3]!
          const dtxt = mt[4]!
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2
          shotSpoken.push({ t1, t2, snum, sn, kind: 'INFO', spk, text: dtxt })
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) {
            errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: info audio ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`)
          }
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99.0
          if (spd > maxSpeed) {
            errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`)
          }
        }
      }

      errors.push(...checkShotCraftGates8And10And11({
        snum, sn, sb, camTxt, actTxt, allowComicImpact, activeStyleName, charAssets, hasDlg, hasLiveDlg, hasOsDlg, hasInfo,
      }))

      shotSpoken.sort((a, b) => a.t1 - b.t1 || a.t2 - b.t2)
      for (const item of shotSpoken) {
        extractedSpoken.push({ snum: item.snum, sn: item.sn, kind: item.kind, spk: item.spk, text: item.text })
      }
      if (!hasDlg && !hasInfo) totalSilent += shDu
    }

    if (segLastSpokenEnd !== null && (sdur - segLastSpokenEnd) < 0.49) {
      errors.push(`[Gate9-EndingHold] Seg ${snum}: segment ends at ${sdur.toFixed(1)}s while last audio ends at ${segLastSpokenEnd.toFixed(1)}s (hold=${(sdur - segLastSpokenEnd).toFixed(2)}s < 0.50s; extend last shot or trim last audio end by >=0.5s).`)
    }

    const mUp = /^←承上：([^\n]+)/mu.exec(raw)
    const mDn = /^→承下：([^\n]+)/mu.exec(raw)
    if (!mUp || !mDn) errors.push(`[Gate4-Hooks] Seg ${snum} missing '←承上：' or '→承下：'.`)
    const summary = `承上：${mUp?.[1]?.trim() ?? ''} 承下：${mDn?.[1]?.trim() ?? ''}`.trim().slice(0, 980)

    const cleanPromptLines = raw.split(/\r?\n/u).filter(
      ln => !(ln.startsWith('←承上：') || ln.startsWith('时间合计：') || ln.startsWith('→承下：')),
    )
    const cleanPrompt = normalizeAssetPipeSpacing(cleanPromptLines.join('\n').trim(), whitelist)
    if (cleanPrompt.length > 20000) errors.push(`[Gate4-PromptLen] Seg ${snum} prompt length ${cleanPrompt.length} exceeds 20000.`)

    const segAssets: string[] = []
    for (const a of extractMentionTokens(cleanPrompt)) {
      if (!segAssets.includes(a)) segAssets.push(a)
    }
    if (segAssets.length > 30) errors.push(`[Gate12-ImageQuota] Seg ${snum} references ${segAssets.length} unique @assets (>30 Seedance 2.5 max).`)

    packSegments.push({
      title: `第${snum}段·${shortTitle}`,
      duration: Math.round(sdur * 10) / 10,
      summary,
      combat: cleanPrompt.includes('冲击帧+'),
      preservePromptFormat: true,
      assetNames: segAssets,
      prompt: cleanPrompt,
    })
  })

  const silentPct = totalDur > 0 ? (totalSilent / totalDur) * 100.0 : 0.0
  if (silentPct > 15.0) warnings.push(`[Gate6-SilentRatio] Silent ratio ${silentPct.toFixed(1)}% (${totalSilent.toFixed(1)}s / ${totalDur.toFixed(1)}s) > 15%.`)

  if (parsed.origSpoken.length > 0) {
    const origJoined = parsed.origSpoken.map(x => x.text).join('')
    const extJoined = extractedSpoken.map(x => x.text).join('')
    if (origJoined !== extJoined) {
      const minLen = Math.min(origJoined.length, extJoined.length)
      let diffPos = minLen
      for (let idx = 0; idx < minLen; idx++) {
        if (origJoined[idx] !== extJoined[idx]) {
          diffPos = idx
          break
        }
      }
      const sCtx = origJoined.slice(Math.max(0, diffPos - 20), diffPos + 30)
      const eCtx = extJoined.slice(Math.max(0, diffPos - 20), diffPos + 30)
      errors.push(`[Gate7-DialogueFidelity] Mismatch at char #${diffPos} (orig_len=${origJoined.length}, ext_len=${extJoined.length})!\n  Original : ...${sCtx}...\n  Extracted: ...${eCtx}...`)
    }
  }

  if (errors.length > 0) {
    const epTag = String(epNum).padStart(3, '0')
    throw new Error(`=== QC FAILED FOR EP ${epTag} WITH ${errors.length} ERROR(S) ===\n${errors.map(e => ` - ${e}`).join('\n')}`)
  }

  const safeT = safeStoryboardFilename(epTitle).slice(0, 36)
  const baseName = `ep${String(epNum).padStart(3, '0')}_第${epNum}集_${safeT}`
  const outTxtPath = opts.outTxtPath ? path.resolve(opts.outTxtPath) : path.join(outDir, `${baseName}_分镜.txt`)
  const outJsonPath = opts.outJsonPath ? path.resolve(opts.outJsonPath) : path.join(outDir, `${baseName}_分镜导入包.json`)

  const headerLines = [
    `《${dramaName}》第${epNum}集 全集分镜脚本（疯子导演手艺 × 小李短剧标准纯文本版）`,
    `本集标题：${fullTitle}`,
    '',
    `全集分镜总目录（共${packSegments.length}段｜${totalShots}镜｜总时长${totalDur.toFixed(1)}秒）`,
    ...tocEntries,
    ...(axisNotes ? ['', axisNotes] : []),
    '',
    '====================================================================',
    '',
  ]
  fs.mkdirSync(path.dirname(outTxtPath), { recursive: true })
  fs.writeFileSync(outTxtPath, `${headerLines.join('\n')}${normalizeAssetPipeSpacing(body, whitelist)}\n`, 'utf8')

  const packObj = {
    schema: 'drama-pack-v1',
    assets: [],
    episodes: [{ number: epNum, title: fullTitle, script: scriptRaw.trim(), assetNames: foundAssets, segments: packSegments }],
  }
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true })
  fs.writeFileSync(outJsonPath, JSON.stringify(packObj, null, 2), 'utf8')

  const gateCount = isFemale ? 14 : 12
  console.log(`=== ALL ${gateCount} QC GATES PASSED (100% ZERO-DEFECT) ===`)
  console.log(`Episode        : #${String(epNum).padStart(3, '0')} (${fullTitle})`)
  console.log(`Segments/Shots : ${packSegments.length} segments | ${totalShots} shots | ${totalDur.toFixed(1)}s total`)
  console.log(`Silent Ratio   : ${totalSilent.toFixed(1)}s / ${totalDur.toFixed(1)}s (${silentPct.toFixed(1)}%)`)
  console.log(`Bound @Assets  : ${foundAssets.length} -> [${foundAssets.map(a => `'${a}'`).join(', ')}]`)
  console.log(`Dialogue Match : 100% exact (${parsed.origSpoken.length} original items -> ${extractedSpoken.length} shot audio lines)`)
  for (const w of warnings) console.log(`WARN: ${w}`)
  console.log(`Plain-Text Out : ${outTxtPath}`)
  console.log(`Drama-Pack Out : ${outJsonPath}`)

  return { outTxtPath, outJsonPath, warnings, segmentCount: packSegments.length, shotCount: totalShots, totalDuration: totalDur }
}
