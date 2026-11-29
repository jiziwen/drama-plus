import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import * as icons from 'lucide-vue-next'
import ts from 'typescript'
import { readCodexImportPackages } from '../app/utils/scriptVideoCodexImportFiles.ts'
import { makeZip } from './fixtures/zip.mjs'

const filename = 'ScriptVideoCodexImport.vue'
const source = readFileSync(new URL('../app/components/' + filename, import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename })
assert.deepEqual(errors, [])
const script = compileScript(descriptor, { id: 'codex-import' })
const template = compileTemplate({ source: descriptor.template.content, id: 'codex-import', filename, compilerOptions: { bindingMetadata: script.bindings } })
assert.deepEqual(template.errors, [])
const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
const renderedTemplate = {}
runInNewContext(ts.transpile(template.code, { module: ts.ModuleKind.CommonJS }), {
  exports: renderedTemplate,
  require: () => ({ ...vue, withDirectives: node => node }),
})

function fixture(respond, open = async () => {}) {
  const calls = [], saves = [], events = [], exported = {}
  let id = 0
  const providers = {
    vue: { ...vue, onBeforeUnmount() {}, useId: () => `codex-${++id}` },
    'lucide-vue-next': icons,
    'vue-sonner': { toast: { success() {} } },
    '~/utils/scriptVideoCodexImportFiles': { readCodexImportPackages },
    '~/utils/scriptVideoClient': {
      ScriptVideoRequestError: Error,
      scriptVideoRequest: async (path, method, body) => {
        const payload = JSON.parse(JSON.stringify(body))
        calls.push({ path, method, payload })
        return respond(path, payload)
      },
    },
  }
  runInNewContext(outputText, { exports: exported, AbortController, Error, require: key => providers[key] })
  const props = vue.reactive({
    projectId: 'project-a', projectTitle: '已有项目', beforeRequest: async id => { saves.push(id) }, afterImport: open,
  })
  const state = exported.default.setup(props, { expose() {}, emit: (...event) => events.push(event) })
  const add = (...files) => state.addFiles({ target: { files, value: '' } })
  const setup = vue.proxyRefs(state)
  const render = () => renderedTemplate.render({}, [], props, setup)
  return { state, calls, add, saves, events, render, props }
}
const file = (name, data) => new File([data], name)
const synopsis = { targetProjectId: 'project-a', targetProjectTitle: '已有项目', changes: [], issues: [], canCommit: true, conflicts: [], confirmation: 'certified' }

function flatten(node) {
  return node && typeof node === 'object' ? [node, ...(Array.isArray(node.children) ? node.children.flatMap(flatten) : [])] : []
}

test('向当前项目导入分集，不再显示新建项目选项；文件按钮匹配可见状态、禁用和移除回焦', async () => {
  const { state, add, render } = fixture(() => assert.fail('本地选择文件不应发起预检'))
  const nodes = () => flatten(render())
  const pick = () => nodes().find(node => node.type === 'button' && node.props?.class === 'file-picker')
  const count = () => nodes().find(node => node.props?.class === 'file-count')?.children
  const destinations = nodes().filter(node => node.type === 'input' && node.props?.type === 'radio')
  assert.deepEqual(destinations, [])
  assert.ok(nodes().some(node => node.type === 'strong' && node.children === '已有项目'))
  const input = nodes().find(node => node.type === 'input' && node.props?.type === 'file')
  assert.deepEqual(input.props.accept.split(','), ['.zip', 'application/zip', 'application/json', '.json'])
  assert.ok(Object.hasOwn(input.props, 'hidden') && Object.hasOwn(input.props, 'multiple'))
  assert.equal(count(), '尚未选择文件')
  let opened = 0, focused = 0
  state.fileInput.value = { click: () => opened++ }
  state.fileTrigger.value = { focus: () => focused++ }
  pick().props.onClick()
  assert.equal(opened, 1)

  state.working.value = true
  assert.equal(pick().props.disabled, true)
  pick().props.onClick()
  assert.equal(opened, 1)
  state.working.value = false

  add(file('资产包.json', '{}'), file('分镜.json', '{}'))
  assert.equal(count(), '已选 2 个文件')
  const remove = nodes().find(node => node.props?.['aria-label'] === '移除 资产包.json')
  await remove.props.onClick()
  assert.equal(count(), '已选 1 个文件')
  assert.equal(focused, 1)
})

