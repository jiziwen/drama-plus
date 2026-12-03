import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-video-black-ref-'))
const savedEnv = Object.fromEntries([
  'SQLITE_PATH', 'HUOBAO_DATA_DIR', 'STORAGE_PATH', 'MYSQL_AUTO_IMPORT', 'PUBLIC_BASE_URL',
  'VIDEO_CLI_ACCOUNTS_DIR', 'JIMENG_CLI_BIN', 'FFMPEG_BIN', 'FFPROBE_BIN',
  'DRAMA_LOCAL_SITE_ACCOUNTS', 'DRAMA_LOCAL_SITE_SESSION_SECRET',
  'DRAMA_LOCAL_SITE_ADMIN_PASSWORD', 'DRAMA_LOCAL_SITE_MEMBER_PASSWORD',
].map(key => [key, process.env[key]]))

const ffmpegBin = process.env.FFMPEG_BIN || createRequire(import.meta.url)('ffmpeg-static') as string
const ffprobeBin = createRequire(import.meta.url)('ffprobe-static').path as string

Object.assign(process.env, {
  SQLITE_PATH: path.join(root, 'test.sqlite3'),
  HUOBAO_DATA_DIR: root,
  STORAGE_PATH: path.join(root, 'static'),
  MYSQL_AUTO_IMPORT: 'false',
  VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'profiles'),
  JIMENG_CLI_BIN: process.execPath,
  FFMPEG_BIN: ffmpegBin,
  FFPROBE_BIN: ffprobeBin,
})
delete process.env.PUBLIC_BASE_URL
delete process.env.DRAMA_LOCAL_SITE_ACCOUNTS
delete process.env.DRAMA_LOCAL_SITE_SESSION_SECRET
delete process.env.DRAMA_LOCAL_SITE_ADMIN_PASSWORD
delete process.env.DRAMA_LOCAL_SITE_MEMBER_PASSWORD

const { db, schema } = await import('../src/db/index.js')
const { default: settingsRoute } = await import('../src/routes/settings.js')
const { requireLocalSiteSession } = await import('../src/routes/site-session.js')
const {
  getBlackVideoOver10sEnabled,
  setBlackVideoOver10sEnabled,
  getVideoPromptMode,
  setVideoPromptMode,
} = await import('../src/services/app-settings.js')
const {
  SCRIPT_VIDEO_BLACK_REFERENCE_KEY,
  SCRIPT_VIDEO_BLACK_REFERENCE_MISSING_PUBLIC_BASE_WARNING,
  SCRIPT_VIDEO_BLACK_REFERENCE_NAME,
  SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING,
  SCRIPT_VIDEO_BLACK_REFERENCE_URL,
  isSeedanceBlackVideoModel,
  scriptVideoBlackReferenceNote,
  shouldAttachScriptVideoBlackReference,
  stripScriptVideoBlackReferenceLines,
} = await import('../src/services/script-video-black-reference.js')
const { SCRIPT_VIDEO_BLACK_REFERENCE_BYTES, SCRIPT_VIDEO_BLACK_REFERENCE_SHA256 } = await import('../src/services/script-video-black-reference-data.js')
const { ensureScriptVideoBlackReferenceFile } = await import('../src/services/script-video-black-reference-file.js')
const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
const { formatJimengScriptPrompt } = await import('../src/services/jimeng-reference-labels.js')
const { bindLibTVPrompt } = await import('../src/services/libtv-cli.js')
const { getScriptVideoSubmissionPrompt, previewScriptVideoPrompt, startScriptVideoGeneration } = await import('../src/services/script-video-generation.js')
const { generateVideo } = await import('../src/services/generation.js')
const { normalizeScriptVideoFinalPromptEdit } = await import('../src/services/script-video-final-prompt-edit.js')

const mp4Stub = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)])
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64')
function wav(seconds: number) {
  const size = 8000 * 2 * seconds, buffer = Buffer.alloc(44 + size)
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + size, 4); buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28); buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(size, 40)
  return buffer
}

const volcSubmissions: any[] = []
const aicostSubmissions: Array<FormData | Record<string, any>> = []

