import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eq } from 'drizzle-orm'
import { libtvVideoModel, libtvVideoModels } from '../src/services/libtv-video-models.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_BYTES } from '../src/services/script-video-black-reference-data.js'
import { scriptVideoCapabilities } from '../src/services/script-video-capabilities.js'
import { scriptVideoReferenceKey } from '../src/services/script-video-reference-videos.js'
import { scriptVideoModelResolutions, resolveScriptVideoResolution } from '../src/services/script-video-resolution.js'

process.env.NODE_ENV = 'test'
process.env.SQLITE_PATH = ':memory:'
const { DATA_ROOT, STORAGE_ROOT } = await import('../src/utils/paths.js')
const cli = path.join(DATA_ROOT, 'fixture-cli')
Object.assign(process.env, {
  LIBTV_CONFIG_DIR: DATA_ROOT, LIBTV_CLI_BIN: cli, LIBTV_PROJECT_ID: randomUUID(),
  VIDEO_CLI_ACCOUNTS_DIR: path.join(DATA_ROOT, 'accounts'),
})
const { validateLibTVVideo } = await import('../src/services/libtv-cli.js')
const models = [
  ['star-video2.6', 'Seedance 2.6', 30, 10, 10, ['720P', '1080P', '4K']],
  ['star-video2.6-flash', 'Seedance 2.6 Flash', 10, 5, 5, ['720P', '1080P']],
] as const
const urls = (count: number, ext: string) => Array.from({ length: count }, () => '/static/uploads/' + randomUUID() + '.' + ext)

for (const [model, name, images, videos, audios, sizes] of models) {
  test('LibTV ' + name + ' 校验分辨率、时长、素材上限和生成模式', () => {
    assert.ok(libtvVideoModels.includes(model))
    assert.equal(libtvVideoModel(model)?.name, name)
    const supported = scriptVideoModelResolutions('libtv', model)
    assert.deepEqual(supported, sizes)
    assert.equal(resolveScriptVideoResolution({ supported, projectDefault: '480P' }), '720P')
    assert.deepEqual(scriptVideoCapabilities('libtv', model), {
      minDuration: 4, maxDuration: 30, wholeSeconds: true, maxReferences: images, maxVideoReferences: videos,
      maxAudioReferences: audios, maxAudioDuration: 30, maxTotalReferences: images + videos + audios,
    })
    const base = { model, prompt: '运镜', duration: 4 }
    const full = {
      ...base, resolution: sizes.at(-1), duration: 30, aspectRatio: '21:9',
      referenceImageUrls: urls(images, 'png'), referenceVideoUrls: urls(videos, 'mp4'), referenceAudioUrls: urls(audios, 'wav'),
    }
    assert.equal(validateLibTVVideo(base).mode, 'text2video')
    assert.equal(validateLibTVVideo(base).resolution, '720p')
    assert.equal(validateLibTVVideo(full).mode, 'mixed2video')
    assert.equal(validateLibTVVideo({ ...base, referenceAudioUrls: full.referenceAudioUrls }).mode, 'audio2video')
    const frames = validateLibTVVideo({ ...base, firstFrameUrl: full.referenceImageUrls[0], lastFrameUrl: full.referenceImageUrls[1] })
    assert.equal(frames.mode, 'frames2video')
    assert.equal(frames.ratio, 'adaptive')
    assert.throws(() => validateLibTVVideo({ ...full, firstFrameUrl: full.referenceImageUrls[0] }), /首尾帧/)
    for (const field of ['referenceImageUrls', 'referenceVideoUrls', 'referenceAudioUrls'] as const) {
      assert.throws(() => validateLibTVVideo({ ...base, [field]: [...full[field], full[field][0]] }), /素材数量/)
    }
    for (const duration of [3, 4.5, 31, 45]) assert.throws(() => validateLibTVVideo({ ...base, duration }), /4–30/)
    for (const resolution of ['480p', ...(videos === 5 ? ['4K'] : [])]) {
      assert.throws(() => validateLibTVVideo({ ...base, resolution }), /720p/)
    }
  })
}

