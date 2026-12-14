import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const start = source.indexOf('watch([selectedProjectId, loadingProjects]')
const end = source.indexOf('function pendingAudioEdits', start)
assert.ok(start >= 0 && end > start)
const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

test('restores an active voice job, refreshes the project on completion and stops polling', async () => {
  const calls = [], timers = [], results = [
    [{ id: 3, assetId: 'hero', status: 'processing' }],
    [{ id: 3, assetId: 'hero', status: 'completed' }],
  ]
  let watcher, cleanup
  const context = {
    selectedProjectId: { value: 'project' }, loadingProjects: {}, voiceJobs: { value: new Map() }, alive: true,
    watch: (_sources, callback) => { watcher = callback },
    scriptVideoRequest: async (...args) => { calls.push(args); return results.shift() },
    refreshProject: async (...args) => calls.push(['refresh', ...args]),
    setTimeout: callback => { timers.push(callback); return callback }, clearTimeout: () => {},
    AbortController, Map, Set, encodeURIComponent,
  }
  runInNewContext(`let wakeVoicePoll; ${script}`, context)
  watcher(['project', false], undefined, callback => { cleanup = callback })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(context.voiceJobs.value.get('hero').status, 'processing')
  assert.equal(timers.length, 1)
  timers.shift()()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(context.voiceJobs.value.get('hero').status, 'completed')
  assert.equal(calls.filter(call => call[0] === 'refresh').length, 1)
  assert.equal(timers.length, 0)
  cleanup()
})

test('a response from the previous project cannot update the newly selected project', async () => {
  let watcher, resolveRequest
  const context = {
    selectedProjectId: { value: 'old' }, loadingProjects: {}, voiceJobs: { value: new Map() }, alive: true,
    watch: (_sources, callback) => { watcher = callback },
    scriptVideoRequest: () => new Promise(resolve => { resolveRequest = resolve }),
    refreshProject: () => { throw new Error('must not refresh the old project') },
    setTimeout: () => { throw new Error('must not start another poll') }, clearTimeout: () => {},
    AbortController, Map, Set, encodeURIComponent,
  }
  runInNewContext(`let wakeVoicePoll; ${script}`, context)
  watcher(['old', false], undefined, () => {})
  context.selectedProjectId.value = 'new'
  resolveRequest([{ id: 3, assetId: 'hero', status: 'completed' }])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(context.voiceJobs.value.size, 0)
})

test('notifies once when a running job fails and keeps its failure reason on the card', async () => {
  const reason = '即梦：生成视频版权校验未通过（20115）'
  const old = {id: 2, assetId: 'guard', status: 'failed', error: '之前的失败'}
  const failed = {id: 3, assetId: 'hero', status: 'failed', error: reason}
  const linked = {...failed, assetId: 'hero-uniform'}
  const results = [
    [{...failed, status: 'processing'}, {...linked, status: 'processing'}, old],
    [failed, linked, old],
    [failed, linked, old],
  ]
  const timers = [], notifications = []
  let watcher
  const context = {
    selectedProjectId: {value: 'project'}, loadingProjects: {}, voiceJobs: {value: new Map()}, alive: true,
    currentProject: {value: {id: 'project', assets: [{id: 'hero', name: '守卫'}]}},
    voiceFailureDetail: message => message,
    notifyVoiceGenerationFailure: (...args) => notifications.push(args),
    watch: (_sources, callback) => { watcher = callback },
    scriptVideoRequest: async () => results.shift(),
    setTimeout: callback => { timers.push(callback); return callback }, clearTimeout: () => {},
    AbortController, Map, Set, encodeURIComponent,
  }
  runInNewContext(`let wakeVoicePoll; ${script}; wakeVoicePollForTest = () => wakeVoicePoll()`, context)
  watcher(['project', false], undefined, () => {})
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(notifications, [])
  timers.shift()()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(context.voiceJobs.value.get('hero').error, reason)
  assert.deepEqual(notifications, [['守卫', reason]])
  context.wakeVoicePollForTest()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notifications.length, 1)
})

function voiceActions(context) {
  const start = source.indexOf('function voiceFailureDetail(')
  const end = source.indexOf('let wakeVoicePoll', start)
  const actionsStart = source.indexOf('function saveCharacterVoiceAudio(')
  const actionsEnd = source.indexOf('function renameAsset(', actionsStart)
  const {outputText} = ts.transpileModule(
    source.slice(start, end) + source.slice(actionsStart, actionsEnd),
    {compilerOptions: {target: ts.ScriptTarget.ES2022}},
  )
  context.projectVoices ??= {
    lookup: () => undefined,
    reserve: async (_, ids) => ({token:'test-token',pending:new Set(ids),finish(){},settle(){}}),
  }
  context.isVoiceAssetKind = kind => ['character','creature'].includes(kind)
  context.computed = read => ({get value() { return read() }})
  runInNewContext(outputText, context)
  return context
}