const server = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/v1/videos') {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.headers['content-type']?.startsWith('application/json')) {
      aicostSubmissions.push(JSON.parse(Buffer.concat(chunks).toString()))
    } else {
      const form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': req.headers['content-type'] || '' } }).formData()
      aicostSubmissions.push(form)
    }
    res.end(JSON.stringify({ id: 'aicost-sync', status: 'SUCCESS', video_url: `${baseUrl}/video.mp4`, seconds: 12 }))
    return
  }
  if (req.method === 'POST' && req.url === '/api/v3/contents/generations/tasks') {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    volcSubmissions.push(JSON.parse(Buffer.concat(chunks).toString()))
    res.end(JSON.stringify({ video_url: `${baseUrl}/video.mp4` }))
    return
  }
  if (req.url === '/video.mp4') {
    res.end(mp4Stub)
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  db.$client.close()
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await fs.rm(root, { recursive: true, force: true })
})

const uploadsDir = path.join(root, 'static/uploads')
await fs.mkdir(uploadsDir, { recursive: true })
await fs.writeFile(path.join(uploadsDir, 'actor.png'), png)
await fs.writeFile(path.join(uploadsDir, 'scene.png'), Buffer.concat([png, Buffer.from('scene')]))
await fs.writeFile(path.join(uploadsDir, 'voice.wav'), wav(3))

const now = new Date().toISOString()
const aicostConfigId = db.insert(schema.aiServiceConfigs).values({
  provider: 'aicost', name: 'AICost test', baseUrl: `${baseUrl}/v1`, serviceType: 'video',
  apiKey: 'test-key', model: JSON.stringify(['seedance2.5-ae-480p', 'seedance2.0-mini-720p', 'seedance2.0-pro-720p', 'minimax-h3']),
  isActive: true, createdAt: now, updatedAt: now,
}).returning().get().id

const volcConfigId = db.insert(schema.aiServiceConfigs).values({
  provider: 'volcengine', name: 'Volc test', baseUrl, serviceType: 'video',
  apiKey: 'test-key', model: JSON.stringify(['doubao-seedance-2-5-260628', 'doubao-seedance-2-0-fast']),
  isActive: true, createdAt: now, updatedAt: now,
}).returning().get().id

const jimengConfigId = db.insert(schema.aiServiceConfigs).values({
  provider: 'jimeng', name: 'Jimeng test', baseUrl: '', serviceType: 'video',
  apiKey: '', model: JSON.stringify(['jimeng-seedance-2.5', 'jimeng-seedance-2.0-mini']),
  isActive: true, videoCliAccountId: 'default', createdAt: now, updatedAt: now,
}).returning().get().id

async function waitForTask(taskId: number) {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const row = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, taskId)).get()
    if (row && row.status !== 'processing') return row
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for sync task')
}

test('全局黑屏占位视频开关默认开启，支持读写、校验、坏值回退和鉴权拦截', async () => {
  const app = new Hono().route('/api/v1/settings', settingsRoute)
  const endpoint = '/api/v1/settings/black-video-over-10s'
  const put = (value: unknown) => app.request(endpoint, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })

  assert.equal(getBlackVideoOver10sEnabled(), true)
  const initial = await app.request(endpoint)
  assert.equal(initial.status, 200)
  assert.equal(initial.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual((await initial.json()).data, { enabled: true })

  const disabled = await put({ enabled: false })
  assert.equal(disabled.status, 200)
  assert.deepEqual((await disabled.json()).data, { enabled: false })
  assert.equal(getBlackVideoOver10sEnabled(), false)

  for (const invalid of [null, {}, [], { enabled: 'false' }, { enabled: 1 }, { enabled: null }]) {
    assert.equal((await put(invalid)).status, 400)
    assert.equal(getBlackVideoOver10sEnabled(), false)
  }
  assert.equal((await app.request(endpoint, { method: 'PUT', body: '{' })).status, 400)

  db.update(schema.appSettings).set({ value: 'corrupted' }).where(eq(schema.appSettings.key, 'video_black_reference_over_10s')).run()
  assert.equal(getBlackVideoOver10sEnabled(), true)

  assert.equal(setBlackVideoOver10sEnabled(true), true)
  assert.deepEqual((await (await app.request(endpoint)).json()).data, { enabled: true })

  process.env.DRAMA_LOCAL_SITE_SESSION_SECRET = 'synthetic-black-video-session-secret-'.repeat(2)
  process.env.DRAMA_LOCAL_SITE_ADMIN_PASSWORD = 'synthetic-admin-password'
  process.env.DRAMA_LOCAL_SITE_MEMBER_PASSWORD = 'synthetic-member-password'
  try {
    const protectedApp = new Hono()
    protectedApp.use('/api/v1/*', requireLocalSiteSession)
    protectedApp.route('/api/v1/settings', settingsRoute)
    assert.equal((await protectedApp.request(endpoint)).status, 401)
    assert.equal((await protectedApp.request(endpoint, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }),
    })).status, 401)
  } finally {
    delete process.env.DRAMA_LOCAL_SITE_SESSION_SECRET
    delete process.env.DRAMA_LOCAL_SITE_ADMIN_PASSWORD
    delete process.env.DRAMA_LOCAL_SITE_MEMBER_PASSWORD
  }
})

