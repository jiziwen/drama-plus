import fs from 'node:fs'
import path from 'node:path'

const ASSET_VALID_RE = /^[^\s，。、；：！？（）()【】「」｜·\n]+$/u
const TRI_RE = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u

function readTextAuto(filePath: string): string {
  const raw = fs.readFileSync(filePath)
  for (const enc of ['utf-8', 'gb18030']) {
    try {
      const decoder = new TextDecoder(enc, { fatal: true })
      return decoder.decode(raw).replace(/^\uFEFF/u, '')
    } catch {
      // try next encoding
    }
  }
  return raw.toString('utf8').replace(/^\uFEFF/u, '')
}

function splitMetaItems(val: string): string[] {
  if (!val || val === '无') return []
  return val
    .split(/[、，,→]+|->/gu)
    .map(p => p.trim())
    .filter(p => Boolean(p && p !== '无'))
}

function splitVolumeFile(srcPath: string): Array<{ epNum: number; epTitle: string; epText: string }> {
  const raw = readTextAuto(srcPath).replace(/\r\n/gu, '\n')
  const chunks = raw.split(/(?=^第\d+集[：:])/gmu)
  const episodes: Array<{ epNum: number; epTitle: string; epText: string }> = []
  const seen = new Set<number>()

  for (const chRaw of chunks) {
    const ch = chRaw.trim()
    if (!ch) continue
    const m = /^第(\d+)集[：:]\s*([^\r\n]+)/u.exec(ch)
    if (!m) continue
    const epNum = Number.parseInt(m[1]!, 10)
    const epTitle = m[2]!.trim()
    if (seen.has(epNum)) throw new Error(`Duplicate episode ${epNum} in ${srcPath}`)
    seen.add(epNum)
    episodes.push({ epNum, epTitle, epText: ch })
  }
  episodes.sort((a, b) => a.epNum - b.epNum)
  if (!episodes.length) throw new Error(`No episodes matching '^第N集：' found in ${srcPath}`)
  return episodes
}

interface AnalyzedEpisodeRecord {
  episode: number
  vol: number
  vol_label: string
  title: string
  file: string
  scene_count: number
  dialogue_count: number
  info_audio_count: number
  total_spoken_chars: number
  scenes: string[]
  characters: string[]
  props: string[]
  creatures: string[]
  first_action: string
  ending_hook: string
}

function analyzeEpisode(
  epNum: number,
  epTitle: string,
  epText: string,
  outFile: string,
  volIdx: number,
  volLabel: string,
): { rec: AnalyzedEpisodeRecord; edgeErrors: string[] } {
  fs.writeFileSync(outFile, `${epText}\n`, 'utf8')
  const lines = epText.split(/\r?\n/u)
  const scenes: string[] = []
  const characters: string[] = []
  const props: string[] = []
  const creatures: string[] = []
  let sceneCount = 0
  let dlgCount = 0
  let infoCount = 0
  let spokenChars = 0
  let firstAction = ''
  let endingHook = ''
  const edgeErrors: string[] = []
  let inInfo = false
  let passedFirstMeta = false

  const addUnique = (lst: string[], item: string) => {
    if (!lst.includes(item)) lst.push(item)
  }

  lines.forEach((rawLn, idx) => {
    const lnIdx = idx + 1
    const ln = rawLn.trim()
    if (!ln) return
    if (/^\*{0,2}场次\*{0,2}[：:]/u.test(ln)) {
      sceneCount++
      return
    }
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物)\*{0,2}[：:]\s*(.+)$/u.exec(ln)
    if (mMeta) {
      const k = mMeta[1]!
      for (const it of splitMetaItems(mMeta[2]!.trim())) {
        if (!ASSET_VALID_RE.test(it)) {
          edgeErrors.push(`ep${String(epNum).padStart(3, '0')} L${lnIdx}: invalid @asset char in '${it}'`)
        }
        if (k === '场景') addUnique(scenes, it)
        else if (k === '人物' || k === '角色') addUnique(characters, it)
        else if (k === '道具') addUnique(props, it)
        else if (k === '生物') addUnique(creatures, it)
      }
      return
    }
    if (ln.startsWith('**【台词字数】**') || ln.startsWith('【台词字数】')) {
      passedFirstMeta = true
      return
    }
    const mHook = /^【下一(?:段|集)分镜承接】[：:]\s*(.+)$/u.exec(ln)
    if (mHook) {
      endingHook = mHook[1]!.trim()
      return
    }
    if (ln.startsWith('【信息音频：')) {
      inInfo = true
      return
    }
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
        spokenChars += (mTri[4]!.trim().match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length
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
      episode: epNum,
      vol: volIdx,
      vol_label: volLabel,
      title: epTitle,
      file: outFile,
      scene_count: sceneCount,
      dialogue_count: dlgCount,
      info_audio_count: infoCount,
      total_spoken_chars: spokenChars,
      scenes,
      characters,
      props,
      creatures,
      first_action: firstAction,
      ending_hook: endingHook,
    },
    edgeErrors,
  }
}

