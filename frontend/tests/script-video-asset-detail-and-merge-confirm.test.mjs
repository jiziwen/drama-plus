import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'

const readApp = rel => readFileSync(new URL(`../app/${rel}`, import.meta.url), 'utf8')

test('问题反馈从设置移至顶部栏，替换导演模式并挂载全局反馈弹框', () => {
  const cinematic = readApp('layouts/cinematic.vue')
  const classic = readApp('layouts/default.vue')
  const settings = readApp('components/SettingsContent.vue')
  const appVue = readApp('app.vue')
  const feedbackModal = readApp('components/FeedbackModal.vue')

  assert.doesNotMatch(cinematic, /导演模式|cine-preview-badge/)
  assert.match(cinematic, /@click="openFeedback\(\)"[^>]*>[\s\S]*?问题反馈/)
  assert.match(classic, /@click="openFeedback\(\)"/)

  assert.doesNotMatch(settings, /FeedbackPanel|tab === 'feedback'|id: 'feedback'/)
  assert.match(appVue, /<FeedbackModal\s*\/>/)
  assert.match(appVue, /settingsOpen \|\| feedbackOpen/)
  assert.match(feedbackModal, /<FeedbackPanel\s+hide-heading\s*\/>/)
})

test('资产详情顶部提供图片下载按钮，默认文件名采用资产图片名称并规范扩展名', () => {
  const page = readApp('pages/preview/script-to-video.vue')
  const { template, scriptSetup } = parse(page).descriptor

  assert.match(template.content, /@click="downloadManagedAssetImage\(editingManagedAsset\.asset\)"[\s\S]*?下载图片/)
  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const fn = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'managedAssetImageFilename')
  assert.ok(fn)
  const { outputText } = ts.transpileModule(fn.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const managedAssetImageFilename = runInNewContext(outputText + '\nmanagedAssetImageFilename', {})

  assert.equal(
    managedAssetImageFilename({ name: '方闲_白袍造型', image: '/static/images/550e8400.png' }),
    '方闲_白袍造型.png',
  )
  assert.equal(
    managedAssetImageFilename({ name: '方闲/白袍:1', image: '/static/images/550e8400.bin' }, 'image/webp'),
    '方闲_白袍_1.webp',
  )
  assert.equal(
    managedAssetImageFilename({ name: '方闲_白袍造型.jpg', image: '/static/images/550e8400.jpeg' }, 'image/jpeg'),
    '方闲_白袍造型.jpg',
  )
  assert.equal(
    managedAssetImageFilename({ name: '   ', image: '/static/images/photo.jpg?v=2' }),
    '资产图片.jpg',
  )
})

