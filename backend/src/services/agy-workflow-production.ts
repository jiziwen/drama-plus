import fs from 'node:fs'
import path from 'node:path'
import {
  appendAgyJobEvent,
  computeProjectReadiness,
  finishAgyJob,
  updateAgyJobStep,
  updateSubAgentRecord,
  type AgyWorkflowAgentRecord,
  type AgyWorkflowJob,
} from './agy-workflow-jobs.js'
import { runPythonScript, runTrackedSubAgent } from './agy-workflow-novel.js'
import { isValidGenericStoryboardPack, saveCustodyJobMeta } from './agy-workflow-resume.js'
import { agyWorkflowPool, shouldRotateAgyContext, type AgyWorkflowUsage } from './agy-workflow-runner.js'
import { REPO_ROOT, type AgyWorkflowSkill } from './agy-workflow-skills.js'
import {
  buildSharedSkillPrefix,
  createCacheWarmupGate,
} from './agy-prompt-cache.js'
import {
  chunkItems,
  exportProjectAssetsWhitelist,
  mergeGenericEpisodePacks,
} from './agy-workflow-script-utils.js'
import { commitDramaPackImport, parseDramaPackJsonInput } from './script-video-pack-import.js'
import type { ScriptVideoStore } from './script-video-store.js'

type CardLike = {
  id: string
  status?: string
  videoUrl?: string
}

