#!/usr/bin/env node
// ============================================================================
// 阶段 3：分镜独立纯 Node 硬质检、单集 drama-pack-v1 导出、全卷合并与终审器（零外部依赖）
// 用法：
//   单集质检：node qc_and_pack.mjs --drama-name "剧名" --out-dir "<dir>" --ep 1 --draft "<draft.txt>" [--axis "<axis.txt>"] [--project-assets "<whitelist.json>"]
//   合并全集：node qc_and_pack.mjs --out-dir "<dir>" --merge-all [--start-ep 1 --end-ep 99] [--out-merged "<merged.json>"]
//   终审校验：node qc_and_pack.mjs --out-dir "<dir>" --final-audit --start-ep 1 --end-ep <N> [--out-merged "<merged.json>"]
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkGate1ZeroMarkdown,
  checkGate2ForbiddenVocab,
  checkShotCraftGates8And10And11,
  DEFAULT_MAX_SPEED,
  deriveQualitySignature,
  escapeRegExp,
  extractMentionTokens,
  GATE_COUNT,
  MAX_SEGMENT_ASSETS,
  MAX_SILENT_RATIO_PCT,
  MIN_ACTION_CHARS,
  MIN_ENDING_HOLD_SEC,
  MIN_SHOTS_FOR_18S_SEG,
  MIN_SLOW_SPEECH_WARN,
  normalizeQualityText,
  QUALITY_SIG,
  REQUIRED_SHOT_FIELDS,
  runProfileSegmentGates,
  SKILL_PROFILE,
} from './qc_gates.mjs'

export function safeStoryboardFilename(s) {
  return String(s || '').replace(/[\\/:*?"<>|\s]+/gu, '_').replace(/^_+|_+$/gu, '')
}

function splitMetaItems(val) {
  if (!val || val === '无') return []
  return val.split(/[、，,→]+|->/gu).map(p => p.trim()).filter(p => Boolean(p && p !== '无'))
}

export function parseStandardScriptForQc(scriptRaw) {
  const lines = String(scriptRaw || '').replace(/^\uFEFF/u, '').trim().split(/\r?\n/u)
  let epTitle = ''
  if (lines.length > 0) {
    const m0 = /^第(\d+)集[：:]\s*(.+)$/u.exec(lines[0].trim())
    if (m0) epTitle = m0[2].trim()
  }
  const whitelist = new Set()
  const charAssets = new Set()
  const origSpoken = []
  let inInfoBlock = false

  for (const rawLn of lines) {
    const ln = rawLn.trim()
    if (!ln) continue
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物|群众)\*{0,2}[：:]\s*(.+)$/u.exec(ln)
    if (mMeta) {
      const kindCn = mMeta[1]
      for (const item of splitMetaItems(mMeta[2].trim())) {
        whitelist.add(item)
        if (kindCn === '人物' || kindCn === '角色' || kindCn === '群众') charAssets.add(item)
      }
      continue
    }
    if (ln.startsWith('【信息音频：')) { inInfoBlock = true; continue }
    if (inInfoBlock) {
      if (ln.startsWith('【') && ln.endsWith('】')) origSpoken.push({ kind: 'INFO', speaker: '系统信息音轨', text: ln.slice(1, -1) })
      inInfoBlock = false
      continue
    }
    if (ln.startsWith('△')) {
      const mTri = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u.exec(ln)
      if (mTri) origSpoken.push({ kind: 'DLG', speaker: mTri[1].trim(), text: mTri[4].trim() })
    }
  }
  return { epTitle, whitelist, charAssets, origSpoken }
}

export function loadProjectAssetsWhitelist(jsonPath) {
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/u, ''))
  const items = Array.isArray(data) ? data : (Array.isArray(data?.assets) ? data.assets : [])
  const styleProfile = (!Array.isArray(data) && data?.styleProfile && typeof data.styleProfile === 'object') ? data.styleProfile : null
  const whitelist = new Set(); const charAssets = new Set(); const sceneAssets = new Set()
  for (const rec of items) {
    if (!rec || typeof rec !== 'object') continue
    const name = String(rec.name ?? '').trim()
    const kind = String(rec.kind ?? '').trim().toLowerCase()
    if (!name) continue
    whitelist.add(name)
    if (['character', 'crowd', '人物', '角色', '群众'].includes(kind)) charAssets.add(name)
    else if (['scene', '场景'].includes(kind)) sceneAssets.add(name)
  }
  return { whitelist, charAssets, sceneAssets, styleProfile }
}

