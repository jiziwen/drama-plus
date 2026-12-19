import fs from 'node:fs'
import path from 'node:path'
import type { LocalAgyPool } from './agy-runner.js'
import { REPO_ROOT, SKILL_DIRS, SKILL_SCRIPTS, runPython } from './shell-helpers.js'
import type { PipelineStateStore } from './state-store.js'
import type { PipelineRunConfig } from './types.js'

export interface Stage1Output {
  validatedScriptPath: string
  episodeNumbers: number[]
}

function extractEpisodeNumbers(scriptText: string): number[] {
  const nums = new Set<number>()
  for (const match of scriptText.matchAll(/^第(\d+)集[：:]/gmu)) {
    nums.add(Number.parseInt(match[1]!, 10))
  }
  return [...nums].sort((a, b) => a - b)
}

function filterScriptEpisodes(scriptText: string, allowed: Set<number>): string {
  const chunks = scriptText.split(/(?=^第\d+集[：:])/gmu)
  const kept: string[] = []
  for (const chunk of chunks) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    const m = /^第(\d+)集[：:]/u.exec(trimmed)
    if (m && allowed.has(Number.parseInt(m[1]!, 10))) {
      kept.push(trimmed)
    }
  }
  return `${kept.join('\n\n')}\n`
}

async function validateAndRepairScriptFile(
  scriptPath: string,
  label: string,
  workDir: string,
  pool: LocalAgyPool,
  store: PipelineStateStore,
  model: string,
  signal?: AbortSignal,
): Promise<{ passed: boolean; conversationId?: string }> {
  let conversationId: string | undefined

  for (let round = 1; round <= 3; round++) {
    const res = await runPython([SKILL_SCRIPTS.validateScript, scriptPath])
    const combined = `${res.stdout}\n${res.stderr}`.trim()
    if (res.code === 0) {
      store.emit({ stage: 'novel-to-script', label, kind: 'done', detail: `9重剧本硬校验 0 Error 通过` })
      return { passed: true, conversationId }
    }

    store.emit({
      stage: 'novel-to-script',
      label,
      kind: 'retry',
      detail: `第 ${round}/3 轮校验发现错误，拉起本机 agy 定向修复`,
    })

    const prompt = conversationId
      ? `validate_script.py 仍报告以下错误，请继续精准修复 \`${scriptPath}\` 后重跑校验直到 0 Error：\n\n${combined.slice(0, 3500)}`
      : [
          `你是小李短剧 V6.4 标准剧本硬质检修复专家。`,
          `请先用文件工具阅读规范：`,
          `- \`${path.join(SKILL_DIRS.novelToScript, 'SKILL.md')}\``,
          `- \`${path.join(SKILL_DIRS.novelToScript, 'references/novel-adaptation-and-assets.md')}\``,
          `- \`${path.join(SKILL_DIRS.novelToScript, 'references/v64-splitting-timing-rules.md')}\``,
          ``,
          `然后精准修复目标剧本文件 \`${scriptPath}\`，消除下方全部校验错误（严禁删减剧情或破坏四类资产/音色绑定）：`,
          `\`\`\``,
          combined.slice(0, 3500),
          `\`\`\``,
          `修完后用命令工具执行 \`python3 "${SKILL_SCRIPTS.validateScript}" "${scriptPath}"\` 验证直至退出码为 0，最后用一句话汇报修复结果。`,
        ].join('\n')

    const agyRes = await pool.run({
      label: `${label}-repair-r${round}`,
      stage: 'novel-to-script',
      prompt,
      cwd: workDir,
      model,
      mode: 'auto',
      addDirs: [SKILL_DIRS.novelToScript, REPO_ROOT],
      conversationId,
      timeoutSec: 600,
      signal,
      onEvent: (ev) => store.emit(ev),
    })
    conversationId = agyRes.conversationId || conversationId
  }

  const finalCheck = await runPython([SKILL_SCRIPTS.validateScript, scriptPath])
  return { passed: finalCheck.code === 0, conversationId }
}

