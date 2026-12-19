import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { checkFfmpegSuite, ffmpegPath } from '../src/utils/ffmpeg.js'
import { jimengVideoModel } from '../src/services/jimeng-video-models.js'
import { scriptVideoCapabilities } from '../src/services/script-video-capabilities.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { scriptVideoModelResolutions, resolveScriptVideoResolution } from '../src/services/script-video-resolution.js'
import { normalizeScriptVideoReferenceVideos, scriptVideoReferenceKey } from '../src/services/script-video-reference-videos.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_BYTES } from '../src/services/script-video-black-reference-data.js'

process.env.NODE_ENV = 'test'
process.env.SQLITE_PATH = ':memory:'
const { STORAGE_ROOT } = await import('../src/utils/paths.js')
const { validateJimengVideo } = await import('../src/services/jimeng-video.js')
const { prepareScriptVideoReferenceVideos } = await import('../src/services/script-video-reference-video-files.js')
const { db, schema } = await import('../src/db/index.js')
const { previewScriptVideoPrompt } = await import('../src/services/script-video-generation.js')

const standard = 'jimeng-seedance-2.6'
const flash = 'jimeng-seedance-2.6-flash'
const uploads = (length: number, ext: string) => Array.from({ length }, () => '/static/uploads/' + randomUUID() + '.' + ext)
for (const [model, images, videos, audios, sizes] of [
  [standard, 30, 10, 10, ['720P', '1080P', '4K']],
  [flash, 10, 5, 5, ['720P', '1080P']],
] as const) {
  test(model + ' 生成参数和实际引用上限与画布目录一致', () => {
    const config = { model, provider: 'jimeng', apiKey: '', baseUrl: '' }
    assert.equal(jimengVideoModel(model)?.canonicalModel, model === standard ? 'seedance_2.6' : 'seedance_2.6_flash')
    const supported = scriptVideoModelResolutions('jimeng', model)
    assert.deepEqual(supported, sizes)
    assert.equal(resolveScriptVideoResolution({ supported, projectDefault: '480P' }), '720P')
    assert.deepEqual(scriptVideoCapabilities('jimeng', model), {
      minDuration: 4, maxDuration: 30, wholeSeconds: true, maxReferences: images, maxVideoReferences: videos,
      maxAudioReferences: audios, maxAudioDuration: 30, maxTotalReferences: images + videos + audios,
    })
    const full = {
      prompt: '', duration: 30, aspectRatio: '21:9', resolution: sizes.at(-1),
      referenceImageUrls: uploads(images, 'png'), referenceAudioUrls: uploads(audios, 'wav'), referenceVideoUrls: uploads(videos, 'mp4'),
    }
    validateJimengVideo(full, config)
    validateJimengVideo({ prompt: '', duration: 4, referenceAudioUrls: full.referenceAudioUrls }, config)
    validateJimengVideo({ prompt: '', firstFrameUrl: full.referenceImageUrls[0], lastFrameUrl: full.referenceImageUrls[1] }, config)
    validateJimengVideo({ prompt: '光'.repeat(15000) }, config)
    assert.throws(() => validateJimengVideo({ prompt: '光'.repeat(15001) }, config), /15000/)
    for (const field of ['referenceImageUrls', 'referenceVideoUrls', 'referenceAudioUrls'] as const) {
      assert.throws(() => validateJimengVideo({ prompt: '', [field]: [...full[field], full[field][0]] }, config), /素材超出/)
    }
    for (const duration of [3, 4.5, 31, 45]) assert.throws(() => validateJimengVideo({ ...full, duration }, config), /4–30/)
    for (const resolution of ['480p', ...(model === flash ? ['4K'] : [])]) {
      assert.throws(() => validateJimengVideo({ ...full, resolution }, config), /720p/)
    }
  })
}

const videos = uploads(10, 'mp4').map((url, index) => ({ url, name: '动作' + (index + 1) + '.mp4' }))
const card = {
  id: 'clip', duration: 30, shots: [{ duration: 30 }], prompt: '照着参考视频的节奏缓慢转身。',
  assetIds: [], referenceVideos: videos,
}
const options = { model: standard, provider: 'jimeng', blackVideoReference: true, promptMode: 'reference-guide' as const }
test('手选视频替代黑屏占位，切换到小配额或其他服务不能静默丢弃素材', () => {
  const delivery = buildScriptVideoDelivery(card, [], options)
  assert.deepEqual(delivery.videos.map(video => video.url), videos.map(item => item.url))
  assert.doesNotMatch(delivery.prompt, /黑屏|占位/)
  assert.match(delivery.prompt, /@视频10 /)
  assert.throws(() => buildScriptVideoDelivery(card, [], { ...options, model: flash }), /5 段参考视频/)
  assert.throws(() => buildScriptVideoDelivery(card, [], { provider: 'libtv', model: 'star-video2.5' }), /即梦积分/)
  assert.throws(() => normalizeScriptVideoReferenceVideos([...videos, videos[0]]), /10 个/)
  assert.throws(() => normalizeScriptVideoReferenceVideos([videos[0], videos[0]]), /重复/)
  for (const url of ['https://example.org/example.mp4', '/static/uploads/../other.mp4', '/static/uploads/abc.mov', videos[0].url + '?play']) {
    assert.throws(() => normalizeScriptVideoReferenceVideos([{ url, name: '测试' }]), /MP4/)
  }
})

