import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_ORCHESTRATOR_MODEL = 'gemini-4-neon-high'

interface SeriesEpisodeEntry {
  episode: number
  title: string
  file: string
  scene_count: number
  total_spoken_chars: number
  ending_hook: string
}

interface SeriesBatchEntry {
  key: string
  vol: number
  vol_label: string
  batch_num: number
  episodes: number[]
  prev_hook: string
}

interface SeriesIndexData {
  drama_name?: string
  anchor_path: string
  volumes?: Array<{ vol: number; vol_label: string; start_ep: number; end_ep: number; count: number }>
  batches: SeriesBatchEntry[]
  episodes: SeriesEpisodeEntry[]
}

interface BatchRecord {
  key: string
  vol: number
  batch: number
  episodes: number[]
  title: string
  model_requested: string
  conversationId: string
  launchedAt: string
  launchedEpoch: number
  retries: number
  history: Array<{ conversationId: string; episodes: number[]; launchedAt: string }>
}

interface BatchRegistry {
  model: string
  batches: Record<string, BatchRecord>
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function antigravityApiCall(method: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ls = process.env.ANTIGRAVITY_LS_ADDRESS
  const tok = process.env.ANTIGRAVITY_CSRF_TOKEN
  if (!ls || !tok) {
    throw new Error('[FATAL] Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN in env.')
  }
  const url = `http://${ls}/product.v1.ConversationService/${method}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': tok,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} calling ${method}: ${text}`)
  return JSON.parse(text) as Record<string, unknown>
}

