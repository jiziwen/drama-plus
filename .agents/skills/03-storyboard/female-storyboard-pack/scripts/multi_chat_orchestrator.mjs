#!/usr/bin/env node
// ============================================================================
// 阶段 3：长剧多聊天框 5 集/框滚动并发调度器（纯 Node，直接绑定当前 Skill 目录）
// 用法：node multi_chat_orchestrator.mjs --out-dir "<目录>" [--drama-name "<剧名>"] [--status | --tick | --launch v1-01 | --verify-all-models]
// ============================================================================

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GATE_COUNT, SKILL_PROFILE } from './qc_gates.mjs'

export const DEFAULT_ORCHESTRATOR_MODEL = 'gemini-4-neon-high'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SKILL_ROOT = path.resolve(__dirname, '..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function antigravityApiCall(method, payload) {
  const ls = process.env.ANTIGRAVITY_LS_ADDRESS
  const tok = process.env.ANTIGRAVITY_CSRF_TOKEN
  if (!ls || !tok) throw new Error('[FATAL] Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN in env.')
  const res = await fetch(`http://${ls}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': tok },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status} calling ${method}: ${text}`)
  return JSON.parse(text)
}

function checkEpDone(outDir, epNum) {
  if (!fs.existsSync(outDir)) return false
  const prefix = `ep${String(epNum).padStart(3, '0')}_`
  const files = fs.readdirSync(outDir)
  return files.some(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json'))
    && files.some(f => f.startsWith(prefix) && f.endsWith('_分镜.txt'))
}

async function getRunState(cid) {
  try {
    const gc = await antigravityApiCall('GetConversation', { conversationId: cid })
    return String(gc?.state?.runState ?? 'UNKNOWN')
  } catch (ex) {
    return `ERR(${ex instanceof Error ? ex.message : String(ex)})`
  }
}

function buildBatchPrompt({ indexData, batch, outDir, dramaName, skillRoot, onlyMissing }) {
  const epByNum = new Map(indexData.episodes.map(e => [e.episode, e]))
  let chunk = batch.episodes.map(n => epByNum.get(n)).filter(Boolean)
  if (onlyMissing) chunk = chunk.filter(ep => !checkEpDone(outDir, ep.episode))

  const eStart = chunk[0].episode
  const eEnd = chunk[chunk.length - 1].episode
  const prevHook = eStart === batch.episodes[0] ? batch.prev_hook : (epByNum.get(eStart - 1)?.ending_hook ?? batch.prev_hook)
  const specPath = path.join(skillRoot, 'references', 'storyboard-director-spec.md')
  const exemplarPath = path.join(skillRoot, 'references', 'gold-segment-exemplar.md')
  const romancePath = path.join(skillRoot, 'references', 'female-romance-closeup-craft.md')
  const qcScript = path.join(skillRoot, 'scripts', 'qc_and_pack.mjs')
  const workDir = path.join(outDir, '_work')
  const srcDir = path.join(outDir, '_episodes_src')
  const gatePassBanner = `=== ALL ${GATE_COUNT} QC GATES PASSED (100% ZERO-DEFECT) ===`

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
    ...(SKILL_PROFILE === 'female' && fs.existsSync(romancePath) ? [`3. 女频心动特写手艺规范：\`${romancePath}\``] : []),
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

export async function runMultiChatOrchestrator(opts) {
  const outDir = path.resolve(opts.outDir)
  const pipeDir = path.join(outDir, '_pipeline')
  fs.mkdirSync(path.join(outDir, '_work'), { recursive: true })
  const idxPath = path.join(pipeDir, 'series_index.json')
  if (!fs.existsSync(idxPath)) throw new Error(`[FATAL] Missing series_index.json at ${idxPath}. Run split_and_index_series.mjs first.`)

  const indexData = JSON.parse(fs.readFileSync(idxPath, 'utf8'))
  const dramaName = opts.dramaName?.trim() || indexData.drama_name || '短剧'
  const targetModel = opts.model?.trim() || DEFAULT_ORCHESTRATOR_MODEL
  const skillRoot = opts.skillRoot ? path.resolve(opts.skillRoot) : DEFAULT_SKILL_ROOT
  const regPath = path.join(pipeDir, 'batch_registry.json')
  const reg = fs.existsSync(regPath) ? JSON.parse(fs.readFileSync(regPath, 'utf8')) : { model: targetModel, batches: {} }
  const saveReg = () => fs.writeFileSync(regPath, JSON.stringify(reg, null, 2), 'utf8')

  const launchBatch = async (batch, force = false) => {
    const prevRec = reg.batches[batch.key]
    if (prevRec && !force) { console.log(`[SKIP] Batch ${batch.key} already launched: cid=${prevRec.conversationId}`); return prevRec }
    const epsToRun = force ? batch.episodes.filter(n => !checkEpDone(outDir, n)) : batch.episodes
    if (!epsToRun.length) { console.log(`[DONE] Batch ${batch.key} already has all episodes on disk.`); return prevRec }

    const eStart = epsToRun[0]; const eEnd = epsToRun[epsToRun.length - 1]
    const title = `${dramaName}${batch.vol_label}分镜·批${String(batch.batch_num).padStart(2, '0')}（第${String(eStart).padStart(3, '0')}-${String(eEnd).padStart(3, '0')}集）${force && prevRec ? '·续跑' : ''}`
    const promptText = buildBatchPrompt({ indexData, batch, outDir, dramaName, skillRoot, onlyMissing: force })
    const resp = await antigravityApiCall('CreateConversation', {
      title, model: targetModel, tags: ['storyboard', `vol${batch.vol}`, batch.key], prompt: [{ text: promptText }],
      ...(process.env.ANTIGRAVITY_PROJECT_ID ? { projectId: process.env.ANTIGRAVITY_PROJECT_ID } : {}),
    })
    const cid = String((resp.conversation ?? resp)?.id ?? '')
    const history = prevRec ? [...(prevRec.history ?? [])] : []
    if (prevRec?.conversationId) history.push({ conversationId: prevRec.conversationId, episodes: prevRec.episodes, launchedAt: prevRec.launchedAt })
    const info = {
      key: batch.key, vol: batch.vol, batch: batch.batch_num, episodes: epsToRun, title,
      model_requested: targetModel, conversationId: cid,
      launchedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      launchedEpoch: Math.floor(Date.now() / 1000),
      retries: prevRec ? (prevRec.retries ?? 0) + 1 : 0, history,
    }
    reg.batches[batch.key] = info; saveReg()
    console.log(`[LAUNCHED] Batch ${batch.key} (Ep ${String(eStart).padStart(3, '0')}-${String(eEnd).padStart(3, '0')}) -> cid=${cid} | model=${targetModel}`)
    return info
  }

  if (opts.verifyAllModels) {
    const brainRoot = path.join(process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity'), 'brain')
    const modelCounts = {}; const nonTarget = []; const missingLogs = []; const allCids = []
    for (const [key, rec] of Object.entries(reg.batches).sort((a, b) => a[0].localeCompare(b[0]))) {
      allCids.push([key, rec.conversationId])
      rec.history?.forEach((h, i) => allCids.push([`${key}#h${i + 1}`, h.conversationId]))
    }
    for (const [label, cid] of allCids) {
      const tpath = path.join(brainRoot, cid, '.system_generated', 'logs', 'transcript.jsonl')
      if (!fs.existsSync(tpath)) { missingLogs.push([label, cid]); continue }
      const models = new Set()
      for (const ln of fs.readFileSync(tpath, 'utf8').split(/\r?\n/u)) {
        if (!ln.trim()) continue
        try { const obj = JSON.parse(ln); if (obj.model) models.add(obj.model) } catch { /* ignore */ }
      }
      for (const m of models) modelCounts[m] = (modelCounts[m] ?? 0) + 1
      if (models.size !== 1 || !models.has(targetModel)) nonTarget.push([label, cid, [...models].sort()])
    }
    console.log(`=== MODEL AUDIT (${allCids.length} conversations checked, expected=${targetModel}) ===`)
    console.log(`  Model counts : ${JSON.stringify(modelCounts)} | Missing logs : ${JSON.stringify(missingLogs)} | Mismatched : ${JSON.stringify(nonTarget)}`)
    if (nonTarget.length || missingLogs.length) throw new Error('MODEL AUDIT FAILED')
    return
  }

  if (opts.launchKeys?.length) {
    const byKey = new Map(indexData.batches.map(b => [b.key, b]))
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1000)
    for (let i = 0; i < opts.launchKeys.length; i++) {
      const b = byKey.get(opts.launchKeys[i])
      if (!b) throw new Error(`[ERR] Unknown batch key: ${opts.launchKeys[i]}`)
      await launchBatch(b, Boolean(opts.force))
      if (i + 1 < opts.launchKeys.length && delayMs > 0) await sleep(delayMs)
    }
    return
  }

  if (opts.tick) {
    const maxConcurrent = opts.maxConcurrent ?? 5
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1000)
    const running = []; const doneBatches = []; const incompleteIdle = []; const notLaunched = []
    for (const b of indexData.batches) {
      const doneEps = b.episodes.filter(e => checkEpDone(outDir, e))
      if (doneEps.length === b.episodes.length) { doneBatches.push(b.key); continue }
      const rec = reg.batches[b.key]
      if (!rec) { notLaunched.push(b); continue }
      const state = await getRunState(rec.conversationId)
      if (state === 'RUN_STATE_RUNNING') running.push([b.key, doneEps.length, b.episodes.length, rec.conversationId])
      else incompleteIdle.push({ b, missing: b.episodes.filter(e => !doneEps.includes(e)), state, cid: rec.conversationId, age: Math.floor(Date.now() / 1000) - (rec.launchedEpoch || 0), retries: rec.retries || 0 })
    }
    let slots = Math.max(0, maxConcurrent - running.length)
    const launchedNow = []; const stillIdle = []
    for (const item of incompleteIdle) {
      if (opts.autoRecoverIdle && slots > 0 && item.age > 90 && item.retries < 2) {
        const info = await launchBatch(item.b, true)
        if (info) launchedNow.push([`${item.b.key}(retry)`, info.conversationId])
        slots--; if (delayMs > 0) await sleep(delayMs)
      } else stillIdle.push(item)
    }
    for (const b of notLaunched.slice(0, slots)) {
      const info = await launchBatch(b, false)
      if (info) launchedNow.push([b.key, info.conversationId])
      if (delayMs > 0) await sleep(delayMs)
    }
    const allEps = indexData.episodes.map(e => e.episode)
    const totalDone = allEps.filter(n => checkEpDone(outDir, n)).length
    console.log(`=== WAVE TICK SUMMARY ===\n  Total Completed : ${totalDone} / ${allEps.length} eps (${doneBatches.length} / ${indexData.batches.length} batches)\n  Active Running  : ${running.length} + ${launchedNow.length} new (cap=${maxConcurrent})`)
    if (stillIdle.length) console.log(`  [WARN] Incomplete IDLE batches (${stillIdle.length}): ${stillIdle.map(i => `${i.b.key}(missing:${i.missing.join(',')})`).join('; ')}`)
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
  const outDir = str('out-dir')
  if (!outDir) {
    console.error('用法：node multi_chat_orchestrator.mjs --out-dir <目录> [--drama-name <剧名>] [--status | --tick | --launch v1-01 | --verify-all-models]')
    process.exit(1)
  }
  runMultiChatOrchestrator({
    outDir,
    dramaName: str('drama-name') || str('drama'),
    skillRoot: str('skill-root'),
    model: str('model'),
    tick: bool('tick'),
    autoRecoverIdle: bool('auto-recover-idle'),
    maxConcurrent: str('max-concurrent') ? Number.parseInt(str('max-concurrent'), 10) : undefined,
    delaySec: str('delay') ? Number.parseFloat(str('delay')) : undefined,
    launchKeys: list('launch'),
    force: bool('force'),
    verifyAllModels: bool('verify-all-models'),
  }).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
