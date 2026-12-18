import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  buildPlanningWindows,
  materializeEpisodeSourceSlices,
  mergeGlobalRegistries,
} from './agy-novel-chunker.js'
import {
  appendAgyJobEvent,
  finishAgyJob,
  startSubAgentRecord,
  updateAgyJobStep,
  updateSubAgentRecord,
  type AgyWorkflowAgentRecord,
  type AgyWorkflowJob,
} from './agy-workflow-jobs.js'
import {
  agyWorkflowPool,
  shouldRotateAgyContext,
  type AgyAgentRunOptions,
  type AgyAgentRunResult,
  type AgyWorkflowUsage,
} from './agy-workflow-runner.js'
import {
  buildSharedSkillPrefix,
  createCacheWarmupGate,
  type CacheWarmupGate,
} from './agy-prompt-cache.js'
import {
  chunkItems,
  parseStandardScriptAssets,
  parseStandardScriptEpisodes,
  pushStandardScriptToProject,
  readEpisodePlan,
  type ParsedScriptAssetPreview,
  type ParsedScriptEpisode,
  type PlannedEpisode,
} from './agy-workflow-script-utils.js'
import { REPO_ROOT, type AgyWorkflowSkill } from './agy-workflow-skills.js'

export {
  parseStandardScriptAssets,
  parseStandardScriptEpisodes,
  pushStandardScriptToProject,
  type ParsedScriptAssetPreview,
  type ParsedScriptEpisode,
}

