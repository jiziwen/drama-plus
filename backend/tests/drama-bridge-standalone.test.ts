import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { serve } from '@hono/node-server'

const execFileAsync = promisify(execFile)
import { Hono } from 'hono'
import yauzl from 'yauzl'
import { createDramaSkillsRoutes } from '../src/routes/drama-skills.js'
import scriptVideo, { scriptVideoStore } from '../src/routes/script-video.js'
import siteSession, { requireLocalSiteSession } from '../src/routes/site-session.js'
import { issueBridgeBindCode } from '../src/services/bridge-token-auth.js'
import { ensureAgentsTemplateSeeded, resolveDramaSkillsRuntimeRoot } from '../src/services/drama-skill-agents-root.js'
import { saveUploadedNovel } from '../src/services/drama-skill-suites-novels.js'
import { attachRequestOwnerContext } from '../src/services/user-access.js'
import { resolveStandaloneRemoteAuth, saveBridgeCredentials } from '../../.agents/skills/drama-plus-bridge/scripts/lib/standalone-bridge-auth.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

function unzipEntryNames(zipPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zf) => {
      if (err || !zf) return reject(err || new Error('open zip failed'))
      const names: string[] = []
      zf.on('entry', (e) => {
        names.push(e.fileName)
        zf.readEntry()
      })
      zf.on('end', () => resolve(names))
      zf.on('error', reject)
      zf.readEntry()
    })
  })
}

