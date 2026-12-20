import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { serve } from '@hono/node-server'

const root = await mkdtemp(path.join(os.tmpdir(), 'script-video-voice-'))
process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.HUOBAO_DATA_DIR = root
process.env.MYSQL_AUTO_IMPORT = 'false'
process.env.DREAMINA_CANVAS_STATE_DIR = root
process.env.VIDEO_CLI_ACCOUNTS_DIR = path.join(root, 'accounts')
process.env.JIMENG_CLI_BIN = path.join(root, 'fake-dreamina-canvas')
process.env.LIBTV_CLI_BIN = path.join(root, 'fake-libtv')
const { ffmpegPath: ffmpeg, ffprobePath: ffprobe } = await import('../src/utils/ffmpeg.js')

const source = path.join(root, 'sound.mp4'), silent = path.join(root, 'silent.mp4')
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:size=32x32:rate=2', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '3', '-c:v', 'mpeg4', '-c:a', 'aac', source])
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:size=32x32:rate=2', '-t', '1', '-c:v', 'mpeg4', silent])
const sound = await readFile(source)
await writeFile(process.env.LIBTV_CLI_BIN, String.raw`#!/usr/bin/env node
if (process.argv[2] !== 'model' || process.argv[3] !== 'star-video2-mini') process.exit(1);
console.log(JSON.stringify({modelKey:'star-video2-mini',modality:'video',schema:{modelKey:'star-video2-mini',properties:{resolution:{enum:['480p','720p']},duration:{min:4,max:15,step:1},enableSound:{enum:['on','off']}},config:{generateTypes:{text:1}},rules:[{forModeTypes:['text2video'],require:['prompt']}]}}));
`, { mode: 0o700 })
await writeFile(process.env.JIMENG_CLI_BIN, String.raw`#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), {randomUUID,createHash} = require('node:crypto');
const root = process.env.DREAMINA_CANVAS_STATE_DIR, args = process.argv.slice(5), cmd = args.slice(0,2).join(' ');
const file = name => path.join(root, name), flag = name => args.find(x => x.startsWith('--'+name+'='))?.slice(name.length+3);
const ok = data => console.log(JSON.stringify({ok:true,data}));
fs.appendFileSync(file('calls.jsonl'),JSON.stringify({cmd,args})+'\n');
const subject={kind:'personal',userId:'123'};
switch(cmd) {
case 'auth status': ok({loggedIn:true}); break;
case 'auth account': ok({userId:'123',availableCredits:fs.existsSync(file('no-balance'))?0:2}); break;
case 'space current': ok(subject); break;
case 'canvas create': ok({project:{projectId:flag('project-id')}}); break;
case 'model ls': ok({query:'ls',matchKind:'none',matches:[]}); break;
case 'model list': ok({items:[...(!fs.existsSync(file('no-mini'))?[{model:'seedance_2.0_mini',displayName:'Seedance 2.0 mini'}]:[]),{model:'seedance_2.5',displayName:'Seedance 2.5'}]}); break;
case 'node create': {
  const nodeId='node_'+randomUUID(), gen={model:flag('model'),mode:flag('mode'),prompt:flag('prompt'),durationSeconds:Number(flag('duration')),ratio:flag('ratio'),resolution:flag('resolution'),outputCount:Number(flag('count')),references:[]};
  fs.writeFileSync(file(nodeId+'.json'),JSON.stringify({nodeId,type:'video',generation:gen}));ok({node:{nodeId}});break;
}
case 'node show': {const node=JSON.parse(fs.readFileSync(file(flag('node-id')+'.json'),'utf8'));ok({nodes:[{result:'FOUND',node}]});break;}
case 'node quote': {
  const price=fs.existsSync(file('expensive'))?5:0;
  ok({consumptionSubject:subject,items:[{nodeId:flag('node-id'),maxCredits:price}],totalMaxCredits:price,confirmable:true,draftVersion:1});break;
}
case 'node confirm': ok({consumptionSubject:subject,creditCeiling:0,creditConfirmationToken:'fixture-token'});break;
case 'node run': {
  const node=JSON.parse(fs.readFileSync(file(flag('node-id')+'.json'),'utf8'));
  const submit=flag('submit-id');fs.writeFileSync(file(submit+'.json'),JSON.stringify({silent:node.generation.prompt.includes('无音轨测试')}));
  const finish=()=>ok({items:[{nodeId:flag('node-id'),submitId:submit,state:'ACCEPTED'}]});
  if(fs.existsSync(file('hold'))) {const timer=setInterval(()=>{if(!fs.existsSync(file('hold'))){clearInterval(timer);finish()}},20)} else finish();break;
}
case 'operation status': {const submit=args.at(-1),record=JSON.parse(fs.readFileSync(file(submit+'.json'),'utf8'));ok({state:'succeeded',resources:[{resourceId:record.silent?'resource_silent':'resource_sound',state:'succeeded'}]});break;}
case 'resource get': ok({resourceId:args.at(-1),type:'video',status:'succeeded',video:{durationSeconds:3}});break;
case 'resource download': {const id=args.at(-1),source=file(id==='resource_silent'?'silent.mp4':'sound.mp4'),buf=fs.readFileSync(source);fs.writeFileSync(flag('output'),buf);ok({resourceId:id,size:buf.length,sha256:createHash('sha256').update(buf).digest('hex')});break;}
default: console.error(JSON.stringify({ok:false,error:{code:2,message:'unsupported fixture command'}}));process.exitCode=2;
}
`, { mode: 0o700 })

