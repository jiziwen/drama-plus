import { existsSync } from 'node:fs'
import path from 'node:path'
import { DramaClient, loginWithBasicCredentials, resolveAuthConfig, saveAuthConfig } from './lib/client.js'
import { cmdApply, cmdLockFrame, cmdPoll, cmdSheet, cmdStatus, cmdSubmit } from './lib/cmd-execute.js'
import { cmdMultiSourceStyleSheet } from './lib/frame-candidates.js'
import { cmdAccounts, cmdBoard, cmdGate, cmdPull, cmdPullFromBundle, cmdScan } from './lib/cmd-inspect.js'
import { extractEpisodeDialogues, precleanCardPrompt } from './lib/dialogue-and-clean.js'
import { resolveModelQuota, runSixHardGates } from './lib/hard-gate.js'
import type { DirectorPatchFile, EpisodeDocument, ProjectAsset } from './lib/types.js'

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const [command = 'help', ...rest] = argv
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!
    if (!token.startsWith('--')) continue
    const eqIdx = token.indexOf('=')
    if (eqIdx > 2) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1)
    } else {
      const key = token.slice(2)
      const next = rest[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    }
  }
  return { command, flags }
}

const str = (flags: Record<string, string | boolean>, k: string): string | undefined =>
  typeof flags[k] === 'string' ? (flags[k] as string) : undefined
const num = (flags: Record<string, string | boolean>, k: string): number | undefined => {
  const v = str(flags, k)
  return v !== undefined ? Number(v) : undefined
}
const csv = (flags: Record<string, string | boolean>, k: string): string[] | undefined => {
  const v = str(flags, k)
  return v ? v.split(',').map(s => s.trim()).filter(Boolean) : undefined
}

