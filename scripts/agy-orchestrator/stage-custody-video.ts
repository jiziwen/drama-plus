import fs from 'node:fs'
import path from 'node:path'
import type { LocalAgyPool } from './agy-runner.js'
import type { OrchestratorDramaClient } from './drama-client.js'
import { REPO_ROOT, SKILL_DIRS, SKILL_SCRIPTS, runCustodyCli, runWithConcurrency } from './shell-helpers.js'
import type { PipelineStateStore } from './state-store.js'
import type { PipelineRunConfig } from './types.js'

interface PreflightJson {
  episodeId: string
  episodeNumber: number
  title?: string
  episodeRevision: number
  cards: Array<{ cardId: string; cardIndex?: number; index?: number; status: string; missingVoices?: string[] }>
  missingImages?: Array<{ id: string; name: string; kind: string }>
  missingAssets?: string[]
  missingVoices?: string[]
}

interface GateReportJson {
  passed: boolean
  errorCount: number
  warningCount: number
  issues?: Array<{ gate: string; severity: string; cardId?: string; message: string }>
}

interface CriticReviewJson {
  verdict?: string
  passed?: boolean
  blockers?: string[]
  issues?: Array<{ severity?: string; message?: string }>
}

function parseJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

function extractCriticBlockers(review: CriticReviewJson | null): { passed: boolean; blockers: string[] } {
  if (!review) return { passed: false, blockers: ['缺少 critic-review.json 文件'] }
  const blockers: string[] = []
  if (Array.isArray(review.blockers)) {
    for (const b of review.blockers) {
      if (typeof b === 'string' && b.trim()) blockers.push(b.trim())
    }
  }
  if (Array.isArray(review.issues)) {
    for (const iss of review.issues) {
      const sev = String(iss.severity ?? '').toLowerCase()
      if ((sev === 'blocker' || sev === 'error') && iss.message) {
        blockers.push(iss.message)
      }
    }
  }
  const explicitFail = review.passed === false || String(review.verdict ?? '').toUpperCase() === 'FAIL'
  return {
    passed: !explicitFail && blockers.length === 0,
    blockers,
  }
}

function buildDirectorPrompt(
  dramaName: string,
  epNum: number,
  epWorkDir: string,
  pendingCardIds: string[],
  readyCardIds: string[],
  baseUrl: string,
): string {
  const skillPath = path.join(SKILL_DIRS.videoCustody, 'SKILL.md')
  return [
    `你是《${dramaName}》第 ${epNum} 集的满血 Neon High 导演精修专家（Pass 1）。严禁跳过任何规范，请严格按步骤完成：`,
    ``,
    `1. **完整阅读必读文件**（使用文件工具）：`,
    `   - 完整导演手艺规范：\`${skillPath}\``,
    `   - 本集精修包：\`${path.join(epWorkDir, 'episode-pack.md')}\``,
    `   - 0-Token 体检报告：\`${path.join(epWorkDir, 'preflight-report.json')}\``,
    `   - 台词逐句清点表：\`${path.join(epWorkDir, 'dialogue-checklist.json')}\``,
    ``,
    `2. **严格只修未完成分段**：`,
    `   - 待精修分段 cardIds：\`${JSON.stringify(pendingCardIds)}\``,
    `   - 已完成分段 cardIds（只读参照，严禁修改）：\`${JSON.stringify(readyCardIds)}\``,
    ``,
    `3. **必须落地的全部质量标准**：`,
    `   - 资产与语法：0 个未解析 \`@资产\`、0 个 \`@资产｜\` 漏空格、非打斗段去 \`汗渍/血渍\`、清段头 0 出场幽灵资产、清 \`（待填）\` 与音效引号；Seedance 2.5 参考图上限 30 张，严禁为凑 9 张删正常出场资产。`,
    `   - 台词 100% 盲听顺耳：逐句检查 \`dialogue-checklist.json\`，把晦涩/电报体/缺主语/拗口句改顺为自然口语，且 \`signoffs\` 100% 覆盖每一条 \`id\`（\`PASS\` 或 \`REWRITE\` 含 \`before\`/\`after\`/\`reason\`）。`,
    `   - 防段尾突兀：每段末镜结束时间 - 末句台词结束时间必须 \`≥ 0.5s\`，绝不话音撞切镜。`,
    `   - 方位/门/光影防漂移与防莫名流眼泪/眼睛冒光。`,
    ``,
    `4. **落盘与本地门禁自检**：`,
    `   - 将完整补丁写入 \`${path.join(epWorkDir, 'director-patch.json')}\`（严格符合 \`DirectorPatchFile\`：\`projectId\`, \`episodeId\`, \`expectedEpisodeRevision\`, \`cards: [{cardId, prompt}]\`, \`signoffs: [{id, verdict, before?, after?, reason?}]\`）。`,
    `   - 同时把波次规划写入 \`${path.join(epWorkDir, 'wave-plan.json')}\`（JSON 数组，每项含 \`cardId, cardIndex, wave, dependsOnCardIds, needsTailAuditFrom, needsStyleAuditFrom, styleShot, reason\`）。`,
    `   - 运行命令自检：\`DRAMA_BASE_URL="${baseUrl}" pnpm --dir "${path.join(REPO_ROOT, 'backend')}" exec tsx "${SKILL_SCRIPTS.custodyCli}" gate --work-dir "${epWorkDir}"\``,
    `   - 必须修复至 \`passed: true\` 且 \`errorCount: 0\`（若为新项目尚未补图/补音导致缺失资产/音色告警，严禁破坏原有合法 \`@资产名\`，但语法/时长/留白/台词签核必须 0 Error）。`,
    `   - **严禁你自己调用 \`apply\` 或 \`submit\`**（由外层总控在盲听复核后统一执行）。`,
  ].join('\n')
}