test('标准版和 Flash 均按视频文件实际时长校验，允许合计 30 秒，拒绝 31 秒和不足 2 秒的片段', async t => {
  const { ffmpeg, ffprobe } = await checkFfmpegSuite()
  if (!ffmpeg || !ffprobe) return t.skip('需要 FFmpeg 与 FFprobe')
  const folder = path.join(STORAGE_ROOT, 'uploads')
  await fs.mkdir(folder, { recursive: true })
  const clips = [15, 15, 16, 1].map((duration, i) => {
    const url = uploads(1, i % 2 ? 'mov' : 'mp4')[0]
    execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', `color=black:s=32x32:r=1:d=${duration}`,
      '-c:v', 'mpeg4', path.join(folder, path.basename(url))])
    return { url, name: path.basename(url), key: scriptVideoReferenceKey(url) }
  })
  for (const [provider, model] of [['jimeng', standard], ['jimeng', flash], ['libtv', 'star-video2.6'], ['libtv', 'star-video2.6-flash']]) {
    const selection = { provider, model }
    assert.deepEqual(await prepareScriptVideoReferenceVideos(clips.slice(0, 2), selection), clips.slice(0, 2).map(c => c.url))
    await assert.rejects(prepareScriptVideoReferenceVideos(clips.slice(1, 3), selection), /总时长不能超过 30 秒/)
    await assert.rejects(prepareScriptVideoReferenceVideos([clips[3]], selection), /不足 2 秒/)
  }
})

test('预览用实际视频时长，编辑后按上传 ID 恢复视频和声音编号', async t => {
  const now = new Date().toISOString()
  const { id: configId } = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'video', provider: 'jimeng', name: '即梦 2.6', model: JSON.stringify([standard, flash]),
    videoCliAccountId: 'default', baseUrl: '', apiKey: '', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  t.after(() => db.$client.close())
  const selection = { configId, model: standard, aspectRatio: '16:9', resolution: '4k' }
  const folder = path.join(STORAGE_ROOT, 'uploads')
  await fs.mkdir(folder, { recursive: true })
  const put = (url: string, bytes: Buffer) => fs.writeFile(path.join(folder, path.basename(url)), bytes)
  const image = uploads(1, 'png')[0], audio = uploads(1, 'wav')[0]
  await put(image, Buffer.from('actor'))
  await put(audio, Buffer.from('voice'))
  for (const video of videos.slice(0, 2)) await put(video.url, SCRIPT_VIDEO_BLACK_REFERENCE_BYTES)
  const assets = [
    { id: 'actor', name: '舞者', image, kind: 'prop' },
    { id: 'music', name: '鼓点', kind: 'audio', image: '', voiceAudio: { url: audio, name: '鼓点.wav' } },
  ]
  const edit = {
    bodyOnly: true as const, text: '@舞者 模仿@视频3转身，跟随@鼓点。',
    references: [{ tag: '@视频3', name: videos[1].name, key: scriptVideoReferenceKey(videos[1].url) }],
  }
  const preview = (referenceVideos: typeof videos) => previewScriptVideoPrompt({
    projectId: 'p', episodeId: 'e', assets, selection, promptMode: 'reference-guide',
    card: { ...card, assetIds: ['actor', 'music'], referenceVideos, finalPromptEdit: edit },
  })
  const initial = await preview(videos.slice(0, 2))
  assert.equal(initial.warnings, undefined)
  assert.deepEqual(initial.videos?.map(row => row.tag), ['@视频2', '@视频3'])
  assert.equal(initial.audios[0].tag, '@音频4')
  assert.match(initial.prompt, /模仿@视频3转身/)
  assert.match(initial.editableBody!, /模仿@视频3转身/)
  const next = await preview([videos[1]])
  assert.equal(next.videos?.[0].key, edit.references[0].key)
  assert.match(next.prompt, /模仿@视频2转身/)
  assert.equal(next.audios[0].tag, '@音频3')
  assert.doesNotMatch((await preview([videos[0]])).prompt, /模仿@视频/)
  const bad = videos[2]
  await put(bad.url, Buffer.from('invalid'))
  const warning = await preview([bad])
  assert.match(warning.warnings!.join(''), /无法读取/)
  await assert.rejects(prepareScriptVideoReferenceVideos([{ ...bad, key: scriptVideoReferenceKey(bad.url) }], options), /无法读取/)
})