function runOfflineSelfTest() {
  const assets: ProjectAsset[] = [
    { id: 'a1', name: '陆长青_青布长衫', kind: 'character', image: '/static/a1.png', voiceAudio: { url: '/static/a1.mp3', durationSeconds: 4.5 } },
    { id: 'a2', name: '陆守财_青灰布袍', kind: 'character', image: '/static/a2.png', voiceAudio: { url: '/static/a2.mp3', durationSeconds: 5.0 } },
    { id: 'a3', name: '大黄狗', kind: 'creature', image: '/static/a3.png' },
    { id: 's1', name: '陆家粮铺_室内_夜', kind: 'scene', image: '/static/s1.png' },
  ]
  const rawPrompt = [
    '第1集-第1段 | 10.0秒 | @陆家粮铺_室内_夜 、@陆长青_青布长衫 、@陆守财_青灰布袍 、@大黄狗',
    '人物皮肤纹理、发丝动态、汗渍/血渍附着超写实。',
    '[镜头1] 0.0–5.0s | 5.0s | 开场',
    '【极速动势与拆招】：@陆长青_青布长衫 站在 @陆家粮铺_室内_夜 柜台后。',
    '【音效】：1.2s 木门「吱呀」轻响。',
    '【台词】：1.5–4.0s｜@陆守财_青灰布袍｜「这还是比批给粮行多赚的三块七！」',
    '[镜头2] 5.0–10.0s | 5.0s | 收尾',
    '【极速动势与拆招】：@陆长青_青布长衫 缓缓点头，目光沉稳。',
    '【台词】：5.2–9.8s｜@陆长青_青布长衫 ｜「先记账吧。」',
  ].join('\n')

  const cleaned = precleanCardPrompt(rawPrompt, assets)
  const ep: EpisodeDocument = {
    id: 'ep-test',
    number: 1,
    episodeRevision: 1,
    cards: [{ id: 'c1', title: '测试段', prompt: cleaned.prompt, version: 1, status: 'draft', assetIds: ['a1', 'a2', 'a3', 's1'] }],
  }
  const checklist = extractEpisodeDialogues(ep)
  const quota25 = resolveModelQuota('jimeng-seedance-2.5')
  const quota20 = resolveModelQuota('jimeng-seedance-2.0-mini')

  // Case 1: Should FAIL Gate 5 (ending hold 0.2s < 0.5s) and Gate 6 (missing 2nd signoff)
  const badPatch: DirectorPatchFile = {
    projectId: 'p1',
    episodeId: 'ep-test',
    expectedEpisodeRevision: 1,
    cards: [{ cardId: 'c1', prompt: cleaned.prompt }],
    signoffs: [{ id: checklist[0]!.id, verdict: 'PASS' }],
  }
  const badReport = runSixHardGates({ episode: ep, assets, patch: badPatch, originalChecklist: checklist })

  // Case 2: Fixed ending hold (9.2s -> 0.8s hold), fixed dialogue, all signoffs present -> PASS
  const goodPrompt = cleaned.prompt
    .replace('5.2–9.8s', '5.2–9.2s')
    .replace('这还是比批给粮行多赚的三块七！', '光比批给粮行，就多赚了三块七！')
  const goodPatch: DirectorPatchFile = {
    projectId: 'p1',
    episodeId: 'ep-test',
    expectedEpisodeRevision: 1,
    cards: [{ cardId: 'c1', prompt: goodPrompt }],
    signoffs: [
      { id: checklist[0]!.id, verdict: 'REWRITE', before: checklist[0]!.text, after: '「光比批给粮行，就多赚了三块七！」', reason: '去拗口残句' },
      { id: checklist[1]!.id, verdict: 'PASS' },
    ],
  }
  const goodReport = runSixHardGates({ episode: ep, assets, patch: goodPatch, originalChecklist: checklist })

  const assertions = {
    seedance25MaxImagesIs30: quota25.maxImages === 30,
    seedance20MaxImagesIs9: quota20.maxImages === 9,
    precleanFixedPipeSpacing: !cleaned.prompt.includes('@陆守财_青灰布袍｜'),
    precleanFixedNonCombatSweat: !cleaned.prompt.includes('汗渍/血渍'),
    precleanDetectedGhostDog: cleaned.ghostHeaderAssetNames.includes('大黄狗'),
    badPatchBlockedOnG5AndG6: !badReport.passed && badReport.issues.some(i => i.gate === 'G5_ENDING_HOLD') && badReport.issues.some(i => i.gate === 'G6_DIALOGUE_SIGNOFF'),
    goodPatchPassedAll6Gates: goodReport.passed && goodReport.errorCount === 0,
  }
  const allOk = Object.values(assertions).every(Boolean)
  if (!allOk) throw new Error(`Self-test failed: ${JSON.stringify(assertions)}`)
  return { ok: true, assertions, quota25, badErrorCount: badReport.errorCount, goodErrorCount: goodReport.errorCount }
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2))
  if (command === 'help' || flags.help) {
    console.log([
      'video-gen-custody 0-Token Pipeline CLI (V3.0)',
      'Commands:',
      '  self-test                                        Offline smoke test of official mention/quota/gate modules',
      '  auth-login --user U --pass P [--base-url URL]    Login via site-session and save 7-day cookie (0600, no password saved)',
      '  auth-save  --cookie "..." [--base-url URL]       Save session cookie locally (0600, outside git)',
      '  accounts   [--model jimeng-seedance-2.5]         Inspect 3-account 12-slot Jimeng pool',
      '  scan       --project-id ID [--from 1 --to 320]   Scan live episode statuses & anti-collision flags',
      '  pull       --project-id ID --episode-number N --out-dir DIR',
      '  gate       --work-dir DIR [--patch-file F] [--critic-file F]',
      '  apply      --work-dir DIR [--dry-run] [--allow-redraw c1,c2]',
      '  submit     --project-id ID --episode-id EID --card-ids c1,c2 [--dry-run]',
      '  poll       --project-id ID --episode-id EID --card-ids c1,c2 [--interval 20 --timeout 600]',
      '  sheet      (--video PATH | --project-id ID --episode-id EID --card-id CID) --out-dir DIR [--mode tail|style]',
      '             style 多段候选: --project-id ID --episode-id EID --card-ids SRC1,SRC2 --mode style [--for-card TARGET] --out-dir DIR',
      '  lock-frame --project-id ID --episode-id EID --card-id CID [--tail-card SRC --tail-sec S [--tail-manifest F] | --tail-off] [--style-shot 1 --style-card SRC --style-sec S [--style-manifest F] | --style-off]',
    ].join('\n'))
    return
  }

  if (command === 'self-test') {
    console.log(JSON.stringify(runOfflineSelfTest(), null, 2))
    return
  }

  if (command === 'auth-login') {
    const username = str(flags, 'user')
    const password = str(flags, 'pass')
    if (!username || !password) throw new Error('缺少 --user 或 --pass')
    const res = await loginWithBasicCredentials({
      baseUrl: str(flags, 'base-url'),
      username,
      password,
      cookieFile: str(flags, 'cookie-file'),
    })
    console.log(JSON.stringify({ ok: true, ...res }, null, 2))
    return
  }

  if (command === 'auth-save') {
    const saved = saveAuthConfig(
      { baseUrl: str(flags, 'base-url') || 'https://shuiqing.tech', cookie: str(flags, 'cookie'), basicAuth: str(flags, 'basic-auth') },
      str(flags, 'cookie-file'),
    )
    console.log(JSON.stringify({ ok: true, savedPath: saved }, null, 2))
    return
  }

  if (command === 'pull-local') {
    const bundleFile = str(flags, 'bundle-file')
    const outDir = str(flags, 'out-dir')
    if (!bundleFile || !outDir) throw new Error('缺少 --bundle-file 或 --out-dir')
    console.log(JSON.stringify(cmdPullFromBundle({ bundleFile, outDir, model: str(flags, 'model') }), null, 2))
    return
  }

  if (command === 'gate') {
    const workDir = str(flags, 'work-dir')
    if (!workDir) throw new Error('缺少 --work-dir')
    const report = cmdGate({ workDir, patchFile: str(flags, 'patch-file'), criticFile: str(flags, 'critic-file'), model: str(flags, 'model') })
    console.log(JSON.stringify(report, null, 2))
    if (!report.passed) process.exitCode = 2
    return
  }

  const auth = resolveAuthConfig({ baseUrl: str(flags, 'base-url'), cookieFile: str(flags, 'cookie-file') })
  const client = new DramaClient(auth)

  if (command === 'accounts') {
    console.log(JSON.stringify(await cmdAccounts(client, { model: str(flags, 'model'), allowed: csv(flags, 'allowed'), disabled: csv(flags, 'disabled') }), null, 2))
    return
  }
  if (command === 'board') {
    console.log(JSON.stringify(await cmdBoard(client), null, 2))
    return
  }
  if (command === 'status') {
    const projectId = str(flags, 'project-id')
    const episodeId = str(flags, 'episode-id')
    if (!projectId || !episodeId) throw new Error('缺少 --project-id 或 --episode-id')
    console.log(JSON.stringify(await cmdStatus(client, { projectId, episodeId }), null, 2))
    return
  }
  if (command === 'scan') {
    const projectId = str(flags, 'project-id')
    if (!projectId) throw new Error('缺少 --project-id')
    console.log(JSON.stringify(await cmdScan(client, { projectId, from: num(flags, 'from'), to: num(flags, 'to'), recentMinutes: num(flags, 'recent-minutes') }), null, 2))
    return
  }
  if (command === 'pull') {
    const projectId = str(flags, 'project-id')
    const outDir = str(flags, 'out-dir')
    if (!projectId || !outDir) throw new Error('缺少 --project-id 或 --out-dir')
    console.log(JSON.stringify(await cmdPull(client, { projectId, episodeId: str(flags, 'episode-id'), episodeNumber: num(flags, 'episode-number'), outDir, model: str(flags, 'model') }), null, 2))
    return
  }
  if (command === 'apply') {
    const workDir = str(flags, 'work-dir')
    if (!workDir) throw new Error('缺少 --work-dir')
    console.log(JSON.stringify(await cmdApply(client, {
      workDir,
      patchFile: str(flags, 'patch-file'),
      criticFile: str(flags, 'critic-file'),
      allowRedraw: csv(flags, 'allow-redraw'),
      forceRevision: Boolean(flags['force-revision']),
      dryRun: Boolean(flags['dry-run']),
    }), null, 2))
    return
  }
  if (command === 'submit') {
    const projectId = str(flags, 'project-id')
    const episodeId = str(flags, 'episode-id')
    const cardIds = csv(flags, 'card-ids')
    if (!projectId || !episodeId || !cardIds?.length) throw new Error('缺少 --project-id / --episode-id / --card-ids')
    console.log(JSON.stringify(await cmdSubmit(client, {
      projectId,
      episodeId,
      cardIds,
      model: str(flags, 'model'),
      resolution: str(flags, 'resolution'),
      aspectRatio: str(flags, 'aspect-ratio'),
      allowedAccounts: csv(flags, 'allowed'),
      disabledAccounts: csv(flags, 'disabled'),
      preferredConfigId: num(flags, 'config-id'),
      allowRedraw: csv(flags, 'allow-redraw'),
      audioFallback: Boolean(flags['audio-fallback']),
      dryRun: Boolean(flags['dry-run']),
    }), null, 2))
    return
  }
  if (command === 'poll') {
    const projectId = str(flags, 'project-id')
    const episodeId = str(flags, 'episode-id')
    const cardIds = csv(flags, 'card-ids')
    if (!projectId || !episodeId || !cardIds?.length) throw new Error('缺少 --project-id / --episode-id / --card-ids')
    console.log(JSON.stringify(await cmdPoll(client, { projectId, episodeId, cardIds, intervalSec: num(flags, 'interval'), timeoutSec: num(flags, 'timeout') }), null, 2))
    return
  }
  if (command === 'sheet') {
    const outDir = str(flags, 'out-dir') || path.resolve('.')
    const localVideo = str(flags, 'video')
    const sourceCardIds = csv(flags, 'card-ids')
    if (sourceCardIds?.length) {
      const projectId = str(flags, 'project-id')
      const episodeId = str(flags, 'episode-id')
      if (!projectId || !episodeId) throw new Error('多段候选缺少 --project-id / --episode-id')
      if (str(flags, 'mode') !== 'style') throw new Error('--card-ids 只用于 --mode style 的风格参考候选')
      console.log(JSON.stringify(await cmdMultiSourceStyleSheet(client, {
        projectId, episodeId, cardIds: sourceCardIds, outDir, forCardId: str(flags, 'for-card'),
      }), null, 2))
      return
    }
    if (localVideo && !existsSync(localVideo)) throw new Error(`视频文件不存在: ${localVideo}`)
    console.log(JSON.stringify(await cmdSheet(localVideo ? null : client, {
      videoPath: localVideo,
      projectId: str(flags, 'project-id'),
      episodeId: str(flags, 'episode-id'),
      cardId: str(flags, 'card-id'),
      outDir,
      mode: (str(flags, 'mode') as 'tail' | 'style' | undefined) || 'tail',
    }), null, 2))
    return
  }
  if (command === 'lock-frame') {
    const projectId = str(flags, 'project-id')
    const episodeId = str(flags, 'episode-id')
    const cardId = str(flags, 'card-id')
    if (!projectId || !episodeId || !cardId) throw new Error('缺少 --project-id / --episode-id / --card-id')
    console.log(JSON.stringify(await cmdLockFrame(client, {
      projectId,
      episodeId,
      cardId,
      tailOff: Boolean(flags['tail-off']),
      tailSourceCardId: str(flags, 'tail-card'),
      tailSourceEpisodeId: str(flags, 'tail-episode'),
      tailSeconds: num(flags, 'tail-sec'),
      styleShot: num(flags, 'style-shot'),
      styleOff: Boolean(flags['style-off']),
      styleSourceCardId: str(flags, 'style-card'),
      styleSourceEpisodeId: str(flags, 'style-episode'),
      styleSeconds: num(flags, 'style-sec'),
      tailManifestPath: str(flags, 'tail-manifest'),
      styleManifestPath: str(flags, 'style-manifest'),
    }), null, 2))
    return
  }
  throw new Error(`未知命令: ${command}（运行 --help 查看帮助）`)
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
  process.exit(1)
})
