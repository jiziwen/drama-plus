import { LocalAgyPool } from './agy-runner.js'
import { OrchestratorDramaClient } from './drama-client.js'
import { runStage1NovelToScript } from './stage-novel-to-script.js'
import { runStage2ScriptToStoryboard } from './stage-script-to-storyboard.js'
import { runStage3CustodyVideo } from './stage-custody-video.js'
import { PipelineStateStore } from './state-store.js'
import type { PipelineRunConfig, PipelineState } from './types.js'

export interface MasterRunOptions {
  config: PipelineRunConfig
  seedAssetsFromProjectId?: string
  seedAssetsFromBaseUrl?: string
  store?: PipelineStateStore
  signal?: AbortSignal
}

export async function runMasterPipeline(opts: MasterRunOptions): Promise<PipelineState> {
  const { config, signal } = opts
  const store = opts.store ?? new PipelineStateStore(config.workDir, config)
  const dramaClient = new OrchestratorDramaClient(config.baseUrl)

  const pool = new LocalAgyPool(config.maxAgyConcurrency, (active, cooldownUntil, reason) => {
    store.updateTop({
      activeAgyWorkers: active,
      cooldownUntil,
      cooldownReason: reason,
    })
  })

  store.setStatus('running')
  store.emit({
    label: 'Master',
    kind: 'info',
    detail: `启动本机 Agy 总控（model=${config.model}, maxConcurrency=${pool.maxConcurrent}, stages=${config.stages.join(' -> ')}, target=${config.baseUrl}）`,
  })

  try {
    // 1. Resolve or create target project on shuiqing.tech (only needed for Stage 2 or Stage 3)
    const needsRemote = config.stages.includes('script-to-storyboard') || config.stages.includes('custody-video')
    let projectId = config.projectId || store.snapshot().projectId
    if (needsRemote) {
      const ensured = await dramaClient.ensureProject({
        projectId,
        projectTitle: config.projectTitle || config.dramaName,
        createIfMissing: config.createProjectIfMissing,
      })
      projectId = ensured.id
      store.updateTop({ projectId: ensured.id, projectTitle: ensured.title })
      store.emit({
        label: 'Master',
        kind: 'info',
        detail: `${ensured.created ? '已创建' : '已定位'}线上项目「${ensured.title}」(${ensured.id})`,
      })

      if (opts.seedAssetsFromProjectId && (ensured.id !== opts.seedAssetsFromProjectId || opts.seedAssetsFromBaseUrl)) {
        const seeded = await dramaClient.seedAssetsFromProject(
          opts.seedAssetsFromProjectId,
          ensured.id,
          config.episodesFilter,
          opts.seedAssetsFromBaseUrl,
        )
        store.emit({
          label: 'Master',
          kind: 'info',
          detail: `已从源项目只读复用 ${seeded.assetCount} 项资产（含图与音色）到目标项目（源项目零修改）`,
        })
      }
    }

    let validatedScriptPath = config.scriptPath
    let episodeNumbers = config.episodesFilter ? [...config.episodesFilter] : []

    // 2. Stage 1: Novel / Draft -> V6.4 Standard Script (9-gate validated)
    if (config.stages.includes('novel-to-script')) {
      const s1 = await runStage1NovelToScript(config, pool, store, signal)
      validatedScriptPath = s1.validatedScriptPath
      episodeNumbers = s1.episodeNumbers
    }

    // 3. Stage 2: Standard Script -> Fengzi 3D CG Storyboard (8-gate validated) -> Direct API writeback
    if (config.stages.includes('script-to-storyboard')) {
      if (!validatedScriptPath) {
        throw new Error('Stage 2 需要来自 Stage 1 的标准剧本或 --script 参数')
      }
      if (!projectId) {
        throw new Error('Stage 2 需要有效的线上 projectId')
      }
      const s2 = await runStage2ScriptToStoryboard(
        config,
        validatedScriptPath,
        projectId,
        pool,
        dramaClient,
        store,
        signal,
      )
      episodeNumbers = s2.importedEpisodeNumbers
    }

    // 4. Stage 3: Video Gen Custody V3.1 (Director Polish <-> Blind Critic <-> 6 Gates -> Apply -> Optional Submit)
    if (config.stages.includes('custody-video')) {
      if (!projectId) {
        throw new Error('Stage 3 需要有效的线上 projectId')
      }
      if (episodeNumbers.length === 0) {
        const summary = await dramaClient.getProjectSummary(projectId)
        episodeNumbers = (summary.episodes ?? [])
          .filter(e => e.progress !== '已完成')
          .map(e => e.number ?? e.episodeNumber ?? -1)
          .filter(n => n > 0)
          .sort((a, b) => a - b)
      }
      if (episodeNumbers.length === 0) {
        store.emit({ label: 'Master', kind: 'info', detail: '项目内无待处理分集，Stage 3 自动跳过' })
      } else {
        await runStage3CustodyVideo(config, projectId, episodeNumbers, pool, dramaClient, store, signal)
      }
    }

    store.setStatus('done')
    const finalSnap = store.snapshot()
    store.emit({
      label: 'Master',
      kind: 'done',
      detail: `全链路执行完成！共 ${finalSnap.summary?.totalEpisodes ?? 0} 集（剧本 ${finalSnap.summary?.scriptDone ?? 0} / 分镜直写 ${finalSnap.summary?.importedDone ?? 0} / 托管精修 ${finalSnap.summary?.custodyDone ?? 0}）`,
    })
    return finalSnap
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    store.setStatus('failed', msg)
    store.emit({ label: 'Master', kind: 'error', detail: `总控中止：${msg}` })
    throw err
  }
}
