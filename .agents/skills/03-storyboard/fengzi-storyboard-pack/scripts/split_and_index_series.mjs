#!/usr/bin/env node
// ============================================================================
// 阶段 3：多卷标准剧本拆集、V6.4 边界预检与全剧 180° 轴线/跨集衔接锚点生成器（纯 Node）
// 用法：node split_and_index_series.mjs --drama-name "剧名" --out-dir "<目录>" --volumes "第一卷:vol1.md" [--batch-size 5]
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ASSET_VALID_RE = /^[^\s，。、；：！？（）()【】「」｜·\n]+$/u
const TRI_RE = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u

function readTextAuto(filePath) {
  const raw = fs.readFileSync(filePath)
  for (const enc of ['utf-8', 'gb18030']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(raw).replace(/^\uFEFF/u, '')
    } catch { /* try next */ }
  }
  return raw.toString('utf8').replace(/^\uFEFF/u, '')
}

function splitMetaItems(val) {
  if (!val || val === '无') return []
  return val.split(/[、，,→]+|->/gu).map(p => p.trim()).filter(p => Boolean(p && p !== '无'))
}

function splitVolumeFile(srcPath) {
  const raw = readTextAuto(srcPath).replace(/\r\n/gu, '\n')
  const chunks = raw.split(/(?=^第\d+集[：:])/gmu)
  const episodes = []
  const seen = new Set()
  for (const chRaw of chunks) {
    const ch = chRaw.trim()
    if (!ch) continue
    const m = /^第(\d+)集[：:]\s*([^\r\n]+)/u.exec(ch)
    if (!m) continue
    const epNum = Number.parseInt(m[1], 10)
    const epTitle = m[2].trim()
    if (seen.has(epNum)) throw new Error(`Duplicate episode ${epNum} in ${srcPath}`)
    seen.add(epNum)
    episodes.push({ epNum, epTitle, epText: ch })
  }
  episodes.sort((a, b) => a.epNum - b.epNum)
  if (!episodes.length) throw new Error(`No episodes matching '^第N集：' found in ${srcPath}`)
  return episodes
}

