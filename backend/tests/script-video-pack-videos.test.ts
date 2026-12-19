import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { test } from 'node:test'
import { ZipFile } from 'yazl'
import { SCRIPT_VIDEO_BLACK_REFERENCE_KEY } from '../src/services/script-video-black-reference.js'
import { buildDramaPackDownloadResponse, buildDramaPackExport } from '../src/services/script-video-pack-export.js'
import { commitDramaPackImport, parseDramaPackJsonInput, parseDramaPackUpload } from '../src/services/script-video-pack-import.js'
import { scriptVideoReferenceKey } from '../src/services/script-video-reference-videos.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { getAbsolutePath, saveUploadedFile } from '../src/utils/storage.js'

const segment = { title: '雨夜', duration: 6, prompt: '镜头01（0s-6s）\n雨夜中缓慢推镜。' }
const video = { name: '雨夜', videoFile: 'videos/night.mp4' }
const manifest = (referenceVideos: unknown) => ({
  schema: 'drama-pack-v1', assets: [],
  episodes: [{ number: 1, title: '第1集', script: '', segments: [{ ...segment, referenceVideos }] }],
})

async function zipWithVideo(referenceVideos: unknown, data: Buffer) {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(manifest(referenceVideos))), 'drama-pack.json')
  zip.addBuffer(data, video.videoFile)
  zip.end()
  return parseDramaPackUpload(await buffer(zip.outputStream), 'pack.zip')
}

test('分镜视频随 ZIP 去重打包，导入后重新绑定本机文件，纯 JSON 不携带旧视频标识', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-videos-'))
  const store = new ScriptVideoStore(dir)
  const uploads = new Set<string>()
  t.after(async () => {
    await store.close()
    await fs.rm(dir, { recursive: true, force: true })
    for (const url of uploads) await fs.rm(getAbsolutePath(url.slice(1)), { force: true })
  })

  const files = []
  for (const name of ['推镜.mp4', '摇镜.MOV']) {
    const url = '/' + await saveUploadedFile(Buffer.from(name), 'uploads', name)
    uploads.add(url)
    files.push({ url, name })
  }
  const source = await store.create('原项目')
  const original = scriptVideoReferenceKey(files[1]!.url)
  source.episodes[0]!.cards = [files, [files[1]!]].map((referenceVideos, index) => ({
    ...segment, id: 'card-' + index, referenceVideos,
    finalPromptEdit: {
      text: '参考 @视频1，忽略 @视频2',
      references: [
        { tag: '@视频1', key: original, name: '摇镜' },
        { tag: '@视频2', key: SCRIPT_VIDEO_BLACK_REFERENCE_KEY, name: '黑屏' },
      ],
    },
    summary: '', assetIds: [], shots: [], status: 'draft', version: 1, combat: false,
  }))
  const json = await buildDramaPackExport(source, { format: 'json' })
  assert.ok(!JSON.stringify(json.pack).includes(original))
  assert.equal(json.pack.episodes[0]!.segments[0]!.referenceVideos, undefined)
  assert.equal(parseDramaPackJsonInput(json.pack).pack.episodes[0]!.segments[0]!.finalPromptEdit!.references.length, 1)

  const exported = await buildDramaPackExport(source, { format: 'zip' })
  assert.equal(exported.stats.videoCount, 2)
  assert.ok(!JSON.stringify(exported.pack).includes(original))
  assert.ok(!JSON.stringify(exported.pack).includes('/static/uploads/'))
  const response = await buildDramaPackDownloadResponse(exported)
  assert.equal(response.headers.get('X-Drama-Pack-Media'), '2')
  const parsed = await parseDramaPackUpload(Buffer.from(await response.arrayBuffer()), exported.filename)
  const target = await store.create('目标项目')
  const { project } = await commitDramaPackImport(store, target.id, parsed)
  const cards = project.episodes[0]!.cards
  const restored = cards[0]!.referenceVideos!
  for (const ref of restored) {
    assert.ok(!uploads.has(ref.url))
    uploads.add(ref.url)
    assert.equal(await fs.readFile(getAbsolutePath(ref.url.slice(1)), 'utf8'), ref.name)
  }
  assert.deepEqual(restored.map(ref => ref.name), files.map(ref => ref.name))
  assert.deepEqual(cards[1]!.referenceVideos, [restored[1]])
  for (const card of cards) {
    assert.deepEqual(card.finalPromptEdit!.references.map(ref => ref.key), [
      scriptVideoReferenceKey(restored[1]!.url), SCRIPT_VIDEO_BLACK_REFERENCE_KEY,
    ])
  }
})

test('制作包只允许包内 MP4 和 MOV，每段限制数量和名称长度，拒绝缺失或重复的视频', async () => {
  for (const videoFile of ['../escape.mp4', 'https://invalid/clip.mov', '/static/uploads/local.mp4', 'videos/clip.webm']) {
    assert.throws(() => parseDramaPackJsonInput(manifest([{ ...video, videoFile }])), /参考视频须为包内/)
  }
  assert.throws(() => parseDramaPackJsonInput(manifest([{ ...video, name: '长'.repeat(201) }])), /referenceVideos.0.name/)
  assert.throws(() => parseDramaPackJsonInput(manifest(Array(11).fill(video))), /10 个参考视频/)
  assert.throws(() => parseDramaPackJsonInput(manifest([video])), /缺失/)
  await assert.rejects(zipWithVideo([video, video], Buffer.from('video')), /不能重复/)
  const parsed = await zipWithVideo([{ ...video, name: '雨\n夜\u0000' }], Buffer.from('video'))
  assert.equal(parsed.pack.episodes[0]!.segments[0]!.referenceVideos![0]!.name, '雨夜')
})

test('ZIP 中 50 MB 视频允许导入，超过上限拒绝', async () => {
  const limit = 50 * 1024 * 1024
  const data = Buffer.alloc(limit + 1)
  await assert.rejects(zipWithVideo([video], data), /50 MB/)
  assert.equal((await zipWithVideo([video], data.subarray(0, limit))).mediaFiles.get(video.videoFile)?.data.length, limit)
})
