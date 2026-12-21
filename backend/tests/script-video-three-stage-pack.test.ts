import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Hono } from 'hono'
import { registerScriptVideoPackImportRoutes } from '../src/routes/script-video-pack-import.js'
import { scriptVideoAssetImagePrompt } from '../src/services/script-video-asset-image-prompt.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import { commitDramaPackImport, parseDramaPackJsonInput } from '../src/services/script-video-pack-import.js'
import { normalizePackKey } from '../src/services/script-video-pack-parser.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { formatScriptVideoVoiceTemplate } from '../src/services/script-video-voice-profile.js'

const memberHash = (kind: string, name: string, identity?: string) =>
  createHash('sha256').update(`${kind}:${normalizePackKey(identity || name)}`).digest('hex')

test('3-stage independent packs (01 script -> 02 assets -> 03 storyboard) merge losslessly without wiping script, media, or cards', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'three-stage-pack-'))
  const store = new ScriptVideoStore(dir)

  try {
    const app = new Hono()
    registerScriptVideoPackImportRoutes(app, store, (c, err) =>
      c.json({ code: 400, message: err instanceof Error ? err.message : String(err) }, 400))

    const ep1Script = [
      '第1集：地牢初见',
      '**场次**：1-01',
      '**场景**：地牢牢房_室内_夜',
      '**人物**：安渔_粗布衣、十七_黑衣_带血迹',
      '**群众**：黑衣狱卒群',
      '**道具**：油灯',
      '安渔_粗布衣端着油灯走进地牢牢房_室内_夜，十七_黑衣_带血迹靠墙低头不语。',
      '△安渔：“你伤得很重，先别乱动。”',
    ].join('\n')

    // Stage 1: Create project directly from 01_剧本包.drama-pack.json
    const stage1Pack = {
      schema: 'drama-pack-v1',
      project: {
        title: '从古代拐回一个暗卫',
        stylePreset: 'daguaren-live',
      },
      assets: [],
      episodes: [
        { number: 1, title: '地牢初见', script: ep1Script, segments: [] },
      ],
    }

    const createRes = await app.request('http://localhost/import-pack/create-project', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: stage1Pack }),
    })
    assert.equal(createRes.status, 201)
    const createdBody = await createRes.json() as { data: { project: { id: string; title: string } } }
    const projectId = createdBody.data.project.id
    assert.equal(createdBody.data.project.title, '从古代拐回一个暗卫')

    const afterStage1 = await store.get(projectId)
    assert.equal(afterStage1.episodes.length, 1)
    assert.equal(afterStage1.episodes[0]!.script, ep1Script)
    assert.equal(afterStage1.episodes[0]!.stage, 'materials')
    assert.equal(afterStage1.settings?.stylePreset?.name, '古装实拍·大官人')

    // Stage 2: Import 02_资产包.drama-pack.json via unified import-pack endpoint
    const stage2Assets = [
      {
        name: '安渔_粗布衣',
        kind: 'character' as const,
        assetIdentity: '安渔｜粗布衣',
        episodeNumbers: [1],
        imagePrompt: scriptVideoAssetImagePrompt('character', '年轻古装女子，灰褐粗麻交领右衽短衣', '安渔_粗布衣', false),
        voiceDescription: formatScriptVideoVoiceTemplate('安渔', '温软清甜青年女声（25岁左右）'),
        confirmedVoiceAge: 'adult' as const,
      },
      {
        name: '十七_黑衣_带血迹',
        kind: 'character' as const,
        assetIdentity: '十七｜黑衣_带血迹',
        episodeNumbers: [1],
        imagePrompt: scriptVideoAssetImagePrompt('character', '清瘦古装暗卫男子，炭黑粗麻交领右衽，影视伤妆暗褐旧渍', '十七_黑衣_带血迹', false),
        voiceDescription: formatScriptVideoVoiceTemplate('十七', '低沉沙哑克制青年男声（22岁左右）'),
        confirmedVoiceAge: 'adult' as const,
      },
      {
        name: '黑衣狱卒群',
        kind: 'character' as const,
        isCrowd: true,
        episodeNumbers: [1],
        imagePrompt: scriptVideoAssetImagePrompt('character', '三名脸型高矮胖瘦各异的古装皂衣狱卒正面全身群像', '黑衣狱卒群', true),
      },
      {
        name: '地牢牢房_室内_夜',
        kind: 'scene' as const,
        episodeNumbers: [1],
        imagePrompt: scriptVideoAssetImagePrompt('scene', '幽暗青砖地牢室内，南侧唯一木栅牢门，其余三面石墙无门', '地牢牢房_室内_夜'),
      },
      {
        name: '油灯',
        kind: 'prop' as const,
        episodeNumbers: [1],
        imagePrompt: scriptVideoAssetImagePrompt('prop', '旧青铜豆形油灯，灯盏带烟熏痕迹', '油灯'),
      },
    ]

    const stage2Pack = {
      schema: 'drama-pack-v1',
      assetTransfer: {
        ready: [{
          number: 1,
          digest: episodeAssetSourceDigest(ep1Script),
          members: stage2Assets.map(a => memberHash(a.kind, a.name, a.assetIdentity)),
        }],
      },
      assets: stage2Assets,
      episodes: [],
    }

    await commitDramaPackImport(store, projectId, parseDramaPackJsonInput(stage2Pack))
    const afterStage2 = await store.get(projectId)
    assert.equal(afterStage2.assets.length, 5)
    assert.equal(afterStage2.episodes[0]!.script, ep1Script, 'Stage 2 asset pack must preserve Stage 1 script')
    assert.equal(afterStage2.episodes[0]!.assetExtractionReady, true, 'Stage 2 ready proof must mark episode assets ready')

    // Simulate user generating character image & voice in drama-plus Web UI
    await store.mutateAssets(projectId, (assets) => ({
      assets: assets.map(a => a.name === '十七_黑衣_带血迹'
        ? {
            ...a,
            image: '/static/uploads/shiqi-3view.png',
            imageStatus: 'completed' as const,
            voiceAudio: { url: '/static/uploads/shiqi-voice.mp3', name: 'shiqi.mp3', mimeType: 'audio/mpeg' },
          }
        : a),
      result: null,
    }))

    // Stage 3: Import 03_分镜包.drama-pack.json (empty script & empty assets, reusing project script & generated media)
    const stage3Pack = {
      schema: 'drama-pack-v1',
      assets: [],
      episodes: [{
        number: 1,
        title: '地牢初见',
        script: '',
        assetNames: ['安渔_粗布衣', '十七_黑衣_带血迹', '地牢牢房_室内_夜', '油灯'],
        segments: [{
          title: '第1段·持灯入牢',
          duration: 15,
          combat: false,
          preservePromptFormat: true,
          assetNames: ['安渔_粗布衣', '十七_黑衣_带血迹', '地牢牢房_室内_夜', '油灯'],
          prompt: '总时长：15秒\n0-5秒：@地牢牢房_室内_夜 中，@安渔_粗布衣 手持 @油灯 走近 @十七_黑衣_带血迹。\n△安渔：“你伤得很重，先别乱动。”',
        }],
      }],
    }

    await commitDramaPackImport(store, projectId, parseDramaPackJsonInput(stage3Pack), {
      conflictPolicy: 'update',
      overwriteExistingMedia: false,
    })

    const afterStage3 = await store.get(projectId)
    const ep = afterStage3.episodes[0]!
    const shiqi = afterStage3.assets.find(a => a.name === '十七_黑衣_带血迹')!

    assert.equal(ep.script, ep1Script, 'Stage 3 storyboard pack with empty script must NOT wipe Stage 1 script')
    assert.equal(ep.assetExtractionReady, true, 'Stage 3 storyboard pack must preserve Stage 2 asset readiness')
    assert.equal(ep.stage, 'production')
    assert.equal(ep.cards.length, 1)
    assert.equal(ep.cards[0]!.assetIds.length, 4)
    assert.equal(shiqi.image, '/static/uploads/shiqi-3view.png', 'Generated asset image must be preserved')
    assert.equal(shiqi.voiceAudio?.url, '/static/uploads/shiqi-voice.mp3', 'Generated character voice must be preserved')

    // Re-importing Stage 1 script tweak (segments: []) must NOT wipe existing Stage 3 cards
    const tweakedScript = `${ep1Script}\n△十七：（沉默点头）`
    await commitDramaPackImport(store, projectId, parseDramaPackJsonInput({
      schema: 'drama-pack-v1',
      assets: [],
      episodes: [{ number: 1, title: '地牢初见', script: tweakedScript, segments: [] }],
    }))
    const afterScriptTweak = await store.get(projectId)
    assert.equal(afterScriptTweak.episodes[0]!.script, tweakedScript)
    assert.equal(afterScriptTweak.episodes[0]!.cards.length, 1, 'Updating script pack must NOT wipe existing storyboard cards')
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