export function splitAndIndexSeries(params: {
  dramaName: string
  outDir: string
  volumes: string[]
  batchSize?: number
  leadInHook?: string
}) {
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
    const label = m ? m[1]!.trim() : `第${idx}卷`
    const filePath = path.resolve(m ? m[2]!.trim() : spec.trim())
    if (!fs.existsSync(filePath)) throw new Error(`[FATAL] Volume script file not found: ${filePath}`)
    return { idx, label, filePath }
  })

  const allEpisodes: AnalyzedEpisodeRecord[] = []
  const allErrors: string[] = []
  const volSummaries: Array<{ vol: number; vol_label: string; source: string; start_ep: number; end_ep: number; count: number }> = []
  const globalSeen = new Set<number>()
  const scCnt = new Map<string, number>()
  const chCnt = new Map<string, number>()
  const prCnt = new Map<string, number>()
  const crCnt = new Map<string, number>()
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)

  for (const vs of volSpecs) {
    const eps = splitVolumeFile(vs.filePath)
    const volNums: number[] = []
    for (const ep of eps) {
      if (globalSeen.has(ep.epNum)) {
        allErrors.push(`Duplicate episode #${ep.epNum} across volumes (${vs.label})`)
        continue
      }
      globalSeen.add(ep.epNum)
      volNums.push(ep.epNum)
      const outFile = path.join(epSrcDir, `ep${String(ep.epNum).padStart(3, '0')}.txt`)
      const { rec, edgeErrors } = analyzeEpisode(ep.epNum, ep.epTitle, ep.epText, outFile, vs.idx, vs.label)
      allEpisodes.push(rec)
      allErrors.push(...edgeErrors)
      rec.scenes.forEach(s => inc(scCnt, s))
      rec.characters.forEach(c => inc(chCnt, c))
      rec.props.forEach(p => inc(prCnt, p))
      rec.creatures.forEach(b => inc(crCnt, b))
    }
    volSummaries.push({
      vol: vs.idx,
      vol_label: vs.label,
      source: vs.filePath,
      start_ep: Math.min(...volNums),
      end_ep: Math.max(...volNums),
      count: volNums.length,
    })
  }

  allEpisodes.sort((a, b) => a.episode - b.episode)
  const sortedNums = allEpisodes.map(e => e.episode)
  if (sortedNums.length > 0) {
    const seenSet = new Set(sortedNums)
    const gaps: number[] = []
    for (let n = sortedNums[0]!; n <= sortedNums[sortedNums.length - 1]!; n++) {
      if (!seenSet.has(n)) gaps.push(n)
    }
    if (gaps.length > 0) allErrors.push(`Episode number gap(s) detected: [${gaps.slice(0, 20).join(', ')}]`)
  }

  const epByNum = new Map(allEpisodes.map(e => [e.episode, e]))
  const batches: Array<{ key: string; vol: number; vol_label: string; batch_num: number; episodes: number[]; prev_hook: string }> = []
  for (const vs of volSummaries) {
    const vEps = allEpisodes.filter(e => e.vol === vs.vol)
    for (let i = 0; i < vEps.length; i += batchSize) {
      const bnum = Math.floor(i / batchSize) + 1
      const chunk = vEps.slice(i, i + batchSize)
      const firstEp = chunk[0]!.episode
      const prevHook = epByNum.get(firstEp - 1)?.ending_hook ?? leadInHook
      batches.push({
        key: `v${vs.vol}-${String(bnum).padStart(2, '0')}`,
        vol: vs.vol,
        vol_label: vs.vol_label,
        batch_num: bnum,
        episodes: chunk.map(c => c.episode),
        prev_hook: prevHook,
      })
    }
  }

  const mostCommon = (m: Map<string, number>, limit = 25) =>
    [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
  const fmtTop = (m: Map<string, number>, limit = 25) => {
    const top = mostCommon(m, limit)
    return top.length ? top.map(([k, v]) => `\`@${k}\`(${v}集)`).join('、') : '无'
  }
  const topScenes = mostCommon(scCnt, 8).map(([k]) => k)

  const mdLines = [
    `# 《${params.dramaName}》全剧资产与跨集衔接锚点总表`,
    '',
    `- 总集数：${allEpisodes.length} 集（第 ${sortedNums[0]} 集 ～ 第 ${sortedNums[sortedNums.length - 1]} 集）｜分卷数：${volSummaries.length}｜总批次数：${batches.length}（每批最多 ${batchSize} 集）`,
    `- 独立场景资产：${scCnt.size} 项｜独立人物资产：${chCnt.size} 项｜独立道具资产：${prCnt.size} 项｜独立生物资产：${crCnt.size} 项`,
    `- V6.4 解析边界异常数：${allErrors.length}`,
    '',
    '## 一、高频核心场景固定 180° 主轴线总锚点（全剧跨卷统一，严禁跳轴）',
    '',
    '所有批次独立聊天框必须严格遵守以下统一空间默认法则（避免同场景跨集左右翻转）：',
    '- **本剧高频核心场景（重点锁死）**：' + (topScenes.length ? topScenes.map(s => `\`@${s}\``).join('、') : '按单集场头锁死') + '。',
    '- 每集动笔前必须在 `_work/epNNN_axis.txt` 显式写明本集全部场景的机位侧向、角色左右站位与过肩左右肩绑定，同场景跨集严格沿用同一左右关系。',
    '',
    '## 二、全剧高频核心资产 Top 25（参考）',
    '',
    `- **高频场景**：${fmtTop(scCnt)}`,
    `- **高频人物**：${fmtTop(chCnt)}`,
    `- **高频道具**：${fmtTop(prCnt)}`,
    `- **高频生物**：${fmtTop(crCnt)}`,
    '',
    `## 三、全剧批次划分（共 ${batches.length} 批）与跨集衔接锚点`,
    '',
  ]

  for (const b of batches) {
    const e0 = b.episodes[0]!
    const e1 = b.episodes[b.episodes.length - 1]!
    mdLines.push(`### ${b.key}（${b.vol_label}批 ${String(b.batch_num).padStart(2, '0')}）｜第 ${String(e0).padStart(3, '0')}–${String(e1).padStart(3, '0')} 集`)
    mdLines.push(`- **承接上集钩子（第 ${e0 - 1} 集尾）**：${b.prev_hook}`)
    for (const epNum of b.episodes) {
      const ep = epByNum.get(epNum)!
      mdLines.push(`- **第${String(ep.episode).padStart(3, '0')}集《${ep.title}》**（${ep.scene_count}场｜${ep.dialogue_count}句台词+${ep.info_audio_count}条信息音｜约${ep.total_spoken_chars}字）`)
      mdLines.push(`  - 场景：${ep.scenes.map(s => `\`${s}\``).join('、')}`)
      mdLines.push(`  - 集尾承下：${ep.ending_hook}`)
    }
    mdLines.push('')
  }

  const anchorPath = path.join(pipeDir, '02_全剧资产与跨集衔接锚点表.md')
  fs.writeFileSync(anchorPath, mdLines.join('\n'), 'utf8')

  const indexPath = path.join(pipeDir, 'series_index.json')
  fs.writeFileSync(indexPath, JSON.stringify({
    drama_name: params.dramaName,
    out_dir: outDir,
    batch_size: batchSize,
    anchor_path: anchorPath,
    volumes: volSummaries,
    batches,
    episodes: allEpisodes,
  }, null, 2), 'utf8')

  console.log(`=== SPLIT & INDEX COMPLETE: 《${params.dramaName}》 ===`)
  console.log(`  Total Episodes : ${allEpisodes.length} eps | ${batches.length} batches (size=${batchSize})`)
  console.log(`  Index File     : ${indexPath}`)
  console.log(`  Anchor File    : ${anchorPath}`)
  if (allErrors.length > 0) {
    throw new Error(`Parser Edge-Case Errors (${allErrors.length}):\n${allErrors.slice(0, 25).map(e => `  ! ${e}`).join('\n')}`)
  }
  return { indexPath, anchorPath, totalEpisodes: allEpisodes.length, batchCount: batches.length }
}
