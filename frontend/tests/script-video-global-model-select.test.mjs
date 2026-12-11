import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { parse, compileScript } from '@vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'

const filename = 'ScriptVideoPreviewModelSelect.vue'
const source = readFileSync(new URL(`../app/components/${filename}`, import.meta.url), 'utf8')
const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const { descriptor } = parse(source, {filename})
const compiled = compileScript(descriptor, {id:'model', inlineTemplate:true})
const { outputText } = ts.transpileModule(compiled.content, {compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}})

function createPickers(configs, listConfigs = async () => configs.value) {
  const revision = vue.ref(0), account = vue.ref({ username: 'producer' }), activeGroup = vue.ref('all'), groupRevision = vue.ref(0), exported = {}, app = {}
  let currentHooks, time = 0, requests = 0
  const context = { exports: exported, require: name => {
    if (name === 'vue') return {...vue, onMounted: fn => currentHooks.mounted.push(fn), onBeforeUnmount: fn => currentHooks.unmount.push(fn)}
    if (name === '~/composables/useApi') return {aiConfigAPI:{list:async type => { assert.equal(type, 'video'); requests++; return listConfigs() }}}
    if (name.endsWith('/script-video-capabilities')) return {scriptVideoCapabilities: (_provider, model) => model === 'unsupported' ? null : {minDuration:1, maxDuration:10, wholeSeconds:true, maxAudioReferences:0, maxAudioDuration:0}}
    if (name.endsWith('/updream-video-models')) return {updreamVideoModel: () => undefined}
    throw Error(name)
  }, useSettingsPanel: () => ({revision}), useSiteSession: () => ({account}),
  useActiveGroup: () => ({ activeGroup, revision: groupRevision, loaded: vue.ref(true), ensureLoaded: async () => {} }),
  useNuxtApp: () => app,
  useModelLabel: () => x => x, Date: { now: () => time } }
  runInNewContext(outputText, context)
  async function flush() { await vue.nextTick(); await new Promise(resolve => setImmediate(resolve)); await vue.nextTick() }
  function mount(initial = '') {
    const hooks = currentHooks = { mounted: [], unmount: [] }
    const events = [], scope = vue.effectScope(), props = vue.reactive({ modelValue: initial })
    const draw = scope.run(() => exported.default.setup(props, { emit: (...args) => events.push(args), expose() {} }))
    const load = () => Promise.all(hooks.mounted.map(fn => fn()))
    const stop = () => { for (const callback of hooks.unmount) callback(); scope.stop() }
    return { events, props, draw, revision, load, flush, stop }
  }
  return { mount, revision, account, activeGroup, groupRevision, advanceTime: ms => { time += ms }, get requests() { return requests } }
}

function createPicker(configs, initial = '') {
  return createPickers(configs).mount(initial)
}

test('following the global model does not persist a model key and reacts to settings changes', async () => {
  const configs = {value:[
    {id:1, provider:'openai', name:'A', model:['a', 'b'], is_active:true, global_default_model:'b'},
    {id:2, provider:'comai', name:'B', model:['c'], is_active:true, global_default_model:null},
  ]}
  const picker = createPicker(configs)
  await picker.load(); await picker.flush()
  assert.equal(picker.events.some(([name]) => name === 'update:modelValue'), false)
  let change = picker.events.filter(([name]) => name === 'change').at(-1)[1]
  assert.equal(change.key, '')
  assert.equal(change.model, 'b')
  assert.equal(change.configId, 1)
  configs.value[0].global_default_model = null
  configs.value[1].global_default_model = 'c'
  picker.revision.value++
  await picker.flush()
  change = picker.events.filter(([name]) => name === 'change').at(-1)[1]
  assert.equal(change.key, '')
  assert.equal(change.model, 'c')
  assert.equal(change.configId, 2)
})

