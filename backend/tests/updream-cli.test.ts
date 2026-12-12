import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import './helpers/cli-node-fixtures.mjs'

test('Updream uses the documented CLI envelope and pins the original project for polling', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'updream-cli-test-'))
  const executable = path.join(root, 'mock-updream')
  const log = path.join(root, 'commands.jsonl')
  const storage = path.join(root, 'static')
  const savedEnv = Object.fromEntries(['UPDREAM_CLI_PATH', 'UPDREAM_PROJECT', 'UPDREAM_API_KEY', 'UPDREAM_BASE_URL', 'STORAGE_PATH']
    .map(key => [key, process.env[key]]))
  t.after(async () => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(path.join(storage, 'uploads'), { recursive: true })
  const firstFrame = path.join(storage, 'uploads', 'first.png')
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64')
  await writeFile(firstFrame, image)
  await writeFile(path.join(storage, 'uploads', 'voice.wav'), Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]))
  await writeFile(path.join(storage, 'uploads', 'motion.mp4'), Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom')]))
  const outside = path.join(root, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'image.png'), image)
  await symlink(outside, path.join(storage, 'uploads', 'outside'), 'junction')
  await writeFile(executable, String.raw`#!/usr/bin/env node
const args = process.argv.slice(2)
const auth = process.env.UPDREAM_API_KEY === 'sk-fixture-selected' ? 'selected'
  : process.env.UPDREAM_API_KEY === 'sk-fixture-host' ? 'host' : 'unexpected'
const base = process.env.UPDREAM_BASE_URL === 'https://www.updream.cn/api' ? 'official'
  : process.env.UPDREAM_BASE_URL === 'https://ambient-fixture.invalid/api' ? 'ambient' : 'unexpected'
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, auth, base }) + '\n')
const schema = 'updream.cli/v1'
const invocation = args[0] === '--project' ? args.slice(2) : args
const command = invocation.slice(0, 2).join(' ')
let data = {}
if (command === 'auth status') data = { user: { user_level: auth === 'selected' ? 0 : 1 } }
if (command === 'model get' && invocation[2] === 'sed2') data = { model: { min_tier: 'pro' } }
if (command === 'asset upload') data = { asset: { url: 'https://8.8.8.8/' + require('node:path').basename(invocation[2]) } }
if (command === 'generate video') data = { task_id: 'upstream-video-1', status: 'pending' }
if (command === 'task get') data = { status: 'completed', result_urls: ['https://8.8.8.8/output.mp4'] }
if (command === 'project list') {
  const page = Number(invocation[invocation.indexOf('--page') + 1]);
  data = { page, size: 1, total: 2, projects: [
    page === 1 ? { project_id: '1900000000000000001', name: ' 项目一 ', team_id: '' }
      : { project_id: '1900000000000000002', name: '项目二' },
  ] }
}
if (command === 'project create') {
  const name = invocation[2].slice('--name='.length);
  data = { project_id: name === '错误编号' ? 1900000000000000099 : '1900000000000000099', name };
  if (name === '嵌套返回') data = { code: 0, data: { project: data } };
}
if (command === 'model list') data = { type: 'video', code: 0, message: 'success', data: [
  { value: 'video-model', label: '演示视频模型' }, { value: 'another-video' },
  { value: 'video-model', label: '重复项' }, { model_name: 'not-a-model-list-entry' },
] }
if (command === 'model get' && ['bad-model', 'key-rejected', 'tier-rejected'].includes(invocation[2])) {
  const backend_code = { 'key-rejected': 'API_KEY_NOT_ALLOWED', 'tier-rejected': 'MODEL_LEVEL_INSUFFICIENT' }[invocation[2]]
  console.error('sensitive-provider-stderr')
  console.log(JSON.stringify({ schema, ok: false, error: { code: 'PERMISSION_DENIED', details: { backend_code }, message: 'sensitive-provider-message' } }))
  process.exitCode = 1
} else console.log(JSON.stringify({ schema, ok: true, data }))
`, { mode: 0o700 })
  Object.assign(process.env, {
    UPDREAM_CLI_PATH: executable, UPDREAM_PROJECT: '1900000000000000001', STORAGE_PATH: storage,
    UPDREAM_API_KEY: 'sk-fixture-host', UPDREAM_BASE_URL: 'https://ambient-fixture.invalid/api',
  })

  const { assertUpdreamVideoModelAccess, checkUpdreamConnection, createUpdreamProject, listUpdreamProjects, listUpdreamVideoModels, prepareUpdreamVideo, readUpdreamVideo,
    resolveUpdreamProject, submitUpdreamVideo, updreamAvailable, UpdreamCliError } = await import('../src/services/updream-cli.js')
  const key = 'sk-fixture-selected'
  const projectId = '1900000000000000001'
  assert.equal(updreamAvailable(), true)
  await checkUpdreamConnection('video-model')
  process.env.UPDREAM_PROJECT = '1900000000000000002'
  assert.equal(resolveUpdreamProject(), '1900000000000000002')
  assert.equal(resolveUpdreamProject(projectId), projectId)
  const input = { prompt: '--model is part of the prompt', firstFrameUrl: '/static/uploads/first.png', duration: 5, resolution: '720P', aspectRatio: '16:9' }
  const prepared = await prepareUpdreamVideo(input, 'video-model', undefined, key, projectId)
  assert.equal(prepared.project, projectId)
  assert.doesNotMatch(JSON.stringify(prepared), /sk-fixture/u)
  await assert.rejects(prepareUpdreamVideo({ ...input, firstFrameUrl: 'static/uploads/outside/image.png' }, 'video-model'), /首帧文件无法读取/u)
  const task = await submitUpdreamVideo(prepared, 'stable-attempt-1', key)
  assert.equal(task, 'upstream-video-1')
  assert.deepEqual(await readUpdreamVideo(task, prepared.project, key), { state: 'completed', url: 'https://8.8.8.8/output.mp4' })
  await assert.rejects(readUpdreamVideo(task, undefined as never, key), /项目 ID 无效/u)
  await assert.rejects(checkUpdreamConnection('bad-model'), (error: unknown) =>
    error instanceof UpdreamCliError && error.code === 'PERMISSION_DENIED' && !/sensitive-provider/u.test(error.message))

  const references = {
    prompt: '用 [@图片2] 的姿势说 [@音频1] 并采用 [@视频1] 的镜头运动', duration: 5, resolution: '720P', aspectRatio: '16:9',
    referenceImageUrls: ['https://8.8.8.8/remote.png', '/static/uploads/first.png'],
    referenceVideoUrls: ['/static/uploads/motion.mp4'], referenceAudioUrls: ['/static/uploads/voice.wav'],
  }
  const multimodal = await prepareUpdreamVideo(references, 'sed2', undefined, key)
  assert.equal(multimodal.generateType, 'ref2v')
  assert.equal(multimodal.firstFrameUrl, undefined)
  assert.deepEqual(multimodal.referenceImageUrls, ['https://8.8.8.8/remote.png', 'https://8.8.8.8/first.png'])
  await submitUpdreamVideo(multimodal, 'multi-attempt-1', key)
  const newer = await prepareUpdreamVideo({ prompt: '参考镜头', duration: 18, referenceVideoUrls: ['https://8.8.8.8/motion.mp4'] }, 'sed2-5', undefined, key)
  await submitUpdreamVideo(newer, 'multi-attempt-2', key)

  delete process.env.UPDREAM_PROJECT
  assert.equal(updreamAvailable(), true)
  await assert.rejects(prepareUpdreamVideo(input, 'video-model', undefined, key), (error: unknown) =>
    error instanceof UpdreamCliError && error.code === 'UPDREAM_PROJECT_REQUIRED' && /选择项目并保存/u.test(error.message))
  process.env.UPDREAM_CLI_PATH = path.join(root, 'missing-cli')
  assert.equal(updreamAvailable(), false)
  await assert.rejects(prepareUpdreamVideo(input, 'video-model', undefined, key, projectId), (error: unknown) =>
    error instanceof UpdreamCliError && error.code === 'UPDREAM_UNAVAILABLE')
  process.env.UPDREAM_CLI_PATH = executable
  assert.deepEqual(await createUpdreamProject('--use 测试项目', key), { id: '1900000000000000099', name: '--use 测试项目' })
  assert.deepEqual(await createUpdreamProject('嵌套返回', key), { id: '1900000000000000099', name: '嵌套返回' })
  await assert.rejects(createUpdreamProject('错误编号', key), (error: unknown) =>
    error instanceof UpdreamCliError && error.code === 'UPDREAM_INVALID_RESPONSE')
  await assert.rejects(createUpdreamProject('   ', key), /项目名称无效/u)
  assert.deepEqual(await listUpdreamProjects(key, '--use 测试项目'), [
    { id: projectId, name: '项目一' }, { id: '1900000000000000002', name: '项目二' },
  ])
  assert.deepEqual(await listUpdreamProjects(key), [
    { id: projectId, name: '项目一' }, { id: '1900000000000000002', name: '项目二' },
  ])
  await checkUpdreamConnection('video-model', key, projectId)
  assert.deepEqual(await listUpdreamVideoModels(key), [
    { id: 'video-model', name: '演示视频模型' }, { id: 'another-video', name: 'another-video' },
  ])
  await checkUpdreamConnection('video-model', key)
  assert.equal(process.env.UPDREAM_API_KEY, 'sk-fixture-host')
  assert.equal(process.env.UPDREAM_BASE_URL, 'https://ambient-fixture.invalid/api')

  const invocationLog = (await readFile(log, 'utf8')).trim()
  assert.doesNotMatch(invocationLog, /sk-fixture/u)
  const invocations = invocationLog.split('\n').map(line => JSON.parse(line) as { args: string[]; auth: string; base: string })
  const commands = invocations.map(run => run.args)
  const project = ['--project', '1900000000000000001']
  assert.deepEqual(commands.slice(0, 6), [
    [...project, 'auth', 'status'],
    [...project, 'project', 'get', project[1]],
    [...project, 'model', 'get', 'video-model', '--type', 'video'],
    [...project, 'asset', 'upload', await realpath(firstFrame), '--type', 'image', '--name', commands[3].at(-1)],
    [...project, 'generate', 'video', '--model', 'video-model', '--prompt=--model is part of the prompt',
      '--idempotency-key', 'stable-attempt-1', '--param', 'image=https://8.8.8.8/first.png', '--param', 'duration=5',
      '--param', 'resolution=720P', '--param', 'aspect_ratio=16:9'],
    [...project, 'task', 'get', task],
  ])
  assert.deepEqual(commands.slice(-3), [
    ['model', 'list', '--type', 'video'], ['auth', 'status'], ['model', 'get', 'video-model', '--type', 'video'],
  ])
  assert.deepEqual(commands.slice(-8, -3), [
    ['project', 'list', '--page', '1', '--size', '100'], ['project', 'list', '--page', '2', '--size', '100'],
    [...project, 'auth', 'status'], [...project, 'project', 'get', projectId], [...project, 'model', 'get', 'video-model', '--type', 'video'],
  ])
  assert.deepEqual(invocations.slice(0, 6).map(run => [run.auth, run.base]), [
    ['host', 'ambient'], ['host', 'ambient'], ['host', 'ambient'],
    ['selected', 'official'], ['selected', 'official'], ['selected', 'official'],
  ])
  assert.ok(invocations.slice(-3).every(run => run.auth === 'selected' && run.base === 'official'))
  const creates = invocations.filter(run => run.args.slice(0, 2).join(' ') === 'project create')
  assert.deepEqual(creates.map(run => run.args), ['--use 测试项目', '嵌套返回', '错误编号']
    .map(name => ['project', 'create', `--name=${name}`]))
  assert.ok(creates.every(run => run.auth === 'selected' && run.base === 'official'))
  assert.deepEqual(commands.slice(-10, -8), [
    ['project', 'list', '--page', '1', '--size', '100', '--search=--use 测试项目'],
    ['project', 'list', '--page', '2', '--size', '100', '--search=--use 测试项目'],
  ])

  const uploads = commands.filter(args => args.slice(2, 4).join(' ') === 'asset upload')
  assert.deepEqual(uploads.map(args => args[args.indexOf('--type') + 1]).sort(), ['audio', 'image', 'image', 'video'])
  const uploadNames = uploads.map(args => args[args.indexOf('--name') + 1])
  assert.equal(new Set(uploadNames).size, uploads.length)
  assert.ok(uploadNames.every(name => /^drama-plus-[a-f0-9-]+\.(png|wav|mp4)$/u.test(name)))
  const parameters = (idempotencyKey: string) => commands.find(args => args.includes(idempotencyKey))!
    .flatMap((arg, index, args) => arg === '--param' ? [args[index + 1]] : [])
  assert.deepEqual(parameters('multi-attempt-1'), [
    'generate_type=ref2v', 'ref_images=["https://8.8.8.8/remote.png","https://8.8.8.8/first.png"]',
    'ref_video=https://8.8.8.8/motion.mp4', 'audio_urls=["https://8.8.8.8/voice.wav"]',
    'duration=5', 'resolution=720p', 'aspect_ratio=16:9',
  ])
  assert.deepEqual(parameters('multi-attempt-2'), ['generate_type=ref2v', 'ref_videos=["https://8.8.8.8/motion.mp4"]', 'duration=18'])

  await assert.rejects(assertUpdreamVideoModelAccess('sed2', key), {
    code: 'MODEL_LEVEL_INSUFFICIENT', message: /sed2.*Pro.*Origin/u,
  })
  await assert.rejects(checkUpdreamConnection('sed2', key, projectId), { code: 'MODEL_LEVEL_INSUFFICIENT' })
  await assertUpdreamVideoModelAccess('sed2')
  await assert.rejects(assertUpdreamVideoModelAccess('key-rejected', key), {
    code: 'PERMISSION_DENIED', message: 'Updream 不允许使用 API Key 执行此操作',
  })
  await assert.rejects(assertUpdreamVideoModelAccess('tier-rejected', key), {
    code: 'PERMISSION_DENIED', message: 'Updream 当前账号的会员等级不足，无法使用所选模型',
  })
})