test('内置 2 秒 720p 黑视频可幂等落盘并在损坏时自动修复', async () => {
  const url = await ensureScriptVideoBlackReferenceFile()
  assert.equal(url, SCRIPT_VIDEO_BLACK_REFERENCE_URL)
  const target = path.join(root, url)
  const data = await fs.readFile(target)
  assert.equal(data.length, SCRIPT_VIDEO_BLACK_REFERENCE_BYTES.length)
  assert.equal(createHash('sha256').update(data).digest('hex'), SCRIPT_VIDEO_BLACK_REFERENCE_SHA256)

  const probe = JSON.parse(execFileSync(ffprobeBin, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', target], { encoding: 'utf8' }))
  const video = probe.streams.find((s: any) => s.codec_type === 'video')
  assert.equal(video.codec_name, 'h264')
  assert.equal(video.width, 1280)
  assert.equal(video.height, 720)
  assert.equal(Math.round(Number(video.duration)), 2)

  await fs.writeFile(target, 'corrupted')
  await ensureScriptVideoBlackReferenceFile()
  assert.equal(createHash('sha256').update(await fs.readFile(target)).digest('hex'), SCRIPT_VIDEO_BLACK_REFERENCE_SHA256)
})

test('触发规则严格限定支持参考视频的 Seedance 模型且时长 > 10s，并处理公网 URL 要求', () => {
  for (const [provider, model] of [
    ['volcengine', 'doubao-seedance-2-5-260628'],
    ['volcengine', 'doubao-seedance-2-0-fast'],
    ['aicost', 'seedance2.5-720p'],
    ['aicost', 'seedance2.0-pro-720p'],
    ['jimeng', 'jimeng-seedance-2.5'],
    ['jimeng', 'jimeng-seedance-2.0-mini'],
    ['jimeng-agent', 'seedance25'],
    ['jimeng-agent', 'seedance20_mini'],
    ['libtv', 'star-video2.5'],
    ['libtv', 'star-video2-mini'],
  ]) {
    assert.equal(isSeedanceBlackVideoModel(provider, model), true, `${provider}/${model}`)
    assert.equal(shouldAttachScriptVideoBlackReference({ enabled: true, provider, model, duration: 10, hasPublicMedia: true }).attach, false)
    assert.equal(shouldAttachScriptVideoBlackReference({ enabled: true, provider, model, duration: 11, hasPublicMedia: true }).attach, true)
    assert.equal(shouldAttachScriptVideoBlackReference({ enabled: false, provider, model, duration: 15, hasPublicMedia: true }).attach, false)
  }

  for (const [provider, model] of [
    ['aicost', 'seedance2.0-mini-720p'],
    ['aicost', 'seedance2.0-fast'],
    ['aicost', 'seedance2.0-standard'],
    ['aicost', 'minimax-h3'],
    ['aicost', 'wan3.0-720p-3'],
    ['minimax', 'MiniMax-H3'],
    ['aliyun', 'wan3.0-video'],
    ['302ai', 'seedance2.5'],
    ['comfyui', 'wf-minimax-h3'],
  ]) {
    assert.equal(isSeedanceBlackVideoModel(provider, model), false, `${provider}/${model}`)
    assert.equal(shouldAttachScriptVideoBlackReference({ enabled: true, provider, model, duration: 15, hasPublicMedia: true }).attach, false)
  }

  assert.deepEqual(shouldAttachScriptVideoBlackReference({
    enabled: true, provider: 'volcengine', model: 'doubao-seedance-2-5-260628', duration: 12, hasPublicMedia: false,
  }), { attach: false, reason: 'missing-public-media' })
  assert.deepEqual(shouldAttachScriptVideoBlackReference({
    enabled: true, provider: 'jimeng-agent', model: 'seedance25', duration: 12, hasPublicMedia: false,
  }), { attach: false, reason: 'missing-public-media' })
  assert.deepEqual(shouldAttachScriptVideoBlackReference({
    enabled: true, provider: 'aicost', model: 'seedance2.5-720p', duration: 12, hasPublicMedia: false,
  }), { attach: true })
  assert.deepEqual(shouldAttachScriptVideoBlackReference({
    enabled: true, provider: 'jimeng', model: 'jimeng-seedance-2.5', duration: 12, hasPublicMedia: false,
  }), { attach: true })
  assert.deepEqual(shouldAttachScriptVideoBlackReference({
    enabled: true, provider: 'libtv', model: 'star-video2.5', duration: 12, hasPublicMedia: false,
  }), { attach: true })
})

test('参考素材说明与逐处模式、手改最终提示词往返切换、即梦/LibTV 标签与配额保护正确工作', () => {
  const assets = [
    { id: 'scene', name: '北城门', kind: 'scene', image: '/static/uploads/scene.png' },
    { id: 'actor', name: '侍卫', kind: 'character', image: '/static/uploads/actor.png',
      voiceAudio: { url: '/static/uploads/voice.wav', name: '侍卫.wav' } },
  ]
  const card = {
    duration: 12,
    assetIds: ['scene', 'actor'],
    shots: [{ duration: 12, dialogue: '侍卫：“列阵！”', visualAssetIds: ['scene', 'actor'], speakerAssetIds: ['actor'] }],
    prompt: '场景：@北城门\n镜头 01（0–12秒）\n画面与动作：@侍卫持刀立于@北城门。\n对白／音效：@侍卫：“列阵！”',
  }

  // reference-guide: 黑视频行位于参考素材清单最后（图片、音频之后）
  const guided = buildScriptVideoDelivery(card, assets, {
    provider: 'jimeng', model: 'jimeng-seedance-2.5', promptMode: 'reference-guide', duration: 12, blackVideoReference: true,
  })
  assert.equal(guided.videos.length, 1)
  assert.equal(guided.videos[0].key, SCRIPT_VIDEO_BLACK_REFERENCE_KEY)
  assert.ok(guided.prompt.includes(scriptVideoBlackReferenceNote('@视频1')))
  assert.ok(guided.prompt.indexOf('@图片2') < guided.prompt.indexOf('@音频1'))
  assert.ok(guided.prompt.indexOf('@音频1') < guided.prompt.indexOf('@视频1'))

  // Jimeng 全局槽位展示编号：2图 + 1视频 + 1音频 => 视频3、音频4
  const jimengShown = formatJimengScriptPrompt(guided.prompt, 2, 1, 1)
  assert.match(jimengShown, /@视频3 为纯黑占位视频/u)
  assert.match(jimengShown, /@音频4 是 侍卫 的配音音色参考/u)

  // LibTV 节点绑定：@视频1 与 @音频1 各自绑定对应节点
  const libtvBound = bindLibTVPrompt(guided.prompt, [
    { kind: 'image', key: 'img-1' }, { kind: 'image', key: 'img-2' },
    { kind: 'video', key: 'vid-black' }, { kind: 'audio', key: 'aud-1' },
  ])
  assert.ok(libtvBound.includes('@视频1{{Node vid-black}}'))
  assert.ok(libtvBound.includes('@音频1{{Node aud-1}}'))

  // 纯文生视频（无图无音）在 reference-guide 下不出现“请同时参考以上素材”
  const textOnly = buildScriptVideoDelivery({
    duration: 12, assetIds: [], shots: [{ duration: 12 }], prompt: '镜头 01（0–12秒）\n画面与动作：晨雾漫过山谷。',
  }, [], { provider: 'aicost', model: 'seedance2.5-720p', promptMode: 'reference-guide', duration: 12, blackVideoReference: true })
  assert.ok(textOnly.prompt.startsWith(`参考素材：\n${scriptVideoBlackReferenceNote('@视频1')}`))
  assert.doesNotMatch(textOnly.prompt, /请同时参考以上素材/u)

  // 手改最终提示词：5s 下编辑后切到 12s 自动补入；12s 下保存后切回 5s 或关闭开关时自动清除且无错误警告
  const editAt5s = normalizeScriptVideoFinalPromptEdit({
    text: '参考素材：\n@图片1 是 北城门 的场景布局参考图。\n@图片2 是 侍卫 的人物造型参考图。\n@音频1 是 侍卫 的配音音色参考，只参考音色，不照搬音频中的内容。\n\n画面与动作：侍卫守在北城门。',
    references: [
      { tag: '@图片1', key: 'image:scene', name: '北城门' },
      { tag: '@图片2', key: 'image:actor', name: '侍卫' },
      { tag: '@音频1', key: 'audio:actor', name: '侍卫' },
    ],
  })!
  const promotedTo12s = buildScriptVideoDelivery({ ...card, finalPromptEdit: editAt5s }, assets, {
    provider: 'aicost', model: 'seedance2.5-720p', promptMode: 'reference-guide', duration: 12, blackVideoReference: true,
  })
  assert.equal(promotedTo12s.videos.length, 1)
  assert.ok(promotedTo12s.prompt.includes(scriptVideoBlackReferenceNote('@视频1')))

  // 在即梦展示编号（@视频3）下保存编辑，回退为关闭/短时长时无残余行且无报错警告
  const editWithJimengVideo = normalizeScriptVideoFinalPromptEdit({
    text: jimengShown,
    references: [
      { tag: '@图片1', key: 'image:scene', name: '北城门' },
      { tag: '@图片2', key: 'image:actor', name: '侍卫' },
      { tag: '@视频3', key: SCRIPT_VIDEO_BLACK_REFERENCE_KEY, name: SCRIPT_VIDEO_BLACK_REFERENCE_NAME },
      { tag: '@音频4', key: 'audio:actor', name: '侍卫' },
    ],
  })!
  const keptAt12s = buildScriptVideoDelivery({ ...card, finalPromptEdit: editWithJimengVideo }, assets, {
    provider: 'jimeng', model: 'jimeng-seedance-2.5', promptMode: 'reference-guide', duration: 12, blackVideoReference: true,
  })
  assert.ok(keptAt12s.prompt.includes('@视频1 为纯黑占位视频'))
  assert.ok(keptAt12s.prompt.includes('@音频1 是 侍卫'))
  assert.equal(keptAt12s.warnings, undefined)

  const turnedOff = buildScriptVideoDelivery({ ...card, finalPromptEdit: editWithJimengVideo }, assets, {
    provider: 'jimeng', model: 'jimeng-seedance-2.5', promptMode: 'reference-guide', duration: 5, blackVideoReference: false,
  })
  assert.equal(turnedOff.videos.length, 0)
  assert.doesNotMatch(turnedOff.prompt, /纯黑占位视频|@视频\d/u)
  assert.equal(turnedOff.warnings, undefined)
  assert.equal(stripScriptVideoBlackReferenceLines(`参考素材：\n${scriptVideoBlackReferenceNote('@视频1')}\n\n镜头01`), '镜头01')

  // inline 模式手改提示词保留风格前缀在最前
  const stylePreset = { id: 'custom' as const, name: '暖色调', prefix: '暖色调\n\n暖色电影光线，禁止字幕。' }
  const inlineEdited = buildScriptVideoDelivery({
    ...card,
    finalPromptEdit: { text: '暖色电影光线，禁止字幕。\n\n镜头01：侍卫巡逻。', references: [] },
  }, assets, {
    provider: 'aicost', model: 'seedance2.5-720p', promptMode: 'inline', stylePreset, duration: 12, blackVideoReference: true,
  })
  assert.ok(inlineEdited.prompt.startsWith('暖色电影光线，禁止字幕。\n\n' + scriptVideoBlackReferenceNote('@视频1')))

  // 即梦 Seedance 2.0 Mini 满 12 项素材（9图+3音）时自动退让黑视频，避免超限阻塞
  const nineImages = Array.from({ length: 9 }, (_, i) => ({
    id: `img-${i + 1}`, name: `角色${i + 1}`, kind: 'character', image: `/static/uploads/r${i + 1}.png`,
    ...(i < 3 ? { voiceAudio: { url: `/static/uploads/v${i + 1}.wav`, name: `音${i + 1}.wav` } } : {}),
  }))
  const fullCard = {
    duration: 12,
    assetIds: nineImages.map(a => a.id),
    shots: [{ duration: 12, dialogue: '角色1：“一。”角色2：“二。”角色3：“三。”', visualAssetIds: nineImages.map(a => a.id), speakerAssetIds: ['img-1', 'img-2', 'img-3'] }],
    prompt: `镜头 01（0–12秒）\n画面与动作：${nineImages.map(a => '@' + a.name).join('、')}在场。\n对白／音效：@角色1：“一。”@角色2：“二。”@角色3：“三。”`,
  }
  const quotaSafe = buildScriptVideoDelivery(fullCard, nineImages, {
    provider: 'jimeng', model: 'jimeng-seedance-2.0-mini', promptMode: 'reference-guide', duration: 12, blackVideoReference: true,
  })
  assert.equal(quotaSafe.videos.length, 0)
  assert.ok(quotaSafe.warnings?.includes(SCRIPT_VIDEO_BLACK_REFERENCE_QUOTA_WARNING))
})

test('剧本转视频端到端预览与提交：AICost、火山方舟、即梦 CLI 正确携带黑视频，传统 /tasks 不注入', async t => {
  const priorMode = getVideoPromptMode()
  const priorBlack = getBlackVideoOver10sEnabled()
  t.after(() => {
    setVideoPromptMode(priorMode)
    setBlackVideoOver10sEnabled(priorBlack)
    delete process.env.PUBLIC_BASE_URL
  })
  setVideoPromptMode('reference-guide')
  setBlackVideoOver10sEnabled(true)

  const assets = [
    { id: 'scene', name: '北城门', kind: 'scene', image: '/static/uploads/scene.png' },
    { id: 'actor', name: '侍卫', kind: 'character', image: '/static/uploads/actor.png',
      voiceAudio: { url: '/static/uploads/voice.wav', name: '侍卫.wav' } },
  ]
  const card12s = {
    id: 'card-12s', duration: 12, assetIds: ['scene', 'actor'],
    shots: [{ duration: 12, dialogue: '侍卫：“开门！”', visualAssetIds: ['scene', 'actor'], speakerAssetIds: ['actor'] }],
    prompt: '场景：@北城门\n镜头 01（0–12秒）\n画面与动作：@侍卫在@北城门前挥手。\n对白／音效：@侍卫：“开门！”',
  }
  const card10s = {
    ...card12s, id: 'card-10s', duration: 10,
    shots: [{ ...card12s.shots[0], duration: 10 }],
    prompt: card12s.prompt.replace('0–12秒', '0–10秒'),
  }

  // 1. AICost Seedance 2.5: 12s 自动附带黑视频；10s 不附带；关闭开关后 12s 也不附带
  const aicostInput = {
    projectId: 'p1', episodeId: 'e1', card: card12s, assets,
    configId: aicostConfigId, model: 'seedance2.5-ae-480p', aspectRatio: '16:9', resolution: '480p',
  }
  const preview12 = await previewScriptVideoPrompt({ ...aicostInput, selection: aicostInput })
  assert.equal(preview12.videos?.length, 1)
  assert.equal(preview12.videos?.[0].tag, '@视频1')
  assert.equal(preview12.videos?.[0].url, SCRIPT_VIDEO_BLACK_REFERENCE_URL)
  assert.ok(preview12.prompt.includes(scriptVideoBlackReferenceNote('@视频1')))

  const preview10 = await previewScriptVideoPrompt({ ...aicostInput, card: card10s, selection: aicostInput })
  assert.equal(preview10.videos, undefined)
  assert.doesNotMatch(preview10.prompt, /纯黑占位视频/u)

  // 手动覆盖时长：12s 卡覆写为 10s 不附带；10s 卡覆写为 11s 自动附带
  const override10 = await previewScriptVideoPrompt({ ...aicostInput, duration: 10, selection: aicostInput })
  assert.equal(override10.videos, undefined)
  const override11 = await previewScriptVideoPrompt({ ...aicostInput, card: card10s, duration: 11, selection: aicostInput })
  assert.equal(override11.videos?.length, 1)

  const submitted12 = await startScriptVideoGeneration(aicostInput)
  const done12 = await waitForTask(submitted12.taskId)
  assert.equal(done12.status, 'completed', done12.errorMsg || undefined)
  const sentAicost = aicostSubmissions.at(-1) as Record<string, any>
  assert.ok(!(sentAicost instanceof FormData))
  assert.deepEqual(sentAicost.videos, [`data:video/mp4;base64,${SCRIPT_VIDEO_BLACK_REFERENCE_BYTES.toString('base64')}`])
  assert.equal(sentAicost.prompt, preview12.prompt)
  const { editableBody: _editableBody, ...previewSnapshot } = preview12
  assert.deepEqual(getScriptVideoSubmissionPrompt(submitted12.taskId, assets, submitted12.referenceNames), {
    ...previewSnapshot, source: 'submitted',
  })

  // 关闭全局开关：12s 预览与提交都不附带黑视频
  setBlackVideoOver10sEnabled(false)
  const previewOff = await previewScriptVideoPrompt({ ...aicostInput, selection: aicostInput })
  assert.equal(previewOff.videos, undefined)
  assert.doesNotMatch(previewOff.prompt, /纯黑占位视频/u)
  const submittedOff = await startScriptVideoGeneration(aicostInput)
  await waitForTask(submittedOff.taskId)
  const sentOff = aicostSubmissions.at(-1) as Record<string, any>
  assert.equal(sentOff.videos, undefined)

  // 2. 火山方舟 Seedance 2.5：无 PUBLIC_BASE_URL 时提示且不阻断；有 PUBLIC_BASE_URL 时附带公网黑视频 URL
  setBlackVideoOver10sEnabled(true)
  const volcInput = {
    projectId: 'p1', episodeId: 'e1', card: card12s, assets,
    configId: volcConfigId, model: 'doubao-seedance-2-5-260628', aspectRatio: '16:9', resolution: '720p',
  }
  delete process.env.PUBLIC_BASE_URL
  const volcNoPublic = await previewScriptVideoPrompt({ ...volcInput, selection: volcInput })
  assert.equal(volcNoPublic.videos, undefined)
  assert.ok(volcNoPublic.warnings?.includes(SCRIPT_VIDEO_BLACK_REFERENCE_MISSING_PUBLIC_BASE_WARNING))

  process.env.PUBLIC_BASE_URL = 'https://media.example.test'
  const volcPreview = await previewScriptVideoPrompt({ ...volcInput, selection: volcInput })
  assert.equal(volcPreview.videos?.length, 1)
  const volcSubmitted = await startScriptVideoGeneration(volcInput)
  const volcDone = await waitForTask(volcSubmitted.taskId)
  assert.equal(volcDone.status, 'completed', volcDone.errorMsg || undefined)
  const sentVolc = volcSubmissions.at(-1)
  assert.deepEqual(
    sentVolc.content.filter((item: any) => item.type === 'video_url'),
    [{ type: 'video_url', video_url: { url: `https://media.example.test${SCRIPT_VIDEO_BLACK_REFERENCE_URL}` }, role: 'reference_video' }],
  )

  // 3. 续接首帧（无其他素材）在 >10s 启用黑视频时自动切为 reference 模式，不触发 first_frame 冲突
  const tailVideoPath = path.join(root, 'static/videos/prev-12s.mp4')
  await fs.mkdir(path.dirname(tailVideoPath), { recursive: true })
  execFileSync(ffmpegBin, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=1', '-c:v', 'libx264', tailVideoPath])
  const continuationOnly = await previewScriptVideoPrompt({
    projectId: 'p1', episodeId: 'e1',
    card: { id: 'cont-12s', duration: 12, assetIds: [], shots: [{ duration: 12 }], prompt: '镜头 01（0–12秒）\n画面与动作：镜头缓推。' },
    assets: [],
    selection: { configId: volcConfigId, model: 'doubao-seedance-2-5-260628', aspectRatio: '16:9', resolution: '720p' },
    continuationSource: { previousCardId: 'prev', videoUrl: '/static/videos/prev-12s.mp4' },
  })
  assert.equal(continuationOnly.firstFrame, undefined)
  assert.equal(continuationOnly.images.length, 1)
  assert.equal(continuationOnly.videos?.length, 1)

  // 4. 即梦 CLI Seedance 2.5：展示 @视频3 / @音频4，底层上传 seedance-black-ref-2s.mp4 并正确绑定资源
  const uploaded: Array<{ kind: string; file: string; name: string; id: string }> = []
  let createdPrompt = ''
  t.mock.method(childProcess, 'execFile', (_binary: string, args: string[], _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    const command = args.slice(3, 5).join(' ')
    const flag = (name: string) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
    const ok = (data: unknown) => queueMicrotask(() => callback(null, JSON.stringify({ ok: true, data }), ''))
    if (command === 'space current') ok({ userId: 'u-black', kind: 'personal' })
    else if (command === 'canvas create') ok({ project: { projectId: flag('project-id') } })
    else if (command === 'resource upload') {
      const item = { kind: flag('type')!, file: path.basename(flag('file')!), name: flag('name')!, id: flag('resource-id')! }
      uploaded.push(item)
      ok({ resourceId: item.id, mediaType: item.kind })
    } else if (command === 'model list' || command === 'model ls') ok({ items: [{ model: 'seedance_2.5', displayName: 'Seedance 2.5' }] })
    else if (command === 'node create') {
      createdPrompt = flag('prompt')!
      ok({ node: { nodeId: 'node-black-12s' } })
    } else if (command === 'node show') {
      ok({ nodes: [{ result: 'FOUND', node: {
        nodeId: 'node-black-12s', type: 'video', generation: {
          mode: 'm2v', model: 'seedance_2.5', prompt: createdPrompt, ratio: '16:9', resolution: '720P',
          durationSeconds: 12, outputCount: 1,
          references: uploaded.map(item => ({ kind: 'resource', type: item.kind, id: item.id })),
        },
      } }] })
    } else {
      assert.fail('Unexpected Jimeng CLI command: ' + command)
    }
    return Object.assign(new EventEmitter(), { stdin: { end() {} }, kill() { return true } })
  })
  syncBuiltinESMExports()
  try {
    const jimengInput = {
      projectId: 'p1', episodeId: 'e1', card: card12s, assets,
      configId: jimengConfigId, model: 'jimeng-seedance-2.5', aspectRatio: '16:9', resolution: '720p',
      allowJimeng: true, videoCliAccountId: 'default',
    }
    const jimengPreview = await previewScriptVideoPrompt({ ...jimengInput, selection: jimengInput })
    assert.deepEqual(jimengPreview.videos?.map(v => [v.index, v.tag, v.name]), [[3, '@视频3', SCRIPT_VIDEO_BLACK_REFERENCE_NAME]])
    assert.deepEqual(jimengPreview.audios.map(a => [a.index, a.tag]), [[4, '@音频4']])
    assert.ok(jimengPreview.prompt.includes(scriptVideoBlackReferenceNote('@视频3')))

    const jimengSubmitted = await startScriptVideoGeneration(jimengInput, {
      signal: new AbortController().signal,
      onTaskCreated(taskId) {
        db.update(schema.sysTask).set({ status: 'canceled' }).where(eq(schema.sysTask.id, taskId)).run()
      },
    })
    assert.deepEqual(uploaded.map(u => [u.kind, u.name, u.file]), [
      ['image', '图片1', 'scene.png'],
      ['image', '图片2', 'actor.png'],
      ['video', '视频3', 'seedance-black-ref-2s.mp4'],
      ['audio', '音频4', 'voice.wav'],
    ])
    assert.ok(createdPrompt.includes(`{{res:${uploaded[2].id}}} 为纯黑占位视频`))
    assert.ok(createdPrompt.includes(`{{res:${uploaded[3].id}}} 是 侍卫 的配音音色参考`))
    const { editableBody: _jimengEditableBody, ...jimengPreviewSnapshot } = jimengPreview
    assert.deepEqual(getScriptVideoSubmissionPrompt(jimengSubmitted.taskId, assets, jimengSubmitted.referenceNames), {
      ...jimengPreviewSnapshot, source: 'submitted',
    })
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }

  // 5. 传统分镜直接调用 generateVideo（非剧本转视频）：不自动注入黑视频
  const beforeLegacy = aicostSubmissions.length
  const legacyTaskId = await generateVideo({
    configId: aicostConfigId, model: 'seedance2.5-ae-480p', prompt: '传统分镜直出 15 秒。',
    duration: 15, aspectRatio: '16:9', resolution: '480p', referenceImageUrls: ['/static/uploads/actor.png'],
  })
  await waitForTask(legacyTaskId)
  assert.equal(aicostSubmissions.length, beforeLegacy + 1)
  const legacySent = aicostSubmissions.at(-1)!
  if (legacySent instanceof FormData) {
    assert.equal(legacySent.getAll('videos').length, 0)
    assert.equal(legacySent.get('prompt'), '传统分镜直出 15 秒。')
  } else {
    assert.equal(legacySent.videos, undefined)
    assert.equal(legacySent.prompt, '传统分镜直出 15 秒。')
  }
})