function buildCriticPrompt(dramaName: string, epNum: number, epWorkDir: string, pendingCardIds: string[]): string {
  return [
    `你是《${dramaName}》第 ${epNum} 集的独立「盲听挑刺官」（Pass 2 Blind Listener Critic）。`,
    `你刻意不看导演精修过程，只以第一次听广播剧的普通观众视角严苛挑刺！`,
    ``,
    `1. 读取以下 3 个文件：`,
    `   - 改后纯台词广播剧稿：\`${path.join(epWorkDir, 'radio-play-after.md')}\``,
    `   - 逐句改写对比表：\`${path.join(epWorkDir, 'dialogue-diff.md')}\``,
    `   - 6 重硬门禁报告：\`${path.join(epWorkDir, 'gate-report.json')}\``,
    ``,
    `2. 只审待修分段 \`${JSON.stringify(pendingCardIds)}\` 的台词：盲听即懂、顺口好念、段尾留白 ≥ 0.5s、前后段连贯。`,
    ``,
    `3. 将结果严格写入 \`${path.join(epWorkDir, 'critic-review.json')}\`：`,
    `\`\`\`json`,
    `{"verdict":"PASS","passed":true,"issues":[],"blockers":[],"suggestions":[]}`,
    `\`\`\``,
    `仅发现明确影响听感/理解/收尾突兀的硬伤时才设 \`verdict:"FAIL", passed:false\` 并在 \`blockers\` 列出 \`[第X段 镜Y] 原句 -> 建议改法 + 原因\`。完成后简短汇报。`,
  ].join('\n')
}