function analyzeEpisode(epNum, epTitle, epText, outFile, volIdx, volLabel) {
  fs.writeFileSync(outFile, `${epText}\n`, 'utf8')
  const lines = epText.split(/\r?\n/u)
  const scenes = []; const characters = []; const props = []; const creatures = []
  let sceneCount = 0; let dlgCount = 0; let infoCount = 0; let spokenChars = 0
  let firstAction = ''; let endingHook = ''
  const edgeErrors = []
  let inInfo = false; let passedFirstMeta = false
  const addUnique = (lst, item) => { if (!lst.includes(item)) lst.push(item) }

  lines.forEach((rawLn, idx) => {
    const lnIdx = idx + 1
    const ln = rawLn.trim()
    if (!ln) return
    if (/^\*{0,2}场次\*{0,2}[：:]/u.test(ln)) { sceneCount++; return }
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物)\*{0,2}[：:]\s*(.+)$/u.exec(ln)
    if (mMeta) {
      const k = mMeta[1]
      for (const it of splitMetaItems(mMeta[2].trim())) {
        if (!ASSET_VALID_RE.test(it)) edgeErrors.push(`ep${String(epNum).padStart(3, '0')} L${lnIdx}: invalid @asset char in '${it}'`)
        if (k === '场景') addUnique(scenes, it)
        else if (k === '人物' || k === '角色') addUnique(characters, it)
        else if (k === '道具') addUnique(props, it)
        else if (k === '生物') addUnique(creatures, it)
      }
      return
    }
    if (ln.startsWith('**【台词字数】**') || ln.startsWith('【台词字数】')) { passedFirstMeta = true; return }
    const mHook = /^【下一(?:段|集)分镜承接】[：:]\s*(.+)$/u.exec(ln)
    if (mHook) { endingHook = mHook[1].trim(); return }
    if (ln.startsWith('【信息音频：')) { inInfo = true; return }
    if (inInfo) {
      if (ln.startsWith('【') && ln.endsWith('】')) {
        infoCount++
        spokenChars += (ln.slice(1, -1).match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
      } else {
        edgeErrors.push(`ep${String(epNum).padStart(3, '0')} L${lnIdx}: info-audio block not wrapped in 【...】: ${ln.slice(0, 60)}`)
      }
      inInfo = false
      return
    }
    if (ln.startsWith('△')) {
      const mTri = TRI_RE.exec(ln)
      if (mTri) {
        dlgCount++
        spokenChars += (mTri[4].trim().match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
      } else {
        edgeErrors.push(`ep${String(epNum).padStart(3, '0')} L${lnIdx}: malformed △ line: ${ln.slice(0, 60)}`)
      }
      return
    }
    if (passedFirstMeta && !firstAction && !['=', '*', '【', '第'].some(p => ln.startsWith(p))) {
      firstAction = ln.slice(0, 220)
    }
  })

  if (sceneCount === 0) edgeErrors.push(`ep${String(epNum).padStart(3, '0')}: scene_count == 0`)
  if (dlgCount + infoCount === 0) edgeErrors.push(`ep${String(epNum).padStart(3, '0')}: zero spoken lines/info-audio found`)
  if (!endingHook) endingHook = `第${epNum}集收束，承接下一集剧情推进。`

  return {
    rec: {
      episode: epNum, vol: volIdx, vol_label: volLabel, title: epTitle, file: outFile,
      scene_count: sceneCount, dialogue_count: dlgCount, info_audio_count: infoCount,
      total_spoken_chars: spokenChars, scenes, characters, props, creatures,
      first_action: firstAction, ending_hook: endingHook,
    },
    edgeErrors,
  }
}

export function splitAndIndexSeries(params) {
  const batchSize = params.batchSize ?? 5
  const leadInHook = params.leadInHook ?? '全剧开篇零帧入画，承接首集首场开场情境。'
  const outDir = path.resolve(params.outDir)
  const epSrcDir = path.join(outDir, '_episodes_src')
  const pipeDir = path.join(outDir, '_pipeline')
  fs.mkdirSync(epSrcDir, { recursive: true })
  fs.mkdirSync(pipeDir, { recursive: true })

  const volSpecs = params.volumes.map((spec, i) => {
    const idx = i + 1
    const m = /^([^:\\/]{2,}):(.+)$/u.exec(spec)
    const label = m ? m[1].trim() : `第${idx}卷`
    const filePath = path.resolve(m ? m[2].trim() : spec.trim())
    if (!fs.existsSync(filePath)) throw new Error(`[FATAL] Volume script file not found: ${filePath}`)
    return { idx, label, filePath }
  })

  const allEpisodes = []; const allErrors = []; const volSummaries = []
  const globalSeen = new Set()
  const scCnt = new Map(); const chCnt = new Map(); const prCnt = new Map(); const crCnt = new Map()
  const inc = (m, k) => m.set(k, (m.get(k) ?? 0) + 1)

  for (const vs of volSpecs) {
    const eps = splitVolumeFile(vs.filePath)
    const volNums = []
    for (const ep of eps) {
      if (globalSeen.has(ep.epNum)) { allErrors.push(`Duplicate episode #${ep.epNum} across volumes (${vs.label})`); continue }
      globalSeen.add(ep.epNum); volNums.push(ep.epNum)
      const outFile = path.join(epSrcDir, `ep${String(ep.epNum).padStart(3, '0')}.txt`)
      const { rec, edgeErrors } = analyzeEpisode(ep.epNum, ep.epTitle, ep.epText, outFile, vs.idx, vs.label)
      allEpisodes.push(rec); allErrors.push(...edgeErrors)
      rec.scenes.forEach(s => inc(scCnt, s))
      rec.characters.forEach(c => inc(chCnt, c))
      rec.props.forEach(p => inc(prCnt, p))
      rec.creatures.forEach(b => inc(crCnt, b))
    }
    volSummaries.push({ vol: vs.idx, vol_label: vs.label, source: vs.filePath, start_ep: Math.min(...volNums), end_ep: Math.max(...volNums), count: volNums.length })
  }

  allEpisodes.sort((a, b) => a.episode - b.episode)
  const sortedNums = allEpisodes.map(e => e.episode)
  if (sortedNums.length > 0) {
    const seenSet = new Set(sortedNums)
    const gaps = []
    for (let n = sortedNums[0]; n <= sortedNums[sortedNums.length - 1]; n++) if (!seenSet.has(n)) gaps.push(n)
    if (gaps.length > 0) allErrors.push(`Episode number gap(s) detected: [${gaps.slice(0, 20).join(', ')}]`)
  }

  const epByNum = new Map(allEpisodes.map(e => [e.episode, e]))
  const batches = []
  for (const vs of volSummaries) {
    const vEps = allEpisodes.filter(e => e.vol === vs.vol)
    for (let i = 0; i < vEps.length; i += batchSize) {
      const bnum = Math.floor(i / batchSize) + 1
      const chunk = vEps.slice(i, i + batchSize)
      const firstEp = chunk[0].episode
      const prevHook = epByNum.get(firstEp - 1)?.ending_hook ?? leadInHook
      batches.push({ key: `v${vs.vol}-${String(bnum).padStart(2, '0')}`, vol: vs.vol, vol_label: vs.vol_label, batch_num: bnum, episodes: chunk.map(c => c.episode), prev_hook: prevHook })
    }
  }

  const mostCommon = (m, limit = 25) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
  const fmtTop = (m, limit = 25) => {
    const top = mostCommon(m, limit)
    return top.length ? top.map(([k, v]) => `\`@${k}\`(${v}集)`).join('、') : '无'
  }
  const topScenes = mostCommon(scCnt, 8).map(([k]) => k)

  const mdLines = [
    `# 《${params.dramaName}》全剧资产与跨集衔接锚点总表`, '',
    `- 总集数：${allEpisodes.length} 集（第 ${sortedNums[0]} 集 ～ 第 ${sortedNums[sortedNums.length - 1]} 集）｜分卷数：${volSummaries.length}｜总批次数：${batches.length}（每批最多 ${batchSize} 集）`,
    `- 独立场景资产：${scCnt.size} 项｜独立人物资产：${chCnt.size} 项｜独立道具资产：${prCnt.size} 项｜独立生物资产：${crCnt.size} 项`,
    `- V6.4 解析边界异常数：${allErrors.length}`, '',
    '## 一、高频核心场景固定 180° 主轴线总锚点（全剧跨卷统一，严禁跳轴）', '',
    '所有批次独立聊天框必须严格遵守以下统一空间默认法则（避免同场景跨集左右翻转）：',
    `- **本剧高频核心场景（重点锁死）**：${topScenes.length ? topScenes.map(s => `\`@${s}\``).join('、') : '按单集场头锁死'}。`,
    '- 每集动笔前必须在 `_work/epNNN_axis.txt` 显式写明本集全部场景的机位侧向、角色左右站位与过肩左右肩绑定，同场景跨集严格沿用同一左右关系。', '',
    '## 二、全剧高频核心资产 Top 25（参考）', '',
    `- **高频场景**：${fmtTop(scCnt)}`, `- **高频人物**：${fmtTop(chCnt)}`, `- **高频道具**：${fmtTop(prCnt)}`, `- **高频生物**：${fmtTop(crCnt)}`, '',
    `## 三、全剧批次划分（共 ${batches.length} 批）与跨集衔接锚点`, '',
  ]

  for (const b of batches) {
    const e0 = b.episodes[0]; const e1 = b.episodes[b.episodes.length - 1]
    mdLines.push(`### ${b.key}（${b.vol_label}批 ${String(b.batch_num).padStart(2, '0')}）｜第 ${String(e0).padStart(3, '0')}–${String(e1).padStart(3, '0')} 集`)
    mdLines.push(`- **承接上集钩子（第 ${e0 - 1} 集尾）**：${b.prev_hook}`)
    for (const epNum of b.episodes) {
      const ep = epByNum.get(epNum)
      const lastScene = ep.scenes[ep.scenes.length - 1] || ''
      const nextEpFirstScene = epByNum.get(epNum + 1)?.scenes?.[0] || ''
      const crossEpTailNote = (lastScene && nextEpFirstScene && lastScene === nextEpFirstScene)
        ? `【跨集同场景接力（${lastScene}）：本集末段最后 0.8–1.2s 须排正面全景或微俯视全景站位收尾（总时长严控 ≤ 30s 内）】`
        : '【跨集换场/终场：保留集尾特写或悬念卡点】'
      mdLines.push(`- **第${String(ep.episode).padStart(3, '0')}集《${ep.title}》**（${ep.scene_count}场｜${ep.dialogue_count}句台词+${ep.info_audio_count}条信息音｜约${ep.total_spoken_chars}字）`)
      mdLines.push(`  - 场景：${ep.scenes.map(s => `\`${s}\``).join('、')}`)
      mdLines.push(`  - 集尾承下：${ep.ending_hook} ${crossEpTailNote}`)
    }
    mdLines.push('')
  }

  const anchorPath = path.join(pipeDir, '02_全剧资产与跨集衔接锚点表.md')
  fs.writeFileSync(anchorPath, mdLines.join('\n'), 'utf8')
  const indexPath = path.join(pipeDir, 'series_index.json')
  fs.writeFileSync(indexPath, JSON.stringify({ drama_name: params.dramaName, out_dir: outDir, batch_size: batchSize, anchor_path: anchorPath, volumes: volSummaries, batches, episodes: allEpisodes }, null, 2), 'utf8')

  console.log(`=== SPLIT & INDEX COMPLETE: 《${params.dramaName}》 ===`)
  console.log(`  Total Episodes : ${allEpisodes.length} eps | ${batches.length} batches (size=${batchSize})`)
  console.log(`  Parser Edge-Case Errors: ${allErrors.length}`)
  console.log(`  Index File     : ${indexPath}`)
  console.log(`  Anchor File    : ${anchorPath}`)
  if (allErrors.length > 0) throw new Error(`Parser Edge-Case Errors (${allErrors.length}):\n${allErrors.slice(0, 25).map(e => `  ! ${e}`).join('\n')}`)
  return { indexPath, anchorPath, totalEpisodes: allEpisodes.length, batchCount: batches.length }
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
    flags.set(key, Array.isArray(flags.get(key)) ? [...flags.get(key), ...vals] : vals)
  }
  const str = k => flags.get(k)?.[0]
  const list = k => flags.get(k) || []
  const dramaName = str('drama-name') || str('drama')
  const outDir = str('out-dir')
  const volumes = list('volumes')
  if (!dramaName || !outDir || !volumes.length) {
    console.error('用法：node split_and_index_series.mjs --drama-name <剧名> --out-dir <分镜目录> --volumes "<卷标:>剧本1.md" [...] [--batch-size 5]')
    process.exit(1)
  }
  try {
    splitAndIndexSeries({
      dramaName, outDir, volumes,
      batchSize: str('batch-size') ? Number.parseInt(str('batch-size'), 10) : undefined,
      leadInHook: str('lead-in-hook'),
    })
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
