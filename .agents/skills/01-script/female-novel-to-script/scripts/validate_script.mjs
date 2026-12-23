#!/usr/bin/env node
// ============================================================================
// 阶段 1：V6.4 标准剧本 9 重硬门禁独立纯 Node 校验器（零外部依赖，支持直接修改与同步）
// 用法：node validate_script.mjs <ep001.md> [ep002.md ...] [--fix-word-count]
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ALLOWED_PROP_STATE_SET,
  ALLOWED_PROP_STATES,
  ALLOWED_SCENE_TIME_SET,
  ALLOWED_SCENE_TIMES,
  BARE_SCENE_COUNT_RE,
  checkNarrationAssets,
  checkNoAssetSuffixInSpeech,
  countSpokenChars,
  createAssetRegistrySummary,
  DIALOGUE_LINE_RE,
  DIVIDER_LINE,
  EPISODE_LINE_RE,
  FORBIDDEN_DURATION_RE,
  FORBIDDEN_FIXED_FURNISHINGS,
  FORBIDDEN_INFO_PLACEHOLDERS,
  FORBIDDEN_OFFSCREEN_CAST,
  FORBIDDEN_OUTFIT_WORDS,
  FORBIDDEN_VOICE_SUBSTR,
  HEADER_FIELDS,
  HEADER_LINE_RE,
  MIXED_SPEECH_PROSE_RE,
  SCENE_COUNT_RE,
  SCENE_ID_RE,
  splitScriptItems,
  stripUnquotedParens,
  UNMARKED_SPEAKER_RE,
  VOICE_ITEM_RE,
} from './script_rules.mjs'

export { createAssetRegistrySummary }

