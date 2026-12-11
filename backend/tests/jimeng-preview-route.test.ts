import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '@hono/node-server'
import { eq } from 'drizzle-orm'
import type { ScriptVideoCard, ScriptVideoProduction } from '../src/services/script-video-types.js'

const fakeCli = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const folder = process.env.DREAMINA_CANVAS_STATE_DIR;
const args = process.argv.slice(5);
const command = args.slice(0, 2).join(' ');
const flag = name => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const ok = data => console.log(JSON.stringify({ ok: true, data }));
const subject = { userId: '123', kind: 'personal' };
const nodeFile = path.join(folder, 'node.json');
fs.appendFileSync(path.join(folder, 'commands.jsonl'), JSON.stringify({ command, args }) + '\n');
switch (command) {
  case 'auth status': ok({ loggedIn: true }); break;
  case 'auth account': ok({ userId: '123', displayName: 'Fixture', availableCredits: '120' }); break;
  case 'space current': ok(subject); break;
  case 'canvas create': ok({ project: { projectId: flag('project-id') } }); break;
  case 'model ls': ok({ items: [{ model: 'seedance_2.5', displayName: 'Seedance 2.5' }] }); break;
  case 'node create': {
    const node = {
      nodeId: 'video-node', type: 'video', generation: {
        model: flag('model'), mode: flag('mode'), prompt: flag('prompt'), outputCount: Number(flag('count')),
        durationSeconds: Number(flag('duration')), ratio: flag('ratio'), resolution: flag('resolution'),
      },
    };
    fs.writeFileSync(nodeFile, JSON.stringify(node));
    ok({ node });
    break;
  }
  case 'node show': ok({ nodes: [{ nodeId: 'video-node', result: 'FOUND', node: JSON.parse(fs.readFileSync(nodeFile)) }] }); break;
  case 'node quote': ok({ consumptionSubject: subject, totalMaxCredits: 22, items: [{ nodeId: 'video-node', maxCredits: 22 }], confirmable: true, draftVersion: 1 }); break;
  case 'node confirm': ok({ consumptionSubject: subject, creditCeiling: Number(flag('credit-ceiling')), creditConfirmationToken: 'fixture-only' }); break;
  case 'node run': ok({ items: [{ nodeId: 'video-node', submitId: flag('submit-id'), state: 'ACCEPTED' }] }); break;
  case 'operation status': ok(fs.existsSync(path.join(folder, 'operation.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'operation.json'))) : { state: 'succeeded', resources: [{ resourceId: 'video-output', state: 'succeeded' }] }); break;
  case 'resource get': ok({ resourceId: 'video-output', type: 'video', status: 'succeeded', video: { durationSeconds: JSON.parse(fs.readFileSync(nodeFile)).generation.durationSeconds } }); break;
  case 'resource download': {
    const video = Buffer.from('0000000c667479706d703432', 'hex');
    fs.writeFileSync(flag('output'), video);
    ok({ resourceId: 'video-output', size: video.length, sha256: createHash('sha256').update(video).digest('hex') });
    break;
  }
  default: throw new Error('unexpected command: ' + command);
}
`

const script = '场景：静物台\n清晨阳光从右侧缓慢移过木桌，玻璃杯的影子轻轻移动。'
const production: ScriptVideoProduction = {
  coreRhythm: '光影平缓移动，连续完成。', visualSpecs: '16:9，720P，清晨自然光。', shotRhythm: '固定镜头。',
  dialogueRules: '无对白。', interfaceRules: '无界面。', costumeRules: '无人出镜。', sceneAndCamera: '木桌近景固定机位。',
  soundAndEditing: '室内环境底噪，完整保留固定镜头。', continuityReview: '无需与其他段落承接。', characters: [],
}
const card: ScriptVideoCard = {
  id: 'test-card', title: '静物台光影', duration: 4, summary: '静物台玻璃杯的影子随晨光移动。', assetIds: [], combat: false,
  opening: '晨光落在木桌右侧，透明玻璃杯立于桌中央。', scene: '静物台｜清晨', characters: '无人出镜。',
  independentGeneration: '固定近景观察晨光下的玻璃杯。', ending: '杯影落至桌面中部。', status: 'draft', version: 1,
  shots: [{ id: 'test-shot', duration: 4, camera: '近景固定机位，平视桌面。', action: '木桌中央的透明玻璃杯保持静止，右侧柔和晨光略微移动。', dialogue: '无对白。微弱的室内环境音。' }],
  prompt: '',
}

test('script-to-video authorizes Jimeng once and restores an overnight task using the saved submission ID', {
  skip: process.platform === 'win32' ? 'The fixture uses an executable shebang.' : false,
  timeout: 12_000,
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-jimeng-preview-'))
  const binary = path.join(root, 'fake-dreamina-canvas')
  const storage = path.join(root, 'static')
  const environment = {
    NODE_ENV: 'test', SQLITE_PATH: path.join(root, 'test.sqlite3'), HUOBAO_DATA_DIR: root, STORAGE_PATH: storage,
    VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'accounts'),
    MYSQL_AUTO_IMPORT: 'false', DREAMINA_CANVAS_STATE_DIR: root, JIMENG_CLI_BIN: binary,
    FFMPEG_BIN: path.join(root, 'ffmpeg-not-needed'),
  }
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]))
  Object.assign(process.env, environment)
  let server: ReturnType<typeof serve> | undefined
  let closeDatabase: (() => void) | undefined
  t.after(async () => {
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()))
    closeDatabase?.()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(root, { force: true, recursive: true })
  })
  await fs.writeFile(binary, fakeCli, { mode: 0o700 })
  const log = path.join(root, 'commands.jsonl')
  await fs.writeFile(log, '')
  const { db, dbPath, schema } = await import('../src/db/index.js')
  assert.equal(dbPath, environment.SQLITE_PATH)
  closeDatabase = () => db.$client.close()
  const { isGenerationTaskActive, resumeRecoverableVideoTask, recoverVideoTask } = await import('../src/services/generation.js')
  const { runWithAccessContext } = await import('../src/services/user-access.js')
  const admin = { username: 'admin', isAdmin: true, enforce: true, groups: [], groupIds: new Set<string>() }
  const { default: routes } = await import('../src/routes/script-video.js')
  const { renderScriptVideoPrompt } = await import('../src/services/script-video-format.js')
  server = serve({ fetch: routes.fetch, hostname: '127.0.0.1', port: 0, overrideGlobalObjects: false })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const headers = { 'Content-Type': 'application/json', 'X-Script-Video-Session': randomUUID() }

  async function request(endpoint: string, method = 'GET', body?: unknown) {
    const response = await fetch(`${base}${endpoint}`, { method, headers, body: JSON.stringify(body) })
    return { status: response.status, payload: await response.json() }
  }
  async function commands() {
    const text = await fs.readFile(log, 'utf8')
    return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { command: string; args: string[] })
  }
  const isMoneyCommand = (entry: { command: string }) => entry.command === 'node confirm' || entry.command === 'node run'
  const timestamp = new Date().toISOString()
  db.insert(schema.appSettings).values({ key: 'video_black_reference_over_10s', value: 'false', updatedAt: timestamp }).run()
  const config = db.insert(schema.aiServiceConfigs).values({ createdAt: timestamp, updatedAt: timestamp, serviceType: 'video',
    provider: 'jimeng', name: 'Fake CLI', baseUrl: '', apiKey: '', model: '["jimeng-seedance-2.5"]' }).returning().get()
  const created = await request('/projects', 'POST', { title: 'Fixture' })
  assert.equal(created.status, 201, created.payload.message)
  const project = created.payload.data
  const episode = project.episodes[0]
  const projectUrl = `/projects/${project.id}`
  const episodeUrl = `${projectUrl}/episodes/${episode.id}`
  assert.equal((await request(`${episodeUrl}/lock`, 'POST')).status, 200)
  Object.assign(episode, { script, confirmedScript: script, confirmed: true, outlineConfirmed: true, production,
    cards: [{ ...card, prompt: renderScriptVideoPrompt(card, [], production) }] })
  const saved = await request(projectUrl, 'PUT', { project, expectedRevision: project.revision })
  assert.equal(saved.status, 200, saved.payload.message)
  const videoUrl = `${episodeUrl}/cards/${card.id}/video`
  const body = { model: 'jimeng-seedance-2.5', configId: config.id, expectedCardVersion: card.version, resolution: '720p', aspectRatio: '16:9', duration: 12 }
  const preview = await request(`${episodeUrl}/final-prompt`, 'POST', { ...body, cardId: card.id, cardVersion: card.version })
  assert.equal(preview.status, 200, preview.payload.message)
  assert.match(preview.payload.data.prompt, /总时长：12秒/u)
  assert.match(preview.payload.data.prompt, /镜头\s*01（0-12秒）/u)

  const unauthorized = await routes.request(videoUrl, { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal(unauthorized.status, 403)
  const obsolete = await fetch(`${base}${videoUrl}/quote`, { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal(obsolete.status, 404)
  const stale = await request(videoUrl, 'POST', { ...body, expectedCardVersion: card.version + 1 })
  assert.equal(stale.status, 409)
  assert.equal((await commands()).length, 0)
  assert.equal(db.select().from(schema.sysTask).all().length, 0)

  const started = await request(videoUrl, 'POST', body)
  assert.equal(started.status, 201, started.payload.message)
  const draftedVideo = JSON.parse(await fs.readFile(path.join(root, 'node.json'), 'utf8'))
  assert.equal(draftedVideo.generation.durationSeconds, 12)
  assert.equal(draftedVideo.generation.prompt, preview.payload.data.prompt)
  const taskUrl = `${projectUrl}/video/${started.payload.data.taskId}`
  const deadline = Date.now() + 6_000
  let result = await request(taskUrl)
  while (result.payload.data?.status === 'processing' && Date.now() < deadline) {
    await delay(20)
    result = await request(taskUrl)
  }
  assert.equal(result.payload.data?.status, 'completed', result.payload.data?.error || result.payload.message)
  const localVideo = result.payload.data.videoUrl as string
  assert.match(localVideo, /^\/?static\/videos\/jimeng-[a-f\d-]{36}\.mp4$/u)
  const updatedEpisode = (await request(projectUrl)).payload.data.episodes[0]
  const updated = updatedEpisode.cards[0]
  assert.equal(updated.status, 'ready')
  assert.equal(updated.videoUrl, localVideo)
  assert.equal(updated.duration, 4)
  assert.equal(updated.shots[0].duration, 4)
  assert.equal(updatedEpisode.tasks.find((task: { taskId: number }) => task.taskId === started.payload.data.taskId).duration, 12)
  assert.equal((await fs.readFile(path.join(root, localVideo.replace(/^\//, '')))).toString('hex'), '0000000c667479706d703432')

  assert.equal(db.select().from(schema.sysTask).all().length, 1)
  const countBeforeRecovery = (await commands()).length
  const taskId = started.payload.data.taskId
  const overnight = new Date(Date.now() - 12 * 60 * 60_000).toISOString()
  const staleTask = db.update(schema.sysTask).set({
    status: 'failed', stage: 'polling', errorCode: 'poll_timeout', errorMsg: '即梦任务等待超时',
    updatedAt: overnight, localPath: null, completedAt: null,
  }).where(eq(schema.sysTask.id, taskId)).returning().get()!
  const original = JSON.parse(staleTask.params!).jimeng
  assert.equal(original.submitId, staleTask.taskId)
  await fs.unlink(path.join(root, localVideo.replace(/^\//, '')))
  assert.equal((await resumeRecoverableVideoTask(staleTask)).status, 'failed', 'a timed-out task must remain visible until explicitly queried')
  await runWithAccessContext(admin, () => recoverVideoTask(taskId))
  const recoveryDeadline = Date.now() + 4_000
  while (isGenerationTaskActive(taskId) && Date.now() < recoveryDeadline) await delay(20)
  assert.equal(isGenerationTaskActive(taskId), false)
  const restored = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, taskId)).get()!
  assert.equal(restored.status, 'completed', restored.errorMsg || '')
  assert.equal(restored.taskId, original.submitId)
  assert.equal(restored.localPath, localVideo.replace(/^\//, ''))
  assert.equal((await fs.readFile(path.join(root, restored.localPath!))).toString('hex'), '0000000c667479706d703432')
  const calls = await commands()
  const recoveryCalls = calls.slice(countBeforeRecovery)
  assert.deepEqual(recoveryCalls.map(entry => entry.command), ['operation status', 'resource get', 'resource download'])
  assert.deepEqual(recoveryCalls[0].args, ['operation', 'status', `--project-id=${original.projectId}`, '--', original.submitId])
  assert.equal(calls.filter(entry => entry.command === 'node quote').length, 1)
  assert.ok(!calls.some(entry => entry.command === 'auth account'))
  const paid = calls.filter(isMoneyCommand)
  assert.deepEqual(paid.map(entry => entry.command), ['node confirm', 'node run'])
  assert.ok(paid[0].args.includes('--credit-ceiling=22'))

  // The provider can report an unknown operation with its only output explicitly failed.
  // Exercise actual submission, polling, script status synchronization and task board.
  await fs.writeFile(path.join(root, 'operation.json'), JSON.stringify({ state: 'unknown', resources: [
    { state: 'failed', serviceCode: 22001, message: '音频审核失败' },
  ] }))
  const current = (await request(projectUrl)).payload.data.episodes[0].cards[0]
  const failingStart = await request(videoUrl, 'POST', { ...body, expectedCardVersion: current.version })
  assert.equal(failingStart.status, 201, failingStart.payload.message)
  const failedId = failingStart.payload.data.taskId as number
  const failedUrl = `${projectUrl}/video/${failedId}`
  const failedDeadline = Date.now() + 4_000
  let failedStatus = await request(failedUrl)
  while (failedStatus.payload.data?.status === 'processing' && Date.now() < failedDeadline) {
    await delay(20)
    failedStatus = await request(failedUrl)
  }
  assert.equal(failedStatus.payload.data.status, 'failed')
  assert.equal(failedStatus.payload.data.code, 'VIDEO_FAILED')
  assert.match(failedStatus.payload.data.error, /音频审核失败/u)
  const persisted = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, failedId)).get()!
  assert.equal(persisted.status, 'failed')
  assert.equal(persisted.errorCode, 'generation_failed')
  assert.match(persisted.errorMsg!, /音频审核失败/u)
  const episodeAfterFailure = (await request(projectUrl)).payload.data.episodes[0]
  assert.equal(episodeAfterFailure.tasks.find((task: { taskId: number }) => task.taskId === failedId)?.status, 'failed')
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const { buildActiveTasksBoard } = await import('../src/services/active-tasks-board.js')
  const boardStore = new ScriptVideoStore()
  try {
    const board = await buildActiveTasksBoard(admin, boardStore)
    assert.ok(!board.items.some(item => item.id === `sys-${failedId}`))
    assert.ok(board.historyItems.some(item => item.id === `sys-hist-${failedId}` && !item.ok))
  } finally { await boardStore.close() }
  const finalCommands = await commands()
  assert.equal(finalCommands.filter(entry => entry.command === 'node run').length, 2, 'status checks must never resubmit')

  // An old task receives one bounded original-submission check and remains recoverable
  // when its result is still unknown, without sleeping for the real 50-minute budget.
  await fs.writeFile(path.join(root, 'operation.json'), JSON.stringify({ state: 'unknown', resources: [] }))
  const oldTask = db.insert(schema.sysTask).values({
    type: 'video', provider: 'jimeng', configId: persisted.configId, configBaseUrl: persisted.configBaseUrl, model: persisted.model,
    status: 'failed', stage: 'polling', errorCode: 'poll_timeout', errorMsg: '等待结果',
    taskId: persisted.taskId, params: persisted.params, createdAt: overnight, updatedAt: overnight,
  }).returning().get()
  await runWithAccessContext(admin, () => recoverVideoTask(oldTask.id))
  const oldDeadline = Date.now() + 4_000
  while (isGenerationTaskActive(oldTask.id) && Date.now() < oldDeadline) await delay(20)
  assert.equal(isGenerationTaskActive(oldTask.id), false)
  const unconfirmed = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, oldTask.id)).get()!
  assert.equal(unconfirmed.status, 'failed')
  assert.equal(unconfirmed.errorCode, 'poll_timeout')
  assert.equal(unconfirmed.taskId, persisted.taskId)
  assert.equal(JSON.parse(unconfirmed.params!).jimeng.submitId, persisted.taskId)
  const { getScriptVideoGeneration } = await import('../src/services/script-video-generation.js')
  const unknownStatus = await getScriptVideoGeneration(oldTask.id)
  assert.equal(unknownStatus.status, 'failed')
  assert.equal(unknownStatus.canRecover, true)
  assert.equal(unknownStatus.code, 'SUBMISSION_UNKNOWN')
  assert.equal((await resumeRecoverableVideoTask(unconfirmed)).status, 'failed')
  assert.equal((await commands()).filter(entry => entry.command === 'node run').length, 2)
})
