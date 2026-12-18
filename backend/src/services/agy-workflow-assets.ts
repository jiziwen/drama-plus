import {
  buildScriptVideoExtractionExistingAssets,
  mergeProjectAssets,
} from '../routes/script-video-asset-extraction.js'
import { createAgyWarmAssetExtractionRunner } from './agy-asset-extraction-session.js'
import { AGY_CLI_VIRTUAL_CONFIG_ID } from './agy-cli-access.js'
import {
  appendAgyJobEvent,
  finishAgyJob,
  startSubAgentRecord,
  updateAgyJobStep,
  updateSubAgentRecord,
  type AgyWorkflowAgentRecord,
  type AgyWorkflowJob,
} from './agy-workflow-jobs.js'
import { agyWorkflowPool, type AgyWorkflowUsage } from './agy-workflow-runner.js'
import { createCacheWarmupGate, partitionByWorkerSlots } from './agy-prompt-cache.js'
import { loadCachedAssetBatch, saveCachedAssetBatch } from './agy-workflow-resume.js'
import { resolveLatestProjectStylePreset } from './agy-workflow-style.js'
import { extractScriptVideoAssets, type ScriptVideoExtractedAsset } from './script-video-asset-extraction.js'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  isScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from './script-video-asset-extraction-mode.js'
import { scriptVideoEpisodeAssetScript } from './script-video-episode-assets.js'
import type { ScriptVideoProject, ScriptVideoStore } from './script-video-store.js'