const { db, schema } = await import('../src/db/index.js')
const { default: routes, scriptVideoStore: store } = await import('../src/routes/script-video.js')
const model = 'jimeng-seedance-2.0-mini'
const now = new Date().toISOString()
const configId = db.insert(schema.aiServiceConfigs).values({ serviceType: 'video', provider: 'jimeng',
  name: '即梦测试账号', baseUrl: '', apiKey: '', model: JSON.stringify(['jimeng-seedance-2.5']),
  videoCliAccountId: 'default', isActive: true, createdAt: now, updatedAt: now }).returning().get().id
const project = await store.create('声音测试')
project.assets.push(...['success', 'silent', 'manual', 'saved'].map(id => ({ id, name: id, kind: 'character' as const, image: '/static/uploads/character.png' })))
await store.update(project.id, project, project.revision)
await store.mutateAssets(project.id, assets => ({ assets: assets.map(asset => {
  if (asset.id === 'saved') return { ...asset, voiceDescription: { text: '温暖自然的声线', sourceLabel: '第 1 集' } }
  if (asset.id === 'success') return { ...asset, voiceDescription: { text: '沉稳声音', sourceLabel: '第 2 集' } }
  if (asset.id === 'manual') return { ...asset, voiceDescription: { text: '原有声线', sourceLabel: '第 3 集' } }
  return asset
}), result: undefined }))
const server = serve({ fetch: routes.fetch, hostname: '127.0.0.1', port: 0, overrideGlobalObjects: false })
await once(server, 'listening')
const address = server.address()
assert.ok(address && typeof address !== 'string')
const origin = `http://127.0.0.1:${address.port}`

after(async () => {
  await rm(path.join(root, 'hold'), { force: true })
  await new Promise<void>(resolve => server.close(() => resolve()))
  await store.close()
  db.$client.close()
  await rm(root, { recursive: true, force: true })
})

const request = (asset: string, description = '沉稳声音', override: Record<string, unknown> = {}) => fetch(
  `${origin}/projects/${project.id}/assets/${asset}/voice-generation`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ configId, model, description, ...override }),
  },
)
async function jobs() {
  const response = await fetch(`${origin}/projects/${project.id}/assets/voice-generations`)
  assert.equal(response.status, 200)
  return (await response.json() as any).data as any[]
}
async function waitForJob(id: number) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const found = (await jobs()).find(job => job.id === id)
    if (found && found.status !== 'processing') return found
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`voice task ${id} did not finish`)
}
async function calls() {
  return (await readFile(path.join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)) as { cmd: string; args: string[] }[]
}

test('offers the current official mini model even if the saved config only lists 2.5', async () => {
  const response = await fetch(`${origin}/projects/${project.id}/assets/voice-generation-models`)
  assert.equal(response.status, 200)
  const result = (await response.json() as any).data
  assert.ok(result.options.some((option: any) => option.configId === configId && option.model === model), 'mini must be selectable from the saved 2.5-only configuration')
  const before = (await calls()).length
  const repeat = await fetch(`${origin}/projects/${project.id}/assets/voice-generation-models`)
  assert.deepEqual((await repeat.json() as any).data, result)
  assert.equal((await calls()).length, before)
})

