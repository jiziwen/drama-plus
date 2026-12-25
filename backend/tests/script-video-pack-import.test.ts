import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { registerScriptVideoAssetExtractionRoutes } from '../src/routes/script-video-asset-extraction.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import { buildDramaPackExport } from '../src/services/script-video-pack-export.js'
import { assetOnlyPack } from '../src/services/script-video-asset-transfer.js'
import { ZipFile } from 'yazl'
import {
  commitDramaPackImport,
  parseDramaPackJsonInput,
  parseDramaPackUpload,
  previewDramaPackImport,
  type DramaPack,
} from '../src/services/script-video-pack-import.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { assertScriptVideoFormal } from '../src/services/script-video-types.js'
import { getAbsolutePath } from '../src/utils/storage.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)

function buildZip(entries: Array<{ name: string; data: Buffer | string }>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile()
    const chunks: Buffer[] = []
    zip.outputStream.on('data', chunk => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    for (const entry of entries) {
      zip.addBuffer(Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8'), entry.name)
    }
    zip.end()
  })
}

test('大型制作包的清单可超过单个媒体上限，完整保留 320 集和 2036 项资产', async () => {
  const pack = {
    schema: 'drama-pack-v1',
    assets: Array.from({ length: 2036 }, (_, i) => ({ name: '道具' + i, kind: 'prop' })),
    episodes: Array.from({ length: 320 }, (_, i) => ({
      number: i + 1, title: '第' + (i + 1) + '集', script: '剧本'.repeat(15000), segments: [],
    })),
  }
  const json = Buffer.from(JSON.stringify(pack))
  assert.ok(json.length > 25 * 1024 * 1024)
  const zip = await buildZip([{ name: 'drama-pack.json', data: json }])
  const parsed = await parseDramaPackUpload(zip, 'large.zip')
  assert.equal(parsed.pack.episodes.length, 320)
  assert.equal(parsed.pack.assets.length, 2036)
  assert.equal(parsed.pack.episodes.at(-1)?.script, pack.episodes.at(-1)?.script)
})

test('放宽清单限制后仍拒绝超出 25 MB 的单个媒体文件，并指出文件名', async () => {
  const zip = await buildZip([
    { name: 'drama-pack.json', data: JSON.stringify(samplePack()) },
    { name: 'images/large.png', data: Buffer.alloc(25 * 1024 * 1024 + 1) },
  ])
  await assert.rejects(parseDramaPackUpload(zip, 'media.zip'), /images\/large\.png.*25 MB/)
})

function samplePack(withImage = false): DramaPack {
  return {
    schema: 'drama-pack-v1',
    project: { title: '二球流浪记' },
    assets: [
      {
        name: '元宝',
        kind: 'character',
        assetIdentity: '元宝｜常态',
        aliases: ['肥猫'],
        imagePrompt: '超写实棚拍三视图，发腮棕橘黑虎斑肥猫，四只白爪',
        voiceDescription: '30岁冷面毒舌青年男声',
        voiceMode: 'model',
        ...(withImage ? { imageFile: 'images/yuanbao.png' } : {}),
      },
      {
        name: '二球',
        kind: 'character',
        assetIdentity: '二球｜常态',
        imagePrompt: '超写实棚拍三视图，金黄蓬松卷尾柴犬，吐舌憨笑',
        voiceDescription: '22岁阳光憨直青年男声',
        voiceMode: 'model',
      },
      {
        name: '老张家院落',
        kind: 'scene',
        assetIdentity: '老张家院落｜日景',
        imagePrompt: '超写实农村小院定场图，青砖墙、水泥地、上午自然日光，无人物动物',
      },
    ],
    episodes: [
      {
        number: 1,
        title: '救狗把自己搭进去，还焊死了？！',
        script: '第 1 场 · 老张家院落（上午 · 外）\n元宝蹲在墙头冷冷看二球。',
        segments: [
          {
            title: '第1段·墙头看戏',
            duration: 15,
            summary: '墙头元宝吐槽二球',
            prompt: [
              '分镜1（总时长：15秒）',
              '场景：@老张家院落（唯一空间）',
              '',
              '镜头01（0s-8s）',
              '中景仰拍，@老张家院落 院墙顶上，@元宝 揣着白手套前爪冷眼俯视院中的 @二球 。',
              '【配音指令】：@元宝｜（动物频道心声，冷漠）：“少往自己脸上贴金，咱俩很熟吗？”',
              '',
              '镜头02（8s-15s）',
              '切低机位近景，@二球 委屈抬头看向墙头的 @元宝 。',
              '【配音指令】：@二球｜（动物频道心声，焦急）：“你快走，别下来掺和！”',
            ].join('\n'),
          },
        ],
      },
    ],
  }
}

