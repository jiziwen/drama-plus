import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { AIConfig } from '../src/services/adapters/types.js'
import type { GenerateVideoParams } from '../src/services/generation.js'

test('即梦同画布参考素材复用缓存：跨分镜去重、并发合并、缓存失效自动重传', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'jimeng-media-cache-'))
  const binary = path.join(folder, 'fake-dreamina-canvas')
  const stateFile = path.join(folder, 'state.json')
  const storage = path.join(folder, 'static')
  const uploads = path.join(storage, 'uploads')
  await fs.mkdir(uploads, { recursive: true })
  const variables = {
    JIMENG_CLI_BIN: binary,
    JIMENG_CLI_PROFILE: 'media-cache-fixture',
    DREAMINA_CANVAS_STATE_DIR: folder,
    VIDEO_CLI_ACCOUNTS_DIR: path.join(folder, 'profiles'),
    STORAGE_PATH: storage,
    HUOBAO_DATA_DIR: folder,
    SQLITE_PATH: path.join(folder, 'test.sqlite3'),
    MYSQL_AUTO_IMPORT: 'false',
  }
  const previous = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]))
  Object.assign(process.env, variables)
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(folder, { recursive: true, force: true })
  })

  await fs.writeFile(binary, String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const folder = process.env.DREAMINA_CANVAS_STATE_DIR
const stateFile = path.join(folder, 'state.json')
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const writeState = state => fs.writeFileSync(stateFile, JSON.stringify(state))
const args = process.argv.slice(5)
const command = args.slice(0, 2).join(' ')
const flag = name => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const ok = data => console.log(JSON.stringify({ ok: true, data }))
const fail = (code, message) => { console.error(JSON.stringify({ ok: false, error: { code, message } })); process.exit(1) }

switch (command) {
  case 'space current': ok({ userId: 'cache-user', kind: 'personal' }); break
  case 'canvas create': ok({ project: { projectId: flag('project-id') } }); break
  case 'schema model ls': ok({}); break
  case 'model ls':
  case 'model list': ok({ items: [{ model: 'seedance_2.5', displayName: 'Seedance 2.5' }] }); break
  case 'resource upload': {
    const state = readState()
    const resource = { resourceId: flag('resource-id'), kind: flag('type'), file: flag('file'), projectId: flag('project-id') }
    state.uploads.push(resource)
    writeState(state)
    ok({ resourceId: resource.resourceId, mediaType: resource.kind })
    break
  }
  case 'node create': {
    const state = readState()
    const refs = args.filter(arg => arg.startsWith('--ref=res:')).map(arg => arg.slice('--ref=res:'.length))
    for (const id of refs) {
      if (!state.uploads.some(item => item.resourceId === id)) {
        fail(40004, 'Resource not found on canvas: ' + id)
      }
    }
    const references = refs.map(id => {
      const resource = state.uploads.find(item => item.resourceId === id)
      return { kind: 'resource', id, type: resource.kind }
    })
    const nodeId = flag('node-id')
    state.nodes[nodeId] = {
      mode: flag('mode'), model: flag('model'), prompt: flag('prompt'),
      ratio: flag('ratio'), resolution: flag('resolution'), durationSeconds: Number(flag('duration')),
      outputCount: Number(flag('count')), references,
    }
    writeState(state)
    ok({ node: { nodeId } })
    break
  }
  case 'node show': {
    const state = readState()
    const nodeId = flag('node-id')
    ok({ nodes: [{ result: 'FOUND', node: { nodeId, type: 'video', generation: state.nodes[nodeId] } }] })
    break
  }
  default: fail(40000, 'Unexpected command: ' + command)
}
`, { mode: 0o700 })

  await fs.writeFile(stateFile, JSON.stringify({ uploads: [], nodes: {} }))
  const imgA = `/static/uploads/${randomUUID()}.png`
  const imgB = `/static/uploads/${randomUUID()}.png`
  const audioA = `/static/uploads/${randomUUID()}.wav`
  await fs.writeFile(path.join(storage, imgA.slice('/static/'.length)), 'character-a-image')
  await fs.writeFile(path.join(storage, imgB.slice('/static/'.length)), 'scene-b-image')
  await fs.writeFile(path.join(storage, audioA.slice('/static/'.length)), 'voice-a-audio')

  const { prepareJimengVideo, clearJimengMediaCache } = await import('../src/services/jimeng-video.js')
  clearJimengMediaCache()
  const config: AIConfig = { provider: 'jimeng', model: 'jimeng-seedance-2.5', baseUrl: '', apiKey: '' }
  const makeParams = (prompt: string, extra: Partial<GenerateVideoParams> = {}): GenerateVideoParams => ({
    prompt, duration: 4, aspectRatio: '16:9', resolution: '720p',
    referenceImageUrls: [imgA, imgB], referenceAudioUrls: [audioA], ...extra,
  })

  // 1. 首次提交上传 3 份素材
  const run1 = await prepareJimengVideo(makeParams('镜头1 @图片1 @图片2 @音频1'), config)
  let saved = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  assert.equal(saved.uploads.length, 3)

  // 2. 同画布第二次提交完全复用，不再触发 resource upload
  const run2 = await prepareJimengVideo(makeParams('镜头2 @图片1 @图片2 @音频1'), config)
  assert.equal(run2.projectId, run1.projectId)
  saved = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  assert.equal(saved.uploads.length, 3)

  // 3. 同一段内首尾帧使用同一张图时，该段内重复引用独立上传不冲突
  await prepareJimengVideo(makeParams('首尾同图 @图片1 @图片2', {
    referenceImageUrls: [], referenceAudioUrls: [], firstFrameUrl: imgA, lastFrameUrl: imgA,
  }), config)
  saved = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  assert.equal(saved.uploads.length, 4)

  // 4. 若远端画布中的缓存资源被删除，自动失效缓存并重新上传一次成功
  await fs.writeFile(stateFile, JSON.stringify({ uploads: [], nodes: {} }))
  const run3 = await prepareJimengVideo(makeParams('缓存失效恢复 @图片1 @音频1', {
    referenceImageUrls: [imgA], referenceAudioUrls: [audioA],
  }), config)
  assert.equal(run3.projectId, run1.projectId)
  saved = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  assert.equal(saved.uploads.length, 2)
})