export function normalizeAssetPipeSpacing(text, knownNames) {
  const names = [...new Set([...knownNames].filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!names.length) return text
  return text.replace(new RegExp(`@(${names.map(escapeRegExp).join('|')})([｜|])`, 'gu'), '@$1 $2')
}

export function mergeAllStoryboardPacks(outDir, outPath, startEp = 1, endEp = 9999) {
  const absDir = path.resolve(outDir)
  const files = fs.existsSync(absDir) ? fs.readdirSync(absDir).filter(f => /^ep\d+_.*_分镜导入包\.json$/u.test(f)).sort() : []
  const episodes = []
  for (const name of files) {
    const epN = Number.parseInt(/^ep(\d+)_/u.exec(name)?.[1] ?? '0', 10)
    if (!epN || epN < startEp || epN > endEp) continue
    const data = JSON.parse(fs.readFileSync(path.join(absDir, name), 'utf8'))
    if (Array.isArray(data?.episodes)) episodes.push(...data.episodes)
  }
  episodes.sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0))
  const absOut = path.resolve(outPath)
  fs.mkdirSync(path.dirname(absOut), { recursive: true })
  fs.writeFileSync(absOut, JSON.stringify({ schema: 'drama-pack-v1', assets: [], episodes }, null, 2), 'utf8')
  console.log(`Merged ${episodes.length} episodes (ep ${startEp}-${endEp}) -> ${absOut}`)
  return { count: episodes.length, outPath: absOut }
}

