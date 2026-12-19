#!/usr/bin/env node
import path from 'node:path'
import { DEFAULT_AGY_CONCURRENCY, DEFAULT_ORCHESTRATOR_MODEL } from './agy-runner.js'
import { startLocalDashboard } from './dashboard-server.js'
import { OrchestratorDramaClient, isLoopbackUrl } from './drama-client.js'
import { runMasterPipeline } from './orchestrator.js'
import { REPO_ROOT } from './shell-helpers.js'
import { PipelineStateStore } from './state-store.js'
import type { PipelineRunConfig, StageId } from './types.js'

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | boolean> } {
  const [cmd = 'help', ...rest] = argv
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!
    if (!token.startsWith('--')) continue
    const eq = token.indexOf('=')
    if (eq > 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1)
    } else {
      const next = rest[i + 1]
      if (next && !next.startsWith('--')) {
        flags[token.slice(2)] = next
        i++
      } else {
        flags[token.slice(2)] = true
      }
    }
  }
  return { cmd, flags }
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function intFlag(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const v = strFlag(flags, key)
  if (!v) return fallback
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? n : fallback
}

function parseEpisodeList(raw?: string): number[] | undefined {
  if (!raw) return undefined
  const nums = new Set<number>()
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const range = /^(\d+)-(\d+)$/u.exec(trimmed)
    if (range) {
      const a = Number.parseInt(range[1]!, 10)
      const b = Number.parseInt(range[2]!, 10)
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) nums.add(i)
    } else {
      const n = Number.parseInt(trimmed, 10)
      if (Number.isFinite(n) && n > 0) nums.add(n)
    }
  }
  return nums.size > 0 ? [...nums].sort((a, b) => a - b) : undefined
}

function parseStages(cmd: string, rawStages?: string): StageId[] {
  if (cmd === 'stage1') return ['novel-to-script']
  if (cmd === 'stage2') return ['script-to-storyboard']
  if (cmd === 'stage3') return ['custody-video']
  if (!rawStages) return ['novel-to-script', 'script-to-storyboard', 'custody-video']
  const allowed = new Set<StageId>(['novel-to-script', 'script-to-storyboard', 'custody-video'])
  const list = rawStages.split(',').map(s => s.trim() as StageId).filter(s => allowed.has(s))
  if (list.length === 0) throw new Error(`无效的 --stages 参数：${rawStages}`)
  return list
}

function printHelp(): void {
  console.log(`
小李短剧 · 本机 Agy 全链路总控台 CLI（方式 1：本机 agy + 业务 API 直写落库，零反代）

用法：
  pnpm run orchestrator -- <command> [flags]

命令：
  run         端到端联动执行（Stage 1 小说/剧本校验 -> Stage 2 疯子分镜直写线上 -> Stage 3 托管精修盲听写回[+可选开抽]）
  stage1      仅执行阶段 1（小说转标准剧本 / V6.4 剧本 9 重校验与自修）
  stage2      仅执行阶段 2（剧本转 3D CG 分镜 8 重校验 -> 直接 POST /import-pack 写入小李短剧）
  stage3      仅执行阶段 3（本机 agy 导演精修 <-> 独立盲听 <-> 6 重门禁 -> 直写线上[+可选开抽]）
  status      查看指定 --work-dir 的断点状态
  dashboard   启动严格 127.0.0.1 本机回环监控页面（默认端口 4399）

常用参数：
  --drama-name <剧名>               剧名（默认 "未命名短剧"）
  --script <路径>                   已格式化标准剧本路径（可跳过小说改编，直接校验后进入分镜）
  --novel <路径>                    小说原文路径（从头运行 Stage 1）
  --episodes <列表>                 筛选集数，如 "1" 或 "1-5" 或 "1,3,5"
  --project-id <ID>                 线上/本地小李短剧项目 ID
  --project-title <标题>            按标题查找项目；配合 --create-project 自动创建
  --create-project                  若目标项目不存在则自动创建
  --seed-assets-from <源项目ID>     从已有项目只读复制资产/音色到新项目（绝不修改源项目）
  --seed-assets-from-url <URL>      只读资产来源服务器地址（默认同 --base-url）
  --base-url <URL>                  小李短剧地址（默认 http://127.0.0.1:5679 本地）
  --allow-remote                    显式允许写入非本机地址（如 https://shuiqing.tech）
  --work-dir <目录>                 本机作业与断点目录
  --model <模型ID>                  锁定本机 agy 模型（默认 gemini-4-neon-high）
  --concurrency <N>                 本机 agy 共享并发池上限（默认 5，最大 8，防 429）
  --batch-size <N>                  分镜每会话集数（1-5，默认 5）
  --stages <列表>                   自定义阶段组合（novel-to-script,script-to-storyboard,custody-video）
  --submit-video                    Stage 3 精修写回后继续向即梦 N×4 槽位开抽（默认关闭防误耗积分）
  --with-dashboard                  运行时同步拉起 127.0.0.1 监控台
  --port <端口>                     监控台端口（默认 4399）
`)
}