test('更多菜单打开制作包导入，保留常驻菜单按钮作为焦点返回目标', () => {
  const filename = 'script-to-video.vue'
  const page = readFileSync(new URL('../app/pages/preview/' + filename, import.meta.url), 'utf8')
  const { template, scriptSetup } = parse(page, { filename }).descriptor
  const item = template.content.match(/<AppMenuItem\b[^>]*>\s*导入 Codex 制作包\s*<\/AppMenuItem>/u)?.[0]
  assert.ok(item)
  const menu = compileTemplate({ source: item, filename, id: 'codex-menu-entry' })
  assert.deepEqual(menu.errors, [])
  const tree = ts.createSourceFile('workspace.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const handler = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'openCodexImport')
  assert.ok(handler)
  const runtime = { dialog: vue.ref(null), workspaceActionsOpen: vue.ref(true) }
  const open = runInNewContext(ts.transpile(`let codexImportTrigger = null\n${handler.getText(tree)}`) +
    '\n;({ openCodexImport, returnTarget: () => codexImportTrigger })', runtime)
  const moreButton = {}, itemButton = {}, exported = {}
  runInNewContext(ts.transpile(menu.code, { module: ts.ModuleKind.CommonJS }), {
    exports: exported, require: () => ({ ...vue, resolveComponent: () => 'button' }),
  })
  const rendered = exported.render({
    openCodexImport: open.openCodexImport, workspaceActionsTrigger: moreButton, workspaceActionsOpen: true,
  }, [])
  rendered.props.onClick({ currentTarget: itemButton })
  assert.equal(runtime.dialog.value, 'codex-import')
  assert.equal(runtime.workspaceActionsOpen.value, false)
  assert.equal(open.returnTarget(), moreButton)
})

test('选择多个文件，经新决策预检后才可提交，打开失败可重开而不重复导入', async () => {
  let openings = 0
  const { state, calls, add, saves } = fixture((path, payload) => {
    if (path === '/codex-import/commit') return { projectId: 'project-a', episodeIds: ['ep3'] }
    if (payload.decisions['conflict-id'] === 'keep') return synopsis
    return { ...synopsis, canCommit: false, confirmation: 'old', conflicts: [{ key: 'conflict-id' }] }
  }, async (id, episodes) => {
    assert.deepEqual([id, episodes], ['project-a', ['ep3']])
    if (++openings === 1) throw new Error('离线')
  })
  add(file('资产包.json', '\uFEFF{"kind":"assets"}'), file('第三集.json', '{"kind":"storyboard"}'))
  await state.commit()
  assert.equal(calls.length, 0)
  await state.preview()
  state.decisions.value['conflict-id'] = 'keep'
  state.markDecisionsChanged()
  await state.commit()
  assert.equal(calls.length, 1)
  await state.preview()
  await state.commit()
  assert.equal(calls[2].path, '/codex-import/commit')
  assert.deepEqual(calls[2].payload, { targetProjectId: 'project-a', packages: [{kind:'assets'}, {kind:'storyboard'}],
    decisions: { 'conflict-id': 'keep' }, confirmation: 'certified' })
  assert.equal(state.errorMessage.value, '离线')
  await state.openResult()
  await state.commit()
  assert.equal(openings, 2)
  assert.equal(calls.length, 3)
  assert.deepEqual(saves, ['project-a', 'project-a', 'project-a'])
})

test('选一个 ZIP 即可预检并导入项目资产和多集分镜', async () => {
  const packages = [
    { kind: 'codex-assets', projectKey: 'project-key' },
    { kind: 'codex-storyboard', projectKey: 'project-key', episodeId: 'ep3' },
    { kind: 'codex-storyboard', projectKey: 'project-key', episodeId: 'ep4' },
  ]
  const zip = makeZip([
    { name: '交付/项目资产.json', data: '\uFEFF' + JSON.stringify(packages[0]) },
    { name: '交付/第003集分镜.json', data: JSON.stringify(packages[1]), method: 0 },
    { name: '交付/第004集分镜.json', data: JSON.stringify(packages[2]) },
    { name: '__MACOSX/._项目资产.json', data: 'ignored' },
    { name: '说明.txt', data: '制作包' },
  ], '第三至第四集制作包.zip')
  const { state, calls, add } = fixture(path => path.endsWith('/commit')
    ? { projectId: 'project-a', episodeIds: ['ep3', 'ep4'] } : synopsis)
  add(zip)
  assert.equal(state.files.value.length, 1)
  await state.preview()
  await state.commit()
  assert.deepEqual(calls.map(({ path, payload }) => [path, payload.packages]), [
    ['/codex-import/preview', packages],
    ['/codex-import/commit', packages],
  ])
})

test('ZIP 条目错误或没有 JSON 时显示原因，预检不提交残缺制作包', async () => {
  const { state, calls, add } = fixture(() => assert.fail('坏制作包不应发送给服务端'))
  const goodEntry = { name: '项目资产.json', data: '{}' }
  for (const [archive, message] of [
    [makeZip([goodEntry, { name: '分镜.json', data: '{' }], '坏分镜.zip'), /坏分镜\.zip[\s\S]*分镜\.json/],
    [makeZip([goodEntry, { name: '分镜.json', data: '{}', badCrc: true }], '坏校验.zip'), /坏校验\.zip[\s\S]*校验失败/],
    [makeZip([{ name: '说明.txt', data: '说明' }], '空制作包.zip'), /没有可导入/],
  ]) {
    add(archive)
    await state.preview()
    assert.match(state.errorMessage.value, message)
    await state.removeFile(0)
  }
  assert.equal(calls.length, 0)
})

test('坏文件可移除，切换当前项目使旧确认失效，请求保留服务端字段提示', async () => {
  const { state, calls, add, props } = fixture((_path, payload) => {
    if (payload.targetProjectId === 'project-a') return synopsis
    throw Object.assign(new Error('导入数据无效'), { issues: [
      { path: 'assets.0.image', code: 'IMAGE_PENDING', message: '待补图' },
      { path: 'assets.0.id', code: 'invalid', message: '缺少编号' },
    ] })
  })
  add(file('坏文件.json', '{'), file('可读.json', '{}'))
  await state.preview()
  assert.match(state.errorMessage.value, /坏文件\.json/)
  assert.equal(calls.length, 0)
  state.removeFile(0)
  await state.preview()
  assert.ok(state.report.value.canCommit)
  props.projectId = 'project-b'
  await vue.nextTick()
  await state.commit()
  assert.equal(calls.length, 1)
  await state.preview()
  assert.equal(calls[1].payload.targetProjectId, 'project-b')
  assert.equal(state.errorIssues.value.length, 1)
  assert.equal(state.errorIssues.value[0].path, 'assets.0.id')
})

test('没有打开项目时不允许预检或提交，不隐式创建项目', async () => {
  const { state, calls, add, props, render } = fixture(() => assert.fail('没有目标项目不能发请求'))
  props.projectId = ''
  await vue.nextTick()
  add(file('制作包.json', '{}'))
  const button = flatten(render()).find(node => node.type === 'button' && node.children?.includes('去重并预检'))
  assert.equal(button.props.disabled, true)
  await state.preview()
  assert.match(state.errorMessage.value, /先打开.*项目/)
  state.report.value = synopsis
  await state.commit()
  assert.equal(calls.length, 0)
})

test('预检隐藏缺图和缺音频，置顶校验错误并保留其它提醒', async () => {
  const mediaIssues = [
    { code: 'IMAGE_PENDING', severity: 'warning' },
    { code: 'VOICE_PENDING', severity: 'warning' },
  ]
  const { state, calls, add } = fixture((path, payload) => {
    if (path === '/codex-import/commit') return { projectId: 'project-a', episodeIds: ['ep3'] }
    if (payload.decisions['episode:ep3'] === 'import') return { ...synopsis, issues: mediaIssues }
    return {
      ...synopsis, canCommit: false, conflicts: [{ key: 'episode:ep3' }],
      issues: [...mediaIssues, { code: 'PROMPT_DIALOGUE_SPEAKER', severity: 'warning' },
        { code: 'BOARD_SCRIPT_MISMATCH', severity: 'error' }],
    }
  })
  add(file('制作包.json', '{}'))
  await state.preview()
  assert.deepEqual(Array.from(state.previewIssues.value, issue => issue.code), ['BOARD_SCRIPT_MISMATCH', 'PROMPT_DIALOGUE_SPEAKER'])
  assert.equal(state.blockingIssueCount.value, 1)
  assert.equal(state.pendingConflictCount.value, 1)
  await state.commit()
  assert.equal(calls.length, 1)
  state.decisions.value['episode:ep3'] = 'import'
  state.markDecisionsChanged()
  await state.preview()
  assert.equal(state.previewIssues.value.length, 0)
  await state.commit()
  assert.equal(calls[2].path, '/codex-import/commit')
})