test('导入带分镜的分集只匹配部分旧资产时保持待提取，批量补提保留分镜和旧引用', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-partial-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('有旧资产的项目')
    const first = await commitDramaPackImport(store, project.id, parseDramaPackJsonInput(samplePack()))
    const original = first.project.episodes[0]!
    const pack = samplePack()
    pack.assets = []
    const next = pack.episodes[0]!
    next.number = 271
    next.script = '**场次**：271-01\n**场景**：老张家院落\n**人物**：元宝、程执事\n**道具**：评定记录册\n程执事取出评定记录册。'
    const { project: imported } = await commitDramaPackImport(store, project.id, parseDramaPackJsonInput(pack))
    const ep = imported.episodes.find(item => item.number === 271)!
    assert.equal(ep.assetExtractionReady, false)
    assert.equal(ep.assetSourceDigest, undefined)
    assert.equal(ep.allowedAssetIds, undefined)
    assert.equal(ep.cards[0].assetIds.length, 3)
    assert.ok(ep.cards[0].assetIds.every((id: string) => ep.assetPlan.assetIds.includes(id)))
    const states = async () => (await store.summary(project.id)).episodes.map(item => !!item.assetExtractionReady)
    assert.deepEqual(await states(), [true, false])
    const exported = await buildDramaPackExport(imported)
    assert.equal(assetOnlyPack(exported.pack).assetTransfer?.ready.some(r => r.number === 271), false)
    const dest = await store.create('待提取分集再次导入')
    const again = await commitDramaPackImport(store, dest.id, parseDramaPackJsonInput(exported.pack))
    assert.deepEqual(again.project.episodes.map(item => !!item.assetExtractionReady), [true, false])
    const app = new Hono()
    registerScriptVideoAssetExtractionRoutes(app, store, (_c, err) => { throw err }, async ({ sources }) => [{
      kind: 'prop', name: '评定记录册', assetIdentity: '评定记录册', aliases: [], imagePrompt: '册子',
      sourceTitles: [sources[0]!.title], sourceEpisodes: [sources[0]!.episodeNumber!],
    }])
    const response = await app.request('/projects/' + project.id + '/assets/extract/batch', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal((await response.json()).data.started, 1)
    for (let i = 0; i < 100 && !(await states()).every(Boolean); i++) await pause(20)
    assert.deepEqual(await states(), [true, true])
    const saved = await store.get(project.id)
    const updated = saved.episodes.find(item => item.number === 271)!
    assert.equal(updated.cards[0].prompt, ep.cards[0].prompt)
    assert.deepEqual(updated.cards[0].assetIds, ep.cards[0].assetIds)
    assert.ok(updated.assetPlan.assetIds.includes(saved.assets.find(a => a.name === '评定记录册').id))
    assert.equal(saved.episodes[0]!.assetSourceDigest, original.assetSourceDigest)
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('制作包带部分资产或过期剧本摘要时不可标记完成，完整包保留已提取状态', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-status-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('验证提取状态')
    const pack = samplePack()
    const ep = pack.episodes[0]!
    ep.assetNames = pack.assets.map(a => a.name)
    const original = ep.script
    const check = async () => {
      const parsed = parseDramaPackJsonInput(pack)
      return (await commitDramaPackImport(store, project.id, parsed)).project.episodes[0]!
    }
    ep.script = '**场次**：1-01\n**场景**：老张家院落\n**人物**：元宝、二球\n**道具**：木箱\n元宝蹲在墙头。'
    assert.equal((await check()).assetExtractionReady, false)
    ep.assetSourceDigest = episodeAssetSourceDigest(original)
    assert.equal((await check()).assetExtractionReady, false)
    ep.script = original
    assert.equal((await check()).assetExtractionReady, true)
    const removed = pack.assets.pop()!
    assert.equal((await check()).assetExtractionReady, false, '项目中碰巧已有同名资产不能代替缺失的随包资产')
    pack.assets.push(removed)
    ep.assetSourceDigest = null
    assert.equal((await check()).assetExtractionReady, false)
    assert.equal(assetOnlyPack(pack).assetTransfer?.ready.length, 0)
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

for (const legacy of [false, true]) {
  test(`${legacy ? '旧版已导入' : '新导入'}无资产分镜包可批量提取并关联资产，保留原分镜`, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-extract-'))
    let store = new ScriptVideoStore(dir)
    try {
      const project = await store.create('先分镜后资产')
      const pack = samplePack()
      pack.assets = []
      pack.episodes.push({ ...structuredClone(pack.episodes[0]!), number: 2, title: '第二集' })
      const { project: imported } = await commitDramaPackImport(store, project.id, parseDramaPackJsonInput(pack))
      const original = imported.episodes.map(ep => [ep.id, ep.cards[0].id, ep.cards[0].prompt])
      if (legacy) {
        // Reproduce the persisted document and the cached list entry written by older imports.
        await store.mutate(project.id, record => {
          for (const ep of record.project.episodes) {
            ep.allowedAssetIds = []
            ep.assetSourceDigest = episodeAssetSourceDigest(ep.script)
            ep.assetExtractionReady = true
          }
          return { result: undefined, documentChanged: true }
        })
        await store.close()
        const db = new Database(path.join(dir, 'workspace.sqlite3'))
        try { db.pragma('user_version = 1') } finally { db.close() }
        store = new ScriptVideoStore(dir)
      }
      const readiness = async () => (await store.summary(project.id)).episodes.map(ep => !!ep.assetExtractionReady)
      assert.deepEqual(await readiness(), [false, false])
      for (const ep of (await store.get(project.id)).episodes) {
        assert.equal(ep.assetExtractionReady, false)
        assert.equal(ep.allowedAssetIds, undefined)
        assert.equal(ep.stage, 'production')
      }
      const app = new Hono()
      registerScriptVideoAssetExtractionRoutes(app, store, (_c, err) => { throw err }, async ({ sources }) => [{
        kind: 'character', name: '元宝', assetIdentity: '元宝', aliases: [], imagePrompt: '虎斑猫',
        sourceTitles: [sources[0]!.title], sourceEpisodes: [sources[0]!.episodeNumber!],
      }])
      const batch = () => app.request(`/projects/${project.id}/assets/extract/batch`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      assert.equal((await (await batch()).json()).data.started, 2)
      for (let i = 0; i < 100 && !(await readiness()).every(Boolean); i++) await pause(20)
      assert.deepEqual(await readiness(), [true, true])
      const saved = await store.get(project.id)
      assert.deepEqual(saved.episodes.map(ep => [ep.id, ep.cards[0].id, ep.cards[0].prompt]), original)
      assert.equal(saved.assets.length, 1)
      for (const ep of saved.episodes) assert.ok(ep.assetPlan.assetIds.includes(saved.assets[0].id))
      assert.equal((await (await batch()).json()).data.status, 'up-to-date')
    } finally {
      await store.close()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
}

test('imports pure JSON drama-pack directly into production stage with formal video readiness', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-pack-json-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('二球流浪记')
    const parsed = parseDramaPackJsonInput(samplePack(false))
    const preview = previewDramaPackImport(project, parsed)

    assert.equal(preview.assets.createCount, 3)
    assert.equal(preview.assets.reuseCount, 0)
    assert.equal(preview.episodes.length, 1)
    assert.equal(preview.episodes[0]!.action, 'create')

    const { project: saved, summary } = await commitDramaPackImport(store, project.id, parsed)
    assert.equal(summary.createdAssets, 3)
    assert.equal(summary.createdEpisodes, 1)
    assert.equal(saved.episodes.length, 1)

    const ep = saved.episodes[0]!
    assert.equal(ep.number, 1)
    assert.equal(ep.stage, 'production')
    assert.equal(ep.confirmed, true)
    assert.equal(ep.outlineConfirmed, true)
    assert.equal(ep.cards.length, 1)
    assert.equal(ep.cards[0]!.preservePromptFormat, true)
    assert.equal(ep.cards[0]!.duration, 15)
    assert.equal(ep.cards[0]!.shots.length, 2)
    assert.equal(ep.allowedAssetIds.length, 3)
    assert.equal(ep.assetExtractionReady, true)

    const yuanbao = saved.assets.find((a: any) => a.name === '元宝')
    assert.equal(yuanbao.image, '')
    assert.equal(yuanbao.imageStatus, 'pending')
    assert.equal(yuanbao.voiceDescription.text, '30岁冷面毒舌青年男声')
    assert.equal(yuanbao.voiceMode, 'model')

    assert.doesNotThrow(() => {
      assertScriptVideoFormal({
        production: ep.production,
        script: ep.confirmedScript,
        assets: saved.assets,
        cards: ep.cards,
      })
    })
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('imports ZIP pack with bundled images, reuses assets on episode 2, and resolves @图片N in video delivery', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-pack-zip-'))
  const store = new ScriptVideoStore(dir)
  const uploadedFiles: string[] = []
  try {
    const project = await store.create('二球流浪记')
    const zipBuffer = await buildZip([
      { name: 'drama-pack.json', data: JSON.stringify(samplePack(true)) },
      { name: 'images/yuanbao.png', data: TINY_PNG },
    ])
    const parsedZip = await parseDramaPackUpload(zipBuffer, 'ep1.zip')
    const { project: afterEp1, summary: s1 } = await commitDramaPackImport(store, project.id, parsedZip)

    assert.equal(s1.uploadedImages, 1)
    const yuanbao = afterEp1.assets.find((a: any) => a.name === '元宝')
    assert.ok(yuanbao.image.startsWith('/static/uploads/'))
    assert.equal(yuanbao.imageStatus, 'completed')
    uploadedFiles.push(yuanbao.image.slice(1))

    const delivery = buildScriptVideoDelivery(afterEp1.episodes[0]!.cards[0]!, afterEp1.assets, {
      model: 'doubao-seedance-2-5-260628',
      provider: 'volcengine',
      episodeAssetIds: afterEp1.episodes[0]!.allowedAssetIds,
      preview: true,
    })
    assert.equal(delivery.images.length, 1)
    assert.equal(delivery.images[0]!.name, '元宝')
    assert.ok(delivery.prompt.includes('@图片1'))

    // Now append episode 2 reusing 元宝 & 二球 without overwriting 元宝's image
    const ep2Pack: DramaPack = {
      schema: 'drama-pack-v1',
      assets: [
        {
          name: '元宝',
          kind: 'character',
          assetIdentity: '元宝｜常态',
          imagePrompt: '新提示词不应覆盖已有图片',
        },
        {
          name: '陌生河岸渡口',
          kind: 'scene',
          imagePrompt: '超写实清晨河岸渡口定场图，无人物动物',
        },
      ],
      episodes: [
        {
          number: 2,
          title: '五米之内，谁也别想甩掉谁',
          script: '第 1 场 · 陌生河岸渡口（清晨 · 外）\n元宝爬上榕树。',
          segments: [
            {
              title: '第1段·渡口突围',
              duration: 30,
              summary: '元宝被五米引力拉下树杈',
              prompt: [
                '分镜1（总时长：30秒）',
                '场景：@陌生河岸渡口（唯一空间）',
                '',
                '镜头01（0s-30s）',
                '全景跟拍，@陌生河岸渡口 晨雾里，@元宝 敏捷蹿上老树杈。',
                '【配音指令】：@元宝｜（动物频道心声，冷笑）：“狼不会爬树，你自己想办法吧！”',
              ].join('\n'),
            },
          ],
        },
      ],
    }
    const { project: afterEp2, summary: s2 } = await commitDramaPackImport(
      store,
      project.id,
      parseDramaPackJsonInput(ep2Pack),
    )
    assert.equal(s2.reusedAssets, 1)
    assert.equal(s2.createdAssets, 1)
    assert.equal(s2.createdEpisodes, 1)
    assert.equal(afterEp2.episodes.length, 2)
    const yuanbaoAfter = afterEp2.assets.find((a: any) => a.name === '元宝')
    assert.equal(yuanbaoAfter.image, yuanbao.image)
    assert.deepEqual(yuanbaoAfter.sourceEpisodes, [1, 2])
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
    for (const rel of uploadedFiles) {
      await fs.rm(getAbsolutePath(rel), { force: true }).catch(() => {})
    }
  }
})

test('re-importing an episode pack preserves existing card IDs, generated videoUrl/versions, and unchanged web prompt edits', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-pack-keep-video-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('保视频防重置测试')
    const initialPack = samplePack(false)
    initialPack.episodes[0]!.segments.push(
      {
        title: '第2段·待修改分镜',
        duration: 12,
        summary: '二球摇尾巴',
        prompt: '分镜2（总时长：12秒）\n场景：@老张家院落\n\n镜头01（0s-12s）\n中景，@二球 在 @老张家院落 摇尾巴。',
      },
      {
        title: '第3段·未改但有网页手改终稿',
        duration: 10,
        summary: '元宝打哈欠',
        prompt: '分镜3（总时长：10秒）\n场景：@老张家院落\n\n镜头01（0s-10s）\n近景，@元宝 在 @老张家院落 打哈欠。',
      },
    )
    const first = await commitDramaPackImport(store, project.id, parseDramaPackJsonInput(initialPack))
    const origCards = first.project.episodes[0]!.cards.map((c: any) => c.id)
    assert.equal(origCards.length, 3)

    // Simulate Web UI state: Segment 1 has a rendered video + web-edited prompt; Segment 3 has web finalPromptEdit
    await store.mutate(project.id, (record) => {
      const ep = record.project.episodes[0]!
      ep.cards[0]!.prompt = ep.cards[0]!.prompt.replace('揣着白手套前爪', '【网页手改定稿】眯眼揣着白爪')
      ;(ep.cards[0] as any).videoUrl = '/static/videos/ep1-seg1-rendered.mp4'
      ;(ep.cards[0] as any).videoVersions = [{ id: 'ver-1', url: '/static/videos/ep1-seg1-rendered.mp4', createdAt: 1 }]
      ;(ep.cards[0] as any).selectedVideoVersionId = 'ver-1'
      ep.cards[0]!.status = 'ready'
      ep.cards[2]!.finalPromptEdit = {
        text: '【网页视频提示词手改版】近景，元宝懒洋洋打哈欠',
        references: [],
      }
      return { result: undefined, documentChanged: true }
    })

    // Now re-import full Episode 1 pack where only Segment 2 was intended to change (Segment 1 in pack still has old local text!)
    const nextPack = structuredClone(initialPack)
    nextPack.episodes[0]!.segments[1]!.prompt = '分镜2（总时长：12秒）\n场景：@老张家院落\n\n镜头01（0s-12s）\n特写推镜，@二球 在 @老张家院落 竖起耳朵警觉张望。'

    const { project: afterReimport, summary } = await commitDramaPackImport(
      store,
      project.id,
      parseDramaPackJsonInput(nextPack),
    )
    const cards = afterReimport.episodes[0]!.cards as any[]
    assert.deepEqual(cards.map(c => c.id), origCards, 'All 3 segment card IDs must be preserved')

    // Segment 1: videoUrl, videoVersions, status, AND web-edited prompt MUST survive untouched!
    assert.equal(cards[0].videoUrl, '/static/videos/ep1-seg1-rendered.mp4')
    assert.equal(cards[0].videoVersions?.length, 1)
    assert.equal(cards[0].status, 'ready')
    assert.ok(cards[0].prompt.includes('【网页手改定稿】眯眼揣着白爪'))
    assert.ok(summary.warnings.some(w => w.includes('已有生成视频') && w.includes('第 1 段')))

    // Segment 2: updated cleanly
    assert.ok(cards[1].prompt.includes('竖起耳朵警觉张望'))
    assert.ok(cards[1].version >= 2)

    // Segment 3: unchanged in pack -> web finalPromptEdit MUST survive!
    assert.equal(cards[2].finalPromptEdit?.text, '【网页视频提示词手改版】近景，元宝懒洋洋打哈欠')
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('same-subject sub-assets inherit primary voiceAudio on pack import and updateCharacterVoice without voiceProfile', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-pack-voice-inherit-'))
  const store = new ScriptVideoStore(dir)
  const uploadedFiles: string[] = []
  try {
    const project = await store.create('子资产声音继承测试')
    const tinyMp3 = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00' + 'a'.repeat(64))
    const pack: DramaPack = {
      schema: 'drama-pack-v1',
      assets: [
        {
          name: '十七_黑色夜行衣_带血迹',
          kind: 'character',
          assetIdentity: '十七｜黑色夜行衣_带血迹',
          audioFile: 'audio/shiqi.mp3',
          voiceMode: 'reference',
        },
        {
          name: '十七_黑色夜行衣_重伤血迹',
          kind: 'character',
          assetIdentity: '十七｜黑色夜行衣_重伤血迹',
          baseAssetName: '十七_黑色夜行衣_带血迹',
        },
        {
          name: '十七_男扮女装',
          kind: 'character',
          assetIdentity: '十七｜男扮女装',
        },
        {
          name: '十七_模型音造型',
          kind: 'character',
          assetIdentity: '十七｜模型音造型',
          voiceMode: 'model',
        },
        {
          name: '十七_群演替身',
          kind: 'character',
          isCrowd: true,
          assetIdentity: '十七｜群演替身',
        },
      ],
      episodes: [],
    }
    const zipBuffer = await buildZip([
      { name: 'drama-pack.json', data: JSON.stringify(pack) },
      { name: 'audio/shiqi.mp3', data: tinyMp3 },
    ])
    const parsedZip = await parseDramaPackUpload(zipBuffer, 'ep2-assets.zip')
    const { project: imported } = await commitDramaPackImport(store, project.id, parsedZip)
    const primary = imported.assets.find((a: any) => a.name === '十七_黑色夜行衣_带血迹')
    const sub = imported.assets.find((a: any) => a.name === '十七_黑色夜行衣_重伤血迹')
    const disguise = imported.assets.find((a: any) => a.name === '十七_男扮女装')
    const modelOnly = imported.assets.find((a: any) => a.name === '十七_模型音造型')
    const crowd = imported.assets.find((a: any) => a.name === '十七_群演替身')

    assert.ok(primary?.voiceAudio?.url)
    uploadedFiles.push(primary.voiceAudio.url.slice(1))
    assert.equal(sub?.voiceAudio?.url, primary.voiceAudio.url, 'same-subject sub-asset must inherit primary voiceAudio')
    assert.equal(sub?.voiceMode, 'reference')
    assert.equal(disguise?.voiceAudio, undefined, 'disguise variant must not inherit undisguised voiceAudio')
    assert.equal(modelOnly?.voiceAudio, undefined, 'explicit model voiceMode must not be overwritten')
    assert.equal(crowd?.voiceAudio, undefined, 'crowd asset must not inherit voiceAudio')

    // Updating voiceAudio on primary without voiceProfile must also propagate to same-subject sub-asset
    const nextAudio = { url: '/static/uploads/shiqi-v2.mp3', name: 'shiqi-v2.mp3', mimeType: 'audio/mpeg' }
    const updated = await store.updateCharacterVoice(
      project.id,
      imported.episodes[0]!.id,
      primary.id,
      null,
      'voiceAudio',
      primary.voiceAudio,
      nextAudio,
    )
    const updatedPrimary = updated.assets.find((a: any) => a.id === primary.id)
    const updatedSub = updated.assets.find((a: any) => a.id === sub.id)
    const updatedDisguise = updated.assets.find((a: any) => a.id === disguise.id)
    assert.equal(updatedPrimary?.voiceAudio?.url, nextAudio.url)
    assert.equal(updatedSub?.voiceAudio?.url, nextAudio.url)
    assert.equal(updatedDisguise?.voiceAudio, undefined)
  } finally {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
    for (const rel of uploadedFiles) {
      await fs.rm(getAbsolutePath(rel), { force: true }).catch(() => {})
    }
  }
})