test('Updream Seedance models distinguish first frames from references and enforce their own limits', async () => {
  const { validateUpdreamVideo } = await import('../src/services/updream-cli.js')
  const prompt = '慢慢推近'
  const referenceImageUrls = Array.from({ length: 10 }, (_, i) => `static/${i}.png`)
  assert.equal(validateUpdreamVideo({ prompt }, 'sed2').generateType, 't2v')
  assert.equal(validateUpdreamVideo({ prompt, firstFrameUrl: 'static/a.png' }, 'sed2').generateType, 'i2v')
  assert.equal(validateUpdreamVideo({ prompt, referenceImageUrls: ['static/a.png'] }, 'sed2').generateType, 'ref2v')
  assert.throws(() => validateUpdreamVideo({ prompt, referenceImageUrls }, 'sed2'), /最多支持 9 张/u)
  assert.deepEqual(validateUpdreamVideo({ prompt, referenceImageUrls }, 'sed2-mini').referenceImageUrls, referenceImageUrls)
  assert.throws(() => validateUpdreamVideo({ prompt, duration: 16 }, 'sed2'), /4–15 秒/u)
  assert.throws(() => validateUpdreamVideo({ prompt, referenceAudioUrls: ['static/voice.wav'] }, 'sed2'), /需同时搭配图片或视频/u)
  assert.throws(() => validateUpdreamVideo({ prompt, firstFrameUrl: 'static/a.png', referenceImageUrls }, 'sed2'), /不能与多参素材混用/u)
  assert.throws(() => validateUpdreamVideo({ prompt, referenceImageUrls: [referenceImageUrls[0]], referenceAudioUrls: ['static/voice.png'] }, 'sed2'), /参考音频需为/u)
})

