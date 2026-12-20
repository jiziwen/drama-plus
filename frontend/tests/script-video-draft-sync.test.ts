import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import { computed, nextTick, ref, watch } from 'vue'
import ts from 'typescript'
import { applyScriptVideoChanges, diffScriptVideoChanges } from '../../backend/src/services/script-video-sync'
import { mergeScriptVideoProject } from '../app/utils/scriptVideoStateMerge'
import { ScriptVideoRequestError } from '../app/utils/scriptVideoClient'
import * as draftStorage from '../app/utils/scriptVideoDrafts'

const file = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const page = parse(file).descriptor.scriptSetup!.content.replaceAll('\r\n', '\n')
const section = page.slice(page.indexOf('function copy<T>'), page.indexOf('async function saveProjectNow('))
const script = ts.transpileModule(section, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const summary = (revision: number, title = '七天') => ({
  id: 'p', title, revision, assets: [], episodes: [
    { id: 'e1', title: '第一集', revision }, { id: 'e2', title: '第二集', revision },
  ],
})
const episode = (script: string) => ({ id: 'e1', title: '第一集', script, cards: [], tasks: [] })

// 运行真实的输入、切集、保存和挂载流程。刷新会丢弃旧页面尚未提交的异步写入。
function fragment(from: string, to: string) {
  const start = page.indexOf(from), end = page.indexOf(to, start + 1)
  assert.ok(start >= 0 && end > start, from)
  return page.slice(start, end)
}
const reloadScript = ts.transpileModule([
  fragment('const currentProject = computed(', 'const hasStoryboard = computed('),
  fragment('function scriptComparisonText(', 'const confirmedScript = computed('),
  fragment('const saveErrors = ref', 'const noticeMotionKey'),
  fragment('function isSelectedEpisode(', 'watch([episodeOpen,'),
  fragment('const writers = new Map', 'const revisionRequester = computed'),
  fragment('function saveViewOnPageHide()', 'watch([selectedProjectId, selectedEpisodeId'),
  fragment('async function selectEpisode(', 'async function leaveEpisode('),
  fragment('async function enterFirstEpisode()', 'async function moveEpisode('),
  fragment('onMounted(async () => {\n  const route = useRoute()', 'watch(groupRevision,'),
  ';({script,episodeTitle,workspaceStatus,selectEpisode,saveViewOnPageHide,saveProjectNow,saveQueues,diskQueues})',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function reloadFixture() {
  let server: any = { ...summary(1), episodes: [
    { ...episode(''), confirmedScript: '', confirmed: false, number: 1 },
    { ...episode(''), confirmedScript: '', confirmed: false, number: 2, id: 'e2', title: '第二集' },
  ] }
  let disk: any
  const storage = new Map<string, string>()
  const sessionStorage = {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }
  const requests: any[] = []
  async function open({ tab = 'tab-A', account = 'admin', offline = false, readError = false,
    beforeDelete = async () => {} } = {}) {
    let mount!: () => Promise<void>, closed = false
    const events = new Map<string, Function>()
    const noop = () => {}
    const projects = ref<any[]>([]), loadError = ref(''), selectedEpisodeId = ref('')
    const online = { onLine: !offline }
    const app = runInNewContext(reloadScript, {
      ...draftStorage, applyScriptVideoChanges, diffScriptVideoChanges, mergeScriptVideoProject,
      ScriptVideoRequestError, AbortSignal, computed, nextTick, ref, watch, sessionStorage,
      navigator: online, alive: true, loadingProjects: ref(true), loadError, projects,
      selectedProjectId: ref(''), selectedEpisodeId, placeholderEpisode: { ...episode(''), id: '' },
      deletingProjectId: ref(''), currentAIError: ref(''), currentExtractionJob: ref(), currentProgressText: ref(''),
      currentTextStatus: ref(''), serverSnapshots: new Map(), previewId: () => 'writer-' + tab,
      onMounted: (fn: typeof mount) => { mount = fn }, useRoute: () => ({ query: {} }),
      performance: { getEntriesByType: () => [{ type: 'reload' }] },
      lastViewPosition: undefined, restoringView: true, pendingGroupReload: false, keepViewPosition: noop,
      readScriptVideoViewPosition: () => ({ projectId: 'p', episodeId: 'e2' }),
      restoreEpisodeAIJobs: noop, editorTab: ref(''), dialog: ref(), stage: ref(''), selectedCard: ref(),
      episodeNavigationBusy: ref(false), selectingEpisode: ref(false), episodeAccessNotice: ref(''),
      requestController: new AbortController(), toast: { error: noop }, restoredStage: ref(),
      restoreScriptVideoStage: noop, hasStoryboard: ref(false), requestAnimationFrame: noop,
      window: { addEventListener: (event: string, fn: Function) => events.set(event, fn), sessionStorage },
      ensureGroupLoaded: noop, loadStylePresets: noop,
      loadAssetExtractionTemplates: noop, loadStoryboardTemplates: noop, loadCombatTemplates: noop,
      loadSavedCustomStylePresets: noop, loadTextModelOptions: noop, readSiteAccount: () => ({ username: account }),
      scriptVideoSession: () => tab, setTimeout: noop, clearTimeout: noop,
      readScriptVideoDrafts: async () => {
        if (readError) throw new Error('读取失败')
        return disk?.tabId === tab && disk.account === account ? [clone(disk)] : []
      },
      writeScriptVideoDraft: async (_a: string, _t: string, _id: string, row: any) => {
        if (readError) throw new Error('本机数据库不可用')
        await new Promise(resolve => setImmediate(resolve))
        if (!row) await beforeDelete()
        if (!closed) disk = row
      },
      scriptVideoRequest: async (path: string, method: string, body: any) => {
        if (path.startsWith('/projects?')) return [{ id: 'p', title: server.title, revision: server.revision }]
        if (method === 'PATCH') {
          requests.push(clone(body))
          server = applyScriptVideoChanges(server, body.changes)
          server.revision++
          return { project: summary(server.revision), episodes: clone(server.episodes), sequence: body.sequence }
        }
        if (path.includes('view=summary')) return summary(server.revision)
        const row = server.episodes.find((ep: any) => path.includes('/episodes/' + ep.id))
        return { episode: clone(row), revision: server.revision, episodeRevision: server.revision }
      },
    })
    await mount()
    assert.equal(loadError.value, '')
    await Promise.allSettled([...app.saveQueues.values(), ...app.diskQueues.values()])
    return { ...app, events, close() { app.saveViewOnPageHide(); closed = true } }
  }
  return { open, requests, sessionStorage, server: () => server, disk: () => disk }
}

test('刚粘贴就刷新，异步落盘来不及完成也能恢复最后的输入并补传', async () => {
  const f = reloadFixture()
  const app = await f.open()
  app.script.value = '初稿'
  app.script.value = '第二集最终稿'
  await nextTick()
  app.close()
  assert.equal(f.disk(), undefined)
  const reopened = await f.open()
  assert.equal(reopened.script.value, '第二集最终稿')
  assert.equal(f.server().episodes[1].script, '第二集最终稿')
  assert.equal(reopened.workspaceStatus.value, '项目已同步')
  assert.equal(f.requests.length, 1)
})

test('输入后立刻取消已同步提示，复制标签页和其他账号不能认领待保存的剧本', async () => {
  const f = reloadFixture()
  const app = await f.open()
  app.script.value = '本页独有的正文'
  assert.notEqual(app.workspaceStatus.value, '项目已同步')
  app.close()
  assert.equal((await f.open({ tab: 'tab-B' })).script.value, '')
  assert.equal((await f.open({ account: 'other' })).script.value, '')
  assert.equal(f.requests.length, 0)
})

test('断网逐集粘贴后刷新，挂载结束自动补传两集并清理草稿', async () => {
  const f = reloadFixture()
  const app = await f.open({ offline: true })
  app.script.value = '第二集'
  await app.selectEpisode('e1')
  await Promise.allSettled([...app.saveQueues.values()])
  app.script.value = '第一集'
  await assert.rejects(app.saveProjectNow(), /已保存到本机/)
  app.close()
  assert.ok(f.disk()?.sending)
  assert.equal(f.requests.length, 0)
  await f.open()
  assert.deepEqual(f.server().episodes.map((ep: any) => ep.script), ['第一集', '第二集'])
  assert.equal(f.disk(), undefined)
  const count = f.requests.length
  await f.open()
  assert.equal(f.requests.length, count)
})

test('本机草稿读取失败时明确提示，不能显示已同步', async () => {
  const app = await reloadFixture().open({ readError: true })
  assert.match(app.workspaceStatus.value, /草稿.*读取失败|无法读取.*草稿/)
})

test('本机数据库不可用时，服务器确认后也要清理临时副本，不能覆盖后续改稿', async () => {
  const f = reloadFixture()
  const app = await f.open({ readError: true })
  app.script.value = '已同步的稿件'
  await app.saveProjectNow()
  assert.equal(f.server().episodes[1].script, '已同步的稿件')
  app.close()
  f.server().episodes[1].script = '同事后续修改'
  assert.equal((await f.open()).script.value, '同事后续修改')
  assert.equal(f.requests.length, 1)
})

test('旧稿清理时的新输入继续受保护，恢复只修改手动编辑过的字段', async () => {
  const f = reloadFixture()
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const app = await f.open({ beforeDelete: async () => { started.resolve(); await resume.promise } })
  app.script.value = '第一稿'
  const save = app.saveProjectNow()
  await started.promise
  app.script.value = '第二稿'
  resume.resolve()
  await save
  app.close()
  f.server().episodes[1].title = '协作者修改的标题'
  await f.open()
  assert.equal(f.server().episodes[1].script, '第二稿')
  assert.equal(f.server().episodes[1].title, '协作者修改的标题')
})

test('临时存储写满时刷新有提醒，完成同步后解除，不会重放过期标题', async () => {
  const f = reloadFixture()
  const app = await f.open()
  app.episodeTitle.value = '临时标题'
  const original = f.sessionStorage.setItem
  f.sessionStorage.setItem = () => { throw new Error('空间不足') }
  app.episodeTitle.value = '新标题'
  let prompts = 0
  const event = { preventDefault: () => prompts++ }
  app.events.get('beforeunload')?.(event)
  assert.equal(prompts, 1)
  await app.saveProjectNow()
  app.events.get('beforeunload')?.(event)
  assert.equal(prompts, 1)
  f.sessionStorage.setItem = original
  app.close()
  assert.equal((await f.open()).episodeTitle.value, '新标题')
})

function editor() {
  const projects: any[] = [], disk: any[] = [], writers = new Map(), serverSnapshots = new Map()
  const online = { onLine: true }
  let handle: (...args: any[]) => any = () => { throw new Error('unexpected request') }
  const view = runInNewContext(script + '\n;({materialize,acceptProject,refreshProject,writeStatus,syncProject})', {
    projects: { value: projects }, serverSnapshots, writers, diskQueues: new Map(), sharedLoaded: new Map(),
    textVersions: new Map(), textDrafts: undefined, draftReadFailed: false,
    locallySaved: { value: new Set() }, pendingEdits: { value: new Set() }, saveErrors: { value: {} },
    applyScriptVideoChanges, diffScriptVideoChanges, mergeScriptVideoProject, ScriptVideoRequestError, AbortSignal,
    selectedProjectId: { value: 'p' }, selectedEpisodeId: { value: 'e1' }, previewId: () => 'test-client',
    canSend: true, alive: true, navigator: online, draftAccount: 'admin', tabId: 'tab-A',
    placeholderEpisode: { script: '', cards: [], tasks: [] },
    loadStylePresets: async () => {},
    scriptVideoRequest: (...args: any[]) => handle(...args),
    writeScriptVideoDraft: async (_account: string, _tab: string, _id: string, row?: unknown) => { disk.push(row) },
  })
  return { view, projects, disk, online, writers, serverSnapshots,
    request(fn: typeof handle) { handle = fn },
    load() { view.acceptProject(view.materialize(summary(1), [episode('原稿')])) },
  }
}

test('离线编辑写入本机，恢复后仅重放同序号字段修改，保存中继续输入另发一批', async () => {
  const app = editor()
  app.load()
  const local = app.projects[0], initial = clone(local)
  local.episodes[0].script = '离线改稿'
  app.online.onLine = false
  await assert.rejects(app.view.syncProject('p'), /已保存到本机/)
  const draft = app.disk.at(-1)
  assert.equal(draft.sending.sequence, 1)
  assert.equal(draft.account, 'admin')
  assert.equal(draft.tabId, 'tab-A')
  assert.deepEqual(clone(draft.sending.changes.map((change: any) => [change.id, change.fields])), [['e1', { script: '离线改稿' }]])

  // Restore the same persisted row as a page reload, then simulate a lost acknowledgement.
  const reopened = editor(), routes: string[] = [], requests: any[] = []
  reopened.projects.push(clone(draft.local))
  reopened.serverSnapshots.set('p', clone(draft.base))
  reopened.writers.set('p', { clientId: draft.clientId, sequence: draft.sequence, sending: clone(draft.sending) })
  let server = initial, attempt = 0
  reopened.request((path, method, body) => {
    routes.push(method + ' ' + path)
    requests.push(clone(body))
    if (++attempt === 1) {
      server = applyScriptVideoChanges(server, body.changes)
      throw new TypeError('disconnected after server commit')
    }
    if (attempt === 2) {
      reopened.projects[0].episodes[0].script = '继续编辑'
      server.title = '其他页面的项目名'
    }
    if (attempt > 2) server = applyScriptVideoChanges(server, body.changes)
    return Promise.resolve({ project: summary(body.sequence + 1, server.title), episodes: [server.episodes[0]],
      sequence: body.sequence, revision: body.sequence + 1 })
  })
  await assert.rejects(reopened.view.syncProject('p'), /disconnected/)
  await reopened.view.syncProject('p')
  assert.deepEqual(requests[0], requests[1])
  assert.deepEqual(requests.map(req => req.sequence), [1, 1, 2])
  assert.equal(routes.every(path => path === 'PATCH /projects/p/changes'), true)
  assert.equal(server.episodes[0].script, '继续编辑')
  assert.equal(reopened.projects[0].title, '其他页面的项目名')
  assert.equal(reopened.projects[0].episodes[1]._loaded, false)
  assert.equal(reopened.disk.at(-1), undefined)
  assert.equal(reopened.view.writeStatus('p'), false)
})

test('分集正文和共享目录独立按版本更新，迟到的旧响应不能使当前正文回退', async () => {
  const app = editor()
  app.load()
  app.request(async () => ({ episode: episode('最新正文'), revision: 7, episodeRevision: 7 }))
  await app.view.refreshProject('p', 'e1', undefined, false)
  app.request(async () => summary(6, '共享新标题'))
  await app.view.refreshProject('p')
  assert.equal(app.projects[0].title, '共享新标题')
  assert.equal(app.projects[0].episodes[0].script, '最新正文')
  assert.equal(app.projects[0].revision, 7)
  app.request(async () => ({ episode: episode('旧正文'), revision: 5, episodeRevision: 5 }))
  await app.view.refreshProject('p', 'e1', undefined, false)
  assert.equal(app.projects[0].episodes[0].script, '最新正文')
  assert.equal(app.projects[0].episodes[1]._loaded, false)
  assert.equal(app.view.writeStatus('p'), false)
})

test('视频提示词保存中撤回时，轮询先读到已提交稿也会保留用户最后一次编辑', async () => {
  const app = editor(), started = Promise.withResolvers<void>(), ack = Promise.withResolvers<void>()
  const serverEpisode = { ...episode('正文'), cards: [{ id: 'card', prompt: '原提示词', shots: [] }] }
  app.view.acceptProject(app.view.materialize(summary(1), [serverEpisode]))
  const local = app.projects[0]
  const card = () => local.episodes[0].cards[0]
  let server = clone(local), revision = 1, title = '七天', readBeforeWrite = false
  const requests: any[] = []
  app.request(async (path, method, body) => {
    if (method === 'GET') {
      if (path.includes('view=summary')) return summary(revision, title)
      if (readBeforeWrite) return { episode: serverEpisode, revision: 1, episodeRevision: 1 }
      return { episode: clone(server.episodes[0]), revision, episodeRevision: revision }
    }
    requests.push(clone(body.changes))
    server = applyScriptVideoChanges(server, body.changes)
    revision++
    const response = { project: summary(revision, title), episodes: [clone(server.episodes[0])], sequence: body.sequence, revision }
    if (body.sequence === 1) {
      started.resolve()
      await ack.promise
    }
    return response
  })
  card().prompt = '暂存修改'
  const writing = app.view.syncProject('p')
  await started.promise
  try {
    // A read already in flight can return the state from before the write.
    readBeforeWrite = true
    await app.view.refreshProject('p', 'e1', undefined, false)
    assert.equal(card().prompt, '暂存修改')
    readBeforeWrite = false

    card().prompt = '原提示词'
    title = '其他页面的新项目名'
    await app.view.refreshProject('p', 'e1')
    assert.equal(card().prompt, '原提示词')
    assert.equal(local.title, title)
    title = '其他页面的第二次更名'
    revision++
    await app.view.refreshProject('p', 'e1')
    assert.equal(card().prompt, '原提示词')
    assert.equal(local.title, title)
  } finally {
    ack.resolve()
    await writing
  }
  assert.equal(server.episodes[0].cards[0].prompt, '原提示词')
  assert.deepEqual(requests.map(changes => changes.map((change: any) => [change.target, change.fields])), [
    [['card', { prompt: '暂存修改' }]],
    [['card', { prompt: '原提示词' }]],
  ])
  assert.equal(app.view.writeStatus('p'), false)
})