export function runPythonScript(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = process.platform === 'win32' ? 'python' : 'python3'
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: cwd ?? REPO_ROOT, timeout: 120_000, maxBuffer: 12 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : err ? 1 : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function mergeUsage(prev: AgyWorkflowUsage | undefined, next: AgyWorkflowUsage | undefined): AgyWorkflowUsage | undefined {
  if (!next) return prev
  if (!prev) return next
  return {
    inputTokens: (prev.inputTokens ?? 0) + (next.inputTokens ?? 0),
    outputTokens: (prev.outputTokens ?? 0) + (next.outputTokens ?? 0),
    thinkingTokens: (prev.thinkingTokens ?? 0) + (next.thinkingTokens ?? 0),
    cacheReadTokens: (prev.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0),
    totalTokens: (prev.totalTokens ?? 0) + (next.totalTokens ?? 0),
    contextTokens: next.contextTokens ?? prev.contextTokens,
    contextRatio: next.contextRatio ?? prev.contextRatio,
  }
}

export async function runTrackedSubAgent(
  job: AgyWorkflowJob,
  options: Omit<AgyAgentRunOptions, 'onEvent' | 'onDelta' | 'onTool' | 'onUsage'> & {
    reuseRecord?: AgyWorkflowAgentRecord
    keepRunningAfterTurn?: boolean
    promptPreview?: string
    onFirstActivity?: () => void
  },
): Promise<AgyAgentRunResult & { record: AgyWorkflowAgentRecord }> {
  const { reuseRecord, keepRunningAfterTurn, promptPreview, onFirstActivity, ...runOpts } = options
  const rec = reuseRecord ?? startSubAgentRecord(job, {
    label: runOpts.label,
    model: runOpts.model || job.model,
    prompt: promptPreview ?? runOpts.prompt,
    conversationId: runOpts.conversationId,
  })
  if (reuseRecord) {
    updateSubAgentRecord(job, rec, { status: 'running', endedAt: undefined })
  }
  const baseUsage = reuseRecord?.usage
  let activityFired = false
  const fireActivity = () => {
    if (activityFired) return
    activityFired = true
    onFirstActivity?.()
  }
  try {
    const res = await agyWorkflowPool.run({
      ...runOpts,
      onEvent(ev) {
        appendAgyJobEvent(job, ev)
        if (ev.conversationId && !rec.conversationId) {
          updateSubAgentRecord(job, rec, { conversationId: ev.conversationId })
        }
        if (ev.kind === 'cooldown') {
          updateSubAgentRecord(job, rec, { status: 'cooldown' })
        }
      },
      onDelta(delta, cid) {
        fireActivity()
        rec.responseText += delta
        updateSubAgentRecord(job, rec, { status: 'running', ...(cid ? { conversationId: cid } : {}) })
      },
      onTool(trace, cid) {
        fireActivity()
        rec.tools.push(trace)
        if (rec.tools.length > 80) rec.tools.shift()
        updateSubAgentRecord(job, rec, { status: 'running', ...(cid ? { conversationId: cid } : {}) })
      },
      onUsage(usage, cid) {
        fireActivity()
        const merged = usage.inputTokens !== undefined
          ? mergeUsage(baseUsage, usage)
          : { ...(rec.usage ?? {}), contextTokens: usage.contextTokens, contextRatio: usage.contextRatio }
        updateSubAgentRecord(job, rec, { usage: merged, ...(cid ? { conversationId: cid } : {}) })
      },
    })
    fireActivity()
    updateSubAgentRecord(job, rec, {
      status: keepRunningAfterTurn ? 'running' : 'done',
      conversationId: res.conversationId || rec.conversationId,
      responseText: reuseRecord
        ? `${rec.responseText ? `${rec.responseText}\n---\n` : ''}${res.response || ''}`
        : (res.response || rec.responseText),
      usage: mergeUsage(baseUsage, res.usage),
      ...(keepRunningAfterTurn ? {} : { endedAt: new Date().toISOString() }),
    })
    return { ...res, record: rec }
  } catch (err) {
    fireActivity()
    const msg = err instanceof Error ? err.message : String(err)
    updateSubAgentRecord(job, rec, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
    throw err
  }
}

export async function executeNovelToScriptJob(params: {
  job: AgyWorkflowJob
  workDir: string
  signal: AbortSignal
  dramaName: string
  novelText: string
  chapterStart?: number
  chapterEnd?: number
  episodeHint?: string
  adaptationNotes?: string
  skill: AgyWorkflowSkill
}): Promise<void> {
  const { job, workDir, signal, dramaName, novelText, chapterStart, chapterEnd, episodeHint, adaptationNotes, skill } = params

  try {
    agyWorkflowPool.setMaxConcurrency(job.concurrency)
    const registriesPath = path.join(workDir, 'registries.json')
    const planPath = path.join(workDir, 'episode_plan.json')
    const outScriptPath = path.join(workDir, `${dramaName}_标准剧本.md`)

    const skillValidatePy = path.join(skill.sourceDir, 'scripts', 'validate_script.py')
    const hasValidatePy = fs.existsSync(skillValidatePy)
    const phase1SharedPrefix = buildSharedSkillPrefix({
      headerLines: [
        `你是《${dramaName}》小说转标准剧本项目专属代理。请严格遵守下方已完整内联的项目 Skill 与核心参考规范（严禁重复 read_file 上述已内联文档，严禁阅读整本小说、scripts/* 源码或 job.json；若需运行脚本直接通过终端执行）。`,
        ...(episodeHint ? [`分集要求：${episodeHint}`] : ['分集要求：按剧情自然高潮切分（约每 1,500–2,200 字原文 1 集，每集 4–7 个 30 秒场次）']),
        ...(adaptationNotes ? [`额外改编要求：${adaptationNotes}`] : []),
        ...(skill.scripts.length ? [`配套脚本目录（按 SKILL.md 指示直接运行）：\`${path.join(skill.sourceDir, 'scripts')}\`（${skill.scripts.join(' / ')}）`] : []),
      ],
      skill,
    })

    // 0-Token physical chapter indexing & ~22k-char rolling planning windows (handles 10M+ char novels!)
    const { windows, lines, totalSelectedChars, selectedChapters } = buildPlanningWindows({
      sourceText: novelText,
      workDir,
      chapterStart,
      chapterEnd,
    })

    // Phase 1: Rolling Planning Windows -> Global registries.json + physical per-episode source slices
    updateAgyJobStep(
      job,
      'registry',
      'running',
      `已零消耗拆出 ${selectedChapters} 章 / ${windows.length} 个规划窗（共 ${totalSelectedChars.toLocaleString()} 字），建立全局注册表`,
    )

    let phase1Cid: string | undefined
    let phase1Record: AgyWorkflowAgentRecord | undefined
    let phase1Usage: AgyWorkflowUsage | undefined
    let nextEpisodeNumber = 1
    const allPlannedEpisodes: PlannedEpisode[] = []
    let p1Rotation = 1

    for (let wIdx = 0; wIdx < windows.length; wIdx++) {
      const win = windows[wIdx]!
      if (phase1Cid && shouldRotateAgyContext(phase1Usage, 0.50)) {
        const pct = Math.round((phase1Usage?.contextRatio ?? 0.5) * 100)
        appendAgyJobEvent(job, {
          ts: new Date().toISOString(),
          label: '阶段一规划',
          kind: 'info',
          detail: `规划会话上下文达 ${pct}%（≥50% 规划阈值），自动轮换新会话并交接全局 registries.json 处理第 ${win.windowIndex}/${windows.length} 窗`,
          conversationId: phase1Cid,
        })
        if (phase1Record) updateSubAgentRecord(job, phase1Record, { status: 'done', endedAt: new Date().toISOString() })
        phase1Cid = undefined
        phase1Record = undefined
        phase1Usage = undefined
        p1Rotation++
      }

      const winDeltaRegPath = windows.length === 1 ? registriesPath : path.join(workDir, `win_${win.windowIndex}_reg_delta.json`)
      const winPlanPath = windows.length === 1 ? planPath : path.join(workDir, `win_${win.windowIndex}_plan.json`)
      const isWarm = Boolean(phase1Cid)
      const label = windows.length === 1
        ? '子代理 · 主会话（注册表 + 短篇复用）'
        : (p1Rotation > 1 ? `子代理 · 阶段一滚动规划 (轮换#${p1Rotation})` : '子代理 · 阶段一滚动规划')

      const p1Dynamic = [
        `【当前窗口规划任务】第 ${win.windowIndex}/${windows.length} 窗（第 ${win.chapterStart}–${win.chapterEnd} 章，行号 L${win.startLine}–L${win.endLine}，${win.chars} 字）：`,
        `- 本窗原文文件（带 L 行号）：\`${win.filePath}\``,
        ...(fs.existsSync(registriesPath) ? [`- 已有全局注册表（严禁改动已锁定角色音色与既有资产名）：\`${registriesPath}\``] : []),
        `- 集号请严格从 **第 ${nextEpisodeNumber} 集** 起连续递增编号！`,
        `请简洁高效思考，立即写出两个精简 JSON 文件并结束本轮（给出准确整数 \`startLine\` 和 \`endLine\`）：`,
        `1. \`${winDeltaRegPath}\`：四类标准资产（characters 含性别/极简标准服装名/锁定音色 ` + '`纯名称＝⏱️[音色描述（XX岁左右）]｜XX岁`' + `、scenes 三段式、props、creatures、crowds）；`,
        `2. \`${winPlanPath}\`：{"episodes":[{"episode":${nextEpisodeNumber},"title":"集标题","startLine":${win.startLine},"endLine":${win.endLine},"notes":"80字内核心冲突与结尾钩子"}]}`,
      ].join('\n')

      const prompt = isWarm
        ? `请**复用当前会话已有规范**，继续完成下方窗口规划：\n${p1Dynamic}`
        : `${phase1SharedPrefix.text}\n\n${p1Dynamic}`

      const res = await runTrackedSubAgent(job, {
        label,
        prompt,
        promptPreview: isWarm ? prompt : `[跨会话共享前缀已内联 ${Math.round(phase1SharedPrefix.totalBytes / 1024)}KB（${phase1SharedPrefix.inlinedFiles.join(' + ')}）]\n${p1Dynamic}`,
        cwd: workDir,
        model: job.model,
        mode: 'auto',
        addDirs: [workDir, skill.sourceDir, REPO_ROOT],
        conversationId: phase1Cid,
        reuseRecord: phase1Record,
        keepRunningAfterTurn: wIdx < windows.length - 1,
        timeoutSec: 420,
        signal,
      })
      phase1Cid = res.conversationId || phase1Cid
      phase1Record = res.record
      phase1Usage = res.usage ?? phase1Usage

      if (winDeltaRegPath !== registriesPath) mergeGlobalRegistries(registriesPath, winDeltaRegPath)

      const winPlanned = readEpisodePlan(winPlanPath)
      const normalizedWinPlan = (winPlanned.length > 0
        ? winPlanned
        : [{ episode: nextEpisodeNumber, title: `${dramaName}·第${nextEpisodeNumber}集`, startLine: win.startLine, endLine: win.endLine } as PlannedEpisode]
      ).map((ep, idx) => ({ ...ep, episode: nextEpisodeNumber + idx }))

      const sliceMap = materializeEpisodeSourceSlices({
        lines,
        window: win,
        episodes: normalizedWinPlan,
        workDir,
      })
      for (const ep of normalizedWinPlan) {
        allPlannedEpisodes.push({ ...ep, sourceFile: sliceMap.get(ep.episode) })
      }
      nextEpisodeNumber += normalizedWinPlan.length
    }

    if (phase1Record && phase1Record.status === 'running' && allPlannedEpisodes.length > 3) {
      updateSubAgentRecord(job, phase1Record, { status: 'done', endedAt: new Date().toISOString() })
    }
    fs.writeFileSync(planPath, JSON.stringify({ episodes: allPlannedEpisodes }, null, 2), 'utf8')
    const episodesPlan = allPlannedEpisodes
    updateAgyJobStep(
      job,
      'registry',
      'done',
      `已完成 ${windows.length} 窗规划：共 ${episodesPlan.length} 集并物理切片就绪`,
    )

    const phase2SharedPrefix = buildSharedSkillPrefix({
      headerLines: [
        `你是《${dramaName}》标准剧本写盘子代理。下方已完整内联项目 Skill、核心规范与全局注册表（严禁重复 read_file 上述已内联文档，严禁阅读整本小说、scripts/* 源码或 job.json）。`,
        ...(adaptationNotes ? [`额外改编要求：${adaptationNotes}`] : []),
        ...(skill.scripts.length ? [`配套脚本目录（按 SKILL.md 指示直接运行）：\`${path.join(skill.sourceDir, 'scripts')}\`（${skill.scripts.join(' / ')}）`] : []),
      ],
      skill,
      extraDocs: [{ title: '全局资产与锁定音色注册表（registries.json）', filePath: registriesPath, maxBytes: 40_000 }],
    })

    // Write a batch of episodes sequentially inside ONE warm conversation, rotating at >= 60% ctx.
    const runWarmBatch = async (
      batch: PlannedEpisode[],
      batchLabel: string,
      opts?: {
        seed?: { cid?: string; record?: AgyWorkflowAgentRecord; usage?: AgyWorkflowUsage }
        workerIndex?: number
        warmupGate?: CacheWarmupGate
      },
    ): Promise<string[]> => {
      const workerIndex = opts?.workerIndex ?? 0
      await opts?.warmupGate?.waitForWarmup(workerIndex)
      let cid = opts?.seed?.cid
      let activeRecord = opts?.seed?.record
      let lastUsage = opts?.seed?.usage
      let rotationIdx = 1
      const files: string[] = []

      try {
        for (let i = 0; i < batch.length; i++) {
          const ep = batch[i]!
          const targetFile = path.join(workDir, `ep${String(ep.episode).padStart(3, '0')}.md`)
          files.push(targetFile)

          if (cid && shouldRotateAgyContext(lastUsage)) {
            const pct = Math.round((lastUsage?.contextRatio ?? 0.6) * 100)
            appendAgyJobEvent(job, {
              ts: new Date().toISOString(),
              label: batchLabel,
              kind: 'info',
              detail: `子代理上下文已达 ${pct}%（≥60% 上限），自动轮换全新子代理并交接全局注册表续写第 ${ep.episode} 集`,
              conversationId: cid,
            })
            if (activeRecord) updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
            cid = undefined
            activeRecord = undefined
            lastUsage = undefined
            rotationIdx++
          }

          const isWarmReuse = Boolean(cid)
          const hasMoreInBatch = i < batch.length - 1
          const subLabel = rotationIdx > 1 ? `${batchLabel} (轮换#${rotationIdx})` : batchLabel

          for (let round = 1; round <= 3; round++) {
            const epSourceFile = ep.sourceFile || windows[0]!.filePath
            const epDynamic = [
              `【本批写盘任务】当前负责第 ${batch[0]!.episode}–${batch[batch.length - 1]!.episode} 集，先写 **第${ep.episode}集《${ep.title}》**：`,
              `- 本集独立原文切片（只需读这一小份切片）：\`${epSourceFile}\``,
              ...(ep.notes ? [`- 剧情要点：${ep.notes}`] : []),
              `- 严格复用全局注册表（\`${registriesPath}\`）中的资产名与锁定音色，控制思考深度，按 Skill 九条硬红线与每场 60–130 字台词一次定稿写入 \`${targetFile}\`（以 \`第${ep.episode}集：${ep.title}\` 开头）${hasValidatePy ? `，并运行 \`python3 "${skillValidatePy}" "${targetFile}"\` 修至 0 Error` : ''}。`,
            ].join('\n')
            const prompt = round > 1
              ? `校验脚本 \`${skillValidatePy}\` 对 \`${targetFile}\` 仍有报错，请精准修复报错行并重跑校验直至退出码为 0。`
              : isWarmReuse
                ? `请**复用当前会话已有规范与全局注册表**（无需重读 SKILL.md 和资产规范），继续写本批下一集：\n${epDynamic}`
                : `${phase2SharedPrefix.text}\n\n${epDynamic}`

            const res = await runTrackedSubAgent(job, {
              label: subLabel,
              prompt,
              promptPreview: (round > 1 || isWarmReuse)
                ? prompt
                : `[跨会话共享前缀已内联 ${Math.round(phase2SharedPrefix.totalBytes / 1024)}KB（${phase2SharedPrefix.inlinedFiles.join(' + ')}）]\n${epDynamic}`,
              cwd: workDir,
              model: job.model,
              mode: 'auto',
              addDirs: [workDir, skill.sourceDir, REPO_ROOT],
              conversationId: cid,
              reuseRecord: activeRecord,
              keepRunningAfterTurn: hasMoreInBatch,
              timeoutSec: 600,
              signal,
              onFirstActivity: workerIndex === 0 ? () => opts?.warmupGate?.markWarm() : undefined,
            })
            cid = res.conversationId || cid
            activeRecord = res.record
            lastUsage = res.usage ?? lastUsage

            if (!fs.existsSync(targetFile)) continue
            if (!hasValidatePy) break
            const check = await runPythonScript([skillValidatePy, targetFile])
            if (check.code === 0) break
            if (round === 3) {
              throw new Error(`第 ${ep.episode} 集经 3 轮校验仍未通过：\n${(check.stdout || check.stderr).slice(0, 500)}`)
            }
            appendAgyJobEvent(job, {
              ts: new Date().toISOString(),
              label: subLabel,
              kind: 'retry',
              detail: `第 ${ep.episode} 集校验发现错误，复用会话定向修复 R${round + 1}`,
              conversationId: cid,
            })
          }
          if (!fs.existsSync(targetFile)) {
            throw new Error(`未产出第 ${ep.episode} 集剧本文件：${targetFile}`)
          }
        }
      } finally {
        if (workerIndex === 0) opts?.warmupGate?.markWarm()
      }

      if (activeRecord && activeRecord.status === 'running') {
        updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
      }
      return files
    }

    // Phase 2: Short novel (<=3 eps) reuses Phase 1's single warm session (100% cache hit);
    // Long novel (>=4 eps) shards into 4-episode batches concurrently, each reusing its own warm session <= 60% ctx.
    let epFiles: string[] = []
    if (episodesPlan.length <= 3 && windows.length === 1) {
      updateAgyJobStep(job, 'write', 'running', `复用同一温会话逐集写盘 ${episodesPlan.length} 集（≤60% 上下文保护）`)
      epFiles = await runWarmBatch(episodesPlan, '子代理 · 主会话（注册表 + 短篇复用）', {
        seed: { cid: phase1Cid, record: phase1Record, usage: phase1Usage },
      })
    } else {
      const batches = chunkItems(episodesPlan, 4)
      const warmupGate = createCacheWarmupGate(signal)
      updateAgyJobStep(job, 'write', 'running', `并发调度 ${batches.length} 路温会话子代理（首路热身共享前缀缓存 + ≤60% 自动轮换）`)
      const nested = await Promise.all(batches.map((batch, idx) =>
        runWarmBatch(batch, `子代理 · 批次${idx + 1} (第${batch[0]!.episode}-${batch[batch.length - 1]!.episode}集)`, {
          workerIndex: idx,
          warmupGate,
        }),
      ))
      epFiles = nested.flat()
    }

    const mergedText = epFiles.map(f => fs.readFileSync(f, 'utf8').trim()).filter(Boolean).join('\n\n') + '\n'
    fs.writeFileSync(outScriptPath, mergedText, 'utf8')
    updateAgyJobStep(job, 'write', 'done', `全部 ${episodesPlan.length} 集温会话写盘合并完成`)

    // Phase 3: Cross-Episode Final Validation
    let lastValidation = '已由所选项目 Skill 内置流程验收'
    if (hasValidatePy) {
      updateAgyJobStep(job, 'validate', 'running', '跨集总表 9 重硬校验终审')
      let cid: string | undefined
      let passed = false
      for (let round = 1; round <= 2; round++) {
        const check = await runPythonScript([skillValidatePy, outScriptPath])
        lastValidation = `${check.stdout}\n${check.stderr}`.trim()
        if (check.code === 0) {
          passed = true
          break
        }
        appendAgyJobEvent(job, {
          ts: new Date().toISOString(),
          label: '跨集终审',
          kind: 'retry',
          detail: `合并终审发现跨集一致性错误，启动修复 R${round}`,
          conversationId: cid,
        })
        const fixRes = await runTrackedSubAgent(job, {
          label: `子代理 · 跨集终审修复 R${round}`,
          prompt: `合并后的总剧本 \`${outScriptPath}\` 在运行 \`python3 "${skillValidatePy}" "${outScriptPath}"\` 时报以下错误，请精准修复并重跑校验直至退出码为 0：\n\n${lastValidation.slice(0, 3500)}`,
          cwd: workDir,
          model: job.model,
          mode: 'auto',
          addDirs: [workDir, skill.sourceDir, REPO_ROOT],
          conversationId: cid,
          timeoutSec: 420,
          signal,
        })
        cid = fixRes.conversationId || cid
      }
      if (!passed) {
        updateAgyJobStep(job, 'validate', 'failed', '跨集 9 重校验未通过')
        throw new Error(`项目 Skill 跨集校验未通过：\n${lastValidation.slice(0, 600)}`)
      }
    }

    const finalScript = fs.readFileSync(outScriptPath, 'utf8')
    const episodes = parseStandardScriptEpisodes(finalScript)
    const assets = parseStandardScriptAssets(finalScript)
    const MAX_PREVIEW_CHARS = 200_000
    const scriptTruncated = finalScript.length > MAX_PREVIEW_CHARS
    updateAgyJobStep(job, 'validate', 'done', `0 Error 通过（${episodes.length} 集 / ${assets.length} 项资产）`)
    finishAgyJob(job, 'done', {
      result: {
        dramaName,
        scriptText: scriptTruncated ? finalScript.slice(0, MAX_PREVIEW_CHARS) : finalScript,
        scriptTruncated,
        totalScriptChars: finalScript.length,
        scriptPath: outScriptPath,
        validationSummary: lastValidation,
        episodes: episodes.map(e => ({ number: e.number, title: e.title, sceneCount: e.sceneCount })),
        assets,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!signal.aborted) finishAgyJob(job, 'failed', { error: msg })
  }
}