test('keeps an immediate submission failure on the matching character and clears it on retry', async () => {
  const notifications = []
  const model = {configId: 7, model: 'jimeng'}
  const reason = '服务端 FFmpeg 不可用，无法提取角色声音'
  const context = {
    currentProject: {value: {id: 'project', assets: [{id: 'hero', kind: 'character', name: '守卫'}]}},
    voiceJobs: {value: new Map()}, voiceStarts: {value: new Set()}, voiceStartErrors: {value: new Map()},
    voiceEdits: {value: new Map()}, voiceGenerationOptions: {value: [model]}, episodeOpen: {value: true},
    requireSharedProjectEdit: () => true, alive: true, wakeVoicePoll: () => {}, saveProjectNow: async () => {},
    scriptVideoRequest: async () => { throw new Error(reason) }, Error,
    toast: {error: (title, {description}) => notifications.push([title, description])},
  }
  voiceActions(context)
  await context.generateCharacterVoice('hero', {...model, description: '沉稳', dialogue: '来了。'})
  assert.equal(context.voiceGenerationError('hero'), reason)
  assert.equal(context.voiceGenerationError('guard'), '')
  assert.deepEqual(notifications, [['守卫的角色声音生成失败', reason]])

  context.scriptVideoRequest = async () => ({id: 3, assetId: 'hero', status: 'processing'})
  await context.generateCharacterVoice('hero', {...model, description: '沉稳', dialogue: '来了。'})
  assert.equal(context.voiceGenerationError('hero'), '')
  assert.equal(context.voiceJobs.value.get('hero').status, 'processing')
})

test('同音色造型只允许一项同时生成，完成后共享已生成状态', async () => {
  const model = {configId: 7, model: 'jimeng'}
  const request = {...model, description: '沉稳', dialogue: '来了。'}
  const profile = {id: 'hero-adult', ageStage: 'adult'}
  const hero = {id: 'hero', kind: 'character', voiceProfile: profile}
  const outfit = {id: 'uniform', kind: 'character', voiceProfile: profile}
  const calls = []
  let resolveRequest
  const context = voiceActions({
    currentProject: {value: {id: 'project', assets: [hero, outfit]}}, episodeOpen: {value: true},
    voiceProfileGroups: {value: new Map([[profile.id, [hero, outfit]]])},
    voiceEdits: {value: new Map()}, voiceJobs: {value: new Map()}, voiceStarts: {value: new Set()}, voiceStartErrors: {value: new Map()},
    voiceGenerationOptions: {value: [model]}, requireSharedProjectEdit: () => true, alive: true, saveProjectNow: async () => {},
    scriptVideoRequest: (...args) => { calls.push(args); return new Promise(resolve => { resolveRequest = resolve }) },
    wakeVoicePoll: () => {},
  })
  const started = context.generateCharacterVoice(hero.id, request)
  await context.generateCharacterVoice(outfit.id, request)
  assert.equal(calls.length, 1)
  resolveRequest({id: 3, assetId: hero.id, status: 'processing'})
  await started
  await context.generateCharacterVoice(outfit.id, request)
  assert.equal(calls.length, 1)
  context.voiceJobs.value.get(hero.id).status = 'completed'
  assert.equal(context.voiceWasGenerated(outfit), true)
  context.voiceJobs.value.clear()
  profile.generatedOutputId = 'completed-output'
  assert.equal(context.voiceWasGenerated(outfit), true)
  assert.equal(calls.length, 1)
})

