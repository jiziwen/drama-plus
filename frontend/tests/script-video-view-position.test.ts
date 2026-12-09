import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import {
  captureScriptVideoScroll,
  readScriptVideoViewPosition,
  restoreScriptVideoScroll,
  restoreScriptVideoStage,
  writeScriptVideoViewPosition,
  type ScriptVideoViewPosition,
} from '../app/utils/scriptVideoViewPosition'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

function inTab<T>(storage: ReturnType<typeof memoryStorage>, callback: () => T) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { value: { sessionStorage: storage }, configurable: true })
  try { return callback() }
  finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
}

test('刷新后从同一浏览器标签页恢复项目、分集、片段和滚动位置', () => {
  const position: ScriptVideoViewPosition = {
    projectId: 'seven', episodeId: 'ep54', stage: 'production', cardId: 'card2', tab: 'prompt',
    scroll: { prompt: { top: 215, left: 0 }, segments: { top: 0, left: 176 } },
  }
  const storage = memoryStorage()
  inTab(storage, () => writeScriptVideoViewPosition(position))
  assert.deepEqual(inTab(storage, readScriptVideoViewPosition), position)

  const otherTab = memoryStorage()
  assert.equal(inTab(otherTab, readScriptVideoViewPosition), undefined)
  inTab(otherTab, () => writeScriptVideoViewPosition({ projectId: 'different' }))
  assert.deepEqual(inTab(otherTab, readScriptVideoViewPosition), { projectId: 'different' })
  assert.deepEqual(inTab(storage, readScriptVideoViewPosition), position)
})

test('无效和损坏的存储回到可用的选择', () => {
  const storage = memoryStorage()
  storage.setItem('script-video-view-position', '{invalid')
  assert.equal(inTab(storage, readScriptVideoViewPosition), undefined)
  storage.setItem('script-video-view-position', JSON.stringify({
    projectId: 'seven', episodeId: 'ep54', stage: 'video', tab: 'invalid', outputMode: 'external', cardId: 123,
  }))
  assert.deepEqual(inTab(storage, readScriptVideoViewPosition), { projectId: 'seven', episodeId: 'ep54' })
  storage.setItem('script-video-view-position', JSON.stringify({ episodeId: 'ep54', stage: 'production' }))
  assert.equal(inTab(storage, readScriptVideoViewPosition), undefined)
  const blocked = () => { throw new Error('Session storage is blocked') }
  inTab({ getItem: blocked, setItem: blocked }, () => {
    assert.doesNotThrow(() => writeScriptVideoViewPosition({ projectId: 'seven' }))
    assert.equal(readScriptVideoViewPosition(), undefined)
  })
})

test('恢复时按当前分集前置条件选择可用的制作步骤', () => {
  const ready = { hasStoryboard: true }
  assert.equal(restoreScriptVideoStage(undefined, ready), undefined)
  assert.equal(restoreScriptVideoStage('materials', ready), 'materials')
  assert.equal(restoreScriptVideoStage('production', ready), 'production')
  assert.equal(restoreScriptVideoStage('outline', ready), 'materials')
  assert.equal(restoreScriptVideoStage('production', { hasStoryboard: false }), 'production')
})

function panels(values: Record<string, { scrollTop: number; scrollLeft: number }>) {
  return { querySelector: (selector: string) => values[selector] ?? null } as unknown as HTMLElement
}