export function finalAuditStoryboards(outDir, startEp, endEp, mergedPath) {
  const absDir = path.resolve(outDir)
  const allFiles = fs.existsSync(absDir) ? fs.readdirSync(absDir) : []
  const missingTxt = []; const missingJson = []; const dupJson = []; const schemaErrors = []
  let totalSegs = 0; let totalShots = 0; let combatSegs = 0; let totalDur = 0
  const uniqueAssets = new Set()

  for (let ep = startEp; ep <= endEp; ep++) {
    const prefix = `ep${String(ep).padStart(3, '0')}_`
    const txts = allFiles.filter(f => f.startsWith(prefix) && f.endsWith('_分镜.txt')).sort()
    const jsons = allFiles.filter(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json')).sort()
    if (!txts.length) missingTxt.push(ep)
    if (!jsons.length) { missingJson.push(ep); continue }
    if (jsons.length > 1) dupJson.push([ep, jsons])
    const data = JSON.parse(fs.readFileSync(path.join(absDir, jsons[0]), 'utf8'))
    if (data.schema !== 'drama-pack-v1') schemaErrors.push(`ep${String(ep).padStart(3, '0')}: bad schema`)
    if (!Array.isArray(data.assets) || data.assets.length !== 0) schemaErrors.push(`ep${String(ep).padStart(3, '0')}: non-empty assets`)
    const eps = Array.isArray(data.episodes) ? data.episodes : []
    if (eps.length !== 1 || eps[0]?.number !== ep) { schemaErrors.push(`ep${String(ep).padStart(3, '0')}: invalid episode entry`); continue }
    for (const a of eps[0].assetNames ?? []) uniqueAssets.add(a)
    for (const seg of eps[0].segments ?? []) {
      totalSegs++
      totalDur += Number(seg.duration ?? 0)
      if (seg.combat) combatSegs++
      if (seg.preservePromptFormat !== true) schemaErrors.push(`ep${String(ep).padStart(3, '0')}: preservePromptFormat != True`)
      totalShots += [...String(seg.prompt ?? '').matchAll(/^\[镜头\d+\]/gmu)].length
    }
  }

  let mergedOk = true
  let mergedInfo = '(not checked)'
  if (mergedPath) {
    const absMerged = path.resolve(mergedPath)
    if (!fs.existsSync(absMerged)) {
      mergedOk = false; mergedInfo = `MISSING: ${absMerged}`
    } else {
      const mb = fs.statSync(absMerged).size / (1024 * 1024)
      const mdata = JSON.parse(fs.readFileSync(absMerged, 'utf8'))
      const nums = Array.isArray(mdata.episodes) ? mdata.episodes.map(e => Number(e.number)) : []
      const expected = Array.from({ length: endEp - startEp + 1 }, (_, i) => startEp + i)
      mergedOk = mdata.schema === 'drama-pack-v1' && Array.isArray(mdata.assets) && mdata.assets.length === 0
        && nums.length === expected.length && nums.every((n, i) => n === expected[i])
      mergedInfo = `${path.basename(absMerged)} | ${mb.toFixed(2)} MB | eps=${nums.length} | valid=${mergedOk}`
    }
  }

  console.log(`=== FINAL AUDIT (Ep ${String(startEp).padStart(3, '0')}-${String(endEp).padStart(3, '0')}, expected ${endEp - startEp + 1}) ===`)
  console.log(`  Missing .txt    : ${missingTxt.length} [${missingTxt.slice(0, 10).join(', ')}]`)
  console.log(`  Missing .json   : ${missingJson.length} [${missingJson.slice(0, 10).join(', ')}]`)
  console.log(`  Duplicate .json : ${dupJson.length}`)
  console.log(`  Schema errors   : ${schemaErrors.length} [${schemaErrors.slice(0, 5).join(', ')}]`)
  console.log(`  Segments/Shots  : ${totalSegs} segments | ${totalShots} shots | ${totalDur.toFixed(1)}s | Combat=${combatSegs} | Unique @Assets=${uniqueAssets.size}`)
  console.log(`  Merged Pack     : ${mergedInfo}`)
  if (missingTxt.length || missingJson.length || dupJson.length || schemaErrors.length || !mergedOk) throw new Error('FINAL AUDIT FAILED')
  console.log('=== FINAL AUDIT PASSED 100% ===')
}

export function qcAndBuildStoryboardEpisode(opts) {
  const isFemale = SKILL_PROFILE === 'female'
  const maxSpeed = opts.maxSpeed ?? DEFAULT_MAX_SPEED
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
  let sceneAssets = new Set()
  let styleProfile = null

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
  const activeStyleName = typeof styleProfile?.name === 'string' && styleProfile.name.trim() ? styleProfile.name.trim() : '3D 漫剧'
  const allowComicImpact = styleProfile && typeof styleProfile.allowComicImpactFrames === 'boolean' ? styleProfile.allowComicImpactFrames : true
  const forbiddenStyleTerms = Array.isArray(styleProfile?.forbiddenTerms) ? styleProfile.forbiddenTerms.map(t => String(t).trim()).filter(Boolean) : []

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
  if (opts.axisPath && fs.existsSync(path.resolve(opts.axisPath))) {
    axisNotes = fs.readFileSync(path.resolve(opts.axisPath), 'utf8').replace(/^\uFEFF/u, '').trim()
  }

  const rawSegs = body.split(/(?=←承上：)/gu).map(s => s.trim()).filter(Boolean)
  const errors = [...checkGate1ZeroMarkdown(body, axisNotes), ...checkGate2ForbiddenVocab(body, activeStyleName, forbiddenStyleTerms)]
  const warnings = []

  const foundAssets = []
  for (const a of extractMentionTokens(body)) if (!foundAssets.includes(a)) foundAssets.push(a)
  const unknown = foundAssets.filter(a => !whitelist.has(a))
  if (unknown.length > 0) {
    const srcLabel = usingProjectAssets ? 'project asset library (--project-assets)' : `ep${String(epNum).padStart(3, '0')} script whitelist`
    errors.push(`[Gate3-UnknownAsset] Found @assets not in ${srcLabel}: [${unknown.map(u => `'${u}'`).join(', ')}] | Allowed: [${[...whitelist].sort().map(u => `'${u}'`).join(', ')}]`)
  }

  let totalDur = 0; let totalSilent = 0; let totalShots = 0
  const extractedSpoken = []; const packSegments = []; const tocEntries = []

  rawSegs.forEach((raw, segIdx) => {
    const expectedNum = segIdx + 1
    const hdrRe = new RegExp(`^第${epNum}集-第(\\d+)段｜([\\d.]+)秒｜([^｜\\n]+)｜([^\\n]+)$`, 'mu')
    const mHdr = hdrRe.exec(raw)
    if (!mHdr) {
      errors.push(`[Gate4-Header] Segment #${expectedNum} missing valid '第${epNum}集-第Y段｜XX.X秒｜场景 · 角色｜核心卖点' line.`)
      return
    }
    const snum = Number.parseInt(mHdr[1], 10)
    const sdur = Number.parseFloat(mHdr[2])
    const shortTitle = mHdr[4].trim()
    tocEntries.push(mHdr[0].trim())

    if (snum !== expectedNum) errors.push(`[Gate4-Order] Expected segment ${expectedNum}, got ${snum}.`)
    if (sdur < 10.0 || sdur > 30.0) errors.push(`[Gate4-DurationLimit] Seg ${snum} duration ${sdur}s outside [10.0, 30.0]s.`)
    if (!normalizeQualityText(raw).includes(normalizeQualityText(activeQualitySig))) {
      errors.push(`[Gate4-QualityLine] Seg ${snum} missing mandatory '${activeStyleName}' quality header signature '${activeQualitySig}'.`)
    }
    for (const reqHdr of ['场景：', '人物：', '道具：', '特效基准：']) {
      if (!new RegExp(`^${escapeRegExp(reqHdr)}`, 'mu').test(raw)) errors.push(`[Gate4-SegMeta] Seg ${snum} missing header field '${reqHdr}'.`)
    }

    const shots = [...raw.matchAll(/^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^\n]+)$/gmu)]
    if (!shots.length) {
      errors.push(`[Gate4-Shots] Seg ${snum} has no valid '[镜头X] a–bs｜cs｜标题｜运镜' headers.`)
      return
    }
    if (sdur >= 18.0 && shots.length < MIN_SHOTS_FOR_18S_SEG) {
      errors.push(`[Gate6-Density] Seg ${snum} (${sdur.toFixed(1)}s) has only ${shots.length} shots (<${MIN_SHOTS_FOR_18S_SEG} anti-laziness minimum).`)
    }

    let prevEnd = 0; let shotSum = 0
    shots.forEach((sh, idx) => {
      const shIdx = idx + 1
      const n = Number.parseInt(sh[1], 10)
      const st = Number.parseFloat(sh[2]); const en = Number.parseFloat(sh[3]); const du = Number.parseFloat(sh[4])
      if (n !== shIdx) errors.push(`[Gate4-ShotNum] Seg ${snum}: expected [镜头${shIdx}], got [镜头${n}].`)
      if (Math.abs(st - prevEnd) > 0.011) errors.push(`[Gate4-TimeGap] Seg ${snum} Shot ${n}: starts at ${st}s, previous ended at ${prevEnd}s.`)
      if (Math.abs((en - st) - du) > 0.011) errors.push(`[Gate4-ShotDur] Seg ${snum} Shot ${n}: ${en}-${st}=${(en - st).toFixed(1)}s != declared ${du}s.`)
      if (du > 6.5) warnings.push(`[Gate6-LongShot] Seg ${snum} Shot ${n} is ${du.toFixed(1)}s (>6.5s); verify narrative justification.`)
      prevEnd = en; shotSum += du
    })
    totalShots += shots.length

    if (Math.abs(shotSum - sdur) > 0.011) errors.push(`[Gate4-SumMismatch] Seg ${snum}: shots sum ${shotSum.toFixed(1)}s != declared ${sdur.toFixed(1)}s.`)
    const mFooter = /^时间合计：([^\n]+)=\s*([\d.]+)秒整$/mu.exec(raw)
    if (!mFooter || Math.abs(Number.parseFloat(mFooter[2]) - sdur) > 0.011) {
      errors.push(`[Gate4-FooterSum] Seg ${snum}: missing or mismatched '时间合计：... = ${sdur.toFixed(1)}秒整'.`)
    } else {
      const fSum = [...mFooter[1].matchAll(/[\d.]+/gu)].map(m => Number.parseFloat(m[0])).reduce((a, b) => a + b, 0)
      if (Math.abs(fSum - sdur) > 0.011) errors.push(`[Gate4-FooterMath] Seg ${snum}: footer expression sums to ${fSum.toFixed(1)}s != ${sdur.toFixed(1)}s.`)
    }

    totalDur += sdur
    const shotBlocks = raw.split(/(?=^\[镜头\d+\])/gmu).slice(1)
    let segLastSpokenEnd = null
    const segShotsBody = shotBlocks.join('\n')

    const extraGates = runProfileSegmentGates(shotBlocks, snum, { rawSegs, segIdx, epNum, opts })
    errors.push(...extraGates.errors)
    warnings.push(...extraGates.warnings)

    const headerPart = raw.split('[镜头1]', 1)[0] ?? ''
    const headerDeclared = []
    for (const hln of headerPart.split(/\r?\n/u)) {
      if (hln.startsWith('人物：') || hln.startsWith('道具：')) {
        for (const a of extractMentionTokens(hln)) if (!headerDeclared.includes(a) && !sceneAssets.has(a)) headerDeclared.push(a)
      }
    }
    const shotsAssetsSet = new Set(extractMentionTokens(segShotsBody))
    for (const ha of headerDeclared) {
      if (!shotsAssetsSet.has(ha)) errors.push(`[Gate11-GhostHeaderAsset] Seg ${snum}: header declares '@${ha}' with 0 appearances in [镜头1..N] (remove unused ghost asset).`)
    }

    for (const sb of shotBlocks) {
      const ms = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s/u.exec(sb)
      if (!ms) continue
      const sn = Number.parseInt(ms[1], 10)
      const shSt = Number.parseFloat(ms[2]); const shEn = Number.parseFloat(ms[3]); const shDu = Number.parseFloat(ms[4])
      for (const rf of REQUIRED_SHOT_FIELDS) if (!sb.includes(rf)) errors.push(`[Gate4-ShotField] Seg ${snum} Shot ${sn} missing required field '${rf}'.`)

      const camTxt = (/^【复合运镜】：([^\n]+)/mu.exec(sb)?.[1] ?? '').trim()
      const mAct = /^【极速动势与拆招】：([^\n]+)/mu.exec(sb)
      const actTxt = (mAct?.[1] ?? '').trim()
      if (mAct && actTxt.length < MIN_ACTION_CHARS) {
        errors.push(`[Gate6-ThinAction] Seg ${snum} Shot ${sn} action description too short (${actTxt.length} chars < ${MIN_ACTION_CHARS}).`)
      }

      let hasDlg = false; let hasLiveDlg = false; let hasOsDlg = false; let hasInfo = false
      const shotSpoken = []

      for (const ln of sb.split(/\r?\n/u)) {
        if (ln.startsWith('【台词】：') && ln.trim() !== '【台词】：无。') {
          hasDlg = true
          const mt = /^【台词】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln)
          if (!mt) { errors.push(`[Gate5-DialogueFmt] Seg ${snum} Shot ${sn}: malformed 【台词】 line: ${ln}`); continue }
          const t1 = Number.parseFloat(mt[1]); const t2 = Number.parseFloat(mt[2]); const spk = mt[3]; const dtxt = mt[4]
          if (/内心独白|OS|画外音|旁白/u.test(spk)) hasOsDlg = true
          else hasLiveDlg = true
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2
          shotSpoken.push({ t1, t2, snum, sn, kind: 'DLG', spk, text: dtxt })
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: dialogue ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`)
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99.0
          if (spd > maxSpeed) errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`)
          else if (MIN_SLOW_SPEECH_WARN > 0 && hanCount >= 6 && spd < MIN_SLOW_SPEECH_WARN) warnings.push(`[Gate15-SlowSpeech] Seg ${snum} Shot ${sn}: ${spd.toFixed(2)} c/s (<${MIN_SLOW_SPEECH_WARN}) drags | 「${dtxt}」`)
          if (isFemale && /语速偏快|语速极快|语速很快|飞快说出/u.test(ln)) warnings.push(`[Gate15-RushCue] Seg ${snum} Shot ${sn}: avoid '语速偏快/语速极快' in voice cue; control pacing via timestamps only.`)
        } else if (ln.startsWith('【信息音频】：') && ln.trim() !== '【信息音频】：无。') {
          hasInfo = true
          const mt = /^【信息音频】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln)
          if (!mt) { errors.push(`[Gate5-InfoFmt] Seg ${snum} Shot ${sn}: malformed 【信息音频】 line: ${ln}`); continue }
          const t1 = Number.parseFloat(mt[1]); const t2 = Number.parseFloat(mt[2]); const spk = mt[3]; const dtxt = mt[4]
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2
          shotSpoken.push({ t1, t2, snum, sn, kind: 'INFO', spk, text: dtxt })
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: info audio ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`)
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99.0
          if (spd > maxSpeed) errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`)
        }
      }

      errors.push(...checkShotCraftGates8And10And11({ snum, sn, sb, camTxt, actTxt, allowComicImpact, activeStyleName, charAssets, hasDlg, hasLiveDlg, hasOsDlg, hasInfo }))
      shotSpoken.sort((a, b) => a.t1 - b.t1 || a.t2 - b.t2)
      for (const item of shotSpoken) extractedSpoken.push(item)
      if (!hasDlg && !hasInfo) totalSilent += shDu
    }

    if (segLastSpokenEnd !== null && (sdur - segLastSpokenEnd) < MIN_ENDING_HOLD_SEC) {
      errors.push(`[Gate9-EndingHold] Seg ${snum}: segment ends at ${sdur.toFixed(1)}s while last audio ends at ${segLastSpokenEnd.toFixed(1)}s (hold=${(sdur - segLastSpokenEnd).toFixed(2)}s < 0.50s).`)
    }

    const mUp = /^←承上：([^\n]+)/mu.exec(raw)
    const mDn = /^→承下：([^\n]+)/mu.exec(raw)
    if (!mUp || !mDn) errors.push(`[Gate4-Hooks] Seg ${snum} missing '←承上：' or '→承下：'.`)
    const summary = `承上：${mUp?.[1]?.trim() ?? ''} 承下：${mDn?.[1]?.trim() ?? ''}`.trim().slice(0, 980)

    const cleanPromptLines = raw.split(/\r?\n/u).filter(ln => !(ln.startsWith('←承上：') || ln.startsWith('时间合计：') || ln.startsWith('→承下：')))
    const cleanPrompt = normalizeAssetPipeSpacing(cleanPromptLines.join('\n').trim(), whitelist)
    if (cleanPrompt.length > 20000) errors.push(`[Gate4-PromptLen] Seg ${snum} prompt length ${cleanPrompt.length} exceeds 20000.`)

    const segAssets = []
    for (const a of extractMentionTokens(cleanPrompt)) if (!segAssets.includes(a)) segAssets.push(a)
    if (segAssets.length > MAX_SEGMENT_ASSETS) errors.push(`[Gate12-ImageQuota] Seg ${snum} references ${segAssets.length} unique @assets (>${MAX_SEGMENT_ASSETS}).`)

    packSegments.push({
      title: `第${snum}段·${shortTitle}`, duration: Math.round(sdur * 10) / 10, summary,
      combat: cleanPrompt.includes('冲击帧+'), preservePromptFormat: true, assetNames: segAssets, prompt: cleanPrompt,
    })
  })

  const silentPct = totalDur > 0 ? (totalSilent / totalDur) * 100.0 : 0.0
  if (silentPct > MAX_SILENT_RATIO_PCT) warnings.push(`[Gate6-SilentRatio] Silent ratio ${silentPct.toFixed(1)}% (${totalSilent.toFixed(1)}s / ${totalDur.toFixed(1)}s) > ${MAX_SILENT_RATIO_PCT}%.`)

  if (parsed.origSpoken.length > 0) {
    const origJoined = parsed.origSpoken.map(x => x.text).join('')
    const extJoined = extractedSpoken.map(x => x.text).join('')
    if (origJoined !== extJoined) {
      let diffPos = Math.min(origJoined.length, extJoined.length)
      for (let idx = 0; idx < diffPos; idx++) if (origJoined[idx] !== extJoined[idx]) { diffPos = idx; break }
      errors.push(`[Gate7-DialogueFidelity] Mismatch at char #${diffPos} (orig_len=${origJoined.length}, ext_len=${extJoined.length})!\n  Original : ...${origJoined.slice(Math.max(0, diffPos - 20), diffPos + 30)}...\n  Extracted: ...${extJoined.slice(Math.max(0, diffPos - 20), diffPos + 30)}...`)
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
    `本集标题：${fullTitle}`, '',
    `全集分镜总目录（共${packSegments.length}段｜${totalShots}镜｜总时长${totalDur.toFixed(1)}秒）`,
    ...tocEntries, ...(axisNotes ? ['', axisNotes] : []), '',
    '====================================================================', '',
  ]
  fs.mkdirSync(path.dirname(outTxtPath), { recursive: true })
  fs.writeFileSync(outTxtPath, `${headerLines.join('\n')}${normalizeAssetPipeSpacing(body, whitelist)}\n`, 'utf8')
  const packObj = { schema: 'drama-pack-v1', assets: [], episodes: [{ number: epNum, title: fullTitle, script: scriptRaw.trim(), assetNames: foundAssets, segments: packSegments }] }
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true })
  fs.writeFileSync(outJsonPath, JSON.stringify(packObj, null, 2), 'utf8')

  console.log(`=== ALL ${GATE_COUNT} QC GATES PASSED (100% ZERO-DEFECT) ===`)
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