test('Updream validates its single first frame without accepting other reference media', async () => {
  const { validateUpdreamVideo } = await import('../src/services/updream-cli.js')
  assert.equal(validateUpdreamVideo({ prompt: '镜头推近', firstFrameUrl: '/static/uploads/first.png' }).firstFrameUrl, 'static/uploads/first.png')
  assert.throws(() => validateUpdreamVideo({ prompt: ' ' }), /有效的 Updream 视频提示词/u)
  assert.throws(() => validateUpdreamVideo({ prompt: '镜头推近', referenceImageUrls: ['static/a.png', 'static/b.png'] }), /只接受一张/u)
  for (const references of [
    { lastFrameUrl: 'static/end.png' }, { referenceAudioUrls: ['static/voice.mp3'] },
    { referenceVideoUrls: ['static/previous.mp4'] }, { referenceFileUrl: 'static/file.pdf' },
  ]) assert.throws(() => validateUpdreamVideo({ prompt: '镜头推近', ...references }), /不支持尾帧/u)
  for (const firstFrameUrl of ['static/../first.png', 'https://127.0.0.1/a.png', 'https://[::ffff:127.0.0.1]/a.png', 'https://user:password@example.com/a.png']) {
    assert.throws(() => validateUpdreamVideo({ prompt: '镜头推近', firstFrameUrl }), /首帧需为/u)
  }
})