export function validateStandardScriptText(text, opts = {}) {
  const sourceName = opts.sourceName ?? '<input>'
  const reg = opts.summary ?? createAssetRegistrySummary()
  const fixWordCount = Boolean(opts.fixWordCount)
  const errors = []

  const normalized = String(text || '').replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n')
  const hadTrailingNewline = normalized.endsWith('\n')
  const rawLines = normalized.split('\n')
  if (hadTrailingNewline && rawLines[rawLines.length - 1] === '') rawLines.pop()
  const lines = rawLines.map(ln => ln.replace(/\s+$/u, ''))
  const err = (lineNo, msg) => errors.push(`${sourceName}:L${lineNo}: ${msg}`)
  const headerFieldSet = new Set(HEADER_FIELDS)

  lines.forEach((ln, index) => {
    const idx = index + 1
    if (FORBIDDEN_DURATION_RE.test(ln)) err(idx, `严禁输出任何时长字段或时长字样: \`${ln}\``)
    if (BARE_SCENE_COUNT_RE.test(ln)) err(idx, '集头总场次数必须加方括号写为 `【总场次数】：X`（避免站内误判为说话人）')
    if (/^\s*[▲▶▸]/u.test(ln)) err(idx, '台词/OS 前缀必须统一使用空心三角形 `△`，禁止使用实心三角')
    const hm = HEADER_LINE_RE.exec(ln)
    if (hm && headerFieldSet.has(hm[1])) {
      if (hm[2].includes('**')) err(idx, `场头字段值内禁止包含 \`**\`: \`${ln}\``)
    } else if (ln.includes('**')) {
      err(idx, `除场头10个标签外严禁出现 \`**\`: \`${ln}\``)
    }
  })

  let i = 0
  const n = lines.length
  let currentEp = null
  let expectedEpScenes = null
  let actualEpScenes = 0
  let dividersInEp = 0

  const finalizeEpisode = (endLine) => {
    if (currentEp === null) return
    if (expectedEpScenes === null) err(endLine, `第${currentEp}集缺少 \`【总场次数】：X\` 行`)
    else if (expectedEpScenes !== actualEpScenes) err(endLine, `第${currentEp}集 \`【总场次数】：${expectedEpScenes}\` 与实际场次数 ${actualEpScenes} 不一致`)
    const expectedDivs = Math.max(actualEpScenes - 1, 0)
    if (dividersInEp !== expectedDivs) err(endLine, `第${currentEp}集60等号分割线数量应为 ${expectedDivs} 条，实际为 ${dividersInEp} 条`)
    reg.episodeSceneCounts.set(currentEp, actualEpScenes)
  }

  while (i < n) {
    const ln = lines[i]
    const lineNo = i + 1
    if (!ln) { i++; continue }

    const epM = EPISODE_LINE_RE.exec(ln)
    if (epM) {
      finalizeEpisode(lineNo)
      currentEp = Number.parseInt(epM[1], 10)
      const rest = epM[2] ?? ''
      if (rest && !/^[\s:：|\-—–]/u.test(rest)) err(lineNo, `集标题 \`第${currentEp}集\` 后必须紧跟冒号或空格以兼容站内导入: \`${ln}\``)
      expectedEpScenes = null; actualEpScenes = 0; dividersInEp = 0; i++
      while (i < n && !lines[i]) i++
      if (i < n) {
        const scM = SCENE_COUNT_RE.exec(lines[i])
        if (scM) { expectedEpScenes = Number.parseInt(scM[1], 10); i++ }
        else err(i + 1, `集标题正下方必须紧跟 \`【总场次数】：X\`，当前为: \`${lines[i]}\``)
      }
      continue
    }
    if (ln === DIVIDER_LINE) { dividersInEp++; i++; continue }
    if (ln.startsWith('【30秒编排冲突】')) {
      i++
      while (i < n && !EPISODE_LINE_RE.test(lines[i])) i++
      continue
    }

    if (ln.startsWith('**场次**')) {
      if (currentEp === null) {
        err(lineNo, '出现 `**场次**` 前缺少 `第X集：标题` 集头')
      }
      actualEpScenes++
      const headerVals = new Map()
      let wordCountLineIdx = -1

      for (let fIdx = 0; fIdx < HEADER_FIELDS.length; fIdx++) {
        const expectedField = HEADER_FIELDS[fIdx]
        if (i + fIdx >= n) {
          err(lineNo, `场头不完整，缺少 \`**${expectedField}**\``)
          break
        }
        const hLine = lines[i + fIdx]
        const hNo = i + fIdx + 1
        if ((hLine.match(/\*\*/gu)?.length ?? 0) > 2) {
          err(hNo, `场头每一类必须独立换行，禁止同行拼接多个字段: \`${hLine}\``)
        }
        const hm = HEADER_LINE_RE.exec(hLine)
        if (!hm || hm[1] !== expectedField) {
          err(hNo, `场头第 ${fIdx + 1} 行应为 \`**${expectedField}**：...\`，实际为: \`${hLine}\``)
        } else {
          headerVals.set(expectedField, { lineNo: hNo, value: hm[2].trim() })
          if (expectedField === '【台词字数】') wordCountLineIdx = i + fIdx
        }
      }
      i += HEADER_FIELDS.length

      const sceneIdEntry = headerVals.get('场次')
      if (sceneIdEntry) {
        const sm = SCENE_ID_RE.exec(sceneIdEntry.value)
        if (!sm) {
          err(sceneIdEntry.lineNo, `\`**场次**\` 必须严格为 \`集-两位序号\` 且行尾无其他内容，实际为: \`${sceneIdEntry.value}\``)
        } else {
          if (currentEp !== null && Number.parseInt(sm[1], 10) !== currentEp) {
            err(sceneIdEntry.lineNo, `场次集号 ${sm[1]} 与当前第 ${currentEp} 集不一致`)
          }
          if (Number.parseInt(sm[2], 10) !== actualEpScenes) {
            err(sceneIdEntry.lineNo, `场次序号 \`${sceneIdEntry.value}\` 未按 ${String(actualEpScenes).padStart(2, '0')} 顺序递增`)
          }
        }
      }

      const sceneEntry = headerVals.get('场景')
      if (sceneEntry) {
        const envText = headerVals.get('天气/环境')?.value ?? ''
        for (const seg of sceneEntry.value.split('→').map(s => s.trim()).filter(Boolean)) {
          const parts = seg.split('_')
          if (parts.length !== 3 || parts.some(p => !p)) {
            err(sceneEntry.lineNo, `\`**场景**\` 必须严格为三段式 \`场景名称_方位_时间/天气\`: \`${seg}\``)
          } else {
            const loc = parts[1]
            const tw = parts[2]
            if (!loc.endsWith('内') && !loc.endsWith('外')) {
              err(sceneEntry.lineNo, `场景第二段方位 \`${loc}\` 必须以 \`内\` 或 \`外\` 结尾（仅区分室内/室外）: \`${seg}\``)
            }
            if (!ALLOWED_SCENE_TIME_SET.has(tw)) {
              err(sceneEntry.lineNo, `场景第三段 \`${tw}\` 非法，仅允许 [${ALLOWED_SCENE_TIMES.map(t => `'${t}'`).join(', ')}]: \`${seg}\``)
            }
            if (!reg.scenes.has(seg)) reg.scenes.set(seg, envText)
          }
        }
      }

      const castByBase = new Map()
      const castFullSet = new Set()
      const charEntry = headerVals.get('人物')
      if (charEntry) {
        for (const item of splitScriptItems(charEntry.value)) {
          if (FORBIDDEN_OFFSCREEN_CAST.some(k => item.includes(k))) {
            err(charEntry.lineNo, `仅发声不出镜的系统/旁白严禁列入 \`**人物**\`: \`${item}\``)
          }
          const parts = item.split('_')
          if ((parts.length !== 2 && parts.length !== 3) || parts.some(p => !p)) {
            err(charEntry.lineNo, `\`**人物**\` 资产必须为 \`人物_服装\` 或 \`人物_服装_状态\`: \`${item}\``)
          } else {
            if (FORBIDDEN_OUTFIT_WORDS.some(fw => parts[1].includes(fw))) {
              err(charEntry.lineNo, `服装名 \`${parts[1]}\` 内禁止夹杂褶皱/病弱/带血/断袖等状态词（状态须放第3段）: \`${item}\``)
            }
            const base = parts[0]
            const arr = castByBase.get(base) ?? []
            arr.push(item)
            castByBase.set(base, arr)
            castFullSet.add(item)
            reg.characters.add(item)
          }
        }
      }

      const propItems = []
      const propEntry = headerVals.get('道具')
      if (propEntry) {
        for (const item of splitScriptItems(propEntry.value)) {
          if (FORBIDDEN_FIXED_FURNISHINGS.some(ff => item.includes(ff))) {
            err(propEntry.lineNo, `场景自带固定陈设禁止提取进 \`**道具**\`（请移入天气/环境）: \`${item}\``)
          }
          const parts = item.split('_')
          if (parts.length === 2 && !ALLOWED_PROP_STATE_SET.has(parts[1])) {
            err(propEntry.lineNo, `道具状态 \`${parts[1]}\` 非法，未破损省略后缀，破损仅限 [${ALLOWED_PROP_STATES.map(s => `'${s}'`).join(', ')}]: \`${item}\``)
          } else if (parts.length > 2) {
            err(propEntry.lineNo, `道具最多两段 \`道具名[_破损状态]\`: \`${item}\``)
          }
          propItems.push(item)
          reg.props.add(item)
        }
      }

      const creatureByBase = new Map()
      const creatureItems = []
      const creatureEntry = headerVals.get('生物')
      if (creatureEntry) {
        for (const item of splitScriptItems(creatureEntry.value)) {
          const parts = item.split('_')
          if (parts.length > 2 || parts.some(p => !p)) {
            err(creatureEntry.lineNo, `生物资产必须为 \`[归属人]生物名\` 或 \`[归属人]生物名_状态\`: \`${item}\``)
          } else if (parts.length === 2 && (parts[1] === '完好' || parts[1] === '正常' || parts[1] === '默认')) {
            err(creatureEntry.lineNo, `生物常态完好时应省略后缀: \`${item}\``)
          }
          const base = parts[0]
          const arr = creatureByBase.get(base) ?? []
          arr.push(item)
          creatureByBase.set(base, arr)
          creatureItems.push(item)
          reg.creatures.add(item)
        }
      }

      const crowdEntry = headerVals.get('群众')
      if (crowdEntry) {
        for (const item of splitScriptItems(crowdEntry.value)) reg.crowds.add(item)
      }

      const sceneVoices = new Set()
      const voiceEntry = headerVals.get('音色')
      if (voiceEntry) {
        for (const entry of splitScriptItems(voiceEntry.value)) {
          const vm = VOICE_ITEM_RE.exec(entry)
          if (!vm) {
            err(voiceEntry.lineNo, `\`**音色**\` 单项格式必须为 \`角色名＝⏱️[描述]｜XX岁\`: \`${entry}\``)
            continue
          }
          const [, vName, vDesc, vAge] = vm
          if (vName.includes('_')) {
            err(voiceEntry.lineNo, `\`**音色**\` 等号前必须用纯名称，不能带 \`_服装\` 后缀: \`${vName}\``)
          }
          if (FORBIDDEN_VOICE_SUBSTR.some(sub => vName.includes(sub))) {
            err(voiceEntry.lineNo, `\`**音色**\` 名称 \`${vName}\` 禁止含 屏幕/画面/字幕/告示/招牌 字样`)
          }
          const canonicalVoice = `⏱️[${vDesc}]｜${vAge}`
          const existingVoice = reg.voices.get(vName)
          if (existingVoice && existingVoice !== canonicalVoice) {
            err(voiceEntry.lineNo, `角色 \`${vName}\` 音色跨场不一致！先前锁定为 \`${existingVoice}\`，本场为 \`${canonicalVoice}\``)
          } else {
            reg.voices.set(vName, canonicalVoice)
          }
          sceneVoices.add(vName)
        }
      }

      // 每场正文计字上限配置（V6.4 默认单场屏幕剧情字/社交字上限 80 字）
      const MAX_SCREEN_PLOT_WORDS = 80
      const MAX_SOCIAL_WORDS = 80

      let computedWords = 0
      let screenPlotWords = 0
      let socialWords = 0
      let expectInfoTarget = false
      let hasTransition = false

      while (i < n) {
        const bLine = lines[i]
        const bNo = i + 1
        if (
          bLine === DIVIDER_LINE
          || bLine.startsWith('**场次**')
          || bLine.startsWith('【30秒编排冲突】')
          || EPISODE_LINE_RE.test(bLine)
        ) {
          break
        }
        if (!bLine) {
          i++
          continue
        }

        if (bLine.startsWith('【下一段分镜承接】') || bLine.startsWith('【下一集分镜承接】')) {
          hasTransition = true
          checkNarrationAssets(bLine, bNo, castByBase, castFullSet, propItems, creatureItems, err)
          i++
          continue
        }

        if (bLine.startsWith('【信息音频：')) {
          if (FORBIDDEN_INFO_PLACEHOLDERS.some(ph => bLine.includes(ph))) {
            err(bNo, `\`【信息音频】\` 含有禁用占位词或禁令表述: \`${bLine}\``)
          }
          for (const reqKey of ['发声主体：', '可闻范围：', '朗读对象：', '同步状态：']) {
            if (!bLine.includes(reqKey)) {
              err(bNo, `\`【信息音频】\` 缺少 \`${reqKey}\` 字段: \`${bLine}\``)
            }
          }
          const smVoice = /发声主体：([^；;】]+)/u.exec(bLine)
          if (smVoice) {
            const subj = smVoice[1].trim()
            if (subj !== '系统信息音轨' && subj !== '界面信息音轨' && !sceneVoices.has(subj)) {
              err(bNo, `\`【信息音频】\` 发声主体 \`${subj}\` 未在本场 \`**音色**\` 中声明`)
            }
          }
          expectInfoTarget = !bLine.includes('无同文画面')
          i++
          continue
        }

        if (bLine.startsWith('△')) {
          if (expectInfoTarget) {
            err(bNo, '`【信息音频】` 紧接行应为屏幕原文块，不能直接跳到 `△` 人物台词')
            expectInfoTarget = false
          }
          if (bLine.slice(1).includes('△')) {
            err(bNo, `同一行严禁包含两条 \`△\` 台词: \`${bLine}\``)
          }
          const dm = DIALOGUE_LINE_RE.exec(bLine)
          if (!dm) {
            err(bNo, `\`△\` 台词行格式必须为 \`△说话人[（OS/状态）]：台词内容\`: \`${bLine}\``)
          } else {
            const rawSpk = dm[1].trim()
            const spokenBody = dm[2].trim()
            const spkClean = rawSpk.replace(/（[^）]*）|\([^)]*\)/gu, '').trim()
            const baseSpk = spkClean.split('_')[0]
            if (castByBase.has(baseSpk) && !castFullSet.has(spkClean)) {
              const optsStr = (castByBase.get(baseSpk) ?? []).map(o => `'${o}'`).join(', ')
              err(bNo, `\`△\` 在场说话人 \`${spkClean}\` 必须绑定本场 \`**人物**\` 资产名 [${optsStr}]`)
            }
            if (!sceneVoices.has(baseSpk)) {
              err(bNo, `\`△\` 说话人 \`${baseSpk}\` 未在本场 \`**音色**\` 中声明`)
            }
            checkNoAssetSuffixInSpeech(spokenBody, bNo, castByBase, creatureByBase, err)
            computedWords += countSpokenChars(stripUnquotedParens(spokenBody))
          }
          i++
          continue
        }

        if (expectInfoTarget || (bLine.startsWith('【') && bLine.endsWith('】'))) {
          checkNoAssetSuffixInSpeech(bLine, bNo, castByBase, creatureByBase, err)
          const c = countSpokenChars(bLine)
          if (expectInfoTarget) {
            computedWords += c
            screenPlotWords += c
            expectInfoTarget = false
          } else if (!/^【第.+集完】$/u.test(bLine)) {
            err(bNo, `屏幕原文块 \`${bLine}\` 缺少上方的 \`【信息音频：……】\` 元数据行（若非屏幕文字请改用「」或纯叙述）`)
          }
          i++
          continue
        }

        if (bLine.startsWith('「') && bLine.endsWith('」')) {
          checkNoAssetSuffixInSpeech(bLine, bNo, castByBase, creatureByBase, err)
          const c = countSpokenChars(bLine)
          computedWords += c
          socialWords += c
          i++
          continue
        }

        if (UNMARKED_SPEAKER_RE.test(bLine) || MIXED_SPEECH_PROSE_RE.test(bLine)) {
          err(bNo, `疑似未拆分的台词/OS混排或漏加空心三角形 \`△\`: \`${bLine}\``)
        }
        for (const qm of bLine.matchAll(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu)) {
          checkNoAssetSuffixInSpeech(qm[0], bNo, castByBase, creatureByBase, err)
        }
        checkNarrationAssets(bLine, bNo, castByBase, castFullSet, propItems, creatureItems, err)
        i++
      }

      if (expectInfoTarget) err(i, '场尾残留 `【信息音频：……】` 未紧接屏幕原文块')
      if (screenPlotWords > MAX_SCREEN_PLOT_WORDS) {
        err(lineNo, `本场剧情承载型屏幕信息共 ${screenPlotWords} 字，超过 V6.4 每场 ${MAX_SCREEN_PLOT_WORDS} 字硬上限`)
      }
      if (socialWords > MAX_SOCIAL_WORDS) {
        err(lineNo, `本场非关键社交展示文字共 ${socialWords} 字，超过 V6.4 每场 ${MAX_SOCIAL_WORDS} 字硬上限`)
      }
      if (!hasTransition) err(lineNo, '本场末尾缺少 `【下一段分镜承接】：...` 或 `【下一集分镜承接】：...`')

      const wcEntry = headerVals.get('【台词字数】')
      if (wcEntry) {
        const wm = /^(\d+)字$/u.exec(wcEntry.value)
        if (!wm) {
          err(wcEntry.lineNo, `\`**【台词字数】**\` 格式必须为 \`X字\`，实际为 \`${wcEntry.value}\``)
        } else {
          const declaredWc = Number.parseInt(wm[1], 10)
          if (declaredWc !== computedWords) {
            if (fixWordCount && wordCountLineIdx >= 0) {
              lines[wordCountLineIdx] = `**【台词字数】**：${computedWords}字`
            } else {
              err(wcEntry.lineNo, `\`**【台词字数】**：${declaredWc}字\` 与按 V6.4 规则实算的 ${computedWords} 字不一致`)
            }
          }
        }
      }
      continue
    }

    err(lineNo, `集头与首个 \`**场次**\` 之间存在未归属行: \`${ln}\``)
    i++
  }

  finalizeEpisode(n)
  const fixedText = lines.join('\n') + (hadTrailingNewline ? '\n' : '')
  return { errors, fixedText, summary: reg }
}