test('LibTV 2.6 分镜预览与模拟提交均按类型编号，两个相同文件也有独立节点', async t => {
  const { db, schema } = await import('../src/db/index.js')
  const { startScriptVideoGeneration, previewScriptVideoPrompt } = await import('../src/services/script-video-generation.js')
  const { isGenerationTaskActive } = await import('../src/services/generation.js')
  const { ffmpegPath } = await import('../src/utils/ffmpeg.js')
  const calls: string[][] = []
  const original = childProcess.execFile
  t.after(() => {
    childProcess.execFile = original
    syncBuiltinESMExports()
    db.$client.close()
  })
  childProcess.execFile = ((file: string, args: string[], options: object, callback: Function) => {
    if (file !== cli) return (original as any)(file, args, options, callback)
    calls.push(args)
    const result = args[0] === 'account' ? { user: { uuid: 'test-account' } }
      : args[0] === 'upload' ? { nodeKey: 'media-' + args[1].split('-').at(-1) }
      : args[1] === 'create' ? { newNodeKey: 'mock-video' }
      : { status: 2, taskId: 'mock-job', url: ['https://libtv-res.liblib.art/test/clip.mp4'] }
    queueMicrotask(() => callback(null, JSON.stringify(result), ''))
    return {}
  }) as typeof childProcess.execFile
  syncBuiltinESMExports()
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(SCRIPT_VIDEO_BLACK_REFERENCE_BYTES), {
    headers: { 'content-type': 'video/mp4' },
  }))
  const folder = path.join(STORAGE_ROOT, 'uploads')
  await fs.mkdir(folder, { recursive: true })
  const [image] = urls(1, 'png'), [audio] = urls(1, 'wav')
  const file = (url: string) => path.join(folder, path.basename(url))
  await fs.writeFile(file(image), 'test image')
  childProcess.execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=cl=mono:r=16000:d=3', file(audio)])
  const referenceVideos = urls(2, 'mp4').map((url, i) => ({ url, name: '动作' + (i + 1) }))
  for (const video of referenceVideos) await fs.writeFile(file(video.url), SCRIPT_VIDEO_BLACK_REFERENCE_BYTES)
  const now = new Date().toISOString()
  const { id: configId } = db.insert(schema.aiServiceConfigs).values({
    provider: 'libtv', name: 'LibTV', baseUrl: '', apiKey: '', serviceType: 'video', model: JSON.stringify(models.map(row => row[0])),
    videoCliAccountId: 'default', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  const input = {
    projectId: 'p', episodeId: 'e', promptMode: 'reference-guide' as const, allowLibTV: true,
    assets: [
      { id: 'actor', name: '舞者', image, kind: 'prop' },
      { id: 'music', name: '鼓点', kind: 'audio', image: '', voiceAudio: { url: audio, name: '鼓点.wav' } },
    ],
    card: {
      id: 'clip', duration: 30, prompt: '@舞者 跟着@鼓点转身。', shots: [{ duration: 30 }],
      assetIds: ['actor', 'music'], referenceVideos,
      finalPromptEdit: { bodyOnly: true as const, text: '@舞者 模仿@视频2转身，跟随@鼓点。',
        references: [{ tag: '@视频2', name: '动作2', key: scriptVideoReferenceKey(referenceVideos[1].url) }] },
    },
  }
  for (const [model, name, , , , sizes] of models) {
    const selection = { configId, model, aspectRatio: '9:16', resolution: sizes.at(-1)! }
    const preview = await previewScriptVideoPrompt({ ...input, selection })
    assert.equal(preview.warnings, undefined)
    assert.deepEqual(preview.videos?.map(v => v.tag), ['@视频1', '@视频2'])
    assert.equal(preview.audios[0].tag, '@音频1')
    const result = await startScriptVideoGeneration({ ...input, ...selection })
    for (let i = 0; i < 200 && isGenerationTaskActive(result.taskId); i++) await delay(20)
    const task = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, result.taskId)).get()!
    assert.equal(task.status, 'completed', task.errorMsg ?? undefined)
    assert.deepEqual(result.referenceNames?.videos, ['动作1', '动作2'])
    const create = calls.findLast(c => c[0] === 'node' && c[1] === 'create')!
    for (const setting of ['model=' + name, 'duration=30', 'resolution=' + selection.resolution.toLowerCase(), 'modeType=mixed2video', 'ratio=9:16']) {
      assert.ok(create.includes(setting), setting)
    }
    assert.deepEqual(create.flatMap((arg, i) => arg === '--left' ? [create[i + 1]] : []), ['media-1', 'media-2', 'media-3', 'media-4'])
    const prompt = create.find(arg => arg.startsWith('--prompt='))!
    assert.ok(prompt.includes('模仿@视频2{{Node media-3}}转身'))
    assert.ok(prompt.includes('@音频1{{Node media-4}}'))
    assert.ok(prompt.includes('@图片1{{Node media-1}}'))
    assert.doesNotMatch(prompt, /黑屏/)
  }
  assert.equal(calls.filter(c => c.includes('--run')).length, 2)
})