test('批量补音频按音色去重，排除已有、冲突、群众、生物和在途任务，单个即梦最多四条并行', async () => {
  const profile = {id: 'main'}
  const roles = [
    {id:'hero',voiceProfile:profile}, {id:'outfit',voiceProfile:profile,voiceDescription:{text:'少年'}},
    {id:'crowd',isCrowd:true}, {id:'beast',kind:'creature'}, {id:'audio',kind:'audio'},
    {id:'busy'}, {id:'recorded',voiceAudio:{url:'voice.mp3'}}, {id:'conflict',voiceProfile:{id:'age',ageConflict:['adult']}},
    {id:'guard'}, {id:'clerk'}, {id:'elder'},
  ].map(item => ({kind:'character', ...item}))
  const calls = []
  const jobs = new Map([['busy',{id:1,status:'processing'}]])
  let peak = 0
  const context = voiceActions({
    currentProject:{value:{id:'p',assets:roles}}, assets:{value:roles},
    voiceProfileGroups:{value:new Map([['main',roles.slice(0,2)]])}, voiceStarts:{value:new Set()}, voiceJobs:{value:jobs},
    voiceEdits:{value:new Map()}, voiceStartErrors:{value:new Map()}, voiceDescriptionLoading:new Set(),
    voiceGenerationOptions:{value:[{key:'mini',configId:1,model:'m'}]}, alive:true, canEditSharedProject:{value:true},
    requireSharedProjectEdit:()=>true, saveProjectNow:async()=>{}, reactive:value=>value, ref:value=>({value}),
    scriptVideoRequest:async(path,method,input)=>{
      if(path.endsWith('voice-description')) return {text:'自动描述'}
      const id=path.split('/').at(-2)
      assert.equal(input.accountId, 'second')
      calls.push([id,input.batchMissingOnly,input.description])
      return {id:calls.length+1,status:'processing'}
    },
    wakeVoicePoll:()=>{peak=Math.max(peak, [...jobs.values()].filter(job=>job.id>1&&job.status==='processing').length)},
    setTimeout:cb=>setImmediate(()=>{for(const job of jobs.values()) if(job.id>1)job.status='completed';cb()}),
  })
  const code=source.slice(source.indexOf('const batchVoiceDialog ='),source.indexOf('const styleProjectTitle ='))
  runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+
    "\nbatchVoiceChannels.value=[{key:'mini',configId:1,model:'jimeng-seedance-2.0-mini',accountId:'second'}];batchVoiceModel.value='mini';batchVoiceDialog.value={open:true,close(){}};batchForTest=voiceBatch",context)
  await context.confirmBatchVoices()
  assert.deepEqual(calls.map(row=>row[0]),['outfit','guard','clerk','elder'])
  assert.ok(calls.every(row=>row[1]===true&&row[2]))
  assert.equal(context.batchForTest.value.done,4)
  assert.equal(peak,4)
})

async function simulateVoicePool(count, channels, submit, stopAfterFirstWave = false, projectVoices) {
  const roles = Array.from({length:count}, (_,i) => ({id:'r'+i, kind:'character', name:'角色'+i, voiceDescription:{text:'少年'}}))
  const calls = [], jobs = new Map(), peakByAccount = new Map()
  let peak = 0
  const context = voiceActions({
    currentProject:{value:{id:'p',assets:roles}}, assets:{value:roles}, voiceProfileGroups:{value:new Map()},
    voiceStarts:{value:new Set()}, voiceJobs:{value:jobs}, voiceEdits:{value:new Map()}, voiceStartErrors:{value:new Map()},
    voiceDescriptionLoading:new Set(), alive:true, canEditSharedProject:{value:true}, requireSharedProjectEdit:()=>true,
    saveProjectNow:async()=>{}, reactive:value=>value, ref:value=>({value}), channels, projectVoices,
    scriptVideoRequest:async(path,method,input)=>{
      const asset = path.split('/').at(-2), account = input.accountId
      const id = calls.push({asset,account,batchToken:input.batchToken})
      return {id,account,status:'processing',...submit?.(asset,account,id)}
    },
    wakeVoicePoll:()=>{
      const processing = [...jobs.values()].filter(job=>job.status==='processing')
      peak = Math.max(peak,processing.length)
      for(const {account} of processing) peakByAccount.set(account,Math.max(peakByAccount.get(account)||0,processing.filter(j=>j.account===account).length))
    },
    setTimeout:cb=>setImmediate(()=>{
      if(stopAfterFirstWave) context.batchForTest.value.stop=true
      for(const job of jobs.values()) if(job.status==='processing') job.status='completed'
      cb()
    }),
  })
  const code=source.slice(source.indexOf('const batchVoiceDialog ='),source.indexOf('const styleProjectTitle ='))
  runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+
    "\nbatchVoiceChannels.value=channels;batchVoiceModel.value='all';batchVoiceDialog.value={open:true,close(){}};batchForTest=voiceBatch;freeForTest=selectedVoiceFree.value",context)
  await context.confirmBatchVoices()
  return {calls,peak,peakByAccount,batch:context.batchForTest.value,free:context.freeForTest}
}
const miniChannels = ['j1','j2','j3','lib'].map((accountId,i)=>({
  accountId, key:accountId, label:accountId, configId:i+1, resolution:'720p',
  model:i===3?'star-video2-mini':'jimeng-seedance-2.0-mini',
}))

