import fs from 'node:fs'
import path from 'node:path'
import type { LocalAgyPool } from './agy-runner.js'
import type { OrchestratorDramaClient } from './drama-client.js'
import { REPO_ROOT, SKILL_DIRS, SKILL_SCRIPTS, runPython, runWithConcurrency } from './shell-helpers.js'
import type { PipelineStateStore } from './state-store.js'
import type { PipelineRunConfig } from './types.js'

interface SeriesEpisodeMeta {
  episode: number
  title: string
  file: string
  scene_count: number
  total_spoken_chars: number
  ending_hook: string
}

interface SeriesBatchMeta {
  key: string
  vol_label: string
  batch_num: number
  episodes: number[]
  prev_hook: string
}

interface SeriesIndex {
  drama_name: string
  anchor_path: string
  episodes: SeriesEpisodeMeta[]
  batches: SeriesBatchMeta[]
}

export interface Stage2Output {
  storyboardDir: string
  mergedPackPath: string
  importedEpisodeNumbers: number[]
}

function findEpisodeArtifacts(outDir: string, epNum: number): { txtPath?: string; packPath?: string } {
  const prefix = `ep${String(epNum).padStart(3, '0')}_`
  if (!fs.existsSync(outDir)) return {}
  const files = fs.readdirSync(outDir)
  const txt = files.find(f => f.startsWith(prefix) && f.endsWith('_分镜.txt'))
  const pack = files.find(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json'))
  return {
    ...(txt ? { txtPath: path.join(outDir, txt) } : {}),
    ...(pack ? { packPath: path.join(outDir, pack) } : {}),
  }
}

function buildStoryboardBatchPrompt(
  indexData: SeriesIndex,
  batch: SeriesBatchMeta,
  missingEps: SeriesEpisodeMeta[],
  outDir: string,
  dramaName: string,
): string {
  const epByNum = new Map(indexData.episodes.map(e => [e.episode, e]))
  const eStart = missingEps[0]!.episode
  const eEnd = missingEps[missingEps.length - 1]!.episode
  const prevEp = epByNum.get(eStart - 1)
  const prevHook = prevEp ? prevEp.ending_hook : batch.prev_hook
  const workDir = path.join(outDir, '_work')
  const srcDir = path.join(outDir, '_episodes_src')
  const specPath = path.join(SKILL_DIRS.fengziStoryboard, 'references/storyboard-director-spec.md')
  const exemplarPath = path.join(SKILL_DIRS.fengziStoryboard, 'references/gold-segment-exemplar.md')

  const epLines = missingEps.map(ep =>
    `  - 第${String(ep.episode).padStart(3, '0')}集《${ep.title}》 | 剧本：\`${ep.file}\` | 场次：${ep.scene_count}场 | 约${ep.total_spoken_chars}字 | 集尾衔接：${ep.ending_hook}`,
  ).join('\n')

  return [
    `你是《${dramaName}》${batch.vol_label}分镜流水线【批次 ${String(batch.batch_num).padStart(2, '0')}（第 ${String(eStart).padStart(3, '0')}–${String(eEnd).padStart(3, '0')} 集）】专属分镜导演。`,
    `你的任务是高质量、零误差完成本批次全部 ${missingEps.length} 集剧本的电影级 3D CG 分镜脚本编写，并通过自动化 8 重硬质检脚本打包导出双产物（\`_分镜.txt\` + \`_分镜导入包.json\`）。`,
    ``,
    `### 第一步：必读母本规范与标杆示范（严禁跳过）`,
    `先用文件工具完整阅读以下三份文件：`,
    `1. 导演母本规范：\`${specPath}\``,
    `2. 8 重质检满分单段标杆示范：\`${exemplarPath}\``,
    `3. 本剧高频场景轴线总锚点（前 45 行）：\`${indexData.anchor_path}\``,
    ``,
    `### 本批次分配任务（共 ${missingEps.length} 集）`,
    `- 承接上一集（第 ${eStart - 1} 集）集尾钩子：${prevHook || '开篇首集'}`,
    epLines,
    ``,
    `### 第二步：严格逐集执行（严禁一次盲写多集）`,
    `按集号从小到大，每完成并 100% 质检通过 1 集后，再开始下一集。对每一集 \`N\`（\`NNN\` 为三位零补齐）：`,
    `1. 完整读取本集剧本 \`${srcDir}/epNNN.txt\`；`,
    `2. 先列出本集场头声明的正式 \`@资产名\` 白名单（仅场景/人物/道具/生物；群众与固定陈设绝不加 \`@\`），锁死每个场景唯一 180° 机位侧向与角色左右站位，写入纯文本零 Markdown 轴线表 \`${workDir}/epNNN_axis.txt\`；`,
    `3. 按 \`18.0–25.0s\` 黄金段落（弹性不超 \`30.0s\`，每段 6–10 镜、绝不少于 5 镜，单镜语速绝对红线 \`≤ 5.30 字/秒\`，原稿所有 \`△\` 台词/OS 与 \`【信息音频】\` 100% 一字不差顺次保留）编写整集干净纯文本分镜（零 Markdown！零 \`化作/化为/变成\`！零音色！零外貌服饰！零相对方向词！非战斗镜严禁冲击帧，仅正式战斗碰撞触发完整三级碰撞参数！），写入 \`${workDir}/epNNN_draft.txt\`；`,
    `4. 立即执行 8 重硬质检与打包命令：`,
    `   \`python3 "${SKILL_SCRIPTS.qcAndPack}" --drama-name "${dramaName}" --out-dir "${outDir}" --ep N --draft "${workDir}/epNNN_draft.txt" --axis "${workDir}/epNNN_axis.txt"\``,
    `5. 必须看到终端打印 \`=== ALL 8 QC GATES PASSED (100% ZERO-DEFECT) ===\` 且退出码为 0 才算完成；有任何报错立刻修改 \`epNNN_draft.txt\` 或 \`epNNN_axis.txt\` 重跑直至 0 报错！`,
    ``,
    `全部 ${missingEps.length} 集 8 重门禁通过并落盘后，输出简洁汇总表结束。`,
  ].join('\n')
}

export async function runStage2ScriptToStoryboard(
  config: PipelineRunConfig,
  validatedScriptPath: string,
  projectId: string,
  pool: LocalAgyPool,
  dramaClient: OrchestratorDramaClient,
  store: PipelineStateStore,
  signal?: AbortSignal,
): Promise<Stage2Output> {
  const outDir = path.join(config.workDir, 'stage2-storyboard')
  fs.mkdirSync(path.join(outDir, '_work'), { recursive: true })

  // Step 2.1: Split script & build full-series 180-degree axis anchors + V6.4 syntax pre-check
  store.emit({
    stage: 'script-to-storyboard',
    label: 'Stage2-SplitIndex',
    kind: 'info',
    detail: `拆分剧本并生成全卷 180° 轴线与跨集衔接锚点（batchSize=${config.batchSize}）`,
  })
  const splitRes = await runPython([
    SKILL_SCRIPTS.splitAndIndex,
    '--drama-name', config.dramaName,
    '--out-dir', outDir,
    '--batch-size', String(Math.max(1, Math.min(5, config.batchSize))),
    '--volumes', `正文:${validatedScriptPath}`,
  ])
  if (splitRes.code !== 0) {
    throw new Error(`split_and_index_series.py 失败：\n${splitRes.stdout}\n${splitRes.stderr}`)
  }

  const indexPath = path.join(outDir, '_pipeline/series_index.json')
  const indexData = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as SeriesIndex
  const epByNum = new Map(indexData.episodes.map(e => [e.episode, e]))

  for (const ep of indexData.episodes) {
    const existing = findEpisodeArtifacts(outDir, ep.episode)
    store.ensureEpisode(ep.episode, {
      title: ep.title,
      storyboardStatus: existing.packPath && existing.txtPath ? 'done' : 'pending',
      ...(existing.txtPath ? { storyboardTxtPath: existing.txtPath } : {}),
      ...(existing.packPath ? { storyboardPackPath: existing.packPath } : {}),
    })
  }

  // Step 2.2: Concurrent independent agy Agent workers (1-5 eps/session, locked gemini-4-neon-high)
  await runWithConcurrency(indexData.batches, pool.maxConcurrent, async (batch) => {
    const missing = batch.episodes
      .filter(n => {
        const art = findEpisodeArtifacts(outDir, n)
        return !(art.txtPath && art.packPath)
      })
      .map(n => epByNum.get(n)!)
      .filter(Boolean)

    if (missing.length === 0) {
      store.emit({
        stage: 'script-to-storyboard',
        label: `Batch-${batch.key}`,
        kind: 'info',
        detail: `批次 ${batch.key} 全部集数已落盘，断点复用跳过`,
      })
      return
    }

    for (const ep of missing) {
      store.updateEpisode(ep.episode, { storyboardStatus: 'running' })
    }

    let conversationId: string | undefined
    for (let round = 1; round <= 3; round++) {
      const stillMissing = batch.episodes
        .filter(n => {
          const art = findEpisodeArtifacts(outDir, n)
          return !(art.txtPath && art.packPath)
        })
        .map(n => epByNum.get(n)!)
        .filter(Boolean)
      if (stillMissing.length === 0) break

      const prompt = round === 1
        ? buildStoryboardBatchPrompt(indexData, batch, stillMissing, outDir, config.dramaName)
        : `以下集数尚未通过 8 重硬质检落盘：${stillMissing.map(e => `第${e.episode}集`).join('、')}。请立即检查 \`${path.join(outDir, '_work')}\` 中的草稿并修复重跑 \`qc_and_pack.py\`，直至每一集都输出 \`=== ALL 8 QC GATES PASSED (100% ZERO-DEFECT) ===\`。`

      const res = await pool.run({
        label: `Storyboard-${batch.key}-r${round}`,
        stage: 'script-to-storyboard',
        prompt,
        cwd: outDir,
        model: config.model,
        mode: 'auto',
        addDirs: [SKILL_DIRS.fengziStoryboard, REPO_ROOT],
        conversationId,
        timeoutSec: 1200,
        signal,
        onEvent: (ev) => store.emit(ev),
      })
      conversationId = res.conversationId || conversationId

      // Independent host verification: confirm generated packs exist & pass qc_and_pack
      for (const ep of stillMissing) {
        const art = findEpisodeArtifacts(outDir, ep.episode)
        if (art.txtPath && art.packPath) {
          store.updateEpisode(ep.episode, {
            storyboardStatus: 'done',
            storyboardTxtPath: art.txtPath,
            storyboardPackPath: art.packPath,
            lastConversationId: conversationId,
          })
        }
      }
    }

    for (const epNum of batch.episodes) {
      const art = findEpisodeArtifacts(outDir, epNum)
      if (!(art.txtPath && art.packPath)) {
        store.updateEpisode(epNum, {
          storyboardStatus: 'failed',
          lastError: `批次 ${batch.key} 经 3 轮仍未通过 8 重分镜硬质检`,
        })
        throw new Error(`第 ${epNum} 集分镜经 3 轮仍未通过 8 重硬质检`)
      }
    }
  })

  // Step 2.3: Merge into drama-pack-v1 JSON & run final audit
  const epNumbers = indexData.episodes.map(e => e.episode).sort((a, b) => a - b)
  const startEp = epNumbers[0]!
  const endEp = epNumbers[epNumbers.length - 1]!
  const mergedPackPath = path.join(outDir, `${config.dramaName}_ep${startEp}-${endEp}_分镜导入包.json`)

  const mergeRes = await runPython([
    SKILL_SCRIPTS.qcAndPack,
    '--out-dir', outDir,
    '--merge-all',
    '--start-ep', String(startEp),
    '--end-ep', String(endEp),
    '--out-merged', mergedPackPath,
  ])
  if (mergeRes.code !== 0) {
    throw new Error(`合并分镜导入包失败：\n${mergeRes.stdout}\n${mergeRes.stderr}`)
  }

  const auditRes = await runPython([
    SKILL_SCRIPTS.qcAndPack,
    '--out-dir', outDir,
    '--final-audit',
    '--start-ep', String(startEp),
    '--end-ep', String(endEp),
    '--out-merged', mergedPackPath,
  ])
  if (auditRes.code !== 0) {
    throw new Error(`分镜终审未通过：\n${auditRes.stdout}\n${auditRes.stderr}`)
  }

  // Step 2.4: DIRECT API WRITEBACK to shuiqing.tech — idempotent on resume!
  const snapBeforeImport = store.snapshot()
  const alreadyAllImported = epNumbers.every(n => snapBeforeImport.episodes[String(n)]?.importedToRemote)
  if (alreadyAllImported) {
    store.emit({
      stage: 'script-to-storyboard',
      label: 'Stage2-DirectImport',
      kind: 'info',
      detail: `全部 ${epNumbers.length} 集此前已直写线上项目 ${projectId}，跳过重复导入以保留版本锁`,
    })
  } else {
    store.emit({
      stage: 'script-to-storyboard',
      label: 'Stage2-DirectImport',
      kind: 'info',
      detail: `8重分镜终审通过！直接调用 ${dramaClient.baseUrl} /import-pack 写入项目 ${projectId}（免手工导入）`,
    })
    const packJson = JSON.parse(fs.readFileSync(mergedPackPath, 'utf8')) as Record<string, unknown>
    await dramaClient.importPackJson(projectId, packJson, {
      conflictPolicy: 'update',
      overwriteExistingMedia: false,
    })

    // Resolve remote episodeIds after direct writeback
    const summary = await dramaClient.getProjectSummary(projectId)
    const remoteByNum = new Map((summary.episodes ?? []).map(e => [e.number ?? e.episodeNumber ?? -1, e]))
    for (const epNum of epNumbers) {
      const remote = remoteByNum.get(epNum)
      store.updateEpisode(epNum, {
        importedToRemote: true,
        ...(remote ? { episodeId: remote.id, title: remote.title } : {}),
      })
    }

    store.emit({
      stage: 'script-to-storyboard',
      label: 'Stage2-DirectImport',
      kind: 'done',
      detail: `已直写 ${epNumbers.length} 集分镜到线上项目 ${projectId}（Ep ${epNumbers.join(',')}）`,
    })
  }

  return {
    storyboardDir: outDir,
    mergedPackPath,
    importedEpisodeNumbers: epNumbers,
  }
}