function mergeUsage(prev: AgyWorkflowUsage | undefined, next: AgyWorkflowUsage): AgyWorkflowUsage {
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

async function resolveProjectTemplate(
  store: ScriptVideoStore,
  project: ScriptVideoProject,
): Promise<Pick<ScriptVideoAssetExtractionTemplate, 'id' | 'name' | 'content'> | undefined> {
  const rawMode = project.settings?.assetExtractionMode
  const mode = isScriptVideoAssetExtractionMode(rawMode) ? rawMode : DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
  const templateId = customAssetExtractionTemplateId(mode)
  if (!templateId) return undefined
  const tpl = await store.getAssetExtractionTemplate(templateId)
  if (!tpl) return undefined
  return { id: tpl.id, name: tpl.name, content: tpl.content }
}

export async function executeAgyAssetsJob(params: {
  store: ScriptVideoStore
  job: AgyWorkflowJob
  workDir: string
  signal: AbortSignal
  projectId: string
  episodeNumbers: number[]
}): Promise<void> {
  const { store, job, workDir, signal, projectId, episodeNumbers } = params

  try {
    agyWorkflowPool.setMaxConcurrency(job.concurrency)
    updateAgyJobStep(job, 'prepare', 'running', '读取所选分集剧本与项目已有资产')
    const project = await store.get(projectId)
    const targetEps = project.episodes
      .map((ep, idx) => ({ ep, number: ep.number ?? idx + 1, script: scriptVideoEpisodeAssetScript(ep).trim() }))
      .filter(item => episodeNumbers.length === 0 || episodeNumbers.includes(item.number))
      .filter(item => Boolean(item.script))

    if (targetEps.length === 0) {
      throw new Error('所选分集暂无可提取资产的剧本，请先确认剧本内容')
    }

    const customTemplate = await resolveProjectTemplate(store, project)
    const existingAssets = buildScriptVideoExtractionExistingAssets(project.assets)
    const sources = targetEps.map(({ ep, number, script }) => ({
      episodeId: ep.id,
      episodeNumber: number,
      title: ep.title,
      script,
    }))
    updateAgyJobStep(
      job,
      'prepare',
      'done',
      `已就绪 ${sources.length} 集剧本（${customTemplate ? `模板：${customTemplate.name}` : '默认标准提取'}）`,
    )

    // Partition by concurrency slots (min 6 eps/slot) so each warm session runs up to 60% ctx before rotating;
    // stagger worker #0 briefly so its identical static instructions populate cross-session prompt cache first.
    const batches = partitionByWorkerSlots(sources, Math.max(1, job.concurrency), 6)
    const warmupGate = createCacheWarmupGate(signal)
    updateAgyJobStep(
      job,
      'extract',
      'running',
      batches.length === 1
        ? `单温会话依次提取 ${sources.length} 集资产（≤60% 自动轮换）`
        : `并发调度 ${batches.length} 路温会话子代理提取 ${sources.length} 集资产（首路热身共享前缀缓存）`,
    )

    const allExtracted: ScriptVideoExtractedAsset[] = []

    await Promise.all(batches.map(async (batch, batchIdx) => {
      const batchEpNums = batch.map(s => s.episodeNumber)
      const epRangeLabel = batch.length === 1
        ? `第${batch[0]!.episodeNumber}集`
        : `第${batch[0]!.episodeNumber}-${batch[batch.length - 1]!.episodeNumber}集`
      const cachedItems = loadCachedAssetBatch(workDir, batchEpNums)
      if (cachedItems) {
        if (batchIdx === 0) warmupGate.markWarm()
        allExtracted.push(...cachedItems)
        appendAgyJobEvent(job, {
          ts: new Date().toISOString(),
          label: '断点续跑',
          kind: 'info',
          detail: `资产批次（${epRangeLabel}）已落盘（${cachedItems.length} 项），0-Token 自动跳过`,
        })
        return
      }
      await warmupGate.waitForWarmup(batchIdx)
      const baseLabel = batches.length === 1
        ? `子代理 · Agy 资产提取（${epRangeLabel}）`
        : `子代理 · 资产批次${batchIdx + 1}（${epRangeLabel}）`

      let rotationIdx = 1
      let activeRecord: AgyWorkflowAgentRecord = startSubAgentRecord(job, {
        label: baseLabel,
        model: job.model,
        prompt: `本机 Agy 温会话资产提取：${batch.map(s => `第${s.episodeNumber}集《${s.title}》`).join('、')}（模板：${customTemplate?.name ?? '标准模板'}，上限 60% 自动轮换${batches.length > 1 ? ' · 跨会话前缀缓存' : ''}）`,
      })

      const warmRunner = createAgyWarmAssetExtractionRunner(job.model, {
        onRotate({ prevConversationId, contextPct }) {
          appendAgyJobEvent(job, {
            ts: new Date().toISOString(),
            label: baseLabel,
            kind: 'info',
            detail: `上下文已达 ${contextPct}%（≥60% 上限），自动轮换新会话续提资产`,
            conversationId: prevConversationId,
          })
          updateSubAgentRecord(job, activeRecord, { status: 'done', endedAt: new Date().toISOString() })
          rotationIdx++
          activeRecord = startSubAgentRecord(job, {
            label: `${baseLabel} (轮换#${rotationIdx})`,
            model: job.model,
            prompt: `承接上轮 60% 轮换，继续温会话提取 ${epRangeLabel} 剩余分段资产`,
          })
        },
        onChunkStart({ chunkIndex, conversationId, isWarmReuse }) {
          appendAgyJobEvent(job, {
            ts: new Date().toISOString(),
            label: activeRecord.label,
            kind: isWarmReuse ? 'info' : 'init',
            detail: isWarmReuse
              ? `续接温会话处理第 ${chunkIndex} 分段（吃满缓存）…`
              : `启动本机 Agy 处理第 ${chunkIndex} 分段…`,
            ...(conversationId ? { conversationId } : {}),
          })
        },
        onLiveUpdate({ conversationId, usage }) {
          if (!conversationId && !usage) return
          if (batchIdx === 0 && usage) warmupGate.markWarm()
          updateSubAgentRecord(job, activeRecord, {
            ...(conversationId ? { conversationId } : {}),
            ...(usage ? { usage: { ...(activeRecord.usage ?? {}), contextTokens: usage.contextTokens, contextRatio: usage.contextRatio } } : {}),
          })
        },
        onChunkDone({ chunkIndex, conversationId, durationSeconds, usage }) {
          if (batchIdx === 0) warmupGate.markWarm()
          activeRecord.tools.push({
            ts: new Date().toISOString(),
            name: 'extract_chunk',
            target: `${epRangeLabel} · 分段 #${chunkIndex}`,
            durationSeconds,
          })
          const pct = usage.contextRatio !== undefined ? `，上下文 ${Math.round(usage.contextRatio * 100)}%` : ''
          updateSubAgentRecord(job, activeRecord, {
            status: 'running',
            ...(conversationId ? { conversationId } : {}),
            usage: mergeUsage(activeRecord.usage, usage),
            responseText: `${activeRecord.responseText ? `${activeRecord.responseText}\n` : ''}✓ 分段 #${chunkIndex} 完成 (${durationSeconds?.toFixed(1) ?? '?'}s${pct})`,
          })
          appendAgyJobEvent(job, {
            ts: new Date().toISOString(),
            label: activeRecord.label,
            kind: 'tool',
            detail: `分段 #${chunkIndex} 提取完成 (${durationSeconds?.toFixed(1) ?? '?'}s${pct})`,
            ...(conversationId ? { conversationId } : {}),
          })
        },
      })

      try {
        const items = await extractScriptVideoAssets(
          {
            sources: batch,
            existingAssets,
            style: resolveLatestProjectStylePreset(project.settings?.stylePreset)?.prefix || '',
            configId: AGY_CLI_VIRTUAL_CONFIG_ID,
            model: job.model,
            customTemplate,
            signal,
          },
          ({ instructions, message, signal: chunkSignal }) =>
            warmRunner({ instructions, message, signal: chunkSignal }),
        )
        saveCachedAssetBatch(workDir, batchEpNums, items)
        allExtracted.push(...items)
        updateSubAgentRecord(job, activeRecord, {
          status: 'done',
          endedAt: new Date().toISOString(),
          responseText: `${activeRecord.responseText ? `${activeRecord.responseText}\n` : ''}本批共识别 ${items.length} 项资产。`,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        updateSubAgentRecord(job, activeRecord, { status: 'failed', error: msg, endedAt: new Date().toISOString() })
        throw err
      } finally {
        if (batchIdx === 0) warmupGate.markWarm()
      }
    }))

    updateAgyJobStep(job, 'extract', 'done', `全部 ${sources.length} 集提取完成（识别 ${allExtracted.length} 条记录）`)
    updateAgyJobStep(job, 'commit', 'running', '合并去重并直写项目资产库与音色配置')

    let summary = { added: 0, reused: 0 }
    await store.mutateAssets(projectId, (assets) => {
      const merged = mergeProjectAssets(assets, allExtracted)
      summary = merged.result
      return { ...merged, extractedSources: sources }
    })

    updateAgyJobStep(job, 'commit', 'done', `新增 ${summary.added} 项 / 复用 ${summary.reused} 项资产`)
    finishAgyJob(job, 'done', {
      result: {
        episodes: targetEps.map(t => t.number),
        added: summary.added,
        reused: summary.reused,
        totalExtracted: allExtracted.length,
      },
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!signal.aborted) finishAgyJob(job, 'failed', { error: msg })
  }
}