test('offers LibTV mini after Jimeng, even when the LibTV config has higher priority', async () => {
  const libtvId = db.insert(schema.aiServiceConfigs).values({ serviceType: 'video', provider: 'libtv', name: 'LibTV',
    baseUrl: '', apiKey: '', model: JSON.stringify(['star-video2.5']), videoCliAccountId: 'default', isActive: true, priority: 100,
    createdAt: now, updatedAt: now }).returning().get().id
  try {
    const response = await fetch(`${origin}/projects/${project.id}/assets/voice-generation-models`)
    assert.equal(response.status, 200)
    const result = (await response.json() as any).data
    assert.deepEqual(result.options.map(({ configId, model, resolution }: any) => [configId, model, resolution]), [
      [configId, model, '720p'],
      [libtvId, 'star-video2-mini', '720p'],
    ])
  } finally {
    const { eq } = await import('drizzle-orm')
    db.delete(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, libtvId)).run()
  }
})

test('private endpoints reject cross-origin requests', async () => {
  const headers = { Origin: 'https://other.example.test', 'Sec-Fetch-Site': 'cross-site' }
  assert.equal((await fetch(`${origin}/projects/${project.id}/assets/voice-generation-models`, { headers })).status, 403)
  assert.equal((await fetch(`${origin}/projects/${project.id}/assets/success/voice-generation`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ configId, model, description: '普通', dialogue: '你好' }),
  })).status, 403)
})

async function batch(assetIds: string[], token?: string) {
  return fetch(`${origin}/projects/${project.id}/assets/voice-batch`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, assetIds }),
  })
}
async function sharedWork() {
  const response = await fetch(`${origin}/projects/${project.id}/assets/voice-work`)
  assert.equal(response.status, 200)
  return (await response.json() as any).data
}

test('两端同时确认只接收一次，排队时拦截单条、描述和过期令牌，不调用付费渠道', async () => {
  const before = (await calls()).length
  const replies = await Promise.all([batch(['saved', 'saved']), batch(['saved'])])
  const results = await Promise.all(replies.map(async r => (await r.json() as any).data))
  assert.equal(results.flatMap(r => r.assetIds).length, 1)
  const { token } = results.find(r => r.assetIds.length)
  assert.deepEqual(await sharedWork(), [{ assetId: 'saved', state: 'queued' }])
  assert.equal((await request('saved')).status, 409)
  const description = await fetch(`${origin}/projects/${project.id}/assets/saved/voice-description`, {
    method: 'POST', body: JSON.stringify({ force: true }),
  })
  assert.equal(description.status, 409)
  assert.equal((await batch(['saved', 'manual'], token)).status, 200)
  assert.equal((await sharedWork()).length, 1)
  assert.equal((await batch([], token)).status, 200)
  assert.deepEqual(await sharedWork(), [])
  assert.equal((await request('saved', '旧页面', { batchToken: token, batchMissingOnly: true })).status, 409)
  assert.equal((await calls()).length, before)
})

test('automatic voice-description endpoint returns saved description without starting video generation', async () => {
  const before = (await calls()).length
  const response = await fetch(`${origin}/projects/${project.id}/assets/saved/voice-description`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json() as any).data, { text: '温暖自然的声线', sourceLabel: '第 1 集' })
  assert.equal((await calls()).length, before)
})