async function processSingleEpisodeCustody(
  config: PipelineRunConfig,
  projectId: string,
  epNum: number,
  pool: LocalAgyPool,
  _dramaClient: OrchestratorDramaClient,
  store: PipelineStateStore,
  signal?: AbortSignal,
): Promise<void> {
  const epWorkDir = path.join(config.workDir, 'stage3-custody', `ep${String(epNum).padStart(3, '0')}`)
  fs.mkdirSync(epWorkDir, { recursive: true })
  const label = `Custody-Ep${epNum}`
  store.updateEpisode(epNum, { custodyStatus: 'running' })

  // Step 3.1: 0-Token pull from shuiqing.tech
  store.emit({ stage: 'custody-video', label, kind: 'info', detail: `0-Token 拉取第 ${epNum} 集与前后衔接段` })
  const pullRes = await runCustodyCli(
    ['pull', '--project-id', projectId, '--episode-number', String(epNum), '--out-dir', epWorkDir],
    config.baseUrl,
  )
  if (pullRes.code !== 0) {
    const errMsg = `pull 失败：${(pullRes.stderr || pullRes.stdout).slice(0, 300)}`
    store.updateEpisode(epNum, { custodyStatus: 'failed', lastError: errMsg })
    throw new Error(errMsg)
  }

  const preflight =
    parseJsonSafe<PreflightJson>(path.join(epWorkDir, 'preflight-report.json'))
    ?? parseJsonSafe<PreflightJson>(path.join(epWorkDir, 'preflight.json'))
  if (!preflight) {
    throw new Error(`第 ${epNum} 集 pull 后缺少 preflight-report.json`)
  }
  const pendingIds = preflight.cards
    .filter(c => c.status !== 'ready' && c.status !== 'running' && c.status !== 'queued')
    .map(c => c.cardId)
  const readyIds = preflight.cards
    .filter(c => c.status === 'ready')
    .map(c => c.cardId)

  store.updateEpisode(epNum, {
    episodeId: preflight.episodeId,
    ...(preflight.title ? { title: preflight.title } : {}),
  })

  if (pendingIds.length === 0) {
    store.emit({ stage: 'custody-video', label, kind: 'done', detail: `第 ${epNum} 集已全部完成，自动跳过防重抽` })
    store.updateEpisode(epNum, { custodyStatus: 'skipped' })
    return
  }

  // Step 3.2: Pass 1 Director Polish via local agy Agent (with 0-Token checkpoint reuse)
  const patchPath = path.join(epWorkDir, 'director-patch.json')
  const existingPatch = parseJsonSafe<{ episodeId?: string; expectedEpisodeRevision?: number; cards?: unknown[] }>(patchPath)
  let directorCid: string | undefined

  if (
    existingPatch
    && existingPatch.episodeId === preflight.episodeId
    && Array.isArray(existingPatch.cards)
    && existingPatch.cards.length > 0
  ) {
    if (existingPatch.expectedEpisodeRevision !== preflight.episodeRevision) {
      const fullPatch = parseJsonSafe<Record<string, unknown>>(patchPath)
      if (fullPatch) {
        fullPatch.expectedEpisodeRevision = preflight.episodeRevision
        fs.writeFileSync(patchPath, JSON.stringify(fullPatch, null, 2), 'utf8')
      }
    }
    store.emit({
      stage: 'custody-video',
      label,
      kind: 'info',
      detail: `命中本地 Pass 1 断点（director-patch.json，对齐 rev=${preflight.episodeRevision}），0-Token 复用直接进入盲听质检闭环`,
    })
  } else {
    const directorRes = await pool.run({
      label: `${label}-Pass1-Director`,
      stage: 'custody-video',
      prompt: buildDirectorPrompt(config.dramaName, epNum, epWorkDir, pendingIds, readyIds, config.baseUrl),
      cwd: epWorkDir,
      model: config.model,
      mode: 'auto',
      addDirs: [SKILL_DIRS.videoCustody, REPO_ROOT],
      timeoutSec: 900,
      signal,
      onEvent: (ev) => store.emit(ev),
    })
    directorCid = directorRes.conversationId
  }

  // Step 3.3: Pass 2 Independent Blind Listener Critic <-> Director Fix Loop (up to 3 rounds)
  const criticPath = path.join(epWorkDir, 'critic-review.json')
  for (let round = 1; round <= 3; round++) {
    // Ensure gate artifacts (radio-play-after.md / dialogue-diff.md) are fresh before critic runs
    await runCustodyCli(['gate', '--work-dir', epWorkDir], config.baseUrl)

    const reuseExistingCritic = round === 1
      && fs.existsSync(criticPath)
      && fs.existsSync(patchPath)
      && fs.statSync(criticPath).mtimeMs >= fs.statSync(patchPath).mtimeMs

    if (reuseExistingCritic) {
      store.emit({
        stage: 'custody-video',
        label,
        kind: 'info',
        detail: `复用已落盘的 Pass 2 盲听审阅报告（critic-review.json）`,
      })
    } else {
      await pool.run({
        label: `${label}-Pass2-BlindCritic-r${round}`,
        stage: 'custody-video',
        prompt: buildCriticPrompt(config.dramaName, epNum, epWorkDir, pendingIds),
        cwd: epWorkDir,
        model: config.model,
        mode: 'auto',
        addDirs: [SKILL_DIRS.videoCustody],
        timeoutSec: 420,
        signal,
        onEvent: (ev) => store.emit(ev),
      })
    }

    const critic = extractCriticBlockers(parseJsonSafe<CriticReviewJson>(criticPath))
    if (critic.passed) {
      store.emit({ stage: 'custody-video', label, kind: 'done', detail: `第 ${round} 轮独立盲听质检 PASS` })
      break
    }

    if (round === 3) {
      const msg = `独立盲听 3 轮仍有阻塞项：${critic.blockers.join('；')}`
      store.updateEpisode(epNum, { custodyStatus: 'failed', lastError: msg })
      throw new Error(msg)
    }

    store.emit({
      stage: 'custody-video',
      label,
      kind: 'retry',
      detail: `盲听官揪出 ${critic.blockers.length} 处硬伤，续接导演会话定向修复（第 ${round} 轮）`,
    })
    const fixPrompt = [
      `独立盲听官提出以下必须修复的硬伤：`,
      ...critic.blockers.map(b => `- ${b}`),
      ``,
      `请定向修改 \`${path.join(epWorkDir, 'director-patch.json')}\` 并同步更新对应 \`signoffs\`，然后重跑：`,
      `\`DRAMA_BASE_URL="${config.baseUrl}" pnpm --dir "${path.join(REPO_ROOT, 'backend')}" exec tsx "${SKILL_SCRIPTS.custodyCli}" gate --work-dir "${epWorkDir}"\``,
      `严禁调用 apply 或 submit。`,
    ].join('\n')

    const fixRes = await pool.run({
      label: `${label}-Pass1-Fix-r${round}`,
      stage: 'custody-video',
      prompt: fixPrompt,
      cwd: epWorkDir,
      model: config.model,
      mode: 'auto',
      addDirs: [SKILL_DIRS.videoCustody, REPO_ROOT],
      conversationId: directorCid,
      timeoutSec: 600,
      signal,
      onEvent: (ev) => store.emit(ev),
    })
    directorCid = fixRes.conversationId || directorCid
  }

  // Step 3.4: Final 0-Token 6 Hard Gates verification
  const gateRes = await runCustodyCli(['gate', '--work-dir', epWorkDir], config.baseUrl)
  const gateReport = parseJsonSafe<GateReportJson>(path.join(epWorkDir, 'gate-report.json'))
  if (gateRes.code !== 0 || (gateReport && !gateReport.passed)) {
    const errs = (gateReport?.issues ?? []).filter(i => i.severity === 'error')
    const msg = `6 重硬门禁拦截 (${errs.length} 处)：${errs.slice(0, 3).map(i => i.message).join('；')}`
    store.updateEpisode(epNum, { custodyStatus: 'failed', lastError: msg })
    throw new Error(msg)
  }

  // Step 3.5: Direct Optimistic-Lock Writeback to target server
  store.emit({
    stage: 'custody-video',
    label,
    kind: 'info',
    detail: `门禁复核完成，直写第 ${epNum} 集精修分镜至 ${config.baseUrl}`,
  })
  let applyRes = await runCustodyCli(['apply', '--work-dir', epWorkDir], config.baseUrl)
  if (applyRes.code !== 0 && /防撞车拦截|episodeRevision/u.test(`${applyRes.stderr}\n${applyRes.stdout}`)) {
    // Check if only server-side asset/metadata refreshed (all card prompts unchanged since pull)
    const rawPulled = parseJsonSafe<{ episode?: { cards?: Array<{ id: string; prompt?: string }> } }>(
      path.join(epWorkDir, 'raw-episode.json'),
    )
    const liveData = await _dramaClient.getEpisode(projectId, preflight.episodeId) as {
      episode?: { cards?: Array<{ id: string; prompt?: string }> }
    }
    const pulledPrompts = new Map((rawPulled?.episode?.cards ?? []).map(c => [c.id, c.prompt ?? '']))
    const promptsUnchanged = (liveData.episode?.cards ?? []).every(c => pulledPrompts.get(c.id) === (c.prompt ?? ''))
    if (promptsUnchanged && pulledPrompts.size > 0) {
      store.emit({
        stage: 'custody-video',
        label,
        kind: 'retry',
        detail: `确认线上各段 prompt 未被他人修改（仅服务端元信息刷新），自动刷新版本锁写回`,
      })
      applyRes = await runCustodyCli(['apply', '--work-dir', epWorkDir, '--force-revision'], config.baseUrl)
    }
  }
  if (applyRes.code !== 0) {
    const errMsg = `apply 写回失败：${(applyRes.stderr || applyRes.stdout).slice(0, 300)}`
    store.updateEpisode(epNum, { custodyStatus: 'failed', lastError: errMsg })
    throw new Error(errMsg)
  }

  store.updateEpisode(epNum, {
    polishedCards: pendingIds.length,
    appliedToRemote: true,
    lastConversationId: directorCid,
  })

  // Step 3.6: Optional live video submission (only when explicitly enabled & no missing assets/voices)
  if (config.submitVideo) {
    const cardMissingVoices = preflight.cards.reduce((n, c) => n + (c.missingVoices?.length ?? 0), 0)
    const missingCount = (preflight.missingImages?.length ?? 0) + (preflight.missingAssets?.length ?? 0) + (preflight.missingVoices?.length ?? 0) + cardMissingVoices
    if (missingCount > 0) {
      store.emit({
        stage: 'custody-video',
        label,
        kind: 'info',
        detail: `第 ${epNum} 集存在 ${missingCount} 项待补资产/音色，已完成分镜精修直写，跳过生视频（不带病发片）`,
      })
    } else {
      store.emit({
        stage: 'custody-video',
        label,
        kind: 'info',
        detail: `提交第 ${epNum} 集至动态 N×4 即梦槽位池（${pendingIds.length} 段）`,
      })
      const subRes = await runCustodyCli(
        [
          'submit',
          '--project-id', projectId,
          '--episode-id', preflight.episodeId,
          '--card-ids', pendingIds.join(','),
        ],
        config.baseUrl,
        300_000,
      )
      if (subRes.code !== 0) {
        const errMsg = `submit 失败：${(subRes.stderr || subRes.stdout).slice(0, 300)}`
        store.updateEpisode(epNum, { custodyStatus: 'failed', lastError: errMsg })
        throw new Error(errMsg)
      }
      store.updateEpisode(epNum, { videoSubmitted: pendingIds.length })
    }
  }

  store.updateEpisode(epNum, { custodyStatus: 'done' })
  store.emit({
    stage: 'custody-video',
    label,
    kind: 'done',
    detail: `第 ${epNum} 集托管闭环完成（精修 ${pendingIds.length} 段并已直写线上${config.submitVideo ? ' + 已触发开抽' : '，未开抽'}）`,
  })
}

export async function runStage3CustodyVideo(
  config: PipelineRunConfig,
  projectId: string,
  episodeNumbers: number[],
  pool: LocalAgyPool,
  _dramaClient: OrchestratorDramaClient,
  store: PipelineStateStore,
  signal?: AbortSignal,
): Promise<void> {
  await runWithConcurrency(episodeNumbers, pool.maxConcurrent, async (epNum) => {
    await processSingleEpisodeCustody(config, projectId, epNum, pool, _dramaClient, store, signal)
  })
}
