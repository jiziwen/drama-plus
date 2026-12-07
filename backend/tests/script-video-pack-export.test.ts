import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  buildDramaPackDownloadResponse,
  buildDramaPackExport,
} from '../src/services/script-video-pack-export.js'
import {
  commitDramaPackImport,
  parseDramaPackJsonInput,
  parseDramaPackUpload,
  previewDramaPackImport,
} from '../src/services/script-video-pack-import.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { getAbsolutePath, saveUploadedFile } from '../src/utils/storage.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)
const TINY_MP3 = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00FAKE_MP3_PAYLOAD')

test('round-trips drama-pack-v1 ZIP with baseAssetName, stylePreset, voiceProfile, confirmedVoiceAge, audio asset, placeholder asset, manual overrides, and finalPromptEdit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-pack-roundtrip-'))
  const store = new ScriptVideoStore(dir)
  const uploadedFiles: string[] = []

  try {
    const imgRel = await saveUploadedFile(TINY_PNG, 'uploads', 'hero.png')
    const voiceRel = await saveUploadedFile(TINY_MP3, 'uploads', 'hero-voice.mp3')
    const bgmRel = await saveUploadedFile(TINY_MP3, 'uploads', 'rain-ambience.mp3')
    uploadedFiles.push(imgRel, voiceRel, bgmRel)

    const sourceProject = await store.create('本地制作剧')
    const profileId = randomUUID()
    const baseHeroId = 'asset-base-hero'
    const battleHeroId = 'asset-battle-hero'
    const placeholderPropId = 'asset-placeholder-prop'
    const audioAssetId = 'asset-rain-audio'
    const shot1Id = 'shot-1'
    const shot2Id = 'shot-2'

    await store.mutate(sourceProject.id, ({ project }) => {
      project.settings = {
        ...(project.settings || {}),
        stylePreset: {
          id: 'custom',
          name: '赛博霓虹写实',
          prefix: '电影级赛博霓虹写实，35mm 镜头，雨夜冷暖高对比',
        },
      }
      project.assets = [
        {
          id: baseHeroId,
          name: '林深',
          kind: 'character',
          assetIdentity: '林深｜常态',
          aliases: ['阿深'],
          image: `/${imgRel}`,
          imagePrompt: '赛博写实青年男主三视图，黑风衣',
          imageStatus: 'completed',
          voiceMode: 'reference',
          voiceDescription: { text: '28岁低沉克制青年男声', sourceLabel: '手动编辑' },
          confirmedVoiceAge: 'adult',
          voiceProfile: {
            id: profileId,
            key: '林深:adult',
            character: '林深',
            ageStage: 'adult',
            clues: [{
              facet: 'timbre',
              value: '低沉略带沙哑',
              source: 'explicit',
              evidence: [{ title: '第1集', episodeNumber: 1, quote: '他压低声音说' }],
            }],
            conflicts: [],
            observations: [],
            design: { tag: '低沉克制青年男声' },
          },
          voiceAudio: { url: `/${voiceRel}`, name: 'hero-voice.mp3', mimeType: 'audio/mpeg', duration: 6.5 },
          sourceEpisodes: [1],
        },
        {
          id: battleHeroId,
          name: '林深_战损',
          kind: 'character',
          assetIdentity: '林深｜战损',
          baseAssetId: baseHeroId,
          image: '',
          imagePrompt: '赛博写实青年男主战损三视图，破损风衣带雨迹',
          imageStatus: 'pending',
          sourceEpisodes: [1],
        },
        {
          id: placeholderPropId,
          name: '神秘芯片',
          kind: 'prop',
          image: '',
          imagePrompt: '',
          imageStatus: 'pending',
          sourceEpisodes: [1],
        },
        {
          id: audioAssetId,
          name: '雨夜雷声',
          kind: 'audio',
          image: '',
          voiceAudio: { url: `/${bgmRel}`, name: 'rain-ambience.mp3', mimeType: 'audio/mpeg', duration: 12 },
          sourceEpisodes: [1],
        },
      ]

      const ep = project.episodes[0]!
      ep.number = 1
      ep.title = '雨夜接头'
      ep.script = '第1场 雨夜街头\n林深撑伞走过，攥着神秘芯片。'
      ep.confirmedScript = ep.script
      ep.confirmed = true
      ep.outlineConfirmed = true
      ep.stage = 'production'
      ep.allowedAssetIds = [baseHeroId, battleHeroId, placeholderPropId, audioAssetId]
      ep.cards = [
        {
          id: 'card-1',
          title: '第1段·雨夜街头',
          duration: 12.5,
          summary: '林深在雨夜拿出芯片',
          assetIds: [baseHeroId, battleHeroId, placeholderPropId, audioAssetId],
          manualAssetIds: [placeholderPropId],
          manualReferenceAssetIds: [audioAssetId],
          excludedAssetIds: [battleHeroId],
          excludeBlackVideoReference: true,
          manuallyAdded: true,
          combat: true,
          preservePromptFormat: true,
          promptNeedsSync: false,
          shots: [
            { id: shot1Id, duration: 6, visual: '中景，@林深 站在雨中', camera: '推镜', dialogue: '林深：东西带来了。' },
            { id: shot2Id, duration: 6.5, visual: '特写，@神秘芯片 泛起蓝光', camera: '固定', dialogue: '无' },
          ],
          assetOverrides: [
            { shotId: shot2Id, assetId: battleHeroId, usage: 'visual', scope: 'shot' },
          ],
          finalPromptEdit: {
            text: '参考 @图片1林深 和 @音频1雨夜雷声，接续 @前场尾帧 完成雨夜镜头。',
            references: [
              { tag: '@图片1林深', key: `image:${baseHeroId}`, name: '林深' },
              { tag: '@音频1雨夜雷声', key: `audio:${audioAssetId}`, name: '雨夜雷声' },
              { tag: '@前场尾帧', key: 'continuation', name: '前场尾帧' },
            ],
            promptMode: 'inline',
          },
          prompt: [
            '分镜1（总时长：12.5秒）',
            '镜头01（0s-6s）',
            '中景，@林深 站在雨中。',
            '【配音指令】：@林深｜（低沉）：“东西带来了。”',
            '镜头02（6s-12.5s）',
            '特写，@神秘芯片 泛起蓝光，伴随 @雨夜雷声 。',
            '【配音指令】：无台词',
          ].join('\n'),
          status: 'draft',
          version: 1,
        },
      ]
      return { result: null, documentChanged: true }
    })

    const freshSource = await store.get(sourceProject.id)
    const exported = await buildDramaPackExport(freshSource, { format: 'zip', includeAllAssets: true })

    assert.equal(exported.stats.assetCount, 4)
    assert.equal(exported.stats.episodeCount, 1)
    assert.equal(exported.stats.segmentCount, 1)
    assert.equal(exported.stats.imageCount, 1)
    assert.equal(exported.stats.audioCount, 2)
    assert.equal(exported.pack.project?.stylePreset && typeof exported.pack.project.stylePreset === 'object' ? exported.pack.project.stylePreset.name : '', '赛博霓虹写实')
    assert.equal(exported.pack.assets.find(a => a.name === '林深_战损')?.baseAssetName, '林深')
    assert.equal(exported.pack.assets.find(a => a.name === '神秘芯片')?.imagePrompt, undefined)
    assert.equal(exported.pack.assets.find(a => a.name === '雨夜雷声')?.kind, 'audio')

    const zipResponse = await buildDramaPackDownloadResponse(exported)
    assert.equal(zipResponse.headers.get('Content-Type'), 'application/zip')
    const zipBuffer = Buffer.from(await zipResponse.arrayBuffer())

    // Import into a brand new "online" project and verify every field round-tripped cleanly!
    const targetProject = await store.create('线上目标剧')
    const parsedZip = await parseDramaPackUpload(zipBuffer, exported.filename)
    const preview = previewDramaPackImport(targetProject, parsedZip)
    assert.equal(preview.stylePresetName, '赛博霓虹写实')
    assert.equal(preview.assets.total, 4)
    assert.equal(preview.assets.items.find(i => i.name === '神秘芯片')?.isPlaceholder, true)
    assert.equal(preview.assets.items.find(i => i.name === '林深_战损')?.baseAssetName, '林深')

    const { project: imported, summary } = await commitDramaPackImport(store, targetProject.id, parsedZip)
    assert.equal(summary.createdAssets, 4)
    assert.equal(summary.uploadedImages, 1)
    assert.equal(summary.uploadedAudios, 2)
    assert.equal(imported.settings?.stylePreset?.name, '赛博霓虹写实')
    assert.equal(imported.settings?.stylePreset?.prefix, '电影级赛博霓虹写实，35mm 镜头，雨夜冷暖高对比')

    const impHero = imported.assets.find((a: any) => a.name === '林深')
    const impBattle = imported.assets.find((a: any) => a.name === '林深_战损')
    const impProp = imported.assets.find((a: any) => a.name === '神秘芯片')
    const impAudio = imported.assets.find((a: any) => a.name === '雨夜雷声')
    assert.ok(impHero?.image.startsWith('/static/uploads/'))
    uploadedFiles.push(impHero.image.slice(1))
    assert.ok(impHero?.voiceAudio?.url.startsWith('/static/uploads/'))
    uploadedFiles.push(impHero.voiceAudio.url.slice(1))
    assert.ok(impAudio?.voiceAudio?.url.startsWith('/static/uploads/'))
    uploadedFiles.push(impAudio.voiceAudio.url.slice(1))

    assert.equal(impHero.confirmedVoiceAge, 'adult')
    assert.equal(impHero.voiceProfile?.id, profileId)
    assert.equal(impHero.voiceDescription?.sourceLabel, '手动编辑')
    assert.equal(impBattle.baseAssetId, impHero.id)
    assert.equal(impProp.image, '')
    assert.equal(impProp.imagePrompt, '')
    assert.equal(impProp.imageStatus, 'pending')
    assert.equal(impAudio.kind, 'audio')
    assert.equal(impAudio.voiceAudio.duration, 12)

    const impCard = imported.episodes[0]!.cards[0]!
    assert.equal(impCard.duration, 12.5)
    assert.deepEqual(impCard.manualAssetIds, [impProp.id])
    assert.deepEqual(impCard.manualReferenceAssetIds, [impAudio.id])
    assert.deepEqual(impCard.excludedAssetIds, [impBattle.id])
    assert.equal(impCard.excludeBlackVideoReference, true)
    assert.equal(impCard.manuallyAdded, true)
    assert.equal(impCard.assetOverrides?.length, 1)
    assert.equal(impCard.assetOverrides![0]!.assetId, impBattle.id)
    assert.equal(impCard.assetOverrides![0]!.shotId, impCard.shots[1]!.id)
    assert.equal(impCard.finalPromptEdit?.promptMode, 'inline')
    assert.deepEqual(impCard.finalPromptEdit?.references, [
      { tag: '@图片1林深', key: `image:${impHero.id}`, name: '林深' },
      { tag: '@音频1雨夜雷声', key: `audio:${impAudio.id}`, name: '雨夜雷声' },
      { tag: '@前场尾帧', key: 'continuation', name: '前场尾帧' },
    ])

    // Also verify JSON-only export + import (placeholder asset + audio skip warning, no media crash).
    const jsonExported = await buildDramaPackExport(freshSource, { format: 'json', includeAllAssets: false })
    assert.equal(jsonExported.stats.imageCount, 0)
    assert.equal(jsonExported.stats.audioCount, 0)
    const parsedJson = parseDramaPackJsonInput(jsonExported.pack)
    const jsonTarget = await store.create('纯JSON目标剧')
    const { project: jsonImported, summary: jsonSummary } = await commitDramaPackImport(store, jsonTarget.id, parsedJson)
    assert.equal(jsonSummary.createdAssets, 3) // 3 visual assets; audio asset skipped without media
    assert.ok(jsonSummary.warnings.some(w => w.includes('雨夜雷声')))
    assert.equal(jsonImported.assets.find((a: any) => a.name === '林深_战损')?.baseAssetId, jsonImported.assets.find((a: any) => a.name === '林深')?.id)
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
    for (const rel of uploadedFiles) {
      await fs.rm(getAbsolutePath(rel), { force: true }).catch(() => {})
    }
  }
})