const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
})()
if (isMain) {
  const argv = process.argv.slice(2)
  const flags = new Map()
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (!tok.startsWith('--')) continue
    const key = tok.slice(2)
    const vals = []
    while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) vals.push(argv[++i])
    if (!vals.length) flags.set(key, true)
    else flags.set(key, Array.isArray(flags.get(key)) ? [...flags.get(key), ...vals] : vals)
  }
  const str = k => Array.isArray(flags.get(k)) ? flags.get(k)[0] : undefined
  const list = k => Array.isArray(flags.get(k)) ? flags.get(k) : []
  const bool = k => flags.get(k) === true || str(k) === 'true'
  const num = k => str(k) !== undefined ? Number.parseInt(str(k), 10) : undefined
  const numFloat = k => str(k) !== undefined ? Number.parseFloat(str(k)) : undefined

  try {
    const outDir = str('out-dir')
    if (!outDir) throw new Error('用法：node qc_and_pack.mjs --out-dir <目录> (--ep <N> --draft <draft.txt> | --merge-all | --final-audit)')
    const startEp = num('start-ep') ?? 1
    const endEp = num('end-ep') ?? 9999
    const dramaName = str('drama-name') || str('drama') || '短剧'
    if (bool('merge-all')) {
      mergeAllStoryboardPacks(outDir, str('out-merged') || path.join(path.resolve(outDir), `${dramaName}_合并分镜导入包.json`), startEp, endEp)
    } else if (bool('final-audit')) {
      finalAuditStoryboards(outDir, startEp, endEp, str('out-merged'))
    } else {
      const ep = num('ep'); const draft = str('draft')
      if (!ep || !draft) throw new Error('单集质检请提供 --ep <N> --draft <draft.txt>')
      qcAndBuildStoryboardEpisode({
        dramaName, outDir, ep, draftPath: draft, axisPath: str('axis'), scriptPath: str('script'),
        title: str('title'), extraAssets: list('extra-assets'), projectAssetsPath: str('project-assets'),
        maxSpeed: numFloat('max-speed'), outTxtPath: str('out-txt'), outJsonPath: str('out-json'),
      })
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