function checkEpDone(outDir: string, epNum: number): boolean {
  if (!fs.existsSync(outDir)) return false
  const prefix = `ep${String(epNum).padStart(3, '0')}_`
  const files = fs.readdirSync(outDir)
  return files.some(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json'))
    && files.some(f => f.startsWith(prefix) && f.endsWith('_分镜.txt'))
}

async function getRunState(cid: string): Promise<string> {
  try {
    const gc = await antigravityApiCall('GetConversation', { conversationId: cid })
    return String((gc.state as { runState?: string } | undefined)?.runState ?? 'UNKNOWN')
  } catch (ex) {
    return `ERR(${ex instanceof Error ? ex.message : String(ex)})`
  }
}

function buildBatchPrompt(params: {
  indexData: SeriesIndexData
  batch: SeriesBatchEntry
  outDir: string
  dramaName: string
  skillRoot: string
  profile: 'female' | 'fengzi'
  onlyMissing?: boolean
}): string {
  const { indexData, batch, outDir, dramaName, skillRoot, profile, onlyMissing } = params
  const epByNum = new Map(indexData.episodes.map(e => [e.episode, e]))
  let chunk = batch.episodes.map(n => epByNum.get(n)!).filter(Boolean)
  if (onlyMissing) chunk = chunk.filter(ep => !checkEpDone(outDir, ep.episode))

  const eStart = chunk[0]!.episode
  const eEnd = chunk[chunk.length - 1]!.episode
  const prevHook = eStart === batch.episodes[0]
    ? batch.prev_hook
    : (epByNum.get(eStart - 1)?.ending_hook ?? batch.prev_hook)

  const specPath = path.join(skillRoot, 'references', 'storyboard-director-spec.md')
  const exemplarPath = path.join(skillRoot, 'references', 'gold-segment-exemplar.md')
  const romancePath = path.join(skillRoot, 'references', 'female-romance-closeup-craft.md')
  const qcScript = path.join(skillRoot, 'scripts', 'qc_and_pack.mjs')
  const workDir = path.join(outDir, '_work')
  const srcDir = path.join(outDir, '_episodes_src')
  const gatePassBanner = profile === 'female'
    ? '=== ALL 14 QC GATES PASSED (100% ZERO-DEFECT) ==='
    : '=== ALL 12 QC GATES PASSED (100% ZERO-DEFECT) ==='

  const epListStr = chunk.map(ep =>
    `  - 第${String(ep.episode).padStart(3, '0')}集《${ep.title}》 | 剧本：\`${ep.file}\` | 场次：${ep.scene_count}场 | 约${ep.total_spoken_chars}字 | 集尾衔接：${ep.ending_hook}`,
  ).join('\n')

  return [
    `你是《${dramaName}》${batch.vol_label}分镜流水线【${batch.vol_label}批次 ${String(batch.batch_num).padStart(2, '0')}（第 ${String(eStart).padStart(3, '0')}–${String(eEnd).padStart(3, '0')} 集）】专属分镜导演。`,
    `你的任务是高质量、零误差完成本批次全部 ${chunk.length} 集剧本的分镜脚本编写，并通过纯 Node 自动化硬质检脚本打包导出小李短剧（drama-plus）兼容的双产物（\`_分镜.txt\` + \`_分镜导入包.json\`）。`,
    '',
    '### 第一步：必读母本规范与标杆示范（严禁跳过）',
    `1. 导演母本规范：\`${specPath}\``,
    `2. 满分单段标杆示范：\`${exemplarPath}\``,
    ...(profile === 'female' && fs.existsSync(romancePath) ? [`3. 女频心动特写手艺规范：\`${romancePath}\``] : []),
    `- 本剧高频场景轴线总锚点（仅读前 45 行即可）：\`${indexData.anchor_path}\``,
    '',
    `### 本批次分配任务（共 ${chunk.length} 集）`,
    `- 承接上一集（第 ${eStart - 1} 集）集尾钩子：${prevHook}`,
    epListStr,
    '',
    `### 第二步：严格逐集流水线执行（从第 ${eStart} 集到第 ${eEnd} 集，每完成并 100% 质检通过 1 集后再写下一集）`,
    `1. 读取本集剧本 \`${path.join(srcDir, 'epNNN.txt')}\`；`,
    `2. 写出纯文本 180° 轴线表 \`${path.join(workDir, 'epNNN_axis.txt')}\`（零 Markdown 符号！）；`,
    `3. 写出整集纯文本分镜初稿 \`${path.join(workDir, 'epNNN_draft.txt')}\`（零 Markdown！原稿所有 \`△\` 台词/OS 与 \`【信息音频】\` 100% 一字不差顺次保留）；`,
    '4. 立即用 `run_command` 运行纯 Node 硬质检与打包脚本：',
    `   \`node "${qcScript}" --drama-name "${dramaName}" --out-dir "${outDir}" --ep N --draft "${path.join(workDir, 'epNNN_draft.txt')}" --axis "${path.join(workDir, 'epNNN_axis.txt')}"\``,
    `5. 必须看到终端打印 \`${gatePassBanner}\` 且退出码为 0 才算第 N 集完稿；若有报错必须精准修复后重跑直至 0 报错通过！`,
  ].join('\n')
}

export async function runMultiChatOrchestrator(opts: {
  outDir: string
  dramaName?: string
  skillRoot?: string
  profile?: 'female' | 'fengzi'
  model?: string
  tick?: boolean
  autoRecoverIdle?: boolean
  maxConcurrent?: number
  delaySec?: number
  launchKeys?: string[]
  force?: boolean
  verifyAllModels?: boolean
}) {
  const outDir = path.resolve(opts.outDir)
  const pipeDir = path.join(outDir, '_pipeline')
  fs.mkdirSync(path.join(outDir, '_work'), { recursive: true })
  const idxPath = path.join(pipeDir, 'series_index.json')
  if (!fs.existsSync(idxPath)) {
    throw new Error(`[FATAL] Missing series_index.json at ${idxPath}. Run split_and_index_series.mjs first.`)
  }
  const indexData = JSON.parse(fs.readFileSync(idxPath, 'utf8')) as SeriesIndexData
  const dramaName = opts.dramaName?.trim() || indexData.drama_name || '短剧'
  const targetModel = opts.model?.trim() || DEFAULT_ORCHESTRATOR_MODEL
  const profile = opts.profile ?? 'female'
  const skillFolder = profile === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
  const skillRoot = opts.skillRoot
    ? path.resolve(opts.skillRoot)
    : path.resolve(process.cwd(), '.agents', 'skills', '03-storyboard', skillFolder)

  const regPath = path.join(pipeDir, 'batch_registry.json')
  const reg: BatchRegistry = fs.existsSync(regPath)
    ? JSON.parse(fs.readFileSync(regPath, 'utf8')) as BatchRegistry
    : { model: targetModel, batches: {} }
  const saveReg = () => fs.writeFileSync(regPath, JSON.stringify(reg, null, 2), 'utf8')

  const launchBatch = async (batch: SeriesBatchEntry, force = false) => {
    const prevRec = reg.batches[batch.key]
    if (prevRec && !force) {
      console.log(`[SKIP] Batch ${batch.key} already launched: cid=${prevRec.conversationId}`)
      return prevRec
    }
    const epsToRun = force ? batch.episodes.filter(n => !checkEpDone(outDir, n)) : batch.episodes
    if (!epsToRun.length) {
      console.log(`[DONE] Batch ${batch.key} already has all episodes on disk.`)
      return prevRec
    }
    const eStart = epsToRun[0]!
    const eEnd = epsToRun[epsToRun.length - 1]!
    const suffix = force && prevRec ? '·续跑' : ''
    const title = `${dramaName}${batch.vol_label}分镜·批${String(batch.batch_num).padStart(2, '0')}（第${String(eStart).padStart(3, '0')}-${String(eEnd).padStart(3, '0')}集）${suffix}`
    const promptText = buildBatchPrompt({ indexData, batch, outDir, dramaName, skillRoot, profile, onlyMissing: force })
    const payload: Record<string, unknown> = {
      title,
      model: targetModel,
      tags: ['storyboard', `vol${batch.vol}`, batch.key],
      prompt: [{ text: promptText }],
      ...(process.env.ANTIGRAVITY_PROJECT_ID ? { projectId: process.env.ANTIGRAVITY_PROJECT_ID } : {}),
    }
    const resp = await antigravityApiCall('CreateConversation', payload)
    const conv = (resp.conversation ?? resp) as { id?: string }
    const cid = String(conv.id ?? '')
    const history = prevRec ? [...(prevRec.history ?? [])] : []
    if (prevRec?.conversationId) {
      history.push({ conversationId: prevRec.conversationId, episodes: prevRec.episodes, launchedAt: prevRec.launchedAt })
    }
    const info: BatchRecord = {
      key: batch.key,
      vol: batch.vol,
      batch: batch.batch_num,
      episodes: epsToRun,
      title,
      model_requested: targetModel,
      conversationId: cid,
      launchedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      launchedEpoch: Math.floor(Date.now() / 1000),
      retries: prevRec ? (prevRec.retries ?? 0) + 1 : 0,
      history,
    }
    reg.batches[batch.key] = info
    saveReg()
    console.log(`[LAUNCHED] Batch ${batch.key} (Ep ${String(eStart).padStart(3, '0')}-${String(eEnd).padStart(3, '0')}) -> cid=${cid} | model=${targetModel}`)
    return info
  }

  if (opts.verifyAllModels) {
    const brainRoot = path.join(process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity'), 'brain')
    const modelCounts: Record<string, number> = {}
    const nonTarget: Array<[string, string, string[]]> = []
    const missingLogs: Array<[string, string]> = []
    const allCids: Array<[string, string]> = []
    for (const [key, rec] of Object.entries(reg.batches).sort((a, b) => a[0].localeCompare(b[0]))) {
      allCids.push([key, rec.conversationId])
      rec.history?.forEach((h, i) => allCids.push([`${key}#h${i + 1}`, h.conversationId]))
    }
    for (const [label, cid] of allCids) {
      const tpath = path.join(brainRoot, cid, '.system_generated', 'logs', 'transcript.jsonl')
      if (!fs.existsSync(tpath)) {
        missingLogs.push([label, cid])
        continue
      }
      const models = new Set<string>()
      for (const ln of fs.readFileSync(tpath, 'utf8').split(/\r?\n/u)) {
        if (!ln.trim()) continue
        try {
          const obj = JSON.parse(ln) as { model?: string }
          if (obj.model) models.add(obj.model)
        } catch { /* ignore */ }
      }
      for (const m of models) modelCounts[m] = (modelCounts[m] ?? 0) + 1
      if (models.size !== 1 || !models.has(targetModel)) nonTarget.push([label, cid, [...models].sort()])
    }
    console.log(`=== MODEL AUDIT (${allCids.length} conversations checked, expected=${targetModel}) ===`)
    console.log(`  Model counts : ${JSON.stringify(modelCounts)}`)
    console.log(`  Missing logs : ${JSON.stringify(missingLogs)}`)
    console.log(`  Mismatched   : ${JSON.stringify(nonTarget)}`)
    if (nonTarget.length || missingLogs.length) throw new Error('MODEL AUDIT FAILED')
    return
  }

  if (opts.launchKeys?.length) {
    const byKey = new Map(indexData.batches.map(b => [b.key, b]))
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1000)
    for (let i = 0; i < opts.launchKeys.length; i++) {
      const k = opts.launchKeys[i]!
      const b = byKey.get(k)
      if (!b) throw new Error(`[ERR] Unknown batch key: ${k}`)
      await launchBatch(b, Boolean(opts.force))
      if (i + 1 < opts.launchKeys.length && delayMs > 0) await sleep(delayMs)
    }
    return
  }

  if (opts.tick) {
    const maxConcurrent = opts.maxConcurrent ?? 5
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1000)
    const running: Array<[string, number, number, string]> = []
    const doneBatches: string[] = []
    const incompleteIdle: Array<{ b: SeriesBatchEntry; missing: number[]; state: string; cid: string; age: number; retries: number }> = []
    const notLaunched: SeriesBatchEntry[] = []

    for (const b of indexData.batches) {
      const doneEps = b.episodes.filter(e => checkEpDone(outDir, e))
      if (doneEps.length === b.episodes.length) {
        doneBatches.push(b.key)
        continue
      }
      const rec = reg.batches[b.key]
      if (!rec) {
        notLaunched.push(b)
        continue
      }
      const state = await getRunState(rec.conversationId)
      if (state === 'RUN_STATE_RUNNING') {
        running.push([b.key, doneEps.length, b.episodes.length, rec.conversationId])
      } else {
        const missing = b.episodes.filter(e => !doneEps.includes(e))
        const age = Math.floor(Date.now() / 1000) - (rec.launchedEpoch || 0)
        incompleteIdle.push({ b, missing, state, cid: rec.conversationId, age, retries: rec.retries || 0 })
      }
    }

    let slots = Math.max(0, maxConcurrent - running.length)
    const launchedNow: Array<[string, string]> = []
    const stillIdle: typeof incompleteIdle = []

    for (const item of incompleteIdle) {
      if (opts.autoRecoverIdle && slots > 0 && item.age > 90 && item.retries < 2) {
        const info = await launchBatch(item.b, true)
        if (info) launchedNow.push([`${item.b.key}(retry)`, info.conversationId])
        slots--
        if (delayMs > 0) await sleep(delayMs)
      } else {
        stillIdle.push(item)
      }
    }
    for (const b of notLaunched.slice(0, slots)) {
      const info = await launchBatch(b, false)
      if (info) launchedNow.push([b.key, info.conversationId])
      if (delayMs > 0) await sleep(delayMs)
    }

    const allEps = indexData.episodes.map(e => e.episode)
    const totalDone = allEps.filter(n => checkEpDone(outDir, n)).length
    console.log(`=== WAVE TICK SUMMARY ===`)
    console.log(`  Total Completed : ${totalDone} / ${allEps.length} eps (${doneBatches.length} / ${indexData.batches.length} batches)`)
    console.log(`  Active Running  : ${running.length} + ${launchedNow.length} new (cap=${maxConcurrent})`)
    if (stillIdle.length) {
      console.log(`  [WARN] Incomplete IDLE batches (${stillIdle.length}): ${stillIdle.map(i => `${i.b.key}(missing:${i.missing.join(',')})`).join('; ')}`)
    }
    return
  }

  const allEps = indexData.episodes.map(e => e.episode)
  const totalDone = allEps.filter(n => checkEpDone(outDir, n)).length
  console.log(`=== 《${dramaName}》全 ${indexData.batches.length} 批分镜进度看板 (目标模型: ${targetModel}) ===`)
  for (const b of indexData.batches) {
    const doneEps = b.episodes.filter(e => checkEpDone(outDir, e))
    const rec = reg.batches[b.key]
    const cid = rec?.conversationId ?? '-'
    const state = !rec ? 'NOT_LAUNCHED' : (doneEps.length === b.episodes.length ? 'DONE_DISK' : await getRunState(cid))
    console.log(`  ${b.key.padEnd(6)} [Ep ${String(b.episodes[0]).padStart(3, '0')}-${String(b.episodes.at(-1)).padStart(3, '0')}] | Disk: ${doneEps.length}/${b.episodes.length} | State: ${state.padEnd(18)} | cid=${cid}`)
  }
  console.log(`--- 总计完成: ${totalDone} / ${allEps.length} 集 ---`)
}