test('pinned choices remain pinned; unsupported global choices do not fall back to another provider', async () => {
  const configs = {value:[
    {id:1, provider:'openai', model:['unsupported'], is_active:true, global_default_model:'unsupported'},
    {id:2, provider:'jimeng', model:['compatible'], is_active:true, global_default_model:null},
  ]}
  const follow = createPicker(configs)
  await follow.load(); await follow.flush()
  assert.equal(follow.events.filter(([name]) => name === 'change').at(-1)[1].maxDuration, 0)
  assert.equal(follow.events.some(([name]) => name === 'update:modelValue'), false)
  const pinned = createPicker(configs, 'config:2:compatible')
  await pinned.load(); await pinned.flush()
  assert.equal(pinned.events.filter(([name]) => name === 'change').at(-1)[1].model, 'compatible')
  assert.equal(pinned.events.some(([name]) => name === 'update:modelValue'), false)
  configs.value[0].global_default_model = null
  const fallback = createPicker(configs)
  await fallback.load(); await fallback.flush()
  assert.equal(fallback.events.filter(([name]) => name === 'change').at(-1)[1].model, 'compatible')
})

test('switching episodes reuses the catalog without pinning and reloads an expired global default', async () => {
  assert.match(page, /<ScriptVideoPreviewModelSelect :key="episodeKey"/)
  const configs = {value:[
    {id:1, provider:'openai', model:['a'], is_active:true, global_default_model:'a'},
    {id:2, provider:'openai', model:['b'], is_active:true, global_default_model:null},
  ]}
  const pickers = createPickers(configs)
  const first = pickers.mount()
  await first.load(); await first.flush()
  assert.equal(first.events.filter(([name]) => name === 'change').at(-1)[1].model, 'a')
  first.stop()
  configs.value[0].global_default_model = null
  configs.value[1].global_default_model = 'b'
  const second = pickers.mount()
  assert.equal(second.events.find(([name]) => name === 'loading')[1], false)
  await second.load(); await second.flush()
  assert.equal(second.events.filter(([name]) => name === 'change').at(-1)[1].model, 'a')
  assert.equal(pickers.requests, 1)
  second.stop()

  pickers.advanceTime(5 * 60_000)
  const third = pickers.mount()
  assert.equal(third.events.find(([name]) => name === 'loading')[1], true)
  await third.load(); await third.flush()
  const effective = third.events.filter(([name]) => name === 'change').at(-1)[1]
  assert.equal(effective.key, '')
  assert.equal(effective.configId, 2)
  assert.equal(effective.model, 'b')
  assert.equal(third.events.some(([name]) => name === 'update:modelValue'), false)
  assert.equal(pickers.requests, 2)
  third.stop()
})

test('episode switches share an in-flight catalog, and a new site account gets a fresh catalog', async () => {
  let finish
  const configs = { value: [
    { id: 1, provider: 'openai', model: ['a'], is_active: true, global_default_model: 'a' },
  ] }
  const pending = new Promise(resolve => { finish = resolve })
  const pickers = createPickers(configs, () => pending.then(() => configs.value))
  const first = pickers.mount()
  const firstLoad = first.load()
  first.stop()
  const second = pickers.mount('config:1:a')
  const secondLoad = second.load()
  assert.equal(pickers.requests, 1)
  finish()
  await Promise.all([firstLoad, secondLoad]); await second.flush()
  assert.equal(second.events.filter(([name]) => name === 'change').at(-1)[1].model, 'a')
  assert.equal(first.events.some(([name]) => name === 'change'), false)
  second.stop()

  configs.value = [{ id: 2, provider: 'openai', model: ['b'], is_active: true, global_default_model: 'b' }]
  pickers.account.value = { username: 'editor' }
  const next = pickers.mount()
  assert.equal(next.events.find(([name]) => name === 'loading')[1], true)
  await next.load(); await next.flush()
  assert.equal(next.events.filter(([name]) => name === 'change').at(-1)[1].model, 'b')
  assert.equal(pickers.requests, 2)
  next.stop()

  // Switching active group immediately invalidates the 5-minute catalog cache.
  configs.value = [{ id: 3, provider: 'openai', model: ['c'], is_active: true, global_default_model: 'c' }]
  pickers.activeGroup.value = 'grp-alpha'
  pickers.groupRevision.value++
  const switched = pickers.mount()
  assert.equal(switched.events.find(([name]) => name === 'loading')[1], true)
  await switched.load(); await switched.flush()
  assert.equal(switched.events.filter(([name]) => name === 'change').at(-1)[1].model, 'c')
  assert.equal(pickers.requests, 3)
  switched.stop()
})
