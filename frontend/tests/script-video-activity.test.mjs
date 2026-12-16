import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { ref } from 'vue'
import ts from 'typescript'

const source = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const start = source.indexOf('let requestActivityRefresh:')
const end = source.indexOf("watch(() => pageVisible.value && (dialog.value === 'project' || dialog.value === 'style')", start)
const poll = ts.transpileModule(source.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

test('资产弹窗空闲时也会发现另一个页面提交的生图任务', async () => {
  const start = source.indexOf("watch(() => pageVisible.value && dialog.value === 'assets' ?")
  assert.ok(start >= 0)
  const poll = ts.transpileModule(source.slice(start, source.indexOf('let requestActivityRefresh:', start)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const assetImageProgress = ref(null)
  const refreshes = []
  let scheduled, cleanup, signal
  runInNewContext(poll, {
    AbortController, AbortSignal, assetImageProgress, imageQueueStatus: ref(), pollBatchImages: async () => true, pageVisible: ref(true), dialog: ref('assets'), selectedProjectId: ref('project'),
    watch: (scope, callback) => callback(scope(), undefined, value => { cleanup = value }),
    refreshProject: async (projectId, _, currentSignal) => {
      refreshes.push(projectId)
      signal = currentSignal
      if (refreshes.length === 2) assetImageProgress.value = { running: 1 }
    },
    setTimeout: (callback, interval) => { scheduled = { callback, interval }; return scheduled },
    clearTimeout: () => { scheduled = undefined },
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  await flush()
  assert.deepEqual(refreshes, ['project'])
  const idleInterval = scheduled.interval
  scheduled.callback()
  await flush()
  assert.deepEqual(refreshes, ['project', 'project'])
  assert.ok(scheduled.interval < idleInterval)
  cleanup()
  assert.equal(scheduled, undefined)
  assert.equal(signal.aborted, true)
})

test('分集活动轮询保留有效状态并在收到无效响应后继续同步', async () => {
  const work = [{ assetId: 'hero', state: 'queued' }]
  const received = []
  const activity = { voiceWork: work, revision: 1, episodeRevision: 1, jobs: [], activeCardIds: ['active'], queuedCardIds: ['queued'] }
  const responses = [
    activity,
    { message: '服务返回了无法识别的结果' },
    { ...activity, activeCardIds: {} },
    { ...activity, queuedCardIds: {} },
    { ...activity, revision: 2, activeCardIds: ['next'], queuedCardIds: undefined },
  ]
  const sharedActivity = ref()
  const refreshes = []
  const requests = []
  const timers = new Set()
  const episodeKey = ref('project/episode')
  let cleanup
  runInNewContext(poll, {
    AbortController, AbortSignal, sharedActivity, episodeKey,
    projectVoices: {accept: (id, items) => received.push([id, items])},
    pageVisible: ref(true), episodeOpen: ref(true),
    currentProject: ref({ id: 'project' }),
    currentEpisode: ref({ id: 'episode', _episodeRevision: 1 }),
    sharedLoaded: new Map([['project', 1]]),
    stage: ref('materials'),
    watch: (scope, callback) => callback(scope(), undefined, value => { cleanup = value }),
    scriptVideoRequest: async path => { requests.push(path); return responses.shift() },
    refreshProject: async (projectId, episodeId) => { refreshes.push({ projectId, episodeId }) },
    setTimeout: callback => { timers.add(callback); return callback },
    clearTimeout: callback => timers.delete(callback),
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const nextPoll = async () => {
    assert.equal(timers.size, 1)
    const [callback] = timers
    timers.delete(callback)
    callback()
    await flush()
  }

  await flush()
  assert.deepEqual(requests, ['/projects/project/episodes/episode/activity?refresh=background'])
  assert.deepEqual(received, [['project', work]])
  const lastValid = sharedActivity.value
  assert.ok(lastValid.activeCardIds.includes('active'))
  assert.ok(lastValid.queuedCardIds.includes('queued'))
  for (let i = 0; i < 3; i++) {
    await nextPoll()
    assert.equal(sharedActivity.value, lastValid)
    assert.deepEqual(refreshes, [])
  }
  await nextPoll()
  assert.ok(sharedActivity.value.activeCardIds.includes('next'))
  assert.equal(sharedActivity.value.queuedCardIds.length, 0)
  assert.deepEqual(refreshes, [{ projectId: 'project', episodeId: undefined }])
  cleanup()
  assert.equal(timers.size, 0)
})

test('冷进入分集用已保存的详情，画风预设请求未完成也能装载分集', async () => {
  const start = source.indexOf('async function refreshProject(')
  const end = source.indexOf('function persistDraft(', start)
  const refresh = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const presets = Promise.withResolvers()
  const requests = [], accepted = []
  const project = { id: 'project', revision: 1, episodes: [{ id: 'episode', _loaded: false }] }
  const refreshProject = runInNewContext(refresh + '\nrefreshProject', {
    AbortSignal, requestController: new AbortController(), alive: true, sharedLoaded: new Map(), serverSnapshots: new Map([[project.id, project]]),
    loadStylePresets: () => presets.promise,
    acceptProject: value => accepted.push(value), materialize: () => project,
    scriptVideoRequest: async path => {
      requests.push(path)
      return path.includes('/episodes/') ? { revision: 2, episodeRevision: 2, episode: { id: 'episode' } } : project
    },
  })
  const loaded = refreshProject('project', 'episode', undefined, false, 'snapshot')
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(requests, ['/projects/project?view=summary&includeAssetsDigest=1', '/projects/project/episodes/episode?view=snapshot'])
    assert.equal(accepted.at(-1)?.episodes[0]._loaded, true)
  } finally {
    presets.resolve()
    await loaded
  }
})

test('refreshProject 已知资产摘要时携带 assetsDigest 以省略重复资产载荷', async () => {
  const start = source.indexOf('async function refreshProject(')
  const end = source.indexOf('function persistDraft(', start)
  const refresh = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const requests = []
  const project = { id: 'project', revision: 1, assets: [{ id: 'a1' }], episodes: [] }
  const projectAssetsDigests = new Map([['project', 'digest-abc']])
  const refreshProject = runInNewContext(refresh + '\nrefreshProject', {
    AbortSignal, requestController: new AbortController(), alive: true,
    sharedLoaded: new Map([['project', 1]]),
    serverSnapshots: new Map([[project.id, project]]),
    projectAssetsDigests,
    loadStylePresets: () => Promise.resolve(),
    acceptProject: () => {},
    materialize: summary => ({ ...project, ...summary }),
    scriptVideoRequest: async path => {
      requests.push(path)
      return { id: 'project', revision: 2, episodes: [], assetsDigest: 'digest-abc' }
    },
  })
  await refreshProject('project', undefined, undefined, true, 'snapshot')
  assert.deepEqual(requests, ['/projects/project?view=summary&includeAssetsDigest=1&assetsDigest=digest-abc'])
})