export function runValidateScriptFiles(paths, fixWordCount = false) {
  const sharedSummary = createAssetRegistrySummary()
  const allErrors = []

  for (const rawP of paths) {
    const abs = path.resolve(rawP)
    const content = fs.readFileSync(abs, 'utf8')
    const { errors, fixedText } = validateStandardScriptText(content, {
      sourceName: rawP,
      summary: sharedSummary,
      fixWordCount,
    })
    if (fixWordCount && fixedText !== content.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n')) {
      fs.writeFileSync(abs, fixedText, 'utf8')
    }
    allErrors.push(...errors)
  }

  if (allErrors.length > 0) {
    const lines = [
      `VALIDATION FAILED (${allErrors.length} error(s)):`,
      ...allErrors.map(e => `  - ${e}`),
    ]
    return { passed: false, errors: allErrors, summary: sharedSummary, message: lines.join('\n') }
  }

  const totalEps = sharedSummary.episodeSceneCounts.size
  let totalScenes = 0
  for (const c of sharedSummary.episodeSceneCounts.values()) totalScenes += c

  const message =
    `VALIDATION PASSED: ${totalEps} episode(s), ${totalScenes} formal 30s scene(s), `
    + `${sharedSummary.characters.size} character asset(s), ${sharedSummary.scenes.size} scene asset(s), `
    + `${sharedSummary.props.size} prop(s), ${sharedSummary.creatures.size} creature(s), `
    + `${sharedSummary.voices.size} locked voice(s).`

  return { passed: true, errors: [], summary: sharedSummary, message }
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
})()
if (isMain) {
  const argv = process.argv.slice(2)
  const files = []
  let fixWordCount = false
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (tok === '--fix-word-count') {
      fixWordCount = true
    } else if (tok === '--file' || tok === '--files') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        files.push(argv[++i])
      }
    } else if (!tok.startsWith('--')) {
      files.push(tok)
    }
  }
  if (!files.length) {
    console.error('用法：node validate_script.mjs <ep001.md> [ep002.md ...] [--fix-word-count]')
    process.exit(1)
  }
  const res = runValidateScriptFiles(files, fixWordCount)
  console.log(res.message)
  if (!res.passed) process.exit(1)
}