export async function executeStoryboardJob(params: {
  store: ScriptVideoStore
  job: AgyWorkflowJob
  workDir: string
  signal: AbortSignal
  projectId: string
  episodeNumbers: number[]
  skill: AgyWorkflowSkill
}): Promise<void> {
  const { store, job, workDir, signal, projectId, episodeNumbers, skill } = params

  try {
    agyWorkflowPool.setMaxConcurrency(job.concurrency)
    const project = await store.get(projectId)
    const targetEps = project.episodes
      .map((ep, idx) => ({ ep, number: ep.number ?? idx + 1 }))
      .filter(item => episodeNumbers.length === 0 || episodeNumbers.includes(item.number))
      .filter(item => Boolean(item.ep.script?.trim()))
    if (targetEps.length === 0) throw new Error('所选分集暂无标准剧本，请先从「03 小说转剧本」推送或录入剧本')

    const combinedScriptPath = path.join(workDir, 'episodes-input.md')
    const outDir = path.join(workDir, 'storyboard-out')
    fs.mkdirSync(path.join(outDir, '_work'), { recursive: true })
    const scriptChunks = targetEps.map(({ ep, number }) => {
      const text = ep.script.trim()
      return /^第\d+集[：:]/u.test(text) ? text : `第${number}集：${ep.title.replace(/^第\d+集[·：:\s]*/u, '')}\n${text}`
    })
    fs.writeFileSync(combinedScriptPath, `${scriptChunks.join('\n\n')}\n`, 'utf8')

    const splitIndexPy = path.join(skill.sourceDir, 'scripts', 'split_and_index_series.py')
    const qcPackPy = path.join(skill.sourceDir, 'scripts', 'qc_and_pack.py')
    const mergedPath = path.join(outDir, 'merged-pack.json')
    const importedNums = targetEps.map(t => t.number).sort((a, b) => a - b)
    const exportedAssets = exportProjectAssetsWhitelist(project, outDir)
    const styleProfile = exportedAssets.styleProfile
    const qcProjectAssetsArg = ` --project-assets "${exportedAssets.jsonPath}"`
    const styleRuleLine = `【画风锁定 · ${styleProfile.name}】：每段画质头必须原样使用 \`${styleProfile.qualityHeader}\`（真实战损/流血段可用 \`${styleProfile.combatQualityHeader}\`）；${styleProfile.vfxDirective}${styleProfile.forbiddenTerms.length ? `；严禁串风词：${styleProfile.forbiddenTerms.join(' / ')}` : ''}`
    const customScriptsHint = skill.scripts.length
      ? `配套脚本目录（按 SKILL.md 指示直接运行校验/打包，严禁读取源码）：\`${path.join(skill.sourceDir, 'scripts')}\`（${skill.scripts.join(' / ')}）`
      : ''
    const sharedStoryboardPrefix = buildSharedSkillPrefix({
      headerLines: [
        `你是《${project.title}》分镜导演子代理。下方已完整内联项目分镜 Skill、核心参考规范与项目真实资产白名单（共 ${exportedAssets.count} 项，含已建档群众 ${exportedAssets.crowdCount} 项）。`,
        '**铁律**：严禁再调用 read_file 重读下方已内联的规范/资产文档，严禁读取 `scripts/*.py` 源码、`references/source-pack/` 全文或 `job.json`；直接高效落盘并运行终端校验脚本。',
        ...(customScriptsHint ? [customScriptsHint] : []),
        '',
        '【质量左移 7 条必守硬红线（全部由 12 重脚本直接拦截）】：',
        `0. ${styleRuleLine}`,
        '1. 所有 `@资产名`（含已建档群众资产）100% 对齐真实资产白名单，0 断链、0 幽灵资产；同款制服 ≥2 人同框必须附 3–4 字外貌差异锚点 + 前后景深错位防双胞胎；',
        '2. 单人近景/特写/中近景严禁写「谁看向/锁向画外 @另一角色」及画外人表情，只写纯绝对方向（如【画面右侧】方向）；',
        '3. `【锚定特效与碰撞】` 只写纯粹环境光影/粒子/战斗碰撞，严禁写任何人物面部/眼部/血丝/泪光/神态词；全文禁写眼底血丝/红血丝/眼眶泛红/面部汗珠/双目放光/瞳孔反光；',
        '4. OS/画外音/系统信息音切角色画面必写「双唇紧闭不开口说话」，无声镜禁写开口/张嘴词；',
        '5. 段尾留白硬红线：末镜终点 − 末句音频终点 ≥ 0.5s；',
        '6. `【音效】` 禁含 @资产、引号与文学虚词；`@资产名` 与 `｜` 间留 1 空格。',
        '【高效直出】：控制思考深度，不要在思考中反复心算整集秒数，先快速写出草稿落盘，再运行校验脚本精准定位并局部 edit_file 修复。',
      ],
      skill,
      extraDocs: [{ title: `项目真实资产白名单（共 ${exportedAssets.count} 项，含群众 ${exportedAssets.crowdCount} 项）`, filePath: exportedAssets.briefPath, maxBytes: 40_000 }],
    })
    const prefixSummaryTag = `[跨会话共享前缀已内联 ${Math.round(sharedStoryboardPrefix.totalBytes / 1024)}KB（${sharedStoryboardPrefix.inlinedFiles.join(' + ')}）]`

    if (fs.existsSync(splitIndexPy) && fs.existsSync(qcPackPy)) {
      const seriesIndexFile = path.join(outDir, '_pipeline/series_index.json')
      if (!fs.existsSync(seriesIndexFile)) {
        updateAgyJobStep(job, 'index', 'running', `运行 ${skill.id} 拆集与全卷 180° 轴线锚点（画风：${styleProfile.name} · 真实资产 ${exportedAssets.count} 项）`)
        const splitRes = await runPythonScript([splitIndexPy, '--drama-name', project.title, '--out-dir', outDir, '--batch-size', '2', '--volumes', `正文:${combinedScriptPath}`])
        if (splitRes.code !== 0) throw new Error(`剧本预检/拆集失败：${(splitRes.stderr || splitRes.stdout).slice(0, 400)}`)
      }
      const indexData = JSON.parse(fs.readFileSync(seriesIndexFile, 'utf8')) as {
        anchor_path: string
        episodes: Array<{ episode: number; title: string; file: string; scene_count: number }>
        batches: Array<{ key: string; episodes: number[] }>
      }
      updateAgyJobStep(
        job,
        'index',
        'done',
        `已建 ${indexData.episodes.length} 集轴线锚点 · 画风「${styleProfile.name}」· 资产 ${exportedAssets.count} 项`,
      )

      updateAgyJobStep(job, 'generate', 'running', `总代理并发调度 ${indexData.batches.length} 路分镜子代理（跨会话前缀缓存 + 2 集/批温会话）`)
      const epByNum = new Map(indexData.episodes.map(e => [e.episode, e]))
      const hasPack = (epNum: number) => {
        const prefix = `ep${String(epNum).padStart(3, '0')}_`
        return fs.readdirSync(outDir).some(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json'))
      }
      const warmupGate = createCacheWarmupGate(signal)

      await Promise.all(indexData.batches.map(async (batch, batchIdx) => {
        if (batch.episodes.every(epNum => hasPack(epNum))) {
          if (batchIdx === 0) warmupGate.markWarm()
          appendAgyJobEvent(job, { ts: new Date().toISOString(), label: '断点续跑', kind: 'info', detail: `分镜批次 ${batch.key}（第 ${batch.episodes.join(',')} 集）已通过 12 重质检，0-Token 跳过` })
          return
        }
        await warmupGate.waitForWarmup(batchIdx)
        let cid: string | undefined
        let activeRecord: AgyWorkflowAgentRecord | undefined
        let lastUsage: AgyWorkflowUsage | undefined
        let rotationIdx = 1

        try {
          for (let i = 0; i < batch.episodes.length; i++) {
            const epNum = batch.episodes[i]!
            if (hasPack(epNum)) {
              appendAgyJobEvent(job, { ts: new Date().toISOString(), label: `分镜 ${batch.key}`, kind: 'info', detail: `断点续跑：第 ${epNum} 集分镜包已落盘通过，0-Token 跳过` })
              continue
            }
            const epInfo = epByNum.get(epNum)
            if (!epInfo) continue

            if (cid && shouldRotateAgyContext(lastUsage)) {
              const pct = Math.round((lastUsage?.contextRatio ?? 0.6) * 100)
              appendAgyJobEvent(job, {
                ts: new Date().toISOString(),
                label: `分镜 ${batch.key}`,
                kind: 'info',
                detail: `分镜子代理上下文达 ${pct}%（≥60% 上限），自动轮换新会话并交接全卷轴线锚点续写第 ${epNum} 集`,
                conversationId: cid,
              })
              if (activeRecord) updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
              cid = undefined
              activeRecord = undefined
              lastUsage = undefined
              rotationIdx++
            }

            const padEp = String(epNum).padStart(3, '0')
            const axisFile = path.join(outDir, `_work/ep${padEp}_axis.txt`)
            const draftFile = path.join(outDir, `_work/ep${padEp}_draft.txt`)
            const hasMoreInBatch = batch.episodes.slice(i + 1).some(n => !hasPack(n))
            const subLabel = rotationIdx > 1 ? `子代理 · 分镜 ${batch.key} (轮换#${rotationIdx})` : `子代理 · 分镜 ${batch.key}`

            for (let round = 1; round <= 3; round++) {
              if (hasPack(epNum)) break
              const isWarmReuse = Boolean(cid)
              const dynamicTask = [
                `【本批专属任务】批次 ${batch.key} · 当前完成第${padEp}集《${epInfo.title}》（场次：${epInfo.scene_count}）`,
                `- 本集剧本：\`${epInfo.file}\``,
                `- 全卷轴线锚点（核对上集尾衔接）：\`${indexData.anchor_path}\``,
                `写出 \`${axisFile}\` 与 \`${draftFile}\`，并运行：`,
                `\`python3 "${qcPackPy}" --drama-name "${project.title}" --out-dir "${outDir}" --ep ${epNum} --draft "${draftFile}" --axis "${axisFile}"${qcProjectAssetsArg}\``,
                `必须 0 Error（12 重门禁退出码 0）产出 \`_分镜导入包.json\`。`,
              ].join('\n')
              const prompt = round > 1
                ? `第 ${epNum} 集仍未通过 12 重硬质检，请修复 \`${draftFile}\` / \`${axisFile}\` 并重跑 \`qc_and_pack.py\`（保留 \`--project-assets\`）直至退出码为 0。`
                : isWarmReuse
                  ? `请**复用当前会话已掌握的导演规范、真实资产表与标杆示范**（无需重读上述文档），继续完成本批下一集：\n${dynamicTask}`
                  : `${sharedStoryboardPrefix.text}\n\n${dynamicTask}`

              const res = await runTrackedSubAgent(job, {
                label: subLabel,
                prompt,
                promptPreview: (round > 1 || isWarmReuse) ? prompt : `${prefixSummaryTag}\n${dynamicTask}`,
                cwd: outDir,
                model: job.model,
                mode: 'auto',
                addDirs: [workDir, skill.sourceDir, REPO_ROOT],
                conversationId: cid,
                reuseRecord: activeRecord,
                keepRunningAfterTurn: hasMoreInBatch,
                timeoutSec: 1200,
                signal,
                onFirstActivity: batchIdx === 0 ? () => warmupGate.markWarm() : undefined,
              })
              cid = res.conversationId || cid
              activeRecord = res.record
              lastUsage = res.usage ?? lastUsage
            }

            if (!hasPack(epNum)) {
              throw new Error(`第 ${epNum} 集经 3 轮仍未通过分镜硬质检`)
            }
          }
        } finally {
          if (batchIdx === 0) warmupGate.markWarm()
        }

        if (activeRecord && activeRecord.status === 'running') {
          updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
        }
      }))
      updateAgyJobStep(job, 'generate', 'done', '全部批次分镜 12 重硬质检通过')

      const nums = indexData.episodes.map(e => e.episode).sort((a, b) => a - b)
      const mergeRes = await runPythonScript([
        qcPackPy, '--out-dir', outDir, '--merge-all', '--start-ep', String(nums[0]), '--end-ep', String(nums[nums.length - 1]), '--out-merged', mergedPath,
      ])
      if (mergeRes.code !== 0) throw new Error(`合并分镜包失败：${mergeRes.stderr || mergeRes.stdout}`)
    } else {
      updateAgyJobStep(job, 'index', 'done', `已按 2 集/批切片（共 ${targetEps.length} 集）${exportedAssets ? ` · 对齐 ${exportedAssets.count} 项真实资产` : ''}`)
      const epSrcDir = path.join(outDir, '_episodes_src')
      fs.mkdirSync(epSrcDir, { recursive: true })
      const epEntries = targetEps.map(({ ep, number }) => {
        const padEp = String(number).padStart(3, '0')
        const cleanTitle = ep.title.replace(/^第\d+集[·：:\s]*/u, '').trim() || `第${number}集`
        const scriptFile = path.join(epSrcDir, `ep${padEp}.txt`)
        const packFile = path.join(outDir, `ep${padEp}_pack.json`)
        const text = ep.script.trim()
        const fullScript = /^第\d+集[：:]/u.test(text) ? text : `第${number}集：${cleanTitle}\n${text}`
        fs.writeFileSync(scriptFile, `${fullScript}\n`, 'utf8')
        return { episodeNumber: number, padEp, title: `第${number}集·${cleanTitle}`, script: fullScript, scriptFile, filePath: packFile }
      })
      const genericBatches = chunkItems(epEntries, 2)
      const genericWarmup = createCacheWarmupGate(signal)
      updateAgyJobStep(job, 'generate', 'running', `并发调度 ${genericBatches.length} 路分镜子代理（跨会话前缀缓存 + 2 集/批温会话）`)

      await Promise.all(genericBatches.map(async (batch, bIdx) => {
        const batchKey = `B${String(bIdx + 1).padStart(2, '0')}_ep${batch[0]!.padEp}-${batch[batch.length - 1]!.padEp}`
        if (batch.every(item => isValidGenericStoryboardPack(item.filePath))) {
          if (bIdx === 0) genericWarmup.markWarm()
          appendAgyJobEvent(job, { ts: new Date().toISOString(), label: '断点续跑', kind: 'info', detail: `通用分镜批次 ${batchKey} 已落盘，0-Token 跳过` })
          return
        }
        await genericWarmup.waitForWarmup(bIdx)
        let cid: string | undefined
        let activeRecord: AgyWorkflowAgentRecord | undefined
        let lastUsage: AgyWorkflowUsage | undefined
        let rotationIdx = 1

        try {
          for (let i = 0; i < batch.length; i++) {
            const item = batch[i]!
            if (isValidGenericStoryboardPack(item.filePath)) {
              appendAgyJobEvent(job, { ts: new Date().toISOString(), label: `分镜 ${batchKey}`, kind: 'info', detail: `断点续跑：第 ${item.episodeNumber} 集分镜包已落盘，0-Token 跳过` })
              continue
            }
            if (cid && shouldRotateAgyContext(lastUsage)) {
              const pct = Math.round((lastUsage?.contextRatio ?? 0.6) * 100)
              appendAgyJobEvent(job, {
                ts: new Date().toISOString(),
                label: `分镜 ${batchKey}`,
                kind: 'info',
                detail: `子代理上下文达 ${pct}%（≥60% 上限），自动轮换新会话继续第 ${item.episodeNumber} 集`,
                conversationId: cid,
              })
              if (activeRecord) updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
              cid = undefined
              activeRecord = undefined
              lastUsage = undefined
              rotationIdx++
            }

            const hasMore = i < batch.length - 1
            const subLabel = rotationIdx > 1 ? `子代理 · ${skill.id} ${batchKey} (轮换#${rotationIdx})` : `子代理 · ${skill.id} ${batchKey}`
            const schemaHint = `JSON 格式（直接落盘至 \`${item.filePath}\`）：{"schema":"drama-pack-v1","assets":[],"episodes":[{"number":${item.episodeNumber},"title":"${item.title}","assetNames":["@资产真名不带@"],"segments":[{"title":"第1段·短标题","duration":22.0,"summary":"承上启下摘要","combat":false,"preservePromptFormat":true,"assetNames":["资产真名"],"prompt":"完整分镜纯文本提示词"}]}]}`
            const dynamicTask = [
              `【本批专属任务】批次 ${batchKey} · 当前写出第${item.padEp}集《${item.title}》`,
              `- 本集独立剧本：\`${item.scriptFile}\``,
              `- 若该 Skill 在 \`scripts/\` 下配有自定义质检或打包脚本，须严格按 SKILL.md 运行通过后再交付；${schemaHint}`,
            ].join('\n')
            const prompt = cid
              ? `请**复用当前会话已掌握的 Skill 规范与项目真实资产表**，继续写出本批下一集：\n${dynamicTask}`
              : `${sharedStoryboardPrefix.text}\n\n${dynamicTask}`

            const res = await runTrackedSubAgent(job, {
              label: subLabel,
              prompt,
              promptPreview: cid ? prompt : `${prefixSummaryTag}\n${dynamicTask}`,
              cwd: outDir,
              model: job.model,
              mode: 'auto',
              addDirs: [workDir, skill.sourceDir, REPO_ROOT],
              conversationId: cid,
              reuseRecord: activeRecord,
              keepRunningAfterTurn: hasMore,
              timeoutSec: 1200,
              signal,
              onFirstActivity: bIdx === 0 ? () => genericWarmup.markWarm() : undefined,
            })
            cid = res.conversationId || cid
            activeRecord = res.record
            lastUsage = res.usage ?? lastUsage
          }
        } finally {
          if (bIdx === 0) genericWarmup.markWarm()
        }
        if (activeRecord && activeRecord.status === 'running') {
          updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
        }
      }))

      mergeGenericEpisodePacks(epEntries, mergedPath)
      updateAgyJobStep(job, 'generate', 'done', `全部 ${epEntries.length} 集通用分镜包已生成并合并`)
    }

    updateAgyJobStep(job, 'commit', 'running', '免导入直写分镜至当前项目并自动绑定 @资产')
    const rawPack = JSON.parse(fs.readFileSync(mergedPath, 'utf8')) as Record<string, unknown>
    const committed = await commitDramaPackImport(store, projectId, parseDramaPackJsonInput(rawPack), {
      conflictPolicy: 'update',
      overwriteExistingMedia: false,
    })
    updateAgyJobStep(job, 'commit', 'done', `已免导入直写 ${importedNums.length} 集分镜`)
    finishAgyJob(job, 'done', { result: { importedEpisodes: importedNums, summary: committed.summary } })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!signal.aborted) finishAgyJob(job, 'failed', { error: msg })
  }
}