test('older clients saving a project without descriptions preserve server-owned values', async () => {
  const oldClientProject = await store.get(project.id)
  for (const asset of oldClientProject.assets) delete asset.voiceDescription
  const response = await fetch(`${origin}/projects/${project.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: oldClientProject, expectedRevision: oldClientProject.revision }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.deepEqual((await store.summary(project.id)).assets.find(asset => asset.id === 'saved')?.voiceDescription,
    { text: '温暖自然的声线', sourceLabel: '第 1 集' })
})

test('does not submit when the selected account no longer lists mini', async () => {
  const url = `${origin}/projects/${project.id}/assets/voice-generation-models`
  assert.equal((await (await fetch(url)).json() as any).data.options[0].model, model)
  await writeFile(path.join(root, 'no-mini'), '')
  try {
    // 提交时即使预览已有缓存，也要核对当前目录并更新随后的预览。
    const response = await request('success')
    assert.equal(response.status, 400)
    assert.match(await response.text(), /未提供 Seedance 2.0 Mini/)
    assert.deepEqual((await (await fetch(url)).json() as any).data.options, [])
    assert.ok(!(await calls()).some(call => call.cmd === 'node create'))
  } finally { await rm(path.join(root, 'no-mini'), { force: true }) }
})

test('generates a character voice using the exact mini model and prevents duplicate jobs', async t => {
  await writeFile(path.join(root, 'hold'), '')
  t.after(() => rm(path.join(root, 'hold'), { force: true }))
  const claim = (await (await batch(['success'])).json() as any).data
  const response = await request('success', '沉稳声音', { batchToken: claim.token, batchMissingOnly: true })
  assert.equal(response.status, 201, await response.clone().text())
  const { id } = (await response.json() as any).data
  assert.deepEqual((await store.summary(project.id)).assets.find(asset => asset.id === 'success')?.voiceDescription,
    { text: '沉稳声音', sourceLabel: '第 2 集' })
  assert.equal((await jobs()).find(job => job.id === id)?.status, 'processing')
  assert.equal((await batch([], claim.token)).status, 200)
  assert.deepEqual(await sharedWork(), [{ assetId: 'success', state: 'processing', taskId: id }])
  assert.equal((await request('success')).status, 409)
  await rm(path.join(root, 'hold'))
  const job = await waitForJob(id)
  assert.equal(job.status, 'completed', job.error)
  assert.deepEqual(await sharedWork(), [])
  assert.equal((await request('success', '旧页面', { expectedAudio: null })).status, 409)
  assert.match(job.videoUrl, /^\/static\/videos\/jimeng-[\da-f-]+\.mp4$/)
  assert.deepEqual(await readFile(path.join(root, job.videoUrl.slice(1))), sound)
  const created = (await calls()).filter(call => call.cmd === 'node create')
  assert.equal(created.length, 1)
  assert.ok(created[0].args.includes('--model=seedance_2.0_mini'))
  assert.ok(created[0].args.includes('--resolution=720P'))
  assert.ok(created[0].args.includes('--duration=5'))
  const prompt = created[0].args.find(value => value.startsWith('--prompt='))?.slice('--prompt='.length)
  assert.equal(prompt, '沉稳声音', '必须只把输入框中的声音描述发送给即梦')
  const asset = (await store.summary(project.id)).assets.find(item => item.id === 'success')!
  assert.deepEqual(asset.voiceAudio, job.voiceAudio)
  const mp3 = path.join(root, asset.voiceAudio!.url.replace(/^\//, ''))
  assert.ok((await stat(mp3)).size > 0)
  const probe = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', mp3], { encoding: 'utf8' }))
  assert.equal(probe.streams[0].codec_name, 'mp3')
})

test('rejects invalid model or selection without dispatching', async () => {
  const before = (await calls()).length
  assert.equal((await request('success', '普通', { model: 'jimeng-seedance-2.5' })).status, 400)
  assert.equal((await request('success', '普通', { configId: 999999 })).status, 400)
  assert.equal((await request('absent')).status, 404)
  assert.equal((await calls()).length, before)
})

test('missing audio fails without setting an asset voice', async () => {
  const response = await request('silent', '无音轨测试')
  assert.equal(response.status, 201, await response.clone().text())
  const { id } = (await response.json() as any).data
  const job = await waitForJob(id)
  assert.equal(job.status, 'failed')
  assert.match(job.videoUrl, /^\/static\/videos\/jimeng-[\da-f-]+\.mp4$/)
  assert.match(job.error, /没有音频轨道/)
  assert.equal((await store.summary(project.id)).assets.find(item => item.id === 'silent')?.voiceAudio, undefined)
})

test('manual voice change made while generation runs is preserved', async t => {
  await writeFile(path.join(root, 'hold'), '')
  t.after(() => rm(path.join(root, 'hold'), { force: true }))
  const response = await request('manual')
  assert.equal(response.status, 201, await response.clone().text())
  const { id } = (await response.json() as any).data
  assert.deepEqual((await store.summary(project.id)).assets.find(asset => asset.id === 'manual')?.voiceDescription,
    { text: '沉稳声音', sourceLabel: '手动编辑' })
  const manual = { url: '/static/uploads/manual.mp3', name: 'manual.mp3', mimeType: 'audio/mpeg' as const }
  await mkdir(path.join(root, 'static/uploads'), { recursive: true })
  await store.mutateAssets(project.id, assets => ({ assets: assets.map(asset => asset.id === 'manual' ? { ...asset, voiceAudio: manual } : asset), result: undefined }))
  await rm(path.join(root, 'hold'))
  const job = await waitForJob(id)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /声音已更改/)
  assert.deepEqual((await store.summary(project.id)).assets.find(item => item.id === 'manual')?.voiceAudio, manual)
})

test('one generated voice serves every outfit of an age and a child may have a separate voice', async t => {
  const before = (await calls()).filter(call => call.cmd === 'node run').length
  const adult = { id: randomUUID(), key: '阿宁:adult', character: '阿宁', ageStage: 'adult', clues: [], conflicts: [] }
  const child = { ...adult, id: randomUUID(), key: '阿宁:child', ageStage: 'child' }
  const uncertain = { ...adult, id: randomUUID(), key: '阿宁:unknown', ageStage: 'unknown', ageConflict: ['child', 'adult'] }
  const conflict = { ...adult, id: randomUUID(), key: '阿乔:adult', character: '阿乔', conflicts: ['低沉', '尖细'].map(value => ({
    facet: 'register', value, source: 'explicit', evidence: [{ title: '甲', quote: `阿乔声音${value}` }],
  })) }
  const ids = ['daily', 'formal', 'child', 'cloak', 'conflicting']
  await store.mutateAssets(project.id, assets => ({ assets: [...assets,
    ...[adult, adult, child, uncertain, conflict].map((voiceProfile, index) => ({
      id: ids[index], name: ids[index], kind: 'character', image: '/static/uploads/character.png', voiceProfile,
      ...(index < 2 && { voiceDescription: { text: '低沉清晰', sourceLabel: '剧本提取' } }),
    })),
  ], result: undefined }))

  const claim = (await (await batch(['daily', 'formal'])).json() as any).data
  assert.deepEqual(claim.assetIds, ['daily'])
  assert.equal((await request('formal')).status, 409)
  assert.equal((await batch([], claim.token)).status, 200)
  // Unrestricted voice generation: conflicting/age-uncertain/already-generated/already-voiced assets can all generate freely
  const conflictingSubmit = await request('conflicting', '沙哑浑厚')
  assert.equal(conflictingSubmit.status, 201, await conflictingSubmit.clone().text())
  const conflictingDone = await waitForJob((await conflictingSubmit.json() as any).data.id)
  assert.equal(conflictingDone.status, 'completed', conflictingDone.error)

  await writeFile(path.join(root, 'hold'), '')
  t.after(() => rm(path.join(root, 'hold'), { force: true }))
  const submissions = await Promise.all([request('daily', '低沉清晰'), request('formal', '低沉清晰')])
  assert.deepEqual(submissions.map(response => response.status).sort(), [201, 409], await Promise.all(submissions.map(response => response.clone().text())).then(String))
  const { id } = (await submissions.find(response => response.status === 201)!.json() as any).data
  assert.equal((await sharedWork()).find((item: any) => item.profileId === adult.id)?.taskId, id)
  assert.deepEqual((await (await batch(['formal', 'daily'])).json() as any).data.assetIds, [])
  assert.deepEqual((await jobs()).filter(job => job.id === id).map(job => job.assetId).sort(), ['daily', 'formal'])
  await rm(path.join(root, 'hold'))
  const completed = await waitForJob(id)
  assert.equal(completed.status, 'completed', completed.error)
  let assets = (await store.summary(project.id)).assets
  for (const target of assets.filter(asset => ['daily', 'formal'].includes(asset.id))) {
    assert.deepEqual(target.voiceAudio, completed.voiceAudio)
    assert.deepEqual(target.voiceDescription, { text: '低沉清晰', sourceLabel: '剧本提取' })
    assert.equal(target.voiceProfile.generatedOutputId, completed.voiceAudio.url.split('/').at(-1).split('.')[0])
  }
  // Already-generated profile can be regenerated without 409 restriction
  const regen = await request('formal', '低沉清晰重录')
  assert.equal(regen.status, 201, await regen.clone().text())
  const regenCompleted = await waitForJob((await regen.json() as any).data.id)
  assert.equal(regenCompleted.status, 'completed', regenCompleted.error)
  assert.notEqual(regenCompleted.voiceAudio.url, completed.voiceAudio.url)

  const ageUrl = `${origin}/projects/${project.id}/assets/cloak/voice-age`
  const confirmed = await fetch(ageUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ageStage: 'adult' }) })
  assert.equal(confirmed.status, 200, await confirmed.clone().text())
  const resolved = (await store.summary(project.id)).assets.find(asset => asset.id === 'cloak')!
  assert.equal(resolved.voiceProfile.id, adult.id)
  assert.deepEqual(resolved.voiceAudio, regenCompleted.voiceAudio)

  const childRequest = await request('child', '稚嫩轻快')
  assert.equal(childRequest.status, 201, await childRequest.clone().text())
  const childResult = await waitForJob((await childRequest.json() as any).data.id)
  assert.equal(childResult.status, 'completed', childResult.error)
  assert.notEqual(childResult.voiceAudio.url, regenCompleted.voiceAudio.url)
  const active = await store.get(project.id)
  const editUrl = `${origin}/projects/${project.id}/episodes/${active.episodes[0].id}/assets/daily/voice`
  const remove = (expected: unknown) => fetch(editUrl, { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ field: 'voiceAudio', expected, value: null }),
  })
  assert.equal((await remove(null)).status, 409)
  assert.equal((await remove(regenCompleted.voiceAudio)).status, 200)
  assets = (await store.summary(project.id)).assets
  assert.equal(assets.find(asset => asset.id === 'formal')!.voiceAudio, undefined)
  assert.deepEqual(assets.find(asset => asset.id === 'child')!.voiceAudio, childResult.voiceAudio)
  // After removing audio, generating again for the profile is also allowed
  const regenAfterRemove = await request('formal', '低沉清晰三录')
  assert.equal(regenAfterRemove.status, 201, await regenAfterRemove.clone().text())
  const regenAfterRemoveDone = await waitForJob((await regenAfterRemove.json() as any).data.id)
  assert.equal(regenAfterRemoveDone.status, 'completed', regenAfterRemoveDone.error)
  const recorded = await calls()
  assert.equal(recorded.filter(call => call.cmd === 'node run').length, before + 5)
  const prompts = recorded.filter(call => call.cmd === 'node create').slice(-5)
    .map(call => call.args.find(argument => argument.startsWith('--prompt='))?.slice('--prompt='.length))
  assert.deepEqual(prompts, ['沙哑浑厚', '低沉清晰', '低沉清晰重录', '稚嫩轻快', '低沉清晰三录'])
})

test('creature assets support voice description generation, voice generation, voice updates, and speaker audio delivery', async () => {
  await store.mutateAssets(project.id, assets => ({ assets: [
    ...assets,
    { id: 'monster', name: '黑山老妖', kind: 'creature', image: '/static/uploads/monster.png' },
  ], result: undefined }))
  const { generateScriptVideoVoiceDescription } = await import('../src/services/script-video-voice-description.js')
  const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
  const fullProject = await store.get(project.id)
  const monster = fullProject.assets.find(item => item.id === 'monster')!
  const generatedDesc = await generateScriptVideoVoiceDescription(fullProject, monster, {
    runner: async () => '{"tag":"怪兽音，沙哑，浑厚（苍老魔音）"}',
  })
  assert.match(generatedDesc.text, /黑山老妖：【怪兽音，沙哑，浑厚（苍老魔音）】：“把场地清出来/)
  await store.saveCharacterVoiceDescription(project.id, 'monster', generatedDesc)

  const submit = await request('monster', generatedDesc.text)
  assert.equal(submit.status, 201, await submit.clone().text())
  const done = await waitForJob((await submit.json() as any).data.id)
  assert.equal(done.status, 'completed', done.error)
  const latest = (await store.summary(project.id)).assets.find(item => item.id === 'monster')!
  assert.ok(latest.voiceAudio?.url)

  const delivery = buildScriptVideoDelivery(
    {
      id: 'card-creature',
      title: '黑山老妖现身',
      duration: 6,
      summary: '黑山老妖发声',
      assetIds: ['monster'],
      combat: false,
      shots: [{ id: 's1', duration: 6, camera: '中景', action: '@黑山老妖 现身。', dialogue: '【配音指令】：@黑山老妖｜“何人敢闯黑山？”' }],
      prompt: '（0s—6s）\n动作：@黑山老妖 现身。\n【配音指令】：@黑山老妖｜“何人敢闯黑山？”',
      preservePromptFormat: true,
      status: 'draft',
      version: 1,
    },
    [latest],
    { provider: 'volcengine', model: 'doubao-seedance-2-5', promptMode: 'inline', preview: true },
  )
  assert.equal(delivery.voices.length, 1)
  assert.equal(delivery.voices[0]!.asset.voiceAudio?.url, latest.voiceAudio!.url)
  assert.match(delivery.prompt, /@音频1/u)
})

test('canceling an in-flight voice generation stops waiting without reporting a failure', async t => {
  await store.mutateAssets(project.id, assets => ({ assets: [
    ...assets,
    { id: 'cancelable', name: '待取消角色', kind: 'character', image: '/static/uploads/character.png' },
  ], result: undefined }))
  await writeFile(path.join(root, 'hold'), '')
  t.after(() => rm(path.join(root, 'hold'), { force: true }))
  const response = await request('cancelable')
  assert.equal(response.status, 201, await response.clone().text())
  const { id } = (await response.json() as any).data
  assert.ok((await jobs()).some(job => job.id === id && job.status === 'processing'))

  const cancelRes = await fetch(`${origin}/projects/${project.id}/assets/cancelable/voice-generation/cancel`, { method: 'POST' })
  assert.equal(cancelRes.status, 200, await cancelRes.clone().text())
  const cancelBody = (await cancelRes.json()) as { data: { canceled: boolean; canceledIds: number[] } }
  assert.equal(cancelBody.data.canceled, true)
  assert.ok(cancelBody.data.canceledIds.includes(id))
  const visible = await jobs()
  assert.equal(visible.some(job => job.assetId === 'cancelable'), false)
  // Release mock CLI hold and wait for background task cleanup before DB teardown.
  await rm(path.join(root, 'hold'), { force: true })
  const { isGenerationTaskActive } = await import('../src/services/generation.js')
  for (let i = 0; i < 100 && isGenerationTaskActive(id); i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal((await jobs()).some(job => job.assetId === 'cancelable'), false)
})

test('批量配音按账号扣除视频和准备中的任务，满额时不会创建草稿', async t => {
  const { voiceChannelCapacity } = await import('../src/services/generation.js')
  const { holdVideoCliSubmission } = await import('../src/services/video-cli-tasks.js')
  const { inArray } = await import('drizzle-orm')
  const rows = ['default','default','default','another'].map(videoCliAccountId => ({
    provider:'jimeng', type:'video', status:'processing', params:JSON.stringify({videoCliAccountId}), createdAt:now, updatedAt:now,
  }))
  const ids = db.insert(schema.sysTask).values(rows).returning({ id:schema.sysTask.id }).all().map(row=>row.id)
  const release = holdVideoCliSubmission('jimeng','default')
  t.after(() => {
    release()
    db.delete(schema.sysTask).where(inArray(schema.sysTask.id,ids)).run()
  })
  assert.deepEqual(voiceChannelCapacity('jimeng','default'),{limit:4,occupied:4})
  assert.equal(voiceChannelCapacity('jimeng','another').occupied,1)
  assert.equal(voiceChannelCapacity('libtv','default').occupied,0)
  const count = (await calls()).filter(c=>c.cmd==='node create').length
  const response = await request('saved','沉稳声音',{batchMissingOnly:true})
  assert.equal(response.status,409,await response.clone().text())
  assert.equal((await response.json() as any).errorCode,'VOICE_CHANNEL_BUSY')
  assert.equal((await calls()).filter(c=>c.cmd==='node create').length,count)
})

test('零积分渠道不可选，报价高于余额时不确认、不执行，允许改用其他账号', async t => {
  const flag = path.join(root,'no-balance')
  const price = path.join(root,'expensive')
  t.after(async () => { await rm(flag,{force:true}); await rm(price,{force:true}) })
  await writeFile(flag,'')
  const check = await fetch(`${origin}/projects/${project.id}/assets/voice-generation-models?channels=check`)
  const options = (await check.json() as any).data.options
  assert.equal(options.find((o:any)=>o.configId===configId)?.disabledReason,'积分不足')
  await rm(flag)
  await writeFile(price,'')
  const count = (await calls()).filter(c=>['node confirm','node run'].includes(c.cmd)).length
  const response = await request('saved','沉稳声音',{batchMissingOnly:true,accountId:'default'})
  assert.equal(response.status,201,await response.clone().text())
  const job = await waitForJob((await response.json() as any).data.id)
  assert.equal(job.status,'failed')
  assert.equal(job.creditFailure,'rejected')
  assert.equal((await calls()).filter(c=>['node confirm','node run'].includes(c.cmd)).length,count)
})