test('三个即梦和一个 LibTV 达到 22 并发，自动补位，排除重复账号和积分不足的账号',async()=>{
  const result = await simulateVoicePool(52,[...miniChannels,{...miniChannels[0],key:'dup',configId:10},
    {...miniChannels[0],key:'empty',accountId:'empty',disabledReason:'积分不足'}])
  assert.equal(result.free,22)
  assert.equal(result.peak,22)
  assert.deepEqual(Object.fromEntries(result.peakByAccount),{j1:4,j2:4,j3:4,lib:10})
  assert.equal(result.batch.done,52)
  assert.equal(new Set(result.calls.map(c=>c.asset)).size,52)
  assert.equal(result.calls.length,52)
})

test('已有视频占用和服务端较低上限扣除空位，停止后不派发下一波',async()=>{
  const result = await simulateVoicePool(25,[{...miniChannels[0],occupied:3},{...miniChannels[3],limit:6,occupied:1}],undefined,true)
  assert.equal(result.free,6)
  assert.equal(result.calls.length,6)
  assert.equal(result.batch.remaining,19)
})

test('明确未扣费的拒绝可换号，提交不明不重发，其他账号继续',async()=>{
  const result=await simulateVoicePool(3,miniChannels,(_asset,account)=>{
    if(account==='j1') return {status:'failed',error:'积分不足',creditFailure:'rejected'}
    if(account==='j2') return {status:'failed',error:'提交状态不明',creditFailure:'unknown'}
  })
  assert.equal(result.batch.done,2)
  assert.equal(result.batch.failed,1)
  assert.deepEqual(result.calls.filter(c=>c.asset==='r0').map(c=>c.account),['j1','lib'])
  assert.equal(result.calls.filter(c=>c.asset==='r1').length,1)
})

test('并发占满时让其他渠道接手，所有渠道积分不足时保留待提交数量',async()=>{
  const result=await simulateVoicePool(1,miniChannels,(_asset,account)=>{
    if(account==='j1') throw Object.assign(new Error('已满'),{code:'VOICE_CHANNEL_BUSY'})
  })
  assert.equal(result.batch.done,1)
  assert.deepEqual(result.calls.map(c=>c.account),['j1','j2'])
  const empty=await simulateVoicePool(1,miniChannels,()=>({status:'failed',creditFailure:'rejected'}))
  assert.equal(empty.calls.length,4)
  assert.equal(empty.batch.remaining,1)
  assert.equal(empty.batch.stop,true)
})

test('confirming the age and removing shared audio use targeted mutations and refresh the project', async () => {
  const profile = {id: 'hero-unknown', ageConflict: ['child', 'adult']}
  const audio = {url: '/static/hero.mp3', name: 'hero.mp3'}
  const hero = {id: 'hero', kind: 'character', voiceProfile: profile}
  const calls = []
  const context = voiceActions({
    currentProject: {value: {id: 'project', assets: [hero]}}, currentEpisode: {value: {id: 'episode'}}, episodeOpen: {value: true},
    voiceProfileGroups: {value: new Map()}, voiceEdits: {value: new Map()}, voiceJobs: {value: new Map()}, voiceStarts: {value: new Set()},
    requireSharedProjectEdit: () => true, alive: true,
    saveAudioEdit: (projectId, assetId, operation, edit) => edit(), saveProjectNow: async () => {},
    scriptVideoRequest: async (...args) => calls.push(args), refreshProject: async id => calls.push(['refresh', id]),
    toast: {success() {}},
  })
  await context.confirmCharacterVoiceAge(hero.id, 'unknown')
  await context.confirmCharacterVoiceAge(hero.id, 'adult')
  hero.voiceAudio = audio
  await context.removeCharacterVoice(hero.id)
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['/projects/project/assets/hero/voice-age', 'PATCH', {ageStage: 'adult'}],
    ['refresh', 'project'],
    ['/projects/project/episodes/episode/assets/hero/voice', 'PATCH', {field: 'voiceAudio', expected: audio, value: null}],
    ['refresh', 'project'],
  ])
})

test('确认前排除组内任务，确认瞬间被其他人领走的音色也不会调用生成', async () => {
  let requested, finished = false
  const settled = []
  const work = {
    lookup: asset => asset.id === 'r0' ? { state:'processing' } : undefined,
    reserve: async (_, ids) => {
      requested = [...ids]
      return { token: 'mine', pending: new Set(['r2']), settle:id => settled.push(id), finish:() => { finished = true } }
    },
  }
  const {calls,batch} = await simulateVoicePool(3,miniChannels,undefined,false,work)
  assert.deepEqual(requested,['r1','r2'])
  assert.deepEqual(calls,[{asset:'r2',account:'j1',batchToken:'mine'}])
  assert.deepEqual(settled,['r2'])
  assert.equal(batch.skipped,1)
  assert.equal(batch.done,1)
  assert.equal(finished,true)
})
