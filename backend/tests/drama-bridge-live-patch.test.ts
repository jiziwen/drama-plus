import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { createDramaSkillsRoutes } from '../src/routes/drama-skills.js'
import scriptVideo, { scriptVideoStore } from '../src/routes/script-video.js'
import siteSession, { requireLocalSiteSession } from '../src/routes/site-session.js'
import { issueBridgeBindCode } from '../src/services/bridge-token-auth.js'
import { attachRequestOwnerContext } from '../src/services/user-access.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const STANDALONE_MJS = path.join(REPO_ROOT, '.agents/skills/drama-plus-bridge/runtime/drama-bridge.mjs')

test('drama-bridge.mjs live pull + surgical patch-script / patch-asset / patch-card never resets web edits or generated videos', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-live-patch-'))
  const serverRepoCopy = path.join(tmpRoot, 'server-repo')
  const serverDataRoot = path.join(tmpRoot, 'server-data')
  const workRoot = path.join(tmpRoot, 'client-work')
  const isolatedHome = path.join(tmpRoot, 'client-home')
  fs.mkdirSync(workRoot, { recursive: true })
  fs.mkdirSync(isolatedHome, { recursive: true })
  fs.cpSync(path.join(REPO_ROOT, '.agents'), path.join(serverRepoCopy, '.agents'), { recursive: true })
  fs.copyFileSync(STANDALONE_MJS, path.join(workRoot, 'drama-bridge.mjs'))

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
  let createdProjectId = ''

  const runBridge = async (args: string[]) => {
    const { stdout } = await execFileAsync(process.execPath, [path.join(workRoot, 'drama-bridge.mjs'), ...args], {
      cwd: workRoot,
      encoding: 'utf8',
      env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome },
    })
    return stdout
  }

  try {
    const { code } = issueBridgeBindCode({ username: '__local_dev__' })
    await runBridge(['bind', '--server', baseUrl, '--code', code, '--no-sync'])

    // 1) Seed a 2-episode project via drama-pack-v1
    const seedPackPath = path.join(workRoot, 'seed.drama-pack.json')
    fs.writeFileSync(seedPackPath, JSON.stringify({
      schema: 'drama-pack-v1',
      project: { title: '局部Patch防覆盖测试剧' },
      assets: [
        { name: '地牢牢房_室内_夜', kind: 'scene', imagePrompt: '古代地下潮湿青砖密闭牢房空镜，中央竖立深色木质十字刑架，北墙深钉两道粗黑铁链，门缝渗入微弱昏暗夜色与湿石板反光，左一右二三宫格设定图' },
        { name: '地牢走廊_室内_夜', kind: 'scene', imagePrompt: '古代地下狭长潮湿青砖拱顶走廊空镜，两侧对称排列四扇厚木牢门，近入口靠墙置旧木桌、大陶水缸与微燃孤灯，深蓝黑极低照度实拍夜色设定图' },
        { name: '安渔_粗布常服', kind: 'character', imagePrompt: '16:9纯白无缝背景古装清秀少女全身三视图，22岁鹅蛋脸温润眉眼，身着素色浅灰蓝亚麻交领右衽粗布短襦与深灰麻布长裙，黑发木簪低髻，千层底布鞋，自然哑光真实肤质' },
        { name: '油灯', kind: 'prop', imagePrompt: '1:1纯白无缝背景中国古代旧陶土豆形油灯单体设定图，表面带粗陶颗粒与岁月使用痕迹，无人物与文字' },
      ],
      episodes: [
        {
          number: 1,
          title: '地牢初见',
          script: '第1集：地牢初见\n**场次**：1-01\n**场景**：地牢牢房_室内_夜 → 地牢走廊_室内_夜\n**人物**：安渔_粗布常服\n**道具**：油灯\n夜色沉沉，安渔端着油灯推开厚重木牢门缓步走入潮湿阴冷的青砖牢房，望着刑架方向神色心疼而克制。\n△安渔_粗布常服：别怕，我去给你找伤药。',
          segments: [
            {
              title: '第1集-第1段｜反锁见伤',
              duration: 12,
              prompt: [
                '场景：@地牢牢房_室内_夜',
                '人物：@安渔_粗布常服',
                '道具：@油灯',
                '[镜头1] 0.0–5.5s｜5.5s｜提灯近前｜手持中景跟拍',
                '【复合运镜】：机位位于木门内侧平视跟进 @地牢牢房_室内_夜 深处，暖黄 @油灯 映亮潮湿青砖地面与刑架轮廓。',
                '【台词】：无。',
                '[镜头2] 5.5–11.0s｜5.5s｜温声安抚｜近景微推',
                '【复合运镜】：近景对准 @安渔_粗布常服 蹙眉心疼的面容，她握稳 @油灯 轻声开口安抚。',
                '【台词】：6.0–10.5s｜@安渔_粗布常服｜「别怕，我去给你找伤药。」',
                '[镜头3] 11.0–12.0s｜1.0s｜同场景同轴末态尾镜｜固定机位同轴正面全景',
                '【复合运镜】：【承接上镜末态】固定机位南侧同轴正面全景（不越轴），@地牢牢房_室内_夜 内 @安渔_粗布常服 仍位于门内侧画左原处、双手仍握稳 @油灯 面向深处刑架零走动定格，画面稳定锐利。',
                '【台词】：无。',
                '【信息音频】：无。',
              ].join('\n'),
            },
            {
              title: '第1集-第2段｜转身出牢入廊寻药',
              duration: 12,
              prompt: [
                '场景：@地牢牢房_室内_夜 → @地牢走廊_室内_夜',
                '人物：@安渔_粗布常服',
                '[镜头1] 0.0–6.0s｜6.0s｜拔栓开门｜中景横摇',
                '【复合运镜】：承接上段站位，@地牢牢房_室内_夜 门口 @安渔_粗布常服 轻手拔开木栓拉开牢门转身步出。',
                '【台词】：无。',
                '[镜头2] 6.0–12.0s｜6.0s｜步入走廊寻药｜走廊纵深跟拍',
                '【复合运镜】：切入 @地牢走廊_室内_夜 ，机位沿狭长青砖拱顶走廊跟拍 @安渔_粗布常服 转身快步离开走向外侧木桌区。',
                '【台词】：无。',
              ].join('\n'),
            },
          ],
        },
        {
          number: 2,
          title: '带药折返',
          script: '第2集：带药折返\n**场次**：2-01\n**场景**：地牢牢房_室内_夜\n**人物**：安渔_粗布常服\n**道具**：油灯\n安渔重新回到最里间青砖牢房，将油灯轻放在潮湿青石地面上，半蹲下身取出伤药轻声开口。\n△安渔_粗布常服：这是金疮药，我帮你止血。',
          segments: [
            {
              title: '第2集-第1段｜递药安抚',
              duration: 11,
              prompt: [
                '场景：@地牢牢房_室内_夜',
                '人物：@安渔_粗布常服',
                '道具：@油灯',
                '[镜头1] 0.0–5.5s｜5.5s｜置灯半蹲｜中近景俯仰衔接',
                '【复合运镜】：@地牢牢房_室内_夜 内，@安渔_粗布常服 将 @油灯 轻置于青砖地面，半蹲在刑架前抬头凝望。',
                '【台词】：无。',
                '[镜头2] 5.5–11.0s｜5.5s｜温声递药｜面部近景缓推',
                '【复合运镜】：暖黄底光柔和映亮 @安渔_粗布常服 眼底关切，她轻声细语道出药名。',
                '【台词】：6.0–10.5s｜@安渔_粗布常服｜「这是金疮药，我帮你止血。」',
              ].join('\n'),
            },
          ],
        },
      ],
    }, null, 2), 'utf8')

    const created = JSON.parse(await runBridge(['push-pack', '--pack', seedPackPath, '--create', '--title', '局部Patch防覆盖测试剧']))
    createdProjectId = String(created.projectId || created.project?.id || '')
    assert.ok(createdProjectId.startsWith('project-'))

    // 2) Simulate user actions on Web UI:
    //    - Asset `地牢牢房_室内_夜` already generated an image
    //    - User manually edited Episode 1 script & Episode 2 script on Web UI
    //    - Segment 1 generated a video URL AND user manually tweaked Segment 1's finalPromptEdit on Web UI
    await scriptVideoStore.mutate(createdProjectId, (record) => {
      const cell = record.project.assets.find((a: any) => a.name === '地牢牢房_室内_夜')!
      cell.image = '/static/images/existing-cell.png'
      cell.imageStatus = 'completed'

      const ep1 = record.project.episodes.find((e: any) => e.number === 1)!
      ep1.script = '第1集：地牢初见\n**场次**：1-01\n【网页手改新增动作】安渔轻手插上门栓。\n△安渔_粗布常服：别怕，我去给你找伤药。'
      ep1.confirmedScript = ep1.script
      ;(ep1.cards[0] as any).videoUrl = '/static/videos/seg1-keep-me.mp4'
      ;(ep1.cards[0] as any).videoVersions = [{ id: 'v1', url: '/static/videos/seg1-keep-me.mp4', createdAt: 100 }]
      ep1.cards[0]!.status = 'ready'
      ep1.cards[0]!.finalPromptEdit = {
        text: '【网页手改第1段终稿】安渔端灯轻步走近刑架。',
        references: [],
      }

      const ep2 = record.project.episodes.find((e: any) => e.number === 2)!
      ep2.script = '第2集：带药折返\n**场次**：2-01\n【第2集网页手改保留句】她小心拔开瓷瓶塞。\n△安渔_粗布常服：这是金疮药。'
      ep2.confirmedScript = ep2.script
      return { result: undefined, documentChanged: true }
    })

    // 3) pull-project writes live snapshot with videoCards=1 and web-edited texts
    const pulled = JSON.parse(await runBridge(['pull-project', '--project', createdProjectId]))
    assert.equal(pulled.totalCards, 3)
    assert.equal(pulled.videoCards, 1)
    const snap = JSON.parse(fs.readFileSync(pulled.liveSnapshotPath, 'utf8'))
    assert.equal(snap.episodes[0].cards[0].videoUrl, '/static/videos/seg1-keep-me.mp4')
    assert.equal(snap.episodes[0].cards[0].finalPromptEditText, '【网页手改第1段终稿】安渔端灯轻步走近刑架。')
    const briefMd = fs.readFileSync(pulled.briefMdPath, 'utf8')
    assert.ok(briefMd.includes('场景与关键道具空间参考基准'), 'pull-project brief must expose scene/prop spatial reference layout')
    assert.ok(briefMd.includes('中央竖立深色木质十字刑架'), 'scene architectural coordinates must not be truncated away')
    const ep1MiniBrief = path.join(path.dirname(pulled.briefMdPath), 'ep_briefs', 'ep001_brief.md')
    assert.ok(fs.existsSync(ep1MiniBrief), 'pull-project must slice per-episode mini asset brief to avoid full-project token bloat')
    assert.ok(fs.readFileSync(ep1MiniBrief, 'utf8').includes('第 1 集专属出场资产与空间参考简报'))

    // 4) patch-asset updates imagePrompt on an asset that ALREADY has an image, without losing its image!
    const assetPatched = JSON.parse(await runBridge([
      'patch-asset',
      '--project', createdProjectId,
      '--name', '地牢牢房_室内_夜',
      '--find', '昏暗夜色',
      '--replace', '35mm电影胶片静帧，门缝微弱暖琥珀光',
    ]))
    assert.equal(assetPatched.preservedExistingImage, true)

    // 5) patch-script modifies ONLY 1 phrase in Episode 1 on top of web edits, keeping cards, videoUrl, and Episode 2 intact!
    const scriptPatched = JSON.parse(await runBridge([
      'patch-script',
      '--project', createdProjectId,
      '--episode', '1',
      '--find', '我去给你找伤药',
      '--replace', '我这就去外间找金疮药',
    ]))
    assert.equal(scriptPatched.preservedVideos, 1)

    // 6) patch-card blocks accidental overwrite on Segment 1 (which already has a video) without --allow-video-card
    await assert.rejects(
      runBridge([
        'patch-card',
        '--project', createdProjectId,
        '--episode', '1',
        '--segment', '1',
        '--prompt', '试图误改已有视频的第1段',
      ]),
      /已有生成视频/u,
    )

    // 7) patch-card surgically updates Segment 2 (mentioning @油灯), leaving Segment 1's videoUrl & finalPromptEdit 100% untouched!
    const cardPatched = JSON.parse(await runBridge([
      'patch-card',
      '--project', createdProjectId,
      '--episode', '1',
      '--segment', '2',
      '--find', '转身快步离开',
      '--replace', '提着 @油灯 转身快步离开寻药',
    ]))
    assert.equal(cardPatched.patchedSegment, 2)
    assert.deepEqual(cardPatched.untouchedVideoSegments, [1])

    // Final verification directly from store
    const finalProj = await scriptVideoStore.get(createdProjectId)
    const finalCell = finalProj.assets.find((a: any) => a.name === '地牢牢房_室内_夜')!
    assert.equal(finalCell.image, '/static/images/existing-cell.png')
    assert.ok(finalCell.imagePrompt.includes('35mm电影胶片静帧'))

    const finalEp1 = finalProj.episodes.find((e: any) => e.number === 1)!
    assert.ok(finalEp1.script.includes('【网页手改新增动作】安渔轻手插上门栓。'), 'Web manual script edit must survive')
    assert.ok(finalEp1.script.includes('我这就去外间找金疮药'), 'Patched line must be applied')
    assert.equal((finalEp1.cards[0] as any).videoUrl, '/static/videos/seg1-keep-me.mp4', 'Segment 1 videoUrl must survive')
    assert.equal(finalEp1.cards[0]!.finalPromptEdit?.text, '【网页手改第1段终稿】安渔端灯轻步走近刑架。', 'Segment 1 web prompt edit must survive')
    assert.ok(finalEp1.cards[1]!.prompt.includes('提着 @油灯 转身快步离开寻药'), 'Segment 2 prompt must be updated')

    const lampAsset = finalProj.assets.find((a: any) => a.name === '油灯')!
    assert.ok(finalEp1.cards[1]!.assetIds.includes(lampAsset.id), 'Newly mentioned @油灯 in Segment 2 must auto-bind')

    const finalEp2 = finalProj.episodes.find((e: any) => e.number === 2)!
    assert.ok(finalEp2.script.includes('【第2集网页手改保留句】她小心拔开瓷瓶塞。'), 'Episode 2 web manual edit must survive')
  } finally {
    if (createdProjectId) {
      await scriptVideoStore.delete(createdProjectId).catch(() => {})
    }
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