test('合并资产点击确认时先弹出二次确认弹框展示待合入信息，二次确认后才执行合入请求', async () => {
  const page = readApp('pages/preview/script-to-video.vue')
  const { template, scriptSetup } = parse(page).descriptor

  assert.match(template.content, /class="vp-managed-asset-merge-form"[\s\S]*?@submit\.prevent="requestManagedAssetMergeConfirmation"/)
  assert.match(template.content, /ref="assetMergeConfirmDialog"/)
  assert.match(template.content, /待合入资产/)
  assert.match(template.content, /合入目标/)
  assert.match(template.content, /归并方式/)
  assert.match(template.content, /@click="closeManagedAssetMergeConfirmation"[^>]*>返回修改/)
  assert.match(template.content, /@click="confirmManagedAssetMerge"/)
  assert.match(template.content, /@mouseenter="showMergeHoverPreview\(pendingAssetMergeConfirmation\.sourceAsset, \$event\)"/)
  assert.match(template.content, /@mouseenter="showMergeHoverPreview\(pendingAssetMergeConfirmation\.targetAsset, \$event\)"/)
  assert.match(template.content, /@click="openMergeConfirmAssetImage\(pendingAssetMergeConfirmation\.sourceAsset, \$event\.currentTarget\)"/)
  assert.match(template.content, /@click="openMergeConfirmAssetImage\(pendingAssetMergeConfirmation\.targetAsset, \$event\.currentTarget\)"/)
  assert.match(template.content, /class="vp-merge-hover-preview"/)

  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const wanted = new Set([
    'showMergeHoverPreview',
    'hideMergeHoverPreview',
    'openMergeConfirmAssetImage',
    'requestManagedAssetMergeConfirmation',
    'closeManagedAssetMergeConfirmation',
    'confirmManagedAssetMerge',
  ])
  const snippets = tree.statements
    .filter(node => ts.isFunctionDeclaration(node) && wanted.has(node.name?.text ?? ''))
    .map(node => node.getText(tree))
  assert.equal(snippets.length, 6)

  const { outputText } = ts.transpileModule(snippets.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  let showModalCalls = 0
  let closeCalls = 0
  let commitCalls = 0
  const previewOpens = []
  const fakeDialog = {
    isConnected: true,
    open: false,
    getBoundingClientRect: () => ({ left: 400, right: 920, top: 200, bottom: 560 }),
    showModal() { this.open = true; showModalCalls++ },
    close() { this.open = false; closeCalls++ },
  }
  const managedAssetMergeDraft = vue.ref({
    projectId: 'proj-1',
    sourceId: 'src-1',
    targetAssetId: 'dst-1',
    mode: 'attach-variant',
    versionLabel: '白袍造型',
  })
  const pendingAssetMergeConfirmation = vue.ref(undefined)
  const mergeHoverPreview = vue.ref(undefined)
  const assetMerging = vue.ref(false)
  const sandbox = {
    window: { innerWidth: 1440, innerHeight: 900 },
    managedAssetMergeDraft,
    pendingAssetMergeConfirmation,
    mergeHoverPreview,
    assetMerging,
    assetMergeConfirmDialog: vue.ref(fakeDialog),
    assetImagePreview: vue.ref({ open: (image, name) => previewOpens.push({ image, name }) }),
    currentProject: vue.ref({ id: 'proj-1' }),
    assets: vue.ref([
      { id: 'src-1', kind: 'character', name: '方闲_白袍造型', versionLabel: '白袍造型', image: '/static/a.png', sourceEpisodes: [1, 2] },
      { id: 'dst-1', kind: 'character', name: '方闲_二次元形象', versionLabel: '二次元形象', image: '/static/b.png' },
    ]),
    assetKinds: [{ value: 'character', label: '角色' }],
    requireSharedProjectEdit: () => true,
    nextTick: vue.nextTick,
    commitManagedAssetMerge: async () => { commitCalls++ },
  }
  const api = runInNewContext(
    `${outputText}\n({ showMergeHoverPreview, hideMergeHoverPreview, openMergeConfirmAssetImage, requestManagedAssetMergeConfirmation, closeManagedAssetMergeConfirmation, confirmManagedAssetMerge })`,
    sandbox,
  )

  await api.requestManagedAssetMergeConfirmation()
  assert.equal(showModalCalls, 1, '应打开二次确认弹框')
  assert.equal(commitCalls, 0, '首次点击确认不得直接提交合并请求')
  assert.equal(pendingAssetMergeConfirmation.value.sourceName, '方闲_白袍造型')
  assert.equal(pendingAssetMergeConfirmation.value.targetName, '方闲_二次元形象')
  assert.equal(pendingAssetMergeConfirmation.value.sourceAsset.image, '/static/a.png')
  assert.equal(pendingAssetMergeConfirmation.value.targetAsset.image, '/static/b.png')
  assert.equal(pendingAssetMergeConfirmation.value.mode, 'attach-variant')
  assert.equal(pendingAssetMergeConfirmation.value.versionLabel, '白袍造型')
  assert.equal(pendingAssetMergeConfirmation.value.sourceHasImage, true)
  assert.equal(pendingAssetMergeConfirmation.value.targetHasImage, true)
  assert.deepEqual([...pendingAssetMergeConfirmation.value.sourceEpisodes], [1, 2])

  api.showMergeHoverPreview(pendingAssetMergeConfirmation.value.sourceAsset, {
    currentTarget: { getBoundingClientRect: () => ({ left: 500, right: 560, top: 280, bottom: 324 }) },
  })
  assert.equal(mergeHoverPreview.value?.image, '/static/a.png')
  assert.equal(mergeHoverPreview.value?.name, '方闲_白袍造型')

  api.openMergeConfirmAssetImage(pendingAssetMergeConfirmation.value.targetAsset, null)
  assert.equal(mergeHoverPreview.value, undefined, '点击查看大图时应先收起悬停浮层')
  assert.deepEqual(previewOpens, [{ image: '/static/b.png', name: '方闲_二次元形象' }])

  api.closeManagedAssetMergeConfirmation()
  assert.equal(closeCalls, 1)
  assert.equal(pendingAssetMergeConfirmation.value, undefined)
  assert.equal(commitCalls, 0, '点返回修改不得执行合并')

  managedAssetMergeDraft.value.mode = 'consolidate'
  await api.requestManagedAssetMergeConfirmation()
  assert.equal(pendingAssetMergeConfirmation.value.mode, 'consolidate')
  await api.confirmManagedAssetMerge()
  assert.equal(commitCalls, 1, '二次弹框点确认后才真正执行合并')
})

test('子形态缩略图整卡点击打开编辑弹框，有图时右上角提供独立放大按钮避免误触', () => {
  const page = readApp('pages/preview/script-to-video.vue')
  const { template } = parse(page).descriptor
  const childStart = template.content.indexOf('<ul v-if="subject.children.length" class="vp-managed-asset-children"')
  const childEnd = template.content.indexOf('</ul>', childStart)
  const childBlock = template.content.slice(childStart, childEnd)

  assert.match(childBlock, /class="vp-managed-asset-child-edit"[\s\S]*?@click="selectManagedAsset\(asset\.id, \$event\)"[\s\S]*?<ScriptVideoPreviewAssetImage :asset="asset" \/>/)
  assert.match(childBlock, /class="vp-managed-asset-child-preview vp-asset-preview-trigger"[\s\S]*?@click\.stop="assetImagePreview\?\.open\(asset\.image, asset\.name, \$event\.currentTarget\)"[\s\S]*?<ZoomIn\b/)
  assert.doesNotMatch(childBlock, /<Pencil\b/)
})