export async function executeCustodyJob(params: {
  store: ScriptVideoStore
  job: AgyWorkflowJob
  workDir: string
  signal: AbortSignal
  projectId: string
  episodeNumbers: number[]
  mode: 'fast-draw' | 'polish-only' | 'polish-and-draw'
  skill: AgyWorkflowSkill
  localCookieHeader?: string
  localOrigin?: string
}): Promise<void> {
  const { store, job, workDir, signal, projectId, episodeNumbers, mode, skill, localCookieHeader, localOrigin } = params
  const sessionFile = path.join(workDir, '.local-session.json')

  try {
    agyWorkflowPool.setMaxConcurrency(job.concurrency)
    saveCustodyJobMeta(workDir, { mode })
    const project = await store.get(projectId)
    const readiness = computeProjectReadiness(project)
    const willDraw = mode === 'fast-draw' || mode === 'polish-and-draw'
    if (willDraw && !readiness.allAssetsReady) {
      throw new Error(`拒绝带病发片：当前还有 ${readiness.missingImages.length} 项缺配图、${readiness.missingVoices.length} 位角色缺参考音色，请先手动补齐资产！`)
    }

    const targets = project.episodes
      .map((ep, idx) => ({ ep, number: ep.number ?? idx + 1 }))
      .filter(item => episodeNumbers.length === 0 || episodeNumbers.includes(item.number))
      .filter(item => item.ep.cards.length > 0)
      .map((item) => {
        const cards = item.ep.cards as unknown as CardLike[]
        const pendingCards = cards.filter(c => c.status !== 'ready' && !c.videoUrl)
        return { ...item, pendingCards }
      })
      .filter(item => item.pendingCards.length > 0)

    if (targets.length === 0) {
      updateAgyJobStep(job, 'custody', 'skipped', '所选分集暂无待处理分镜（已完成或未生成分镜）')
      finishAgyJob(job, 'done', { result: { skipped: true, reason: '无待处理分镜' } })
      return
    }

    // Write short-lived local session credential file (0600, deleted in finally) for the skill's native CLI
    const localBaseUrl = (localOrigin && /^http:\/\/(localhost|127\.0\.0\.1):3013$/u.test(localOrigin))
      ? localOrigin
      : 'http://localhost:3013'
    fs.writeFileSync(
      sessionFile,
      JSON.stringify({ baseUrl: localBaseUrl, cookie: localCookieHeader || '' }, null, 2),
      { mode: 0o600 },
    )

    const cliTs = path.join(skill.sourceDir, 'scripts', 'cli.ts')
    const backendDir = path.join(REPO_ROOT, 'backend')
    const hasNativeCli = fs.existsSync(cliTs)

    updateAgyJobStep(job, 'custody', 'running', `并发调度 ${targets.length} 集原生执行 ${skill.relDir}`)

    let totalUpdated = 0
    let totalSubmitted = 0
    const allDialogueDiff: unknown[] = []

    await Promise.all(targets.map(async ({ ep: episode, number: episodeNumber, pendingCards }) => {
      const epWorkDir = path.join(workDir, `ep${String(episodeNumber).padStart(3, '0')}`)
      fs.mkdirSync(epWorkDir, { recursive: true })
      const summaryPath = path.join(epWorkDir, 'custody-summary.json')

      if (mode === 'polish-only' && fs.existsSync(summaryPath)) {
        appendAgyJobEvent(job, { ts: new Date().toISOString(), label: '断点续跑', kind: 'info', detail: `第 ${episodeNumber} 集精修汇总已落盘，0-Token 跳过` })
      } else {
        const authInstruction = mode === 'fast-draw'
          ? '【极速直抽模式（已左移 12 重分镜门禁）】：先执行 0-Token `pull`（自动确定性预清洗）与 `gate` 体检；若 `preflight/gate` 无阻断级报错（无断链/无配额超限/无段尾截断/无缺音色），**直接跳过整集 Pass 1 重写与 Pass 2 盲听，立即规划 Wave 1 并执行动态 N×4 发片 → 静默轮询 → 2×3 接触表实景审帧与防站位污染锁帧 → Wave 2 发片**；仅当 `gate` 报出零星错误时，只对报错分段做最小定向修复后立即开抽！'
          : mode === 'polish-and-draw'
            ? '完整执行「拉取预清洗 → Pass 1 导演精修 ↔ Pass 2 独立盲听子代理闭环 → 6 重硬门禁 → 写回 → 动态 N×4 发片（Wave 1）→ 静默轮询 → 2×3 接触表实景审帧与锁帧 → Wave 2 发片」'
            : '仅精修与写回模式：执行「拉取预清洗 → Pass 1 导演精修 ↔ Pass 2 独立盲听子代理闭环 → 6 重硬门禁 → 写回」，**严禁提交生视频或消耗积分**！'
        const prompt = [
          `你是《${project.title}》第 ${episodeNumber} 集的全自动托管总控 Agent。请**100% 严格按项目 Skill 与下方授权模式执行**，绝不跳过必要硬门禁！`,
          `【项目 Skill】：\`${skill.skillMdPath}\`（目录：\`${skill.sourceDir}\`）`,
          `【目标本机服务】：\`${localBaseUrl}\`（严禁操作线上域名）`,
          `【本机临时会话凭证】：\`${sessionFile}\`（传给 \`--cookie-file "${sessionFile}" --base-url "${localBaseUrl}"\`）`,
          `【目标项目】：projectId = \`${projectId}\` | episodeId = \`${episode.id}\` | 第 ${episodeNumber} 集（共 ${pendingCards.length} 段待处理）`,
          `【任务工作目录】：\`${epWorkDir}\``,
          `【授权范围】：${authInstruction}`,
          ...(hasNativeCli ? [
            `【本机 CLI 调用方式（严禁使用 pnpm，必须使用 npm --prefix）】：\`npm --prefix "${backendDir}" exec -- tsx "${cliTs}" <command> --base-url "${localBaseUrl}" --cookie-file "${sessionFile}" ...\``,
            `重要提示：请直接读取 \`${skill.skillMdPath}\` 按 V3.1 混合托管流水线依次执行 pull → ${mode === 'fast-draw' ? '0-Token 终检（仅对报错段最小修复）' : '导演精修/独立盲听子代理'} → gate（0 Error）→ apply${willDraw ? ' → submit / poll / sheet / 实景读图审帧 / lock-frame / Wave 2 submit' : ''}。`,
          ] : [`请先完整读取 \`${skill.skillMdPath}\` 及其配套脚本，并按规范完整执行本集任务。`]),
          `【上下文与缓存纪律】：拉取/预清洗/6重硬门禁/写回/N×4发片/轮询/拼2×3接触表一律走 0-Token 本地 CLI；本代理及拉起的子代理严控上下文不超过 60%，同角色修复务必续接原会话复用缓存。`,
          `【收尾汇报文件】：全部完成后，把结构化汇总写入 \`${summaryPath}\`（JSON）：{"updatedCards":0,"submittedVideos":0,"dialogueDiff":[{"cardIndex":1,"before":"原句","after":"改后","reason":"原因"}]}`,
        ].join('\n')
        await runTrackedSubAgent(job, {
          label: `Agy Agent · ${skill.id} (第${episodeNumber}集)`,
          prompt,
          cwd: epWorkDir,
          model: job.model,
          mode: 'auto',
          addDirs: [epWorkDir, workDir, skill.sourceDir, REPO_ROOT],
          timeoutSec: willDraw ? 2400 : 1200,
          signal,
        })
      }

      if (fs.existsSync(summaryPath)) {
        try {
          const s = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) as {
            updatedCards?: number
            submittedVideos?: number
            dialogueDiff?: unknown[]
          }
          totalUpdated += Number(s.updatedCards || 0)
          totalSubmitted += Number(s.submittedVideos || 0)
          if (Array.isArray(s.dialogueDiff)) allDialogueDiff.push(...s.dialogueDiff)
        } catch {
          // ignore malformed optional summary
        }
      }
    }))

    updateAgyJobStep(job, 'custody', 'done', `已完成 ${targets.length} 集原生托管流程`)
    finishAgyJob(job, 'done', {
      result: {
        episodes: targets.map(t => t.number),
        updatedCards: totalUpdated,
        submittedVideos: totalSubmitted,
        dialogueDiff: allDialogueDiff,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!signal.aborted) finishAgyJob(job, 'failed', { error: msg })
  } finally {
    try {
      if (fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile)
    } catch {
      // ignore cleanup error
    }
  }
}