test('独立还原提示词及片段轨道的滚动，并忽略无效坐标', () => {
  const initial = panels({
    '.sv-body': { scrollTop: 0, scrollLeft: 0 },
    'textarea.sv-prompt-input': { scrollTop: 215, scrollLeft: 0 },
    '.vp-card-track': { scrollTop: 0, scrollLeft: 176 },
  })
  const offsets = captureScriptVideoScroll(initial)
  assert.deepEqual(offsets, { prompt: { top: 215, left: 0 }, segments: { top: 0, left: 176 } })
  const target = {
    '.sv-body': { scrollTop: 10, scrollLeft: 11 },
    '.vp-outline-list': { scrollTop: 12, scrollLeft: 13 },
    'textarea.sv-prompt-input': { scrollTop: 0, scrollLeft: 0 },
    '.vp-card-track': { scrollTop: 0, scrollLeft: 0 },
  }
  restoreScriptVideoScroll(panels(target), {
    ...offsets,
    editor: { top: -2, left: -3 },
    outline: { top: 30, left: 0 },
    script: { top: 99, left: 99 },
  })
  assert.deepEqual(target, {
    '.sv-body': { scrollTop: 0, scrollLeft: 0 },
    '.vp-outline-list': { scrollTop: 12, scrollLeft: 13 },
    'textarea.sv-prompt-input': { scrollTop: 215, scrollLeft: 0 },
    '.vp-card-track': { scrollTop: 0, scrollLeft: 176 },
  })
})

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const start = page.indexOf('async function selectEpisode(')
const end = page.indexOf('async function leaveEpisode(', start)
const controller = ts.transpileModule(page.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText

test('进入分集后按服务端最新片段恢复，已移除的片段保留分集默认选项', async () => {
  const episode = { id: 'ep54', confirmed: true, outlineConfirmed: true }
  async function open(cardId: string) {
    let loaded = false
    const requestController = new AbortController()
    const state = {
      alive: true,
      currentProject: { value: { id: 'seven', episodes: [episode] } }, currentEpisode: { value: episode },
      episodeNavigationBusy: { value: false }, selectingEpisode: { value: false },
      episodeAccessNotice: { value: '' }, selectedProjectId: { value: 'seven' }, selectedEpisodeId: { value: '' }, selectedCardId: { value: '' },
      cards: { value: [{ id: 'removed' }] }, hasStoryboard: { value: true }, restoredStage: { value: undefined },
      editorTab: { value: 'prompt' }, dialog: { value: null },
      isSelectedEpisode: () => false, persistBeforeNavigation: async () => {},
      localProject: () => loaded ? { episodes: [episode] } : undefined, sharedLoaded: new Set(), navigator: { onLine: true },
      requestController,
      refreshProject: async (...args: unknown[]) => {
        assert.deepEqual(args, ['seven', 'ep54', requestController.signal, false, 'snapshot'])
        loaded = true
        const cards = [{ id: 'first' }, { id: 'second' }]
        state.cards.value = cards
        state.selectedCardId.value = cards[0]!.id
      },
      restoreScriptVideoStage, restoreEpisodeAIJobs: async () => {},
      toast: { error: (error: string) => assert.fail(error) },
    }
    const selectEpisode = runInNewContext(`${controller}\nselectEpisode`, state)
    await selectEpisode('ep54', { projectId: 'seven', episodeId: 'ep54', cardId, stage: 'production', tab: 'continuity' })
    return [state.selectedEpisodeId.value, state.restoredStage.value, state.selectedCardId.value, state.editorTab.value]
  }
  assert.deepEqual(await open('second'), ['ep54', 'production', 'second', 'continuity'])
  assert.deepEqual(await open('removed'), ['ep54', 'production', 'first', 'prompt'])
})

test('两个操作者独立切换制作页面，同步分集内容不会改变另一人的页面', async () => {
  const { computed, ref, reactive, watch, nextTick } = await import('vue')
  const sharedEpisode = reactive({ stage: 'materials' })
  const fragment = page.slice(page.indexOf('const stage = computed({'), page.indexOf('const script = computed({'))
  const compiled = ts.transpileModule(fragment, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  function openTab() {
    const context = {
      computed, watch, currentEpisode: ref(sharedEpisode), hasStoryboard: ref(true),
      restoredStage: ref('materials'), editorTab: ref('prompt'),
    }
    return { stage: runInNewContext(`${compiled}\nstage`, context) as { value: string }, context }
  }
  const first = openTab(), second = openTab()
  first.stage.value = 'production'
  await nextTick()
  assert.equal(first.stage.value, 'production')
  assert.equal(second.stage.value, 'materials')
  assert.equal(sharedEpisode.stage, 'materials')
  sharedEpisode.stage = 'production'
  await nextTick()
  assert.equal(second.stage.value, 'materials')
  second.stage.value = 'production'
  first.stage.value = 'materials'
  assert.equal(second.stage.value, 'production')
  second.context.hasStoryboard.value = false
  assert.equal(second.stage.value, 'production')
})

test('首次进入后远程阶段更新不改变本地阶段，重开分集时使用最新默认', async () => {
  const episode = { id: 'ep54', stage: 'materials', confirmed: true, outlineConfirmed: true }
  const state = {
    alive: true, currentProject: { value: { id: 'seven', episodes: [episode] } }, currentEpisode: { value: episode },
    episodeNavigationBusy: { value: false }, selectingEpisode: { value: false }, episodeAccessNotice: { value: '' },
    selectedProjectId: { value: 'seven' }, selectedEpisodeId: { value: '' }, selectedCardId: { value: '' },
    cards: { value: [{ id: 'first' }] }, hasStoryboard: { value: true }, restoredStage: { value: undefined as string | undefined },
    editorTab: { value: 'prompt' }, dialog: { value: null },
    isSelectedEpisode: () => false, persistBeforeNavigation: async () => {},
    localProject: () => ({ episodes: [episode] }), sharedLoaded: new Set(), navigator: { onLine: false },
    refreshProject: async () => {}, restoreScriptVideoStage, restoreEpisodeAIJobs: async () => {},
    toast: { error: (error: string) => assert.fail(error) },
  }
  const selectEpisode = runInNewContext(`${controller}\nselectEpisode`, state)
  await selectEpisode('ep54')
  assert.equal(state.restoredStage.value, 'materials')
  episode.stage = 'production'
  assert.equal(state.restoredStage.value, 'materials')
  state.selectedEpisodeId.value = ''
  await selectEpisode('ep54')
  assert.equal(state.restoredStage.value, 'production')
  state.selectedEpisodeId.value = ''
  await selectEpisode('ep54', { projectId: 'seven', episodeId: 'ep54', stage: 'materials' })
  assert.equal(state.restoredStage.value, 'materials')
})

test('导入多集剧本后保存项目并跳转到首集剧本与资产阶段', async () => {
  const start = page.indexOf('async function commitScriptImport(')
  const end = page.indexOf('function openProjectVideoExport(', start)
  const source = ts.transpileModule(page.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  const existing = { id: 'ep1', number: 1, title: '未命名分集', script: '', confirmed: false, confirmedScript: '', _loaded: true }
  const project = { id: 'seven', episodes: [existing] }
  const selectedCalls: Array<[string, ScriptVideoViewPosition | undefined, boolean | undefined]> = []
  const extracted: string[][] = []
  let nextCreated = 1
  const context = {
    alive: true,
    currentProject: { value: project },
    scriptImportCommitting: { value: false },
    scriptImportComponent: { value: { finishCommit() {} } },
    selectedEpisodeId: { value: '' },
    restoredStage: { value: 'production' },
    hasStoryboard: { value: false },
    dialog: { value: 'script-import' },
    refreshProject: async () => {},
    scriptComparisonText: (value: string) => value.trim(),
    makeEpisode: (title: string, number: number) => ({
      id: `ep-new-${++nextCreated}`, number, title, script: '', confirmed: false, confirmedScript: '',
    }),
    saveProjectNow: async () => {},
    selectEpisode: async (id: string, position?: ScriptVideoViewPosition, alreadyFetched?: boolean) => {
      selectedCalls.push([id, position, alreadyFetched])
    },
    extractAllPendingAssets: async ({ episodeIds }: { episodeIds: string[] }) => {
      extracted.push(episodeIds)
    },
    toast: { success: () => {}, error: () => {} },
  }
  const commitScriptImport = runInNewContext(`${source}\ncommitScriptImport`, context)
  await commitScriptImport({
    items: [
      { action: 'update', targetEpisodeId: 'ep1', number: 1, title: '第1集 开篇', episode: { title: '第1集 开篇', number: 1, script: '第一集正文' } },
      { action: 'create', number: 2, title: '第2集 续篇', episode: { title: '第2集 续篇', number: 2, script: '第二集正文' } },
    ],
    extractAfterImport: true,
  })
  assert.equal(project.episodes.length, 2)
  assert.equal(existing.script, '第一集正文')
  assert.equal(project.episodes[1]!.script, '第二集正文')
  assert.equal(context.dialog.value, null)
  assert.equal(selectedCalls.length, 1)
  assert.equal(selectedCalls[0]![0], 'ep1')
  assert.equal(selectedCalls[0]![1]?.stage, 'materials')
  assert.deepEqual(JSON.parse(JSON.stringify(extracted)), [['ep1', 'ep-new-2']])
})
