import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import { buildScriptVideoAssetPackage } from '../../backend/src/services/script-video-asset-package.ts'
import { useScriptVideoAssetImageProgress } from '../app/composables/useScriptVideoAssetImageProgress.ts'
import { referenceAudioError } from '../app/utils/scriptVideoAudioPicker.ts'
import { thumbOf } from '../app/composables/useMedia.ts'
import {
  scriptVideoPrimaryAssetIds,
  scriptVideoPrimaryPackageVersion,
  scriptVideoVisibleAssetPackages,
} from '../app/utils/scriptVideoEpisodeAssets.ts'

const { computed, ref } = vue
const source = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start, `Asset manager section exists: ${startMarker}`)
  return source.slice(start, end)
}
const controller = ts.transpileModule([
  section('const projectAssetPackage =', 'const episodeAssets ='),
  section('const assetManageSearch =', 'const validation ='),
  section('const assetKinds =', 'const kindLabel ='),
  section('function editAsset(', 'function requireSharedProjectEdit('),
  section('function uniqueName(', 'function promptAudioName('),
  section('function changeAssetKind(', 'function saveCharacterVoiceAudio('),
  section('function renameManagedAssetVersion(', 'const assetDeleteDialog'),
].join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText
const episodeController = ts.transpileModule(section('const episodeAssetKind =', 'const selectedCardId ='), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText

function manager(extraAssets = []) {
  const assets = ref([
    { id: 'guard', kind: 'character', name: 'Gatekeeper', sourcePath: 'Characters/守卫.png' },
    { id: 'hero', kind: 'character', name: '顾凌天', sourcePath: '角色/顾凌天_黑衣.png' },
    { id: 'gate', kind: 'scene', name: '北城门', sourcePath: 'Scenes/Gate.png' },
    { id: 'cup', kind: 'prop', name: '毒酒碗' },
    { id: 'beast', kind: 'creature', name: '妖兽', sourcePath: '生物/妖兽.png' },
    ...extraAssets,
  ])
  const episodeAssets = ref([assets.value[1], assets.value[2]])
  const episodeKey = ref('project/episode-1')
  const dialog = ref(null)
  const editingAssetId = ref('')
  const saved = []
  let nextAssetId = 0
  const state = runInNewContext(controller + episodeController + `\n;({
    assetManageSearch, assetManageKind, managedAssets, assetManageTabs, onAssetManageTabKeydown, editAsset, openAssetDetail,
    episodeAssetKind, episodeAssetTabs, visibleEpisodeAssetPackages, expandedEpisodeAssetPackages, toggleEpisodeAssetPackage,
    managedAssetPackages, editingManagedAsset, selectManagedAsset, managedAssetChildDraft,
    beginManagedAssetChild, cancelManagedAssetChild, createManagedAssetChild, onManagedAssetEditorCancel, renameManagedAssetVersion, changeAssetKind,
  })`, {
    computed, ref, watch: vue.watch, nextTick: vue.nextTick, assets, episodeAssets, episodeKey, dialog, editingAssetId,
    buildScriptVideoAssetPackage, scriptVideoVisibleAssetPackages, scriptVideoPrimaryPackageVersion, currentProject: computed(() => ({ id: 'project', assets: assets.value })),
    requireSharedProjectEdit: () => true, previewId: kind => `${kind}-${++nextAssetId}`,
    saveProjectNow: async id => saved.push(id), toast: { error: assert.fail },
  })
  return { ...state, assets, episodeAssets, episodeKey, dialog, editingAssetId, saved }
}

const visibleIds = manager => Array.from(manager.managedAssets.value, asset => asset.id)
const tabCounts = manager => Object.fromEntries(Array.from(manager.assetManageTabs.value, tab => [tab.value, tab.count]))

test('不同页面从服务端共享同轮生图总数和已完成结果', () => {
  const initial = { id: 'project', assets: [
    { id: 'hero', imageStatus: 'completed', imageBatchId: 'batch' },
    { id: 'gate', imageStatus: 'failed', imageBatchId: 'batch' },
    { id: 'cup', imageStatus: 'generating', imageBatchId: 'batch' },
    { id: 'unrelated', imageStatus: 'completed' },
  ] }
  const project = ref(structuredClone(initial))
  const otherPage = ref(structuredClone(initial))
  const submissions = vue.reactive(new Set())
  const progress = useScriptVideoAssetImageProgress(project, submissions)
  const otherProgress = useScriptVideoAssetImageProgress(otherPage, new Set())
  assert.deepEqual(progress.value, { total: 3, settled: 2, running: 1, succeeded: 1, failed: 1, waitingForImage: 0, submitting: 0 })
  assert.deepEqual(otherProgress.value, progress.value)

  otherPage.value.assets[2].imageStatus = 'delivery_pending'
  assert.deepEqual(otherProgress.value, { total: 3, settled: 3, running: 0, succeeded: 1, failed: 1, waitingForImage: 1, submitting: 0 })

  otherPage.value = { id: 'other-project', assets: [{ id: 'unrelated', imageStatus: 'completed' }] }
  assert.equal(otherProgress.value, null)
  otherPage.value = { id: 'project', assets: [
    { id: 'hero', imageStatus: 'completed' },
    { id: 'gate', imageStatus: 'generating', imageBatchId: 'next-batch' },
  ] }
  assert.equal(otherProgress.value.total, 1)
  assert.equal(otherProgress.value.running, 1)
})

test('资产缩略图加载失败时只尝试一次原图，换图后重置预览', (t) => {
  const filename = 'ScriptVideoPreviewAssetImage.vue'
  const source = readFileSync(new URL(`../app/components/${filename}`, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename })
  const script = compileScript(descriptor, { id: filename, inlineTemplate: true })
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exported = {}
  runInNewContext(outputText, { exports: exported, require: name => {
    if (name === 'vue') return vue
    if (name === 'lucide-vue-next') return { Headphones: () => null }
    assert.equal(name, '~/composables/useMedia')
    return { thumbOf }
  }, computed: vue.computed, ref: vue.ref, watch: vue.watch })

  const asset = vue.reactive({ image: '/static/uploads/旧图.png', name: '旧场景', kind: 'scene' })
  const scope = vue.effectScope()
  t.after(() => scope.stop())
  const draw = scope.run(() => exported.default.setup({ asset }, { expose() {} }))
  const render = () => draw({}, [])
  const fail = node => node.props.onError({ currentTarget: { getAttribute: () => node.props.src } })

  assert.equal(render().props.src, thumbOf(asset.image))
  fail(render())
  assert.equal(render().props.src, asset.image)
  fail(render())
  assert.equal(render().children, '图片暂不可用')

  asset.image = '/static/uploads/新图.png'
  assert.equal(render().props.src, thumbOf(asset.image))
  asset.image = 'https://example.test/scene.png'
  assert.equal(render().props.src, asset.image)
  fail(render())
  assert.equal(render().children, '图片暂不可用')
})

test('分类与名称、目录搜索同时生效，搜索忽略大小写且允许没有目录的资产', () => {
  const app = manager()
  app.assetManageSearch.value = 'GATE'
  assert.deepEqual(visibleIds(app), ['guard', 'gate'])
  app.assetManageKind.value = 'scene'
  assert.deepEqual(visibleIds(app), ['gate'])
  app.assetManageKind.value = 'character'
  assert.deepEqual(visibleIds(app), ['guard'])
  app.assetManageSearch.value = '黑衣'
  assert.deepEqual(visibleIds(app), ['hero'])
  app.assetManageKind.value = 'prop'
  assert.deepEqual(visibleIds(app), [])
  app.assetManageSearch.value = '毒酒'
  assert.deepEqual(visibleIds(app), ['cup'])
  app.assetManageSearch.value = ''
  app.assetManageKind.value = 'all'
  assert.equal(app.managedAssets.value.length, 5)
})

test('项目及本集的群众按标记分栏，名字含群的单人仍归角色', () => {
  const app = manager([{ id: 'group', name: '救援小队', kind: 'character', isCrowd: true }])
  app.assets.value[0].name = '李群'
  app.episodeAssets.value = app.assets.value
  assert.equal(tabCounts(app).crowd, 1)
  assert.equal(tabCounts(app).character, 2)
  app.assetManageKind.value = 'crowd'
  app.episodeAssetKind.value = 'crowd'
  assert.deepEqual(visibleIds(app), ['group'])
  assert.equal(app.visibleEpisodeAssetPackages.value[0].versions[0].asset.id, 'group')
  app.assetManageKind.value = 'character'
  assert.deepEqual(visibleIds(app), ['guard', 'hero'])
})

test('Tab 数量不受搜索限制，修改资产类型、导入和删除后实时更新', () => {
  const app = manager()
  const initial = { all: 5, character: 2, crowd: 0, scene: 1, prop: 1, creature: 1, audio: 0 }
  assert.deepEqual(tabCounts(app), initial)
  app.assetManageSearch.value = '没有匹配的名称'
  app.assetManageKind.value = 'character'
  assert.deepEqual(visibleIds(app), [])
  assert.deepEqual(tabCounts(app), initial)
  app.assets.value[0].kind = 'scene'
  assert.deepEqual(tabCounts(app), { ...initial, character: 1, scene: 2 })
  app.assets.value.push({ id: 'hall', kind: 'scene', name: '大堂' })
  assert.deepEqual(tabCounts(app), { ...initial, all: 6, character: 1, scene: 3 })
  app.assets.value.splice(3, 1)
  assert.deepEqual(tabCounts(app), { ...initial, character: 1, scene: 3, prop: 0 })
})

test('本集分类按本集资产统计与筛选，切集后回到全部且项目分类独立', async () => {
  const app = manager()
  const counts = () => Object.fromEntries(Array.from(app.episodeAssetTabs.value, tab => [tab.value, tab.count]))
  const episodeIds = () => Array.from(app.visibleEpisodeAssetPackages.value.flatMap(subject => subject.versions), version => version.assetId)
  assert.deepEqual(counts(), { all: 2, character: 1, crowd: 0, scene: 1, prop: 0, creature: 0, audio: 0 })

  app.assetManageKind.value = 'prop'
  app.episodeAssetKind.value = 'character'
  assert.deepEqual(episodeIds(), ['hero'])
  assert.deepEqual(visibleIds(app), ['cup'])

  app.episodeAssets.value = [app.assets.value[3]]
  app.episodeKey.value = 'project/episode-2'
  await vue.nextTick()
  assert.equal(app.episodeAssetKind.value, 'all')
  assert.deepEqual(episodeIds(), ['cup'])
  assert.equal(counts().character, 0)
  assert.equal(counts().prop, 1)
})

test('本集和项目按资产包展示场景日夜与角色形态，跨类型同名各自独立', async () => {
  const night = { id: 'inn-night', kind: 'scene', name: '红尘客栈·夏叶客房-夜', imageStatus: 'delivery_pending' }
  const day = { id: 'inn-day', kind: 'scene', name: '红尘客栈·夏叶客房-日' }
  const singleScene = { id: 'office-day', kind: 'scene', name: '府衙-日' }
  const human = { id: 'fang-human', kind: 'character', name: '方闲（人形）' }
  const spirit = { id: 'fang-spirit', kind: 'character', name: '方闲（灵体）' }
  const prop = { id: 'fang-prop', kind: 'prop', name: '方闲', assetIdentity: '方闲' }
  const app = manager([night, day, singleScene, human, spirit, prop])
  app.episodeAssets.value = [night, day, human, spirit, prop]

  const packages = app.visibleEpisodeAssetPackages.value
  const versionsOf = subject => Array.from(subject.versions, version => [version.assetId, version.label])
  const room = packages.find(subject => subject.kind === 'scene')
  assert.equal(room.name, '红尘客栈·夏叶客房')
  assert.deepEqual(versionsOf(room), [['inn-night', '夜间'], ['inn-day', '日间']])
  assert.equal(room.versions[0].asset.imageStatus, 'delivery_pending')
  assert.deepEqual(Array.from(packages.filter(subject => subject.name === '方闲'), subject =>
    [subject.kind, Array.from(subject.versions, version => version.assetId)]), [
    ['character', ['fang-human', 'fang-spirit']], ['prop', ['fang-prop']],
  ])
  assert.deepEqual(versionsOf(packages.find(subject => subject.kind === 'prop')), [['fang-prop', '默认']])
  assert.equal(app.episodeAssetTabs.value.find(tab => tab.value === 'scene').count, 1)
  app.toggleEpisodeAssetPackage(room.id)
  assert.ok(app.expandedEpisodeAssetPackages.value.has(room.id))
  app.episodeAssets.value = [night]
  app.episodeKey.value = 'project/episode-2'
  await vue.nextTick()
  assert.equal(app.expandedEpisodeAssetPackages.value.size, 0)
  assert.deepEqual(versionsOf(app.visibleEpisodeAssetPackages.value[0]), [['inn-night', '夜间']])

  const office = app.managedAssetPackages.value.find(subject => subject.name === '府衙')
  assert.equal(office.primary.assetId, singleScene.id)
  assert.equal(office.children.length, 0)
  app.assetManageSearch.value = '夏叶客房'
  const managedRoom = app.managedAssetPackages.value[0]
  assert.deepEqual(versionsOf(managedRoom), [['inn-night', '夜间'], ['inn-day', '日间']])
  assert.equal(managedRoom.primary.assetId, 'inn-night')
  assert.deepEqual(Array.from(managedRoom.children, v => v.assetId), ['inn-day'])
  app.editAsset('inn-day')
  assert.equal(app.dialog.value, 'assets')
  assert.equal(app.editingAssetId.value, 'inn-day')
  assert.equal(app.editingManagedAsset.value.primary, false)
  assert.equal(app.assetManageKind.value, 'scene')
  assert.equal(app.assetManageSearch.value, '')
  app.assetManageSearch.value = '夜间'
  assert.deepEqual(visibleIds(app), ['inn-night'])
  assert.equal(app.managedAssetPackages.value[0].children.length, 0)
  app.assetManageSearch.value = '日间'
  assert.deepEqual(visibleIds(app), ['inn-night', 'inn-day', 'office-day'])
})

test('主图添加子资产先填写草稿，取消不保存，确认后打开独立子资产', () => {
  const app = manager()
  const parent = app.assets.value.find(asset => asset.id === 'cup')
  parent.image = '/static/uploads/original.webp'
  parent.imagePrompt = '原有生图提示词'
  app.editAsset(parent.id)
  assert.equal(app.editingManagedAsset.value.primary, true)
  assert.equal(app.managedAssetPackages.value.find(subject => subject.primary.assetId === parent.id).children.length, 0)
  app.beginManagedAssetChild(parent)
  assert.equal(app.managedAssetChildDraft.value.name, '毒酒碗-子资产')
  assert.equal(app.assets.value.length, 5)
  assert.equal(parent.subjectId, undefined)
  app.cancelManagedAssetChild()
  assert.equal(app.managedAssetChildDraft.value, undefined)
  assert.equal(app.editingManagedAsset.value.assetId, parent.id)
  app.beginManagedAssetChild(parent)
  app.onManagedAssetEditorCancel({ preventDefault() {}, stopPropagation() {} })
  assert.equal(app.managedAssetChildDraft.value, undefined)
  assert.equal(app.assets.value.length, 5)
  assert.deepEqual(app.saved, [])

  app.beginManagedAssetChild(parent)
  app.managedAssetChildDraft.value.name = '毒酒碗-特写'
  app.managedAssetChildDraft.value.versionLabel = '近景'
  app.createManagedAssetChild()
  app.createManagedAssetChild()

  const child = app.editingManagedAsset.value.asset
  assert.equal(app.managedAssetChildDraft.value, undefined)
  assert.equal(app.assets.value.length, 6)
  assert.equal(child.name, '毒酒碗-特写')
  assert.equal(child.versionLabel, '近景')
  assert.equal(child.assetIdentity, '毒酒碗｜近景')
  assert.notEqual(child.id, parent.id)
  assert.equal(child.kind, parent.kind)
  assert.equal(child.subjectId, parent.subjectId)
  assert.ok(child.subjectId)
  assert.equal(child.image, '')
  assert.equal(child.imagePrompt, '')
  assert.equal(parent.image, '/static/uploads/original.webp')
  assert.equal(parent.imagePrompt, '原有生图提示词')
  assert.equal(app.editingManagedAsset.value.primary, false)
  const group = app.managedAssetPackages.value.find(subject => subject.primary.assetId === parent.id)
  assert.deepEqual(Array.from(group.children, version => version.assetId), [child.id])
  app.renameManagedAssetVersion(child, { currentTarget: { value: '  特写  ' } })
  assert.equal(child.versionLabel, '特写')
  assert.equal(parent.versionLabel, undefined)
  assert.deepEqual(app.saved, ['project', 'project'])

  app.changeAssetKind(child, 'scene')
  assert.equal(child.subjectId, undefined)
  app.assetManageKind.value = 'all'
  assert.equal(app.managedAssetPackages.value.find(subject => subject.primary.assetId === child.id).kind, 'scene')
})

test('项目资产的子项横排缩略图，悬停或键盘聚焦可看全名，点击打开共享编辑表单', () => {
  const thumbnails = section('<ul v-if="subject.children.length" class="vp-managed-asset-children"', '</ul>')
  assert.match(thumbnails, /ScriptVideoPreviewAssetImage :asset="asset"/u)
  assert.match(thumbnails, /:aria-label="`编辑子资产 \$\{asset\.name\}`"/u)
  assert.match(thumbnails, /:data-asset-name="asset\.name"/u)
  assert.match(thumbnails, /@click="selectManagedAsset\(asset\.id, \$event\)"/u)
  assert.doesNotMatch(thumbnails, /<(?:strong|small)\b|\{\{/u)

  const styles = section('\n.vp-managed-asset-children {', '\n.vp-managed-asset-editor {')
  assert.match(styles, /display: flex;\s*flex-wrap: wrap;/u)
  assert.match(styles, /button:is\(:hover, :focus-visible\)::after \{[\s\S]*?content: attr\(data-asset-name\);/u)
})

test('分类 Tab 支持左右循环及 Home、End，并把焦点移到新分类', () => {
  const app = manager()
  const focused = []
  let prevented = 0
  const tabs = Array.from({ length: 7 }, (_, index) => ({ focus: () => focused.push(index) }))
  const press = (key, index) => app.onAssetManageTabKeydown({
    key,
    preventDefault() { prevented++ },
    currentTarget: { parentElement: { querySelectorAll(selector) {
      assert.equal(selector, '[role="tab"]')
      return tabs
    } } },
  }, index)

  press('ArrowLeft', 0)
  assert.equal(app.assetManageKind.value, 'audio')
  press('ArrowRight', 6)
  assert.equal(app.assetManageKind.value, 'all')
  press('ArrowRight', 0)
  assert.equal(app.assetManageKind.value, 'character')
  press('End', 1)
  assert.equal(app.assetManageKind.value, 'audio')
  press('Home', 6)
  assert.equal(app.assetManageKind.value, 'all')
  assert.deepEqual(focused, [6, 0, 1, 6, 0])
  assert.equal(prevented, 5)

  press('Enter', 0)
  press('ArrowDown', 0)
  assert.equal(app.assetManageKind.value, 'all')
  assert.equal(prevented, 5)
  assert.deepEqual(focused, [6, 0, 1, 6, 0])
})

test('从引用打开编辑时清空旧搜索并切到目标分类，保证目标资产可见', () => {
  const app = manager()
  app.assetManageKind.value = 'creature'
  app.assetManageSearch.value = '没有匹配的名称'
  assert.deepEqual(visibleIds(app), [])
  app.editAsset('gate')
  assert.equal(app.dialog.value, 'assets')
  assert.equal(app.editingAssetId.value, 'gate')
  assert.equal(app.assetManageSearch.value, '')
  assert.equal(app.assetManageKind.value, 'scene')
  assert.deepEqual(visibleIds(app), ['gate'])

  app.assetManageSearch.value = '旧搜索'
  app.editAsset('removed')
  assert.equal(app.assetManageSearch.value, '')
  assert.equal(app.assetManageKind.value, 'all')
  assert.equal(app.managedAssets.value.length, 5)
})

test('批量生图可切换未生成和所有，可限定主图或勾选范围，跳过待取回与运行中的任务', () => {
  assert.match(
    source,
    /@click="openBatchImageDialog"[\s\S]*?v-model="batchImageMode"[\s\S]*?@click="confirmBatchImages"/u,
  )
  const imageGenerationController = ts.transpileModule([
    section('const projectAssetPackage =', 'const episodeAssets ='),
    section('const selectedAssetImages =', 'const assetManageSearch ='),
    section('const replacingImages =', 'async function replaceAssetImage('),
    section('function assetImageRunning(', 'function assetImageStatusLabel('),
  ].join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  const assets = ref([
    { id: 'gate', kind: 'scene', name: '北城门', imagePrompt: '北城门白天' },
    { id: 'gate-night', kind: 'scene', name: '北城门-夜', subjectId: 'scene:北城门', versionLabel: '夜间', imagePrompt: '北城门夜景' },
    { id: 'hero', kind: 'character', name: '顾凌天', imagePrompt: '顾凌天常服' },
    { id: 'hero-hurt', kind: 'character', name: '顾凌天-战损', assetIdentity: '顾凌天｜战损', versionLabel: '战损', imagePrompt: '顾凌天战损' },
  ])
  const assetManageKind = ref('all')
  const { batchAssetImageTargets, replacingImages, selectedAssetImages, batchPrimaryOnly, batchImageMode, openBatchImageDialog } = runInNewContext(
    imageGenerationController + '\n;({ batchAssetImageTargets, replacingImages, selectedAssetImages, batchPrimaryOnly, batchImageMode, openBatchImageDialog })',
    { assets, currentProject: computed(() => ({ id: 'project', assets: assets.value })), computed, ref,
      assetManageKind, reactive: vue.reactive, useScriptVideoAssetImageProgress,
      buildScriptVideoAssetPackage, scriptVideoVisibleAssetPackages, scriptVideoPrimaryAssetIds },
  )

  const targetIds = () => Array.from(batchAssetImageTargets.value, asset => asset.id)
  assert.deepEqual(targetIds(), ['gate', 'hero'])
  batchPrimaryOnly.value = false
  assert.deepEqual(targetIds(), ['gate', 'gate-night', 'hero', 'hero-hurt'])
  openBatchImageDialog()
  assert.equal(batchPrimaryOnly.value, true)
  assert.deepEqual(targetIds(), ['gate', 'hero'])
  // 主图进入生成中 / delivery_pending / 失败 / 替换中等状态切换
  assets.value = [{ ...assets.value[0], imageStatus: 'generating' }, ...assets.value.slice(1)]
  assert.deepEqual(targetIds(), ['hero'])
  assets.value = [{ ...assets.value[0], imageStatus: 'delivery_pending', imageTaskId: 63 }, ...assets.value.slice(1)]
  assert.deepEqual(targetIds(), ['hero'])
  assets.value = [{ ...assets.value[0], imageStatus: 'failed' }, ...assets.value.slice(1)]
  assert.deepEqual(targetIds(), ['gate', 'hero'])
  replacingImages.value.add('gate')
  assert.deepEqual(targetIds(), ['hero'])
  replacingImages.value.delete('gate')
  assert.deepEqual(targetIds(), ['gate', 'hero'])
  // 所有主图均已有图时，即使子资产尚未出图，默认批量目标也为空
  assets.value = assets.value.map(asset => (
    asset.id === 'gate' || asset.id === 'hero'
      ? { ...asset, image: `/static/${asset.id}.png`, imageStatus: 'completed' }
      : asset
  ))
  assert.deepEqual(targetIds(), [])
  // 手动勾选子资产加入批量时，仍支持「生成所选」生成指定子资产
  selectedAssetImages.value.add('gate-night')
  assert.deepEqual(targetIds(), ['gate-night'])
  selectedAssetImages.value.clear()
  assert.deepEqual(targetIds(), [])
  batchImageMode.value = 'all'
  assert.deepEqual(targetIds(), ['gate', 'hero'])
  batchPrimaryOnly.value = false
  assert.deepEqual(targetIds(), ['gate', 'gate-night', 'hero', 'hero-hurt'])
  assets.value[0].imageStatus = 'delivery_pending'
  assets.value[1].imageStatus = 'generating'
  assets.value[2].imageStatus = 'failed'
  assert.deepEqual(targetIds(), ['hero', 'hero-hurt'])
  batchImageMode.value = 'missing'
  assert.deepEqual(targetIds(), ['hero-hurt'])
  assets.value.push({ id: 'group', kind: 'character', isCrowd: true, name: '救援小队', image: 'old.png', imagePrompt: '五人' })
  assetManageKind.value = 'crowd'
  assert.deepEqual(targetIds(), [])
  batchImageMode.value = 'all'
  assert.deepEqual(targetIds(), ['group'])
  assetManageKind.value = 'character'
  assert.deepEqual(targetIds(), ['hero', 'hero-hurt'])
})

test('旧导入图片资产始终有生图入口，音频不显示该按钮', () => {
  const assetManager = section('class="vp-managed-asset-editor"', 'ref="assetDeleteDialog"')
  const button = assetManager.match(/<button\b[^>]*@click="requestAssetImageGeneration\(asset, \$event\)"[^>]*>[\s\S]*?<\/button>/u)?.[0]
  assert.ok(button, '资产卡片有生图按钮')
  assert.match(button, /v-if="asset\.kind !== 'audio'"/u)
  assert.match(button, /重新生成图片/u)
  assert.match(button, /生成图片/u)
  assert.match(assetManager, /v-model="asset\.imagePrompt"/u)
})

test('旧资产点击生图先打开并聚焦提示词，不改动资产；已有提示词时才提交生成', async () => {
  const generationController = ts.transpileModule(
    section('async function requestAssetImageGeneration(', 'async function generateAssetImages('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const editingAssetImagePromptId = ref('')
  const submitted = []
  let focused = 0
  const button = { closest(selector) {
    assert.equal(selector, '.vp-asset-edit-row')
    return { querySelector(query) {
      assert.equal(query, '.vp-asset-image-prompt textarea')
      return { focus: () => focused++ }
    } }
  } }
  const request = runInNewContext(generationController + '\nrequestAssetImageGeneration', {
    editingAssetImagePromptId, nextTick: vue.nextTick,
    generateAssetImages: assets => submitted.push(...assets),
  })
  const imported = { id: 'old', kind: 'character', name: '旧素材', image: '/static/uploads/old.png' }
  const original = { ...imported }
  await request(imported, { currentTarget: button })
  assert.equal(editingAssetImagePromptId.value, 'old')
  assert.equal(focused, 1)
  assert.deepEqual(imported, original)
  assert.deepEqual(submitted, [])

  imported.imagePrompt = '深蓝服装的角色'
  await request(imported, { currentTarget: button })
  assert.deepEqual(submitted, [imported])
  assert.equal(focused, 1)
})

test('只有场景卡片有 MJ 出图，保存提示词后直接提交 MJ 请求', async () => {
  const actions = section('<div class="vp-asset-edit-actions">', '<label v-if="asset.kind === \'audio\'" class="btn btn-sm vp-asset-replace"')
  assert.match(actions, /requestAssetImageGeneration\(asset, \$event\)"[\s\S]*?<\/button>\s*<button\s+v-if="asset\.kind === 'scene'"[\s\S]*?@click="requestAssetImageGeneration\(asset, \$event, 'midjourney'\)"[\s\S]*?MJ 出图/u)
  const generationController = ts.transpileModule(
    section('function assetImageRunning(', 'function openProjectDialog('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const submissions = new Set()
  const calls = []
  const { request } = runInNewContext(generationController + '\n;({ request: requestAssetImageGeneration })', {
    currentProject: ref({ id: 'project' }),
    assetImageModels: ref([{ key: 'other', configId: 7, model: 'other-image-model' }]),
    assetImageModelKey: ref('other'),
    assetImageSubmissions: submissions,
    midjourneyPromptRequests: new Set(),
    selectedAssetImages: ref(new Set()),
    replacingImages: ref(new Set()),
    requireSharedProjectEdit: () => true,
    async saveProjectNow(projectId) { calls.push(['save', projectId]) },
    async scriptVideoRequest(path, method, payload) {
      assert.ok(submissions.has('project/gate'))
      calls.push([method, path, JSON.parse(JSON.stringify(payload))])
      return { started: ['gate'] }
    },
    async refreshProject() {},
    requestActivityRefresh: undefined,
    alive: true,
    toast: { success() {} },
  })
  const scene = { id: 'gate', kind: 'scene', imagePrompt: '北城门' }
  await request(scene, {}, 'midjourney')
  await request(scene, {})
  assert.deepEqual(calls, [
    ['save', 'project'],
    ['POST', '/projects/project/assets/generate', { assetIds: ['gate'], mode: 'midjourney' }],
    ['save', 'project'],
    ['POST', '/projects/project/assets/generate', { assetIds: ['gate'], configId: 7, model: 'other-image-model' }],
  ])
  assert.equal(submissions.size, 0)
})

test('整理 MJ 只回填当前场景的完整可编辑提示词，保留改写期间的人工修改', async () => {
  const editor = section('class="vp-managed-asset-editor"', 'ref="assetDeleteDialog"')
  assert.match(editor, /完整生图提示词[\s\S]*?v-model="asset\.imagePrompt"/u)
  assert.match(editor, /v-if="asset\.kind === 'scene' && asset\.imagePrompt\?\.trim\(\)"[\s\S]*?@click="prepareMidjourneyAssetPrompt\(asset\)"[\s\S]*?整理 MJ 提示词/u)
  const controller = ts.transpileModule(
    section('function assetImageRunning(', 'async function requestAssetImageGeneration('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const currentProject = ref({ id: 'project', assets: [{ id: 'gate', name: '北城门', kind: 'scene', imagePrompt: '原稿' }] })
  const requests = new Set()
  const calls = []
  let fetched = Promise.withResolvers()
  let response = Promise.withResolvers()
  const prepare = runInNewContext(controller + '\nprepareMidjourneyAssetPrompt', {
    currentProject, editingAssetId: ref('gate'), managedAssetChildDraft: ref(), alive: true,
    assetImageSubmissions: new Set(), midjourneyPromptRequests: requests, replacingImages: ref(new Set()),
    requireSharedProjectEdit: () => true, toast: { error: assert.fail },
    async saveProjectNow(id) {
      calls.push(['save', id])
      currentProject.value.assets = currentProject.value.assets.map(asset => ({ ...asset }))
    },
    async scriptVideoRequest(path, method) {
      calls.push([method, path])
      fetched.resolve()
      return response.promise
    },
  })
  const prior = currentProject.value.assets[0]
  const pending = prepare(prior)
  await fetched.promise
  assert.deepEqual(calls, [['save', 'project'], ['POST', '/projects/project/assets/gate/midjourney-prompt']])
  assert.ok(requests.has('project/gate'))
  await prepare(currentProject.value.assets[0])
  assert.equal(calls.length, 2)
  response.resolve({ prompt: '四个机位，北城门 --ar 16:9' })
  await pending
  assert.equal(prior.imagePrompt, '原稿')
  assert.equal(currentProject.value.assets[0].imagePrompt, '四个机位，北城门 --ar 16:9')

  for (const change of [
    () => { currentProject.value.assets[0].imagePrompt = '人工写的新版本' },
    () => { currentProject.value = { id: 'other', assets: currentProject.value.assets.map(asset => ({ ...asset })) } },
  ]) {
    fetched = Promise.withResolvers()
    response = Promise.withResolvers()
    const stale = prepare(currentProject.value.assets[0])
    await fetched.promise
    change()
    response.resolve({ prompt: '过时结果' })
    await stale
    assert.equal(currentProject.value.assets[0].imagePrompt, '人工写的新版本')
    assert.equal(requests.size, 0)
  }
})

test('场头补录的空描述资产显示待补提示词，填入后才显示待生成', () => {
  const status = ts.transpileModule(section('function assetImageRunning(', 'async function prepareMidjourneyAssetPrompt('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  const label = runInNewContext(status + '\n;assetImageStatusLabel', {
    currentProject: ref({ id: 'project' }), assetImageSubmissions: new Set(), replacingImages: ref(new Set()),
  })
  const asset = { id: 'anyu', kind: 'character', imageStatus: 'pending', sourceEpisodes: [1], image: '' }
  assert.equal(label(asset), '待补提示词')
  assert.equal(label({ ...asset, imagePrompt: '粗布常服' }), '待生成')
  assert.equal(label({ ...asset, image: 'anyu.png' }), '图片已就绪')
})

test('待取回的场景显示重试入口，点击只请求取回原图', async () => {
  const assetManager = section('class="vp-managed-asset-editor"', 'ref="assetDeleteDialog"')
  assert.match(assetManager, /v-if="canRetryAssetImageDelivery\(asset\)"[\s\S]*?@click="retryAssetImageDelivery\(asset\)"[\s\S]*?重试取图/u)
  assert.match(assetManager, /asset\.imageError && \(asset\.imageStatus === 'failed' \|\| asset\.imageStatus === 'delivery_pending'\)/u)
  const recoveryController = ts.transpileModule([
    section('function assetImageRunning(', 'async function requestAssetImageGeneration('),
    section('async function retryAssetImageDelivery(', 'function openProjectDialog('),
  ].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText
  const asset = { kind: 'scene', id: 'gate', imageStatus: 'delivery_pending', imageTaskId: 63 }
  const submissions = new Set()
  const calls = []
  const { retryAssetImageDelivery, assetImageStatusLabel, canRetryAssetImageDelivery } = runInNewContext(
    recoveryController + '\n;({ retryAssetImageDelivery, assetImageStatusLabel, canRetryAssetImageDelivery })', {
      currentProject: ref({ id: 'project' }),
      assetImageSubmissions: submissions,
      selectedAssetImages: ref(new Set(['gate'])),
      replacingImages: ref(new Set()),
      requireSharedProjectEdit: () => true,
      async scriptVideoRequest(path, method) {
        assert.ok(submissions.has('project/gate'))
        calls.push([method, path])
        return { taskId: 63 }
      },
      async refreshProject(projectId) { calls.push(['refresh', projectId]) },
      requestActivityRefresh: () => calls.push(['activity']),
      toast: { success() {} },
      alive: true,
    },
  )
  assert.equal(assetImageStatusLabel(asset), '已生成，待取回')
  assert.equal(canRetryAssetImageDelivery({ ...asset, imageTaskId: undefined }), false)
  await retryAssetImageDelivery({ ...asset, imageStatus: 'failed' })
  assert.deepEqual(calls, [])
  const pending = retryAssetImageDelivery(asset)
  assert.equal(assetImageStatusLabel(asset), '正在取回')
  await retryAssetImageDelivery(asset)
  await pending
  assert.deepEqual(calls, [['POST', '/projects/project/assets/gate/recover-image'], ['refresh', 'project'], ['activity']])
  assert.equal(submissions.size, 0)
})

const deletionController = ts.transpileModule([
  section('function releaseAssetImage(', 'function saveAudioEdit('),
  section('const assetDeleteDialog =', 'const sharedActivity ='),
].join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText

function deletionManager(initialAssets, afterSave = () => {}) {
  const project = { id: 'project', assets: initialAssets }
  const currentProject = ref(project)
  const assets = computed(() => currentProject.value.assets)
  const selectedAssetImages = ref(new Set())
  const saves = [], errors = [], successes = [], released = []
  const confirmation = {
    open: false,
    isConnected: true,
    showModal() { this.open = true },
    close() { this.open = false },
  }
  const state = runInNewContext(controller + '\n' + deletionController + `\n;({
    assetManageSearch, assetManageKind, managedAssets, assetDeleteDialog, deletingAssets,
    requestAllAssetDeletion, confirmAssetDeletion,
  })`, {
    computed, ref, assets, currentProject, selectedAssetImages, Error,
    buildScriptVideoAssetPackage, scriptVideoVisibleAssetPackages, scriptVideoPrimaryPackageVersion,
    useId: () => 'confirmation', nextTick: vue.nextTick,
    alive: true, episodeOpen: ref(true), requireSharedProjectEdit: () => true,
    URL: { revokeObjectURL: url => released.push(url) },
    saveProjectNow: async id => {
      saves.push({ id, count: project.assets.length })
      await afterSave(saves.length, currentProject)
    },
    toast: { error: message => errors.push(message), success: message => successes.push(message) },
  })
  state.assetDeleteDialog.value = confirmation
  return { ...state, project, currentProject, assets, selectedAssetImages, confirmation, saves, errors, successes, released }
}

test('删除全部按确认时的项目范围覆盖所有分类，保留之后新增的资产及其批量选择', async () => {
  const assets = [
    { id: 'guard', kind: 'character', name: '守卫', image: 'blob:guard' },
    { id: 'gate', kind: 'scene', name: '北城门', image: '/static/gate.png' },
    { id: 'cup', kind: 'prop', name: '毒酒碗', image: '/static/cup.png' },
    { id: 'beast', kind: 'creature', name: '妖兽', image: '/static/beast.png' },
    { id: 'voice', kind: 'audio', name: '旁白', image: '' },
  ]
  const app = deletionManager(assets)
  app.assetManageKind.value = 'scene'
  app.assetManageSearch.value = '北城门'
  assert.deepEqual(visibleIds(app), ['gate'])
  app.selectedAssetImages.value.add('guard').add('beast')

  await app.requestAllAssetDeletion()
  assert.equal(app.confirmation.open, true)
  assert.equal(app.assets.value.length, 5)
  assert.deepEqual(app.saves, [])

  const added = { id: 'new', kind: 'scene', name: '城外', image: '/static/new.png' }
  app.assets.value.push(added)
  app.selectedAssetImages.value.add(added.id)
  await app.confirmAssetDeletion()

  assert.equal(app.confirmation.open, false)
  assert.deepEqual(app.assets.value.map(asset => asset.id), ['new'])
  assert.deepEqual([...app.selectedAssetImages.value], ['new'])
  assert.deepEqual(app.released, ['blob:guard'])
  assert.deepEqual(app.saves, [{ id: 'project', count: 1 }])
  assert.deepEqual(app.successes, ['已从项目资产移除 5 项资产'])
  assert.deepEqual(app.errors, [])
})

function generatedAssetList(length) {
  return Array.from({ length }, (_, index) => ({ id: `asset-${index}`, kind: 'prop', name: `道具 ${index}`, image: '' }))
}

test('删除超过同步单次改动上限的资产时，按批保存直至清空', async () => {
  const app = deletionManager(generatedAssetList(10_001))
  await app.requestAllAssetDeletion()
  await app.confirmAssetDeletion()

  assert.deepEqual(app.saves.map(save => save.count), [9_001, 8_001, 7_001, 6_001, 5_001, 4_001, 3_001, 2_001, 1_001, 1, 0])
  assert.equal(app.assets.value.length, 0)
  assert.equal(app.deletingAssets.value, false)
  assert.deepEqual(app.successes, ['已从项目资产移除 10001 项资产'])
  assert.deepEqual(app.errors, [])
})

test('批量删除第二次同步失败时停止，保留尚未处理的资产与选择', async () => {
  const app = deletionManager(generatedAssetList(2_003), saveNumber => {
    if (saveNumber === 2) throw new Error('网络断开')
  })
  app.selectedAssetImages.value.add('asset-1200').add('asset-2002')
  await app.requestAllAssetDeletion()
  await app.confirmAssetDeletion()

  assert.deepEqual(app.saves.map(save => save.count), [1_003, 3])
  assert.deepEqual(app.assets.value.map(asset => asset.id), ['asset-2000', 'asset-2001', 'asset-2002'])
  assert.deepEqual([...app.selectedAssetImages.value], ['asset-2002'])
  assert.equal(app.deletingAssets.value, false)
  assert.deepEqual(app.successes, [])
  assert.deepEqual(app.errors, ['删除未全部完成。网络断开'])
})

test('批次之间切换项目时停止删除，保留原项目的剩余资产', async () => {
  const other = { id: 'other', assets: generatedAssetList(3) }
  const app = deletionManager(generatedAssetList(1_001), (_, project) => { project.value = other })
  await app.requestAllAssetDeletion()
  await app.confirmAssetDeletion()

  assert.deepEqual(app.saves, [{ id: 'project', count: 1 }])
  assert.deepEqual(app.project.assets.map(asset => asset.id), ['asset-1000'])
  assert.equal(other.assets.length, 3)
  assert.equal(app.deletingAssets.value, false)
  assert.deepEqual(app.successes, [])
  assert.deepEqual(app.errors, ['删除未全部完成。项目已切换，请重新确认剩余资产'])
})

test('资产名称保存保留 Unicode 原文，纯空输入回填原值，重名沿用编号', async () => {
  const renameController = ts.transpileModule([
    section('function uniqueName(', 'function validReferenceAudio('),
    section('function renameAsset(', 'const assetDeleteDialog'),
  ].join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  const assets = ref([
    { id: 'photo', kind: 'prop', name: '原图' },
    { id: 'voice', kind: 'audio', name: '原音频' },
    { id: 'duplicate', kind: 'character', name: '已有名字🎙' },
  ])
  const saved = [], errors = []
  const rename = runInNewContext(renameController + '\nrenameAsset', {
    assets, currentProject: ref({ id: 'project' }), requireSharedProjectEdit: () => true,
    saveProjectNow: async id => saved.push({ id, names: assets.value.map(asset => asset.name) }),
    toast: { error: message => errors.push(message) },
  })
  const image = assets.value[0], audio = assets.value[1]
  const imageName = ' 北门@场 [镜头🎬] e\u0301 '
  const audioName = '音频１@旁白[试音🎙] e\u0301'

  const retainedImageName = await rename(image, imageName)
  assert.equal(image.name, imageName)
  assert.equal(retainedImageName, imageName)
  assert.equal(image.originalName, '原图')
  assert.equal(await rename(audio, audioName), audioName)
  assert.equal(audio.name, audioName)
  assert.equal(await rename(audio, '　\t '), audioName)
  assert.equal(audio.originalName, '原音频')
  assert.equal(await rename(audio, '已有名字🎙'), '已有名字🎙-2')
  assert.equal(audio.name, '已有名字🎙-2')
  assert.deepEqual(saved, [
    { id: 'project', names: [imageName, '原音频', '已有名字🎙'] },
    { id: 'project', names: [imageName, audioName, '已有名字🎙'] },
    { id: 'project', names: [imageName, '已有名字🎙-2', '已有名字🎙'] },
  ])
  assert.deepEqual(errors, ['资产名称不能为空'])
})

test('编辑资产名称时保留斜杠和空格，后台刷新后仍可正常提交或回填', async (t) => {
  const filename = 'ScriptVideoAssetNameInput.vue'
  const source = readFileSync(new URL(`../app/components/${filename}`, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename })
  const script = compileScript(descriptor, { id: filename, inlineTemplate: true })
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exported = {}
  runInNewContext(outputText, { exports: exported, require: name => {
    assert.equal(name, 'vue')
    return vue
  } })

  // Use Vue's own input directive and DOM property patcher without a browser dependency.
  class InputDocument { activeElement = null }
  const document = new InputDocument()
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'Document')
  Object.defineProperty(globalThis, 'Document', { configurable: true, value: InputDocument })
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'Document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'Document')
  })
  const host = {}
  const renderer = vue.createRenderer({
    createElement: tag => Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(), type: 'text', value: '', disabled: false,
      getRootNode: () => document,
      setAttribute() {}, removeAttribute() {},
    }),
    insert(node, parent) { parent.input = node },
    remove() {},
    parentNode: () => host,
    nextSibling: () => null,
    patchProp: vue.patchProp,
  })
  const name = ref('萧府-内堂')
  const refresh = ref(0)
  const edits = []
  const commit = draft => {
    edits.push(draft)
    if (draft.trim()) name.value = draft
    return name.value
  }
  const app = renderer.createApp({
    render: () => vue.h(exported.default, { name: name.value, disabled: false, commit, 'data-refresh': refresh.value }),
  })
  app.mount(host)
  t.after(() => app.unmount())
  const input = host.input
  function focus() {
    document.activeElement = input
    input.dispatchEvent(new Event('focus'))
  }
  function change(value) {
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  function blur() {
    document.activeElement = null
    input.dispatchEvent(new Event('blur'))
  }

  assert.equal(input.value, '萧府-内堂')
  focus()
  change(' 萧府-内堂/夜 ')
  refresh.value++
  await vue.nextTick()
  assert.equal(input.value, ' 萧府-内堂/夜 ')
  name.value = '后台更新的名称'
  await vue.nextTick()
  assert.equal(input.value, ' 萧府-内堂/夜 ')
  assert.deepEqual(edits, [])
  blur()
  await vue.nextTick()
  assert.equal(name.value, ' 萧府-内堂/夜 ')
  assert.equal(input.value, name.value)

  focus()
  change('　 ')
  blur()
  await vue.nextTick()
  assert.equal(input.value, name.value)
  assert.deepEqual(edits, [' 萧府-内堂/夜 ', '　 '])
  name.value = '新场景/白天'
  await vue.nextTick()
  assert.equal(input.value, name.value)
})

for (const [kind, file, name, url] of [
  ['image', {name: '自定义城门.png', type: 'image/png', size: 100}, '自定义城门', '/static/uploads/custom.png'],
  ['audio', {name: '音频１.wav', type: 'audio/wav', size: 100}, '素材-音频１', '/static/uploads/custom.wav'],
]) test(`从提示词上传 ${kind} 时，即使切换片段，素材也只关联发起上传的片段`, async () => {
  const first = { id: 'first', assetIds: ['existing'], prompt: '拍摄城门。', version: 2 }
  const second = { id: 'second', assetIds: [], prompt: '人物走入画面。', version: 1 }
  const episode = { id: 'episode', cards: [first, second] }
  const project = { id: 'project', assets: [], episodes: [episode] }
  const currentEpisode = ref(episode)
  const selectedCard = ref(first)
  let finishUpload
  const pending = new Promise(resolve => { finishUpload = resolve })
  const saved = []
  const uploadController = ts.transpileModule([
    section('function updateCard(', 'const findReplace = useScriptVideoFindReplace('),
    section('function uniqueName(', 'async function importAssetFiles('),
  ].join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText
  const upload = runInNewContext(uploadController + '\nuploadPromptMedia', {
    ref, alive: true, currentEpisode, selectedCard, currentProject: ref(project), projects: ref([project]),
    stage: ref('production'), requireSharedProjectEdit: () => true,
    referenceAudioError, uploadAPI: { [kind]: () => pending }, previewId: () => 'new-asset',
    prepareImageUpload: async file => file,
    saveProjectNow: async id => saved.push(id),
    toast: { success() {}, error: assert.fail },
  })

  const result = upload(file, kind)
  selectedCard.value = second
  finishUpload({ url })
  await result

  assert.equal(project.assets[0].name, name)
  assert.equal(project.assets[0].kind, kind === 'audio' ? 'audio' : 'prop')
  assert.equal(project.assets[0].requiresPromptMention, true)
  assert.equal(kind === 'audio' ? project.assets[0].voiceAudio.url : project.assets[0].image, url)
  assert.deepEqual(Array.from(episode.cards[0].assetIds), ['existing', 'new-asset'])
  assert.equal(episode.cards[0].prompt, first.prompt)
  assert.deepEqual(episode.cards[1].assetIds, [])
  assert.deepEqual(saved, [project.id])
})

test('生成分镜或提取资产时不锁定整页，提供取消入口、点击图片看大图与一键导出资产', () => {
  // 1. 页面容器不因 busy 进入 inert 整页锁定
  const materialsDiv = section('v-if="episodeOpen && stage === \'materials\'"', '<section class="vp-script-editor">')
  assert.doesNotMatch(materialsDiv, /:inert="[^"]*\bbusy\b/u)
  const workbenchDiv = section('ref="workbench"', '<div ref="editingWarningEditor"')
  assert.doesNotMatch(workbenchDiv, /:inert="[^"]*\bbusy\b/u)

  // 2. 剧本与资产页和资产弹框：点击图片看大图，点击其他区域直接进资产详情（不弹大弹框）
  const materialsGrid = section('<div v-if="visibleEpisodeAssetPackages.length" class="vp-material-grid">', '<p v-else-if="episodeAssets.length"')
  assert.match(materialsGrid, /class="vp-asset-package-cover vp-asset-preview-trigger"[\s\S]*?assetImagePreview\?\.open\(/u)
  assert.match(materialsGrid, /openAssetDetail\(subject\.versions\[0\]!\.asset\.id, \$event\)/u)
  assert.match(materialsGrid, /@click="openAssetDetail\(asset\.id, \$event\)"/u)

  // 资产详情 dialog 不再受 dialog === 'assets' 限制，且按单个 assetId 独立挂载，避免旧角色卡片残留叠加；watch(episodeOpen) 位于 episodeOpen 声明之后（避免 SSR TDZ 500）
  assert.match(source, /<dialog\s+v-if="episodeOpen && !!editingManagedAsset"\s+:key="editingManagedAsset\.assetId"\s+ref="managedAssetEditor"/u)
  assert.match(source, /<div ref="managedAssetMenuHost" class="vp-managed-asset-menu-host" \/>/u)
  assert.match(source, /:teleport-to="managedAssetMenuHost \|\| managedAssetEditor \|\| 'body'"/u)
  const appMenuSource = readFileSync(new URL('../app/components/AppMenu.vue', import.meta.url), 'utf8')
  assert.match(appMenuSource, /<Teleport :to="resolvedTeleportTo">/u)
  assert.match(appMenuSource, /return props\.teleportTo \|\| 'body'/u)
  assert.match(source, /<dialog\s+v-if="episodeOpen"\s+ref="assetDeleteDialog"/u)
  const episodeOpenDecl = source.indexOf('const episodeOpen = computed(')
  const episodeOpenWatch = source.indexOf('watch([episodeOpen,')
  assert.ok(episodeOpenDecl >= 0 && episodeOpenWatch > episodeOpenDecl)

  const modalGrid = section('<div class="vp-asset-edit-grid">', '<div v-if="!managedAssets.length"')
  assert.match(modalGrid, /class="vp-managed-asset-main"[\s\S]*?@click="selectManagedAsset\(subject\.primary\.assetId, \$event\)"/u)
  assert.match(modalGrid, /class="vp-managed-asset-cover vp-asset-preview-trigger"[\s\S]*?assetImagePreview\?\.open\(/u)
  assert.match(modalGrid, /class="vp-managed-asset-edit"[\s\S]*?@click\.stop="selectManagedAsset\(subject\.primary\.assetId, \$event\)"/u)
  assert.match(modalGrid, /class="vp-managed-asset-child-preview vp-asset-preview-trigger"[\s\S]*?assetImagePreview\?\.open\(/u)

  // AssetImagePreview 不因残留 asset.value 锁死后续点击
  const previewSource = readFileSync(new URL('../app/components/AssetImagePreview.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(previewSource, /if \(!image \|\| !viewer \|\| viewer\.open \|\| asset\.value\)/u)

  // 3. 资产提取、生图与配音取消入口，以及一键导出资产入口
  assert.match(source, /@click="cancelAssetExtraction\(currentExtractionJob\.id\)"/u)
  assert.match(source, /@click="cancelAssetImages\(\)"/u)
  assert.match(source, /@click="cancelAssetImages\(\[asset\.id\]\)"/u)
  assert.match(source, /@cancel-generate="cancelCharacterVoiceGeneration\(asset\.id\)"/u)
  assert.match(source, /@click="exportProjectAssets"/u)
  assert.match(source, /一键导出资产/u)
})

test('本集资产点击非图片区域通过 openAssetDetail 直接打开详情，不弹出项目资产大弹框', () => {
  const app = manager()
  assert.equal(app.dialog.value, null)
  app.openAssetDetail('hero')
  assert.equal(app.dialog.value, null)
  assert.equal(app.editingAssetId.value, 'hero')
  assert.equal(app.editingManagedAsset.value?.assetId, 'hero')

  app.editAsset('gate')
  assert.equal(app.dialog.value, 'assets')
  assert.equal(app.editingAssetId.value, 'gate')
})

test('替换资产图片支持打开替换弹窗、本地上传乐观预览以及选用其他项目已有图片并支持失败回滚', async () => {
  const replaceButton = section('class="btn btn-sm vp-asset-replace"\n              :class="{ \'is-replacing\': replacingImages.has(asset.id) }"', '</button>')
  assert.match(replaceButton, /:aria-busy="replacingImages\.has\(asset\.id\)"/u)
  assert.match(replaceButton, /aria-haspopup="dialog"/u)
  assert.match(replaceButton, /@click="openAssetImageReplaceDialog\(asset, \$event\)"/u)
  assert.match(replaceButton, /<LoaderCircle v-if="replacingImages\.has\(asset\.id\)"/u)
  assert.match(replaceButton, /replacingImages\.has\(asset\.id\) \? '替换中…' : '替换图片'/u)
  assert.match(source, /if \(replacingImages\.value\.has\(asset\.id\)\) return '替换中…'/u)
  assert.match(source, /<span v-if="replacingImagePreviews\[asset\.id\]" class="vp-asset-edit-image is-replacing"/u)
  assert.match(source, /<p v-if="replacingImageErrors\[asset\.id\]" class="vp-asset-error vp-asset-replace-error" role="alert">/u)

  const replaceController = ts.transpileModule(
    section('const replacingImages =', 'function releaseAssetImage('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const asset = { id: 'hero', kind: 'character', name: '燕庆', image: '' }
  const project = { id: 'project', assets: [asset] }
  let resolveUpload
  let rejectUpload
  let nextPromise = () => new Promise((resolve, reject) => { resolveUpload = resolve; rejectUpload = reject })
  let failSave = false
  const saved = [], errors = [], successes = [], revoked = []
  const ctx = runInNewContext(
    replaceController + '\n;({ replacingImages, replacingImagePreviews, replacingImageErrors, replaceAssetImage, replaceAssetImageFile, replaceAssetImageFromLibrary })',
    {
      Error,
      ref,
      currentProject: ref(project),
      localProject: () => project,
      projectAssetPackages: ref([]),
      assetImageReplaceDialog: ref(undefined),
      assetImageRunning: () => false,
      loadCrossProjectImageLibrary: async () => {},
      requireSharedProjectEdit: () => true,
      uploadAPI: { image: () => nextPromise() },
      prepareImageUpload: async file => file,
      saveProjectNow: async id => {
        if (failSave) throw new Error('保存失败')
        saved.push(id)
      },
      URL: { createObjectURL: () => 'blob:preview-1', revokeObjectURL: url => revoked.push(url) },
      toast: { success: msg => successes.push(msg), error: msg => errors.push(msg) },
    },
  )

  const input = { files: [{ name: 'yanqing.png' }], value: 'C:\\fakepath\\yanqing.png' }
  const task = ctx.replaceAssetImage('hero', { target: input })
  assert.equal(ctx.replacingImages.value.has('hero'), true)
  assert.equal(ctx.replacingImagePreviews.value.hero, 'blob:preview-1')

  await new Promise(resolve => setTimeout(resolve, 0))
  resolveUpload({ url: '/static/uploads/yanqing.png' })
  await task
  assert.equal(ctx.replacingImages.value.has('hero'), false)
  assert.equal(ctx.replacingImagePreviews.value.hero, undefined)
  assert.equal(asset.image, '/static/uploads/yanqing.png')
  assert.deepEqual(saved, ['project'])
  assert.deepEqual(revoked, ['blob:preview-1'])
  assert.deepEqual(successes, ['素材图片已替换'])
  assert.equal(input.value, '')

  // 跨项目选用已有图片替换
  await ctx.replaceAssetImageFromLibrary('hero', {
    image: '/static/images/chuyi-hero.png',
    projectTitle: '楚逸',
    name: '燕庆',
  })
  assert.equal(asset.image, '/static/images/chuyi-hero.png')
  assert.equal(successes.at(-1), '已替换为「楚逸 · 燕庆」的图片')

  // 跨项目替换保存失败时自动回滚原图片并记录错误
  failSave = true
  await ctx.replaceAssetImageFromLibrary('hero', {
    image: '/static/images/broken.png',
    projectTitle: '楚逸',
    name: '燕庆',
  })
  assert.equal(asset.image, '/static/images/chuyi-hero.png')
  assert.equal(ctx.replacingImageErrors.value.hero, '保存失败')
  failSave = false

  const failInput = { files: [{ name: 'bad.png' }], value: 'bad.png' }
  const failedTask = ctx.replaceAssetImage('hero', { target: failInput })
  assert.equal(ctx.replacingImages.value.has('hero'), true)
  await new Promise(resolve => setTimeout(resolve, 0))
  rejectUpload(new Error('文件过大'))
  await failedTask
  assert.equal(ctx.replacingImages.value.has('hero'), false)
  assert.equal(ctx.replacingImageErrors.value.hero, '文件过大')
  assert.equal(errors.at(-1), '文件过大')
})

test('已有角色声音模型缓存时后台刷新不置灰开始生成，且旧资产弹框 close 事件不误关新弹框', async () => {
  const voiceLoaderSource = ts.transpileModule(
    section('let voiceOptionsVersion = 0', 'watch([selectedProjectId, loadingProjects, voiceSettingsRevision]'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const selectedProjectId = ref('project-1')
  const loadingProjects = ref(false)
  const voiceGenerationOptions = ref([])
  const voiceGenerationMessage = ref('')
  const voiceOptionsLoading = ref(false)
  let resolveReq
  let rejectReq
  const calls = []
  const { loadVoiceGenerationOptions } = runInNewContext(voiceLoaderSource + '\n;({ loadVoiceGenerationOptions })', {
    Error,
    AbortSignal: undefined,
    alive: true,
    requestController: { signal: {} },
    selectedProjectId,
    loadingProjects,
    voiceGenerationOptions,
    voiceGenerationMessage,
    voiceOptionsLoading,
    scriptVideoRequest: (url) => {
      calls.push(url)
      return new Promise((resolve, reject) => { resolveReq = resolve; rejectReq = reject })
    },
  })

  // 首次加载进入 loading
  const first = loadVoiceGenerationOptions()
  assert.equal(voiceOptionsLoading.value, true)
  resolveReq({ options: [{ configId: 7, model: 'jimeng-seedance-2.0-mini', label: '即梦积分', resolution: '720p' }] })
  await first
  assert.equal(voiceOptionsLoading.value, false)
  assert.equal(voiceGenerationOptions.value.length, 1)

  // 同项目再次打开资产弹框时静默刷新：不置 loading=true，且失败时不清空已有可用服务
  const second = loadVoiceGenerationOptions()
  assert.equal(voiceOptionsLoading.value, false)
  assert.equal(voiceGenerationOptions.value.length, 1)
  rejectReq(new Error('网络波动'))
  await second
  assert.equal(voiceOptionsLoading.value, false)
  assert.equal(voiceGenerationOptions.value.length, 1)
  assert.equal(voiceGenerationMessage.value, '网络波动')

  // 旧 dialog 的延迟 close 事件不应误清空当前新打开资产的 editingAssetId
  const closeSource = ts.transpileModule(
    section('function onManagedAssetEditorClose(', 'function onManagedAssetEditorCancel('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const currentDialog = { open: true }
  const oldDialog = { open: false }
  const editorRef = ref(currentDialog)
  const editingAssetId = ref('yanqing-child')
  const { onManagedAssetEditorClose } = runInNewContext(closeSource + '\n;({ onManagedAssetEditorClose })', {
    managedAssetEditor: editorRef,
    managedAssetChildDraft: ref(undefined),
    managedAssetMergeDraft: ref(undefined),
    addingAliasForAssetId: ref(''),
    aliasInputDraft: ref(''),
    editingAssetId,
    managedAssetReturnFocus: undefined,
  })
  onManagedAssetEditorClose({ target: oldDialog })
  assert.equal(editingAssetId.value, 'yanqing-child')
  editorRef.value.open = false
  onManagedAssetEditorClose({ target: editorRef.value })
  assert.equal(editingAssetId.value, '')
})

test('资产生成中时在顶栏、本集资产卡与项目资产列表外部区域展示生成中状态', () => {
  const workSource = ts.transpileModule(
    section('function assetActiveWorkLabel(', 'const projectGeneratingAssetsCount ='),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const replacingImages = ref(new Set())
  const voiceRunningIds = new Set(['hero-1', 'hero-2'])
  const imageQueueStatus = ref({ savingIds: ['saved'] })
  const ctx = runInNewContext(
    workSource + '\n;({ assetActiveWorkLabel, subjectActiveWorkLabel, managedPackageGeneratingLabel, countGeneratingAssets })',
    {
      currentProject: ref({ id: 'p1' }),
      imageQueueStatus,
      replacingImages,
      assetImageRunning: asset => asset.imageStatus === 'generating',
      projectVoices: {lookup: asset => asset.id === 'hero-2' ? {state: 'queued'} : undefined},
      voiceIsGenerating: asset => voiceRunningIds.has(asset.id),
      voiceStartKey: (pid, asset) => asset.voiceProfile ? `${pid}/voice/${asset.voiceProfile.id}` : `${pid}/asset/${asset.id}`,
    },
  )

  const imgBusy = { id: 'a1', imageStatus: 'generating' }
  const voiceShared1 = { id: 'hero-1', voiceProfile: { id: 'vp-hero' } }
  const voiceShared2 = { id: 'hero-2', voiceProfile: { id: 'vp-hero' } }
  const idle = { id: 'a2' }

  assert.equal(ctx.assetActiveWorkLabel(imgBusy), '生成中')
  const saving = { ...imgBusy, id: 'saved', image: '/static/images/old.png' }
  assert.equal(ctx.managedPackageGeneratingLabel({ primary: { asset: saving }, children: [] }), '已生成，等待保存')
  assert.equal(ctx.assetActiveWorkLabel({ ...saving, imageStatus: 'completed' }), '')
  imageQueueStatus.value = undefined
  assert.equal(ctx.assetActiveWorkLabel(saving), '生成中')
  assert.equal(ctx.assetActiveWorkLabel(voiceShared1), '声音生成中')
  assert.equal(ctx.assetActiveWorkLabel(voiceShared2), '声音排队中')
  assert.equal(ctx.assetActiveWorkLabel(idle), '')
  assert.equal(ctx.subjectActiveWorkLabel([{ asset: imgBusy }, { asset: idle }]), '生成中')
  assert.equal(ctx.managedPackageGeneratingLabel({ primary: { asset: idle }, children: [{ asset: imgBusy }] }), '生成中')
  assert.equal(ctx.managedPackageGeneratingLabel({ primary: { asset: imgBusy }, children: [{ asset: voiceShared1 }] }), '生成中（2）')
  // 同一个共享声线在多个造型上只计 1 项，不重复翻倍
  assert.equal(ctx.managedPackageGeneratingLabel({ primary: { asset: voiceShared1 }, children: [{ asset: voiceShared2 }] }), '声音生成中')
  assert.equal(ctx.subjectActiveWorkLabel([{ asset: voiceShared1 }, { asset: voiceShared2 }]), '声音生成中')
  assert.equal(ctx.managedPackageGeneratingLabel({ primary: { asset: imgBusy }, children: [{ asset: voiceShared1 }, { asset: voiceShared2 }] }), '生成中（2）')
  assert.equal(ctx.subjectActiveWorkLabel([{ asset: voiceShared1 }, { asset: { ...voiceShared2, voiceProfile: { id: 'vp-other' } } }]), '生成中（2）')
  assert.equal(ctx.countGeneratingAssets([imgBusy, voiceShared1, voiceShared2, idle]), 2)

  assert.match(source, /class="btn btn-sm vp-project-assets"[\s\S]*?生成中 \{\{ projectGeneratingAssetsCount \}\}/u)
  assert.match(source, /class="vp-material-assets-heading"[\s\S]*?生成中 \{\{ episodeGeneratingAssetsCount \}\}/u)
  assert.match(source, /class="vp-managed-asset-trailing"[\s\S]*?managedPackageGeneratingLabel\(subject\)/u)
  assert.match(source, /class="vp-managed-asset-child-status"[\s\S]*?生成中/u)
  const mergeForm = section('class="vp-managed-asset-merge-form"', '</form>')
  assert.doesNotMatch(mergeForm, /<select\b/u)
  assert.match(mergeForm, /<BaseSelect[\s\S]*?v-model="managedAssetMergeDraft\.targetAssetId"[\s\S]*?:options="mergeCandidateOptions"[\s\S]*?:searchable="true"[\s\S]*?:teleport-to="managedAssetMenuHost \|\| managedAssetEditor \|\| 'body'"/u)
})

test('资产导入流程全程更新进度条并自动去重且仅取最后文件名', async () => {
  assert.match(source, /v-if="assetImportProgress" class="vp-asset-import-progress"/u)
  assert.match(source, /aria-label="资产导入进度"/u)
  assert.match(source, /去重跳过 \{\{ assetImportProgress\.duplicated \}\}/u)

  const importSource = ts.transpileModule(
    section('async function importAssetFiles(', 'async function importAssets('),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText
  const { planPreviewAssetImport } = await import('../app/utils/scriptVideoPreviewAssets.ts')
  const existingWithImage = { id: 'e1', name: '夏叶_探亲易容', kind: 'character', image: '/static/uploads/old.png' }
  const existingNoImage = { id: 'e2', name: '方闲', kind: 'character', image: '', imageStatus: 'failed', imageError: 'err' }
  const project = { id: 'p1', title: '测试剧', assets: [existingWithImage, existingNoImage] }
  const snapshots = []
  const uploadedNames = []
  const released = []
  const saved = []
  const toasts = []
  const assetImportProgress = ref(null)
  const assetReports = ref({})

  const { importAssetFiles } = runInNewContext(importSource + '\n;({ importAssetFiles })', {
    alive: true,
    assetImporting: ref(false),
    assetImportProgress: new Proxy(assetImportProgress, {
      set(target, prop, value) {
        if (prop === 'value' && value) snapshots.push({ ...value })
        target[prop] = value
        return true
      },
    }),
    assetReports,
    currentProject: ref(project),
    projects: ref([project]),
    requireSharedProjectEdit: () => true,
    planPreviewAssetImport,
    importPreviewAssets: async (_files, opts) => {
      opts?.onProgress?.({ phase: 'reading', processed: 1, total: 3, foundImages: 1, currentName: '夏叶_探亲易容' })
      opts?.onProgress?.({ phase: 'reading', processed: 3, total: 3, foundImages: 3, currentName: '红尘客栈' })
      return {
        assets: [
          { name: '夏叶_探亲易容', originalName: '夏叶_探亲易容', kind: 'character', image: 'blob:dup', sourcePath: '天下第一要跑路-资产/角色/夏叶_探亲易容.png' },
          { name: '方闲', originalName: '方闲', kind: 'character', image: 'blob:fill', sourcePath: '天下第一要跑路-资产/角色/方闲.png' },
          { name: '红尘客栈', originalName: '红尘客栈', kind: 'scene', image: 'blob:new', sourcePath: '天下第一要跑路-资产/场景/红尘客栈.png' },
        ],
        skipped: [],
        errors: [],
      }
    },
    fetch: async () => ({ blob: async () => new Blob(['img'], { type: 'image/png' }) }),
    File,
    prepareImageUpload: async f => f,
    uploadAPI: {
      image: async f => {
        uploadedNames.push(f.name)
        return { url: `/static/uploads/${f.name}` }
      },
    },
    previewId: () => 'new-asset-1',
    releaseAssetImage: asset => released.push(asset.image),
    saveProjectNow: async id => saved.push(id),
    kindLabel: kind => ({ character: '角色', scene: '场景', prop: '道具', creature: '生物' }[kind] || kind),
    toast: { success: m => toasts.push(m), info: m => toasts.push(m), error: m => toasts.push(m) },
  })

  await importAssetFiles([{ name: 'a.png' }, { name: 'b.png' }, { name: 'c.png' }], project)

  // 只上传了补图和新增的 2 张，已有图的同名资产直接跳过不上传
  assert.deepEqual(uploadedNames.sort(), ['方闲.png', '红尘客栈.png'])
  assert.deepEqual(released.sort(), ['blob:dup', 'blob:fill', 'blob:new'])
  assert.equal(existingNoImage.image, '/static/uploads/方闲.png')
  assert.equal(existingNoImage.imageStatus, undefined)
  assert.equal(existingNoImage.imageError, undefined)
  assert.equal(project.assets.length, 3)
  assert.equal(project.assets[2].name, '红尘客栈')
  assert.deepEqual(saved, ['p1'])
  // 进度历经 reading -> uploading -> saving 三阶段
  const phases = [...new Set(snapshots.map(s => s.phase))]
  assert.deepEqual(phases, ['reading', 'uploading', 'saving'])
  assert.equal(assetImportProgress.value, null)
  assert.match(assetReports.value.p1.summary, /新增 1 张.*同名补图 1 张.*去重跳过 1 张/u)
  assert.match(toasts[0], /导入 2 张资产图.*补图 1 张.*去重跳过 1 张/u)
})