export async function runStage1NovelToScript(
  config: PipelineRunConfig,
  pool: LocalAgyPool,
  store: PipelineStateStore,
  signal?: AbortSignal,
): Promise<Stage1Output> {
  const stageDir = path.join(config.workDir, 'stage1-script')
  fs.mkdirSync(stageDir, { recursive: true })

  // Mode A: Input is already a standard script (validate, optionally filter episodes, auto-repair if needed)
  if (config.scriptPath && !config.novelPath) {
    const absScript = path.resolve(config.scriptPath)
    if (!fs.existsSync(absScript)) {
      throw new Error(`未找到标准剧本文件：${absScript}`)
    }
    const raw = fs.readFileSync(absScript, 'utf8')
    const allEps = extractEpisodeNumbers(raw)
    if (allEps.length === 0) {
      throw new Error(`剧本文件未匹配到 \`第N集：\` 标题：${absScript}`)
    }

    const targetEps = config.episodesFilter?.length
      ? allEps.filter(n => config.episodesFilter!.includes(n))
      : allEps
    if (targetEps.length === 0) {
      throw new Error(`剧本中不包含指定集数：${config.episodesFilter?.join(',')}`)
    }

    const workingScriptPath = path.join(stageDir, `${config.dramaName}_标准剧本.md`)
    const filteredText = config.episodesFilter?.length
      ? filterScriptEpisodes(raw, new Set(targetEps))
      : raw
    fs.writeFileSync(workingScriptPath, filteredText, 'utf8')

    for (const ep of targetEps) {
      store.ensureEpisode(ep, { scriptStatus: 'running', scriptPath: workingScriptPath })
    }
    store.emit({
      stage: 'novel-to-script',
      label: 'Stage1-ScriptValidate',
      kind: 'info',
      detail: `载入剧本 ${path.basename(absScript)}（${targetEps.length} 集：Ep ${targetEps.join(',')}），执行 V6.4 硬校验`,
    })

    const check = await validateAndRepairScriptFile(
      workingScriptPath,
      'Stage1-ScriptValidate',
      stageDir,
      pool,
      store,
      config.model,
      signal,
    )
    if (!check.passed) {
      for (const ep of targetEps) {
        store.updateEpisode(ep, { scriptStatus: 'failed', lastError: 'Stage 1 剧本硬校验未通过' })
      }
      throw new Error(`Stage 1 标准剧本硬校验未通过：${workingScriptPath}`)
    }

    for (const ep of targetEps) {
      store.updateEpisode(ep, {
        scriptStatus: 'done',
        scriptPath: workingScriptPath,
        ...(check.conversationId ? { lastConversationId: check.conversationId } : {}),
      })
    }
    return { validatedScriptPath: workingScriptPath, episodeNumbers: targetEps }
  }

  // Mode B: Input is a raw novel / draft -> full novel-to-standard-script via local agy
  if (!config.novelPath) {
    throw new Error('Stage 1 需要提供 --novel <小说路径> 或 --script <标准剧本路径>')
  }
  const absNovel = path.resolve(config.novelPath)
  if (!fs.existsSync(absNovel)) {
    throw new Error(`未找到小说源文件：${absNovel}`)
  }

  const outScriptPath = path.join(stageDir, `${config.dramaName}_标准剧本.md`)
  const targetHint = config.episodesFilter?.length
    ? `仅转换第 ${config.episodesFilter.join('、')} 集`
    : '转换全本并按戏剧钩子自然分集'

  store.emit({
    stage: 'novel-to-script',
    label: 'Stage1-NovelAdapt',
    kind: 'info',
    detail: `启动本机 agy 执行小说转 V6.4 标准剧本（${path.basename(absNovel)}）`,
  })

  const adaptPrompt = [
    `你是《${config.dramaName}》的小说转 V6.4 标准资产剧本总导演。`,
    `请严格执行以下必读规范（先用文件工具完整阅读）：`,
    `1. \`${path.join(SKILL_DIRS.novelToScript, 'SKILL.md')}\``,
    `2. \`${path.join(SKILL_DIRS.novelToScript, 'references/novel-adaptation-and-assets.md')}\``,
    `3. \`${path.join(SKILL_DIRS.novelToScript, 'references/v64-splitting-timing-rules.md')}\``,
    ``,
    `源小说文件：\`${absNovel}\``,
    `作业目录：\`${stageDir}\``,
    `输出目标：\`${outScriptPath}\`（${targetHint}）`,
    ``,
    `请先建立全局 \`${path.join(stageDir, 'registries.json')}\`（含全书性别预扫、四类资产统一规范与全剧锁定音色）及 \`${path.join(stageDir, 'episode_plan.json')}\`，完成阶段一改编与阶段二 V6.4 30 秒因果闭合拆分后写入 \`${outScriptPath}\`。`,
    `写完后立即运行 \`python3 "${SKILL_SCRIPTS.validateScript}" "${outScriptPath}"\`，修复所有报错直至退出码为 0。`,
  ].join('\n')

  const agyRes = await pool.run({
    label: 'Stage1-NovelAdapt',
    stage: 'novel-to-script',
    prompt: adaptPrompt,
    cwd: stageDir,
    model: config.model,
    mode: 'auto',
    addDirs: [SKILL_DIRS.novelToScript, path.dirname(absNovel)],
    timeoutSec: 1200,
    signal,
    onEvent: (ev) => store.emit(ev),
  })

  if (!fs.existsSync(outScriptPath)) {
    throw new Error(`Stage 1 未产出预期标准剧本文件：${outScriptPath}`)
  }

  const check = await validateAndRepairScriptFile(
    outScriptPath,
    'Stage1-NovelValidate',
    stageDir,
    pool,
    store,
    config.model,
    signal,
  )
  if (!check.passed) {
    throw new Error(`Stage 1 小说转剧本后硬校验未通过：${outScriptPath}`)
  }

  const eps = extractEpisodeNumbers(fs.readFileSync(outScriptPath, 'utf8'))
  for (const ep of eps) {
    store.ensureEpisode(ep, {
      scriptStatus: 'done',
      scriptPath: outScriptPath,
      lastConversationId: agyRes.conversationId,
    })
  }
  return { validatedScriptPath: outScriptPath, episodeNumbers: eps }
}