async function main(): Promise<void> {
  const { cmd, flags } = parseArgs(process.argv.slice(2))
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp()
    return
  }

  const workDir = path.resolve(
    strFlag(flags, 'work-dir') || path.join(REPO_ROOT, 'output/agy-orchestrator/default-job'),
  )

  if (cmd === 'status') {
    const store = new PipelineStateStore(workDir)
    console.log(JSON.stringify(store.snapshot(), null, 2))
    return
  }

  if (cmd === 'dashboard') {
    const port = intFlag(flags, 'port', 4399)
    const store = new PipelineStateStore(workDir)
    const handle = await startLocalDashboard(store, port)
    console.log(`[Dashboard] 已启动本机监控台：${handle.url}（仅 127.0.0.1 可访问，Ctrl+C 退出）`)
    await new Promise(() => {})
  }

  if (!['run', 'stage1', 'stage2', 'stage3'].includes(cmd)) {
    throw new Error(`未知命令：${cmd}（运行 --help 查看帮助）`)
  }

  const dramaName = strFlag(flags, 'drama-name') || '未命名短剧'
  const baseUrl = strFlag(flags, 'base-url') || process.env.DRAMA_BASE_URL || 'http://127.0.0.1:5679'
  const allowRemote = Boolean(flags['allow-remote'])
  if (!isLoopbackUrl(baseUrl) && !allowRemote) {
    throw new Error(`安全拦截：目标地址 ${baseUrl} 非本机回环地址。如需写入远程站点，请显式追加 --allow-remote 参数！`)
  }
  const jobId = strFlag(flags, 'job-id') || `job-${Date.now()}`
  const stages = parseStages(cmd, strFlag(flags, 'stages'))

  const config: PipelineRunConfig = {
    jobId,
    dramaName,
    workDir,
    baseUrl,
    projectId: strFlag(flags, 'project-id'),
    projectTitle: strFlag(flags, 'project-title') || dramaName,
    createProjectIfMissing: Boolean(flags['create-project']),
    stylePreset: strFlag(flags, 'style-preset') || '写实3D国漫',
    novelPath: strFlag(flags, 'novel'),
    scriptPath: strFlag(flags, 'script'),
    episodesFilter: parseEpisodeList(strFlag(flags, 'episodes')),
    stages,
    model: strFlag(flags, 'model') || DEFAULT_ORCHESTRATOR_MODEL,
    maxAgyConcurrency: intFlag(flags, 'concurrency', DEFAULT_AGY_CONCURRENCY),
    batchSize: intFlag(flags, 'batch-size', 5),
    submitVideo: Boolean(flags['submit-video']),
    maxCardRetries: intFlag(flags, 'max-card-retries', 1),
  }

  const store = new PipelineStateStore(workDir, config)
  store.subscribe((ev) => {
    const time = ev.ts.slice(11, 19)
    console.log(`[${time}] [${ev.label}] (${ev.kind}) ${ev.detail}`)
  })

  let dashboard: Awaited<ReturnType<typeof startLocalDashboard>> | null = null
  if (flags['with-dashboard']) {
    const port = intFlag(flags, 'port', 4399)
    dashboard = await startLocalDashboard(store, port)
    console.log(`[Dashboard] 实时监控已启动：${dashboard.url}`)
  }

  const ac = new AbortController()
  const onSig = () => {
    console.warn('\n收到中断信号，正在保存断点并安全退出...')
    ac.abort()
  }
  process.once('SIGINT', onSig)
  process.once('SIGTERM', onSig)

  try {
    // Quick pre-flight check of shuiqing.tech session before spending any tokens
    if (stages.includes('script-to-storyboard') || stages.includes('custody-video')) {
      const client = new OrchestratorDramaClient(baseUrl)
      await client.listProjects()
    }
    const finalState = await runMasterPipeline({
      config,
      seedAssetsFromProjectId: strFlag(flags, 'seed-assets-from'),
      seedAssetsFromBaseUrl: strFlag(flags, 'seed-assets-from-url'),
      store,
      signal: ac.signal,
    })
    console.log('\n=== 全链路汇总 ===')
    console.log(JSON.stringify({
      status: finalState.status,
      projectId: finalState.projectId,
      projectTitle: finalState.projectTitle,
      summary: finalState.summary,
      stateFile: store.statePath,
    }, null, 2))
  } finally {
    if (dashboard) await dashboard.close()
  }
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