test('zero-code empty folder: bootstrap, bind-code single-use, sync, pull-novel, push-skill, and 3-stage pure Node pipeline', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-bridge-e2e-'))
  const serverRepoCopy = path.join(tmpRoot, 'server-repo')
  const serverDataRoot = path.join(tmpRoot, 'server-data')
  const colleagueEmptyDir = path.join(tmpRoot, 'colleague-empty-folder')
  const isolatedHome = path.join(tmpRoot, 'colleague-home')
  fs.mkdirSync(colleagueEmptyDir, { recursive: true })
  fs.mkdirSync(isolatedHome, { recursive: true })

  // Prepare an isolated copy of .agents on server side so push-skill tests never mutate real repo files
  fs.cpSync(path.join(REPO_ROOT, '.agents'), path.join(serverRepoCopy, '.agents'), { recursive: true })
  await saveUploadedNovel(serverDataRoot, {
    fileName: '测试暗卫短篇.txt',
    buffer: Buffer.from('第一章 地牢初见\n安渔推门走入地牢，看见铁链锁住的十七。\n\n第二章 喂药\n安渔半蹲递过小瓷瓶。\n', 'utf8'),
  })

  const app = new Hono()
  const api = new Hono()
  api.route('/site-session', siteSession)
  api.use('*', requireLocalSiteSession)
  api.use('*', attachRequestOwnerContext)
  api.route('/script-video', scriptVideo)
  api.route('/drama-skills', createDramaSkillsRoutes(scriptVideoStore, {
    rootDir: serverRepoCopy,
    dataRoot: serverDataRoot,
  }))
  app.route('/api/v1', api)

  let server: http.Server | null = null
  const port = await new Promise<number>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, info => resolve(info.port)) as unknown as http.Server
  })
  const baseUrl = `http://127.0.0.1:${port}`

  const runBridge = async (args: string[], cwd = colleagueEmptyDir) => {
    const { stdout } = await execFileAsync(process.execPath, [path.join(colleagueEmptyDir, 'drama-bridge.mjs'), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
    })
    return stdout
  }

  try {
    // 1) Issue 15-min single-use bind code
    const { code } = issueBridgeBindCode({ username: '__local_dev__' })
    assert.ok(code.startsWith('dbc_'))

    // Bind code can download bridge.mjs, MUST NOT directly access /bridge/bundle before exchange
    const blockedBundle = await fetch(`${baseUrl}/api/v1/drama-skills/bridge/bundle`, {
      headers: { 'X-Drama-Bridge-Token': code, Origin: baseUrl },
    })
    assert.equal(blockedBundle.status, 401)

    const mjsRes = await fetch(`${baseUrl}/api/v1/drama-skills/bridge.mjs?code=${encodeURIComponent(code)}`)
    assert.equal(mjsRes.status, 200)
    const mjsText = await mjsRes.text()
    assert.ok(mjsText.length > 50_000)
    assert.ok(!mjsText.includes('ROMANCE_TOUCH_RE'), 'drama-bridge.mjs must not hardcode female storyboard QC gates')
    assert.ok(!mjsText.includes('CHARACTER_THREE_VIEW_LAYOUT'), 'drama-bridge.mjs must not hardcode 0.618 3-view templates')
    assert.ok(!mjsText.includes('FORBIDDEN_OUTFIT_WORDS'), 'drama-bridge.mjs must not hardcode Stage 1 outfit word lists')
    fs.writeFileSync(path.join(colleagueEmptyDir, 'drama-bridge.mjs'), mjsText, 'utf8')

    // 2) First sync with bind code exchanges for long-lived dbr_ token and syncs all skills
    const syncOut = JSON.parse(await runBridge(['sync', '--server', baseUrl, '--code', code]))
    assert.ok(syncOut.syncedFiles >= 15, `expected >=15 synced files, got ${syncOut.syncedFiles}`)
    assert.ok(fs.existsSync(path.join(colleagueEmptyDir, '.drama-bridge.json')))
    assert.ok(fs.existsSync(path.join(colleagueEmptyDir, '.agents/skills/01-script/female-novel-to-script/SKILL.md')))
    assert.ok(fs.existsSync(path.join(colleagueEmptyDir, '.agents/skills/03-storyboard/female-storyboard-pack/scripts/qc_and_pack.mjs')))

    const savedCreds = JSON.parse(fs.readFileSync(path.join(colleagueEmptyDir, '.drama-bridge.json'), 'utf8'))
    assert.ok(String(savedCreds.token).startsWith('dbr_'))

    // Replaying the consumed bind code MUST fail with 401
    const replayRes = await fetch(`${baseUrl}/api/v1/drama-skills/bridge/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ code }),
    })
    assert.equal(replayRes.status, 401)

    // 3) Pull novel uploaded on web straight into colleague's empty folder
    const pullNovelOut = JSON.parse(await runBridge(['pull-novel', '--novel', '测试暗卫短篇']))
    assert.equal(pullNovelOut.fileName, '测试暗卫短篇.txt')
    assert.ok(fs.existsSync(path.join(colleagueEmptyDir, 'data/agy-studio/novels/测试暗卫短篇.txt')))

    // 4) Modify local TUNING.md AND real threshold in scripts/qc_gates.mjs -> sync preserves local unpushed edits -> push-skill updates server & triggers live diff
    const localTuningPath = path.join(colleagueEmptyDir, '.agents/skills/03-storyboard/female-storyboard-pack/TUNING.md')
    const origTuning = fs.readFileSync(localTuningPath, 'utf8')
    fs.writeFileSync(localTuningPath, `- [x] [同事自定义规则] 特写镜头加强呼吸停顿感\n${origTuning}`, 'utf8')

    const localGatesPath = path.join(colleagueEmptyDir, '.agents/skills/03-storyboard/female-storyboard-pack/scripts/qc_gates.mjs')
    const origGatesScript = fs.readFileSync(localGatesPath, 'utf8')
    assert.ok(origGatesScript.includes('export const DEFAULT_MAX_SPEED = 6.05'))
    fs.writeFileSync(
      localGatesPath,
      origGatesScript.replace('export const DEFAULT_MAX_SPEED = 6.05', 'export const DEFAULT_MAX_SPEED = 7.20'),
      'utf8',
    )

    const syncPreserved = JSON.parse(await runBridge(['sync']))
    assert.ok(
      syncPreserved.preservedLocalEdits.includes('.agents/skills/03-storyboard/female-storyboard-pack/TUNING.md'),
      'sync must protect local unpushed TUNING.md modifications',
    )
    assert.ok(
      syncPreserved.preservedLocalEdits.includes('.agents/skills/03-storyboard/female-storyboard-pack/scripts/qc_gates.mjs'),
      'sync must protect local unpushed scripts/*.mjs modifications',
    )

    const copyOut = JSON.parse(await runBridge([
      'push-skill', '--stage', 'storyboard', '--id', 'female-storyboard-pack', '--as-copy', '--name', '女频分镜-小王副本',
    ]))
    assert.equal(copyOut.createdNew, true)
    assert.ok(
      fs.readFileSync(path.join(serverRepoCopy, '.agents/skills/03-storyboard', copyOut.targetId, 'scripts/qc_gates.mjs'), 'utf8')
        .includes('export const DEFAULT_MAX_SPEED = 7.20'),
    )

    // Also push direct update to shared skill and verify Web Workbench file API exposes previousContent (6.05) vs content (7.20)
    await runBridge(['push-skill', '--stage', 'storyboard', '--id', 'female-storyboard-pack'])
    const diffCheckRes = await fetch(
      `${baseUrl}/api/v1/drama-skills/storyboard/female-storyboard-pack/file?path=${encodeURIComponent('scripts/qc_gates.mjs')}`,
      { headers: { 'X-Drama-Bridge-Token': String(savedCreds.token), Origin: baseUrl } },
    )
    assert.equal(diffCheckRes.status, 200)
    const diffJson = (await diffCheckRes.json()) as { data: { hasRecentDiff: boolean; previousContent: string; content: string } }
    assert.equal(diffJson.data.hasRecentDiff, true)
    assert.ok(diffJson.data.previousContent.includes('DEFAULT_MAX_SPEED = 6.05'))
    assert.ok(diffJson.data.content.includes('DEFAULT_MAX_SPEED = 7.20'))

    // 5) Stage 1 pure Node validate + --fix-word-count + OOXML .docx export + pack-stage1 + push-pack --create
    const dramaDir = path.join(colleagueEmptyDir, 'data/agy-studio/暗卫纯Node端到端测试')
    fs.mkdirSync(dramaDir, { recursive: true })
    const ep1Path = path.join(dramaDir, 'ep001.md')
    fs.writeFileSync(ep1Path, [
      '第1集：地牢初见',
      '【总场次数】：1',
      '**场次**：1-01',
      '**标题**：推门见伤',
      '**场景**：地牢牢房_室内_夜',
      '**天气/环境**：潮湿青砖地牢，深处木质刑架。',
      '**人物**：安渔_粗布常服、十七_黑衣_带血迹',
      '**道具**：油灯',
      '**生物**：无',
      '**群众**：无',
      '**音色**：安渔＝⏱️[清亮温和少女音]｜19岁',
      '**【台词字数】**：999字',
      '安渔_粗布常服提着油灯走近刑架上的十七_黑衣_带血迹。',
      '△安渔_粗布常服（OS）：这些伤都是原主打出来的。',
      '△安渔_粗布常服：别怕，我给你找药。',
      '【下一集分镜承接】：安渔_粗布常服提着油灯转身走向牢门。',
      '',
    ].join('\n'), 'utf8')

    // Auto-fix word count then validate 0 error via per-skill .mjs wrapper
    await execFileAsync(process.execPath, [
      path.join(colleagueEmptyDir, '.agents/skills/01-script/female-novel-to-script/scripts/validate_script.mjs'),
      ep1Path,
      '--fix-word-count',
    ], { cwd: colleagueEmptyDir, encoding: 'utf8' })

    const validMsg = await runBridge(['validate-script', ep1Path])
    assert.ok(validMsg.includes('VALIDATION PASSED: 1 episode(s), 1 formal 30s scene(s)'))

    const bundleDir = path.join(dramaDir, 'exported')
    await runBridge(['export-script-bundle', '--input-file', ep1Path, '--output-dir', bundleDir, '--title', '暗卫纯Node端到端测试'])
    const docxPath = path.join(bundleDir, '暗卫纯Node端到端测试_标准剧本汇总.docx')
    assert.ok(fs.existsSync(docxPath))
    const docxEntries = await unzipEntryNames(docxPath)
    assert.ok(docxEntries.includes('word/document.xml') && docxEntries.includes('[Content_Types].xml'))

    const pack1 = JSON.parse(await runBridge(['pack-stage1', '--drama', '暗卫纯Node端到端测试', '--style', '仿真人实拍']))
    const pushed1 = JSON.parse(await runBridge(['push-pack', '--pack', pack1.packPath, '--create', '--title', '暗卫纯Node端到端测试']))
    const projectId = String(pushed1.projectId || pushed1.project?.id || '')
    assert.ok(projectId.startsWith('project-'), `expected created projectId, got ${JSON.stringify(pushed1)}`)

    // 6) Stage 2 pure Node 0.618 3-view compile-assets + push-pack
    const rawAssetsDir = path.join(dramaDir, 'assets-raw')
    fs.mkdirSync(rawAssetsDir, { recursive: true })
    fs.writeFileSync(path.join(rawAssetsDir, 'batch_01.json'), JSON.stringify({
      assets: [
        { name: '安渔_粗布常服', kind: 'character', episodeNumbers: [1], voiceTag: '清亮温和少女音', visualDescription: '19岁清秀少女，素色麻布交领常服，黑发挽髻，干爽雾面自然肤质。' },
        { name: '十七_黑衣_带血迹', kind: 'character', episodeNumbers: [1], visualDescription: '21岁冷峻青年暗卫，玄黑交领劲装与哑光黑铁护腕轻甲，衣襟带暗红干涸血迹。' },
        { name: '地牢牢房_室内_夜', kind: 'scene', episodeNumbers: [1], visualDescription: '[1.空间档案] 古代地下青砖牢房。[2.建筑骨架] 入口墙为厚木牢门，深处正墙设木质刑架，左手墙与右手墙为潮湿青砖。[4.光影与色彩] 深靛蓝极低照度暗夜环境。[5.三宫格多机位排版] 左一右二标准三宫格空镜。' },
        { name: '油灯', kind: 'prop', episodeNumbers: [1], visualDescription: '古朴粗陶豆形油灯，灯芯微燃。' },
      ],
    }, null, 2), 'utf8')

    const pack2 = JSON.parse(await runBridge([
      'compile-assets', '--drama', '暗卫纯Node端到端测试', '--style', '仿真人实拍', '--assets', rawAssetsDir,
    ]))
    assert.equal(pack2.assetCount, 4)
    await runBridge(['push-pack', '--pack', pack2.packPath, '--project', projectId])

    // 7) Stage 3 pull-project + pure Node 14-gate female storyboard QC + merge + pack-stage3 + push-pack
    const pulledProj = JSON.parse(await runBridge(['pull-project', '--project', projectId, '--work-dir', dramaDir]))
    assert.equal(pulledProj.assetCount, 4)

    const wlData = JSON.parse(fs.readFileSync(pulledProj.whitelistJsonPath, 'utf8')) as {
      styleProfile: { qualityHeader: string }
    }
    const lockedQualityHeader = wlData.styleProfile.qualityHeader.replace(/\*\*/gu, '')

    const sbOut = path.join(dramaDir, 'storyboard-out')
    const sbWork = path.join(sbOut, '_work')
    fs.mkdirSync(sbWork, { recursive: true })
    const axisFile = path.join(sbWork, 'ep001_axis.txt')
    const draftFile = path.join(sbWork, 'ep001_draft.txt')
    fs.writeFileSync(axisFile, '本集轴线锁死：地牢牢房主入口在近机位侧，深处正墙为木质刑架，安渔在左，十七在右。', 'utf8')
    fs.writeFileSync(draftFile, [
      '←承上：全剧开篇零帧入画，深夜地牢静谧阴冷。',
      '第1集-第1段｜12.0秒｜@地牢牢房_室内_夜 · @安渔_粗布常服 · @十七_黑衣_带血迹｜推门见伤心疼安慰',
      lockedQualityHeader,
      '场景：@地牢牢房_室内_夜',
      '人物：@安渔_粗布常服、@十七_黑衣_带血迹',
      '道具：@油灯',
      '特效基准：纯电影实拍暖光油灯与深蓝暗部写实光影，无额外特效。',
      '[镜头1] 0.0–2.4s｜2.4s｜提灯近前｜手持跟拍',
      '【复合运镜】：机位位于厚木牢门内侧，离地约1.4米，朝向深处正墙木质刑架平稳前推。',
      '【极速动势与拆招】：@安渔_粗布常服 左手提着 @油灯 快步走近深处刑架，暖黄灯火照亮被铁链锁住低垂着头的 @十七_黑衣_带血迹。',
      '【锚定特效与碰撞】：纯写实 @油灯 暖光在潮湿青砖墙面投出摇曳暗影。',
      '【环境反馈】：青砖地面微湿反光，铁链轻轻晃动。',
      '【音效】：0.3s 布鞋踩过青砖脚步声与铁链轻响。',
      '【台词】：无。',
      '【信息音频】：无。',
      '[镜头2] 2.4–5.6s｜3.2s｜心疼凝视｜面部近景',
      '【复合运镜】：机位位于刑架侧前方，离地约1.5米，朝向 @安渔_粗布常服 面部微推近景。',
      '【极速动势与拆招】：@安渔_粗布常服 停下脚步举高 @油灯，双唇紧闭不开口说话，眉心骤然蹙紧，目光落在前方斑驳鞭痕上。',
      '【锚定特效与碰撞】：暖黄灯火自下方柔和勾勒侧脸轮廓，暗部扎实。',
      '【环境反馈】：灯芯火苗轻轻跳动一瞬。',
      '【音效】：2.6s 极轻的灯芯毕剥声。',
      '【台词】：2.6–5.3s｜@安渔_粗布常服（内心独白/OS）｜「这些伤都是原主打出来的。」｜压低心绪心疼震惊',
      '【信息音频】：无。',
      '[镜头3] 5.6–7.8s｜2.2s｜暗卫微颤｜过肩中近景',
      '【复合运镜】：机位位于 @安渔_粗布常服 左后肩外侧，离地约1.45米，朝向深处刑架上的 @十七_黑衣_带血迹。',
      '【极速动势与拆招】：前景 @安渔_粗布常服 抬手欲探，深处刑架上的 @十七_黑衣_带血迹 肩背猛地绷紧微颤，下意识偏头避开光线。',
      '【锚定特效与碰撞】：纯写实明暗交界光影掠过玄黑轻甲冷硬边缘。',
      '【环境反馈】：铁链随肩背绷紧发出一声细微紧绷摩擦。',
      '【音效】：6.1s 铁链轻撞木架声。',
      '【台词】：无。',
      '【信息音频】：无。',
      '[镜头4] 7.8–10.2s｜2.4s｜轻声安抚｜近景正打',
      '【复合运镜】：机位位于刑架右前方，离地约1.45米，朝向 @安渔_粗布常服 正侧近景。',
      '【极速动势与拆招】：@安渔_粗布常服 立刻收回半空中的右手，神色放柔，持稳 @油灯 轻声开口安抚。',
      '【锚定特效与碰撞】：柔和暖光均匀照亮前额与清澈双眸，无多余反光。',
      '【环境反馈】：地牢深处冷风轻拂鬓边碎发。',
      '【音效】：8.0s 极轻的衣袖收回摩擦声。',
      '【台词】：8.0–9.8s｜@安渔_粗布常服｜「别怕，我给你找药。」｜语气温柔轻缓安抚',
      '【信息音频】：无。',
      '[镜头5] 10.2–12.0s｜1.8s｜转身寻药｜中景跟摇',
      '【复合运镜】：机位位于牢房中轴偏右，离地约1.35米，朝向入口厚木牢门方向顺势横摇。',
      '【极速动势与拆招】：@安渔_粗布常服 提着 @油灯 利落转身快步迈向牢房门口，裙摆轻旋带起微风。',
      '【锚定特效与碰撞】：移动暖光源在青砖地面拉出修长动态投影。',
      '【环境反馈】：木门方向暗影渐次被灯火点亮。',
      '【音效】：10.4s 利落轻快的转身脚步声。',
      '【台词】：无。',
      '【信息音频】：无。',
      '时间合计：2.4 + 3.2 + 2.2 + 2.4 + 1.8 = 12.0秒整',
      '→承下：@安渔_粗布常服 提着 @油灯 步出牢门去寻伤药。',
      '',
    ].join('\n'), 'utf8')

    const { stdout: qcOut } = await execFileAsync(process.execPath, [
      path.join(colleagueEmptyDir, '.agents/skills/03-storyboard/female-storyboard-pack/scripts/qc_and_pack.mjs'),
      '--drama-name', '暗卫纯Node端到端测试',
      '--out-dir', sbOut,
      '--ep', '1',
      '--script', ep1Path,
      '--draft', draftFile,
      '--axis', axisFile,
      '--project-assets', pulledProj.whitelistJsonPath,
    ], { cwd: colleagueEmptyDir, encoding: 'utf8' })
    assert.ok(qcOut.includes('ALL 14 QC GATES PASSED'))

    const mergedPath = path.join(sbOut, 'merged-pack.json')
    await runBridge(['qc-storyboard', '--out-dir', sbOut, '--merge-all', '--start-ep', '1', '--end-ep', '1', '--out-merged', mergedPath])
    await runBridge(['qc-storyboard', '--out-dir', sbOut, '--final-audit', '--start-ep', '1', '--end-ep', '1', '--out-merged', mergedPath])

    const pack3 = JSON.parse(await runBridge(['pack-stage3', '--drama', '暗卫纯Node端到端测试', '--merged', mergedPath]))
    assert.equal(pack3.segmentCount, 1)
    const pushed3 = JSON.parse(await runBridge(['push-pack', '--pack', pack3.packPath, '--project', projectId]))
    assert.equal(pushed3.summary?.importedSegments ?? pushed3.importedSegments, 1)
  } finally {
    ;(server as (http.Server & { closeAllConnections?: () => void }) | null)?.closeAllConnections?.()
    server?.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Caddy forward_auth /site-session/check passes valid bridge tokens and blocks misused bind codes', async () => {
  const prevOrigin = process.env.JIMENG_PRIVATE_ORIGIN
  const prevSecret = process.env.JIMENG_PRIVATE_PROXY_SECRET
  const proxySecret = 'bridge-gateway-proxy-secret-0123456789abcdef'
  process.env.JIMENG_PRIVATE_ORIGIN = 'https://shuiqing.tech'
  process.env.JIMENG_PRIVATE_PROXY_SECRET = proxySecret

  try {
    const app = new Hono()
    app.route('/api/v1/site-session', siteSession)
    app.use('/api/v1/*', requireLocalSiteSession)
    app.use('/api/v1/*', attachRequestOwnerContext)
    app.route('/api/v1/drama-skills', createDramaSkillsRoutes(scriptVideoStore))

    const { code } = issueBridgeBindCode({ username: 'team_writer_01', defaultGroupId: 'group-writers' })

    // 1) Forward-auth check allows /bridge.mjs with valid dbc_ bind code
    const allowBootstrap = await app.request('https://shuiqing.tech/api/v1/site-session/check', {
      headers: {
        Host: 'shuiqing.tech',
        'X-Drama-Jimeng-Private-Proxy': proxySecret,
        'X-Forwarded-Uri': `/api/v1/drama-skills/bridge.mjs?code=${encodeURIComponent(code)}`,
      },
    })
    assert.equal(allowBootstrap.status, 204)
    assert.equal(allowBootstrap.headers.get('X-Drama-Authenticated-User'), 'team_writer_01')

    // 2) Forward-auth check REJECTS dbc_ bind code on non-bootstrap API paths
    const denyMisuse = await app.request('https://shuiqing.tech/api/v1/site-session/check', {
      headers: {
        Host: 'shuiqing.tech',
        'X-Drama-Jimeng-Private-Proxy': proxySecret,
        'X-Drama-Bridge-Token': code,
        'X-Forwarded-Uri': '/api/v1/script-video/projects',
      },
    })
    assert.equal(denyMisuse.status, 401)

    // 3) Exchange bind code -> long-lived dbr_ token passes /site-session/check for all API routes
    const exchangeRes = await app.request('https://shuiqing.tech/api/v1/drama-skills/bridge/exchange', {
      method: 'POST',
      headers: {
        Host: 'shuiqing.tech',
        Origin: 'https://shuiqing.tech',
        'Content-Type': 'application/json',
        'X-Drama-Jimeng-Private-Proxy': proxySecret,
        'X-Drama-Bridge-Token': code,
      },
      body: JSON.stringify({ code }),
    })
    assert.equal(exchangeRes.status, 200)
    const exchangedJson = await exchangeRes.json() as { data: { token: string; username: string; defaultGroupId: string } }
    const dbrToken = exchangedJson.data.token
    assert.ok(dbrToken.startsWith('dbr_'))
    assert.equal(exchangedJson.data.username, 'team_writer_01')
    assert.equal(exchangedJson.data.defaultGroupId, 'group-writers')

    const allowApi = await app.request('https://shuiqing.tech/api/v1/site-session/check', {
      headers: {
        Host: 'shuiqing.tech',
        'X-Drama-Jimeng-Private-Proxy': proxySecret,
        'X-Drama-Bridge-Token': dbrToken,
        'X-Forwarded-Uri': '/api/v1/script-video/projects',
      },
    })
    assert.equal(allowApi.status, 204)
    assert.equal(allowApi.headers.get('X-Drama-Authenticated-User'), 'team_writer_01')
  } finally {
    if (prevOrigin === undefined) delete process.env.JIMENG_PRIVATE_ORIGIN
    else process.env.JIMENG_PRIVATE_ORIGIN = prevOrigin
    if (prevSecret === undefined) delete process.env.JIMENG_PRIVATE_PROXY_SECRET
    else process.env.JIMENG_PRIVATE_PROXY_SECRET = prevSecret
  }
})

test('Production /app/agents-template seeds persistent dataRoot and preserves online Skill edits across redeploys', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-agents-template-'))
  try {
    const fakeAppRoot = path.join(tmpDir, 'app')
    const fakeDataRoot = path.join(tmpDir, 'data')
    const tplAgents = path.join(fakeAppRoot, 'agents-template')

    const bridgeRel = 'skills/drama-plus-bridge/runtime/drama-bridge.mjs'
    const skillMdRel = 'skills/01-script/female-novel-to-script/SKILL.md'
    const tuningRel = 'skills/01-script/female-novel-to-script/TUNING.md'

    for (const [rel, text] of [
      [bridgeRel, '// runtime v1\n'],
      [skillMdRel, '# Female Script v1\n'],
      [tuningRel, '- [x] 初始调优规则 v1\n'],
    ] as const) {
      const abs = path.join(tplAgents, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, text, 'utf8')
    }

    const runtimeRoot = resolveDramaSkillsRuntimeRoot({
      repoRoot: fakeAppRoot,
      dataRoot: fakeDataRoot,
    })
    assert.equal(runtimeRoot.rootDir, path.join(fakeDataRoot, 'agy-studio'))
    await runtimeRoot.ensureReady()

    const persistentAgents = path.join(runtimeRoot.rootDir, '.agents')
    assert.equal(fs.readFileSync(path.join(persistentAgents, bridgeRel), 'utf8'), '// runtime v1\n')
    assert.equal(fs.readFileSync(path.join(persistentAgents, tuningRel), 'utf8'), '- [x] 初始调优规则 v1\n')

    // Simulate colleague online edit to TUNING.md + custom personal Skill copy
    fs.writeFileSync(path.join(persistentAgents, tuningRel), '- [x] 同事线上新增调优规则\n', 'utf8')
    const personalSkill = path.join(persistentAgents, 'skills/01-script/female-xiaowang/SKILL.md')
    fs.mkdirSync(path.dirname(personalSkill), { recursive: true })
    fs.writeFileSync(personalSkill, '# 小王专属副本\n', 'utf8')

    // Simulate Deploy v2: template updates bridge runtime, SKILL.md, and TUNING.md
    fs.writeFileSync(path.join(tplAgents, bridgeRel), '// runtime v2\n', 'utf8')
    fs.writeFileSync(path.join(tplAgents, skillMdRel), '# Female Script v2\n', 'utf8')
    fs.writeFileSync(path.join(tplAgents, tuningRel), '- [x] 初始调优规则 v2\n', 'utf8')

    await ensureAgentsTemplateSeeded(tplAgents, runtimeRoot.rootDir)

    // 1) Bridge runtime always upgrades to v2
    assert.equal(fs.readFileSync(path.join(persistentAgents, bridgeRel), 'utf8'), '// runtime v2\n')
    // 2) Unmodified SKILL.md upgrades cleanly from v1 -> v2
    assert.equal(fs.readFileSync(path.join(persistentAgents, skillMdRel), 'utf8'), '# Female Script v2\n')
    // 3) Colleague-edited TUNING.md and personal copy survive redeploy untouched!
    assert.equal(fs.readFileSync(path.join(persistentAgents, tuningRel), 'utf8'), '- [x] 同事线上新增调优规则\n')
    assert.equal(fs.readFileSync(personalSkill, 'utf8'), '# 小王专属副本\n')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Multi-origin credentials stay isolated: local workspace can push local & online, online workspace is locked to online', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-multi-origin-'))
  try {
    const localFolder = path.join(tmpDir, 'local-ws')
    const onlineFolder = path.join(tmpDir, 'online-ws')
    const unboundFolder = path.join(tmpDir, 'unbound-ws')
    for (const d of [localFolder, onlineFolder, unboundFolder]) fs.mkdirSync(d, { recursive: true })

    saveBridgeCredentials({ serverUrl: 'https://shuiqing.tech', token: 'dbr_online_tok', username: 'writer' }, localFolder)
    saveBridgeCredentials({ serverUrl: 'http://localhost:3013', token: 'dbr_local_tok', username: 'dev' }, localFolder)
    saveBridgeCredentials({ serverUrl: 'https://shuiqing.tech', token: 'dbr_online_only' }, onlineFolder)

    // 1) Unbound folder is NEVER hijacked by global credentials
    assert.equal(resolveStandaloneRemoteAuth({ cwd: unboundFolder }), null)

    // 2) Local workspace defaults to localhost:3013, AND can also push to online (--online) without losing local binding
    const defLocal = resolveStandaloneRemoteAuth({ cwd: localFolder })
    assert.equal(defLocal?.baseUrl, 'http://localhost:3013')
    assert.equal(defLocal?.token, 'dbr_local_tok')
    const crossOnline = resolveStandaloneRemoteAuth({ cwd: localFolder, online: true })
    assert.equal(crossOnline?.baseUrl, 'https://shuiqing.tech')
    assert.equal(crossOnline?.token, 'dbr_online_tok')

    // 3) Online workspace is strictly locked to https://shuiqing.tech and blocks cross-pushing to localhost
    assert.equal(resolveStandaloneRemoteAuth({ cwd: onlineFolder })?.baseUrl, 'https://shuiqing.tech')
    assert.throws(
      () => resolveStandaloneRemoteAuth({ cwd: onlineFolder, serverUrl: 'http://localhost:3013' }),
      /线上工作区仅允许推送至该线上站点/u,
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
