import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import * as vue from 'vue'
import ts from 'typescript'

const code = readFileSync(new URL('../app/composables/useProjectVoiceWork.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})
function setup(scriptVideoRequest) {
  const project = vue.ref('p')
  const events = new EventTarget()
  let wakes = 0
  const exports = {}
  runInNewContext(outputText, {
    exports, AbortSignal, window: events, clearTimeout, setTimeout,
    require: name => name === 'vue' ? {...vue, onBeforeUnmount() {}} : { scriptVideoRequest },
  })
  return { events, project, work: exports.useProjectVoiceWork(project, () => wakes++), wakes: () => wakes }
}

test('同组另一页空闲时也能看到排队和进度，同音色多个造型只计一份', () => {
  const { work, wakes } = setup()
  const outfit = { id: 'outfit', voiceProfile: { id: 'adult' } }
  const entry = { assetId: 'hero', profileId: 'adult', state: 'queued' }
  work.accept('p', [entry])
  assert.equal(work.lookup(outfit).state, 'queued')
  assert.equal(work.lookup({id: 'other'}), undefined)
  assert.match(work.summary.value, /排队 1 条/)
  work.accept('p', [{...entry, state:'processing', taskId: 42}])
  assert.match(work.summary.value, /进行中 1 条/)
  assert.equal(work.lookup(outfit).state, 'processing')
  assert.equal(wakes(), 0)
  work.accept('p', [])
  assert.equal(work.lookup(outfit), undefined)
  assert.equal(wakes(), 1)
})

test('切项目时释放原批次，忽略上一个项目延迟的排队响应', async () => {
  const slow = Promise.withResolvers()
  const writes = []
  const {project, work} = setup(async (path, method, body) => {
    if (method === 'GET') return slow.promise
    writes.push([path, body.assetIds.length])
    return { token: 'one', assetIds: ['hero'] }
  })
  await work.reserve({projectId:'p',stop:false}, ['hero'])
  const request = work.refresh('p')
  project.value = 'next'
  slow.resolve([{assetId:'hero',state:'queued'}])
  await request
  assert.equal(work.lookup({id:'hero'}), undefined)
  assert.deepEqual(writes, [['/projects/p/assets/voice-batch', 1], ['/projects/p/assets/voice-batch', 0]])
})

test('离开页面时仅释放排队，不请求取消已发往渠道的任务', async () => {
  const posts = []
  const {events, work} = setup(async (path, method, body) => {
    if (method === 'GET') return []
    posts.push([path, body.token, body.assetIds.length])
    return {token:'one',assetIds:['hero']}
  })
  const batch = { projectId:'p',stop:false }
  const reservation = await work.reserve(batch, ['hero'])
  events.dispatchEvent(new Event('pagehide'))
  reservation.finish()
  assert.equal(batch.stop,true)
  assert.deepEqual(posts, [['/projects/p/assets/voice-batch',undefined,1], ['/projects/p/assets/voice-batch','one',0]])
})
