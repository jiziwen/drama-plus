import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import { buildScriptVideoAssetPackage } from '../../backend/src/services/script-video-asset-package.ts'
import { scriptVideoPrimaryAssetIds, scriptVideoVisibleAssetPackages } from '../app/utils/scriptVideoEpisodeAssets.ts'
import {
  CREATABLE_MANAGED_ASSET_OPTIONS,
  createManagedPlaceholderAsset,
  inheritPrimaryAssetVoiceFields,
  insertCreatedManagedAsset,
  resolveInitialManagedAssetKind,
  validateManagedAssetCreate,
} from '../app/utils/scriptVideoManagedAssetCreate.ts'

const readApp = rel => readFileSync(new URL(`../app/${rel}`, import.meta.url), 'utf8')

test('手动新增的资产始终为独立主资产（不会因同名角色前缀或场景后缀被吞为子资产），且对主资产和子资产均严格拦截同名', () => {
  assert.deepEqual(
    CREATABLE_MANAGED_ASSET_OPTIONS.map(item => item.value),
    ['character', 'crowd', 'scene', 'prop', 'creature', 'audio'],
  )
  assert.equal(resolveInitialManagedAssetKind('all'), 'character')
  assert.equal(resolveInitialManagedAssetKind('prop'), 'prop')

  const existing = [
    { id: 'c-main', name: '方闲', kind: 'character', image: '/static/uploads/c1.png' },
    { id: 'c-child', name: '方闲_战损', kind: 'character', subjectId: 'character:方闲', versionLabel: '战损', image: '/static/uploads/c2.png' },
    { id: 's-main', name: '客栈-日', kind: 'scene', image: '/static/uploads/s1.png' },
    { id: 'p-main', name: '青瓷茶盏', kind: 'prop', subjectId: 'prop:p-main', image: '/static/uploads/p1.png' },
    { id: 'p-child', name: '青瓷茶盏_碎裂状态', kind: 'prop', subjectId: 'prop:p-main', versionLabel: '碎裂状态', image: '/static/uploads/p2.png' },
  ]
  const visiblePackages = scriptVideoVisibleAssetPackages(buildScriptVideoAssetPackage(existing), existing)
  const primaryIds = scriptVideoPrimaryAssetIds(visiblePackages)

  // 1. 空名称拦截
  const emptyResult = validateManagedAssetCreate({
    rawName: '   ',
    kind: 'prop',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(emptyResult.ok, false)
  assert.equal(emptyResult.reason, 'empty')
  assert.match(emptyResult.message, /请输入资产名称/u)

  // 2. 与已有主资产同名（含首尾空格、跨分类）严格拦截并提示主资产不能同名
  const mainDup = validateManagedAssetCreate({
    rawName: '  青瓷茶盏 ',
    kind: 'character',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(mainDup.ok, false)
  assert.equal(mainDup.reason, 'duplicate')
  assert.match(mainDup.message, /已存在同名主资产「青瓷茶盏」（道具），资产不能同名/u)

  // 3. 与已有子资产同名严格拦截并提示子资产不能同名
  const childDup = validateManagedAssetCreate({
    rawName: '青瓷茶盏_碎裂状态',
    kind: 'prop',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(childDup.ok, false)
  assert.equal(childDup.reason, 'duplicate')
  assert.match(childDup.message, /已存在同名子资产「青瓷茶盏_碎裂状态」（道具），资产不能同名/u)

  const charChildDup = validateManagedAssetCreate({
    rawName: '方闲_战损',
    kind: 'character',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(charChildDup.ok, false)
  assert.match(charChildDup.message, /已存在同名子资产「方闲_战损」（角色），资产不能同名/u)

  // 4. 新建带角色前缀（方闲_前世）与场景后缀（客栈-夜）的资产时，仍作为独立主资产建档，不被归入已有主资产的子资产
  const newCharPrimary = createManagedPlaceholderAsset({
    id: 'c-new-primary',
    subjectId: 'asset-subject-char-new',
    kind: 'character',
    rawName: '方闲_前世',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  const newScenePrimary = createManagedPlaceholderAsset({
    id: 's-new-primary',
    subjectId: 'asset-subject-scene-new',
    kind: 'scene',
    rawName: '客栈-夜',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  insertCreatedManagedAsset(existing, newCharPrimary)
  insertCreatedManagedAsset(existing, newScenePrimary)

  assert.equal(existing[0].id, 's-new-primary')
  assert.equal(existing[1].id, 'c-new-primary')

  const nextPackages = scriptVideoVisibleAssetPackages(buildScriptVideoAssetPackage(existing), existing)
  const nextPrimaryIds = scriptVideoPrimaryAssetIds(nextPackages)
  assert.equal(nextPrimaryIds.has('c-new-primary'), true, '新建角色必须为独立主资产')
  assert.equal(nextPrimaryIds.has('s-new-primary'), true, '新建场景必须为独立主资产')
  const originalCharPkg = nextPackages.find(pkg => pkg.versions.some(v => v.assetId === 'c-main'))
  assert.deepEqual(originalCharPkg.versions.map(v => v.assetId), ['c-main', 'c-child'], '原有主资产的子资产列表不受污染')
})

test('管理本次资产中重名提交弹 toast 提醒且不关闭占位卡片，非重名提交创建独立主资产并直达存量类型详情', async () => {
  const cardSource = readApp('components/ScriptVideoManagedAssetCreateCard.vue')
  const cardParsed = parse(cardSource).descriptor
  assert.doesNotMatch(cardParsed.template.content, /<select\b/iu)
  assert.match(cardParsed.template.content, /<BaseSelect\b[\s\S]*?menu-class="vp-workspace-menu"/u)
  assert.match(cardParsed.template.content, /role="alert"/u)

  const pageSource = readApp('pages/preview/script-to-video.vue')
  const { template, scriptSetup } = parse(pageSource).descriptor
  assert.match(template.content, /<ScriptVideoManagedAssetCreateCard[\s\S]*?:existing-assets="assets"[\s\S]*?:primary-asset-ids="primaryAssetImageIds"/u)

  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const wanted = new Set(['beginCreateManagedAsset', 'cancelCreateManagedAsset', 'confirmCreateManagedAsset'])
  const snippets = tree.statements
    .filter(node => ts.isFunctionDeclaration(node) && wanted.has(node.name?.text ?? ''))
    .map(node => node.getText(tree))
  assert.equal(snippets.length, 3)

  const { outputText } = ts.transpileModule(snippets.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const creatingManagedAsset = vue.ref(true)
  const assetManageKind = vue.ref('prop')
  const assetManageSearch = vue.ref('')
  const editingAssetId = vue.ref('')
  const managedAssetChildDraft = vue.ref(undefined)
  const managedAssetMergeDraft = vue.ref(undefined)
  const managedAssetCopyDraft = vue.ref(undefined)
  const addingAliasForAssetId = vue.ref('')
  const aliasInputDraft = vue.ref('')
  const projectAssets = vue.ref([
    { id: 'main-1', name: '青瓷茶盏', kind: 'prop', subjectId: 'prop:main-1', image: '/static/uploads/cup.png' },
    { id: 'child-1', name: '青瓷茶盏_碎裂状态', kind: 'prop', subjectId: 'prop:main-1', versionLabel: '碎裂状态', image: '/static/uploads/cup2.png' },
  ])
  const primaryAssetImageIds = vue.computed(() =>
    scriptVideoPrimaryAssetIds(scriptVideoVisibleAssetPackages(buildScriptVideoAssetPackage(projectAssets.value), projectAssets.value)),
  )
  const toastErrors = []
  const openedDetailIds = []
  const savedProjectIds = []
  let selectAllFocused = false
  let idSeq = 0

  const sandbox = {
    creatingManagedAsset,
    managedAssetsPanel: vue.ref({ scrollTop: 0 }),
    managedAssetCreateTrigger: vue.ref({ focus() {} }),
    managedAssetCreateCard: vue.ref({
      focusInput(selectAll) { if (selectAll) selectAllFocused = true },
      syncKindIfPristine() {},
    }),
    assetManageKind,
    assetManageSearch,
    editingAssetId,
    managedAssetChildDraft,
    managedAssetMergeDraft,
    managedAssetCopyDraft,
    addingAliasForAssetId,
    aliasInputDraft,
    managedAssetReturnFocus: undefined,
    primaryAssetImageIds,
    currentProject: vue.computed(() => ({ id: 'proj-1', assets: projectAssets.value })),
    requireSharedProjectEdit: () => true,
    previewId: prefix => `${prefix}-${++idSeq}`,
    validateManagedAssetCreate,
    createManagedPlaceholderAsset,
    insertCreatedManagedAsset,
    nextTick: vue.nextTick,
    wakeVoicePoll: () => {},
    loadVoiceGenerationOptions: async () => {},
    syncManagedAssetEditorDialog: async id => { openedDetailIds.push(id) },
    saveProjectNow: async id => { savedProjectIds.push(id) },
    toast: { error: msg => toastErrors.push(msg) },
  }

  const api = runInNewContext(
    `${outputText}\n({ beginCreateManagedAsset, cancelCreateManagedAsset, confirmCreateManagedAsset })`,
    sandbox,
  )

  // 1. 与子资产重名时：弹 toast 提醒不能同名，保持占位卡片打开并全选聚焦输入框，不新建资产
  api.confirmCreateManagedAsset({ kind: 'prop', name: '青瓷茶盏_碎裂状态' })
  assert.equal(creatingManagedAsset.value, true)
  assert.equal(projectAssets.value.length, 2)
  assert.equal(selectAllFocused, true)
  assert.equal(toastErrors.length, 1)
  assert.match(toastErrors[0], /已存在同名子资产「青瓷茶盏_碎裂状态」（道具），资产不能同名/u)

  // 2. 输入唯一名称时：成功创建为独立主资产（带独立 subjectId）、置顶并打开详情弹窗
  api.confirmCreateManagedAsset({ kind: 'prop', name: '白玉酒壶' })
  await vue.nextTick()
  assert.equal(creatingManagedAsset.value, false)
  assert.equal(projectAssets.value.length, 3)
  assert.equal(projectAssets.value[0].name, '白玉酒壶')
  assert.equal(projectAssets.value[0].subjectId, 'asset-subject-2')
  assert.equal(primaryAssetImageIds.value.has(projectAssets.value[0].id), true)
  assert.equal(editingAssetId.value, 'asset-1')
  assert.deepEqual(openedDetailIds, ['asset-1'])
  assert.deepEqual(savedProjectIds, ['proj-1'])
})

test('角色与生物生成或添加子资产时继承主资产声音配置，非声音类型不继承', () => {
  const characterPrimary = {
    id: 'char-1',
    name: '方闲',
    kind: 'character',
    voiceAudio: { url: '/static/uploads/fang.mp3', name: 'fang.mp3', mimeType: 'audio/mpeg', duration: 4.2 },
    voiceMode: 'reference',
    voiceDescription: { text: '清朗青年男声', sourceLabel: '手动编辑' },
    voiceProfile: {
      id: '11111111-1111-4111-8111-111111111111',
      key: 'character:方闲:adult',
      character: '方闲',
      ageStage: 'adult',
      clues: [],
      conflicts: [],
      observations: [],
    },
  }
  const creaturePrimary = {
    id: 'beast-1',
    name: '九尾灵狐',
    kind: 'creature',
    voiceAudio: { url: '/static/uploads/fox.wav', name: 'fox.wav' },
    voiceMode: 'model',
    voiceDescription: { text: '空灵兽鸣伴轻柔女声' },
  }
  const propPrimary = {
    id: 'prop-1',
    name: '青瓷茶盏',
    kind: 'prop',
    voiceAudio: { url: '/static/uploads/should-not-copy.mp3', name: 'x.mp3' },
  }

  const charVoice = inheritPrimaryAssetVoiceFields(characterPrimary)
  assert.deepEqual(charVoice.voiceAudio, characterPrimary.voiceAudio)
  assert.notEqual(charVoice.voiceAudio, characterPrimary.voiceAudio, '应深拷贝音频对象避免引用共享')
  assert.equal(charVoice.voiceMode, 'reference')
  assert.deepEqual(charVoice.voiceDescription, characterPrimary.voiceDescription)
  assert.deepEqual(charVoice.voiceProfile, characterPrimary.voiceProfile)
  assert.notEqual(charVoice.voiceProfile, characterPrimary.voiceProfile, '应深拷贝音色档案')

  const creatureVoice = inheritPrimaryAssetVoiceFields(creaturePrimary)
  assert.deepEqual(creatureVoice.voiceAudio, creaturePrimary.voiceAudio)
  assert.equal(creatureVoice.voiceMode, 'model')
  assert.deepEqual(creatureVoice.voiceDescription, creaturePrimary.voiceDescription)
  assert.equal(creatureVoice.voiceProfile, undefined)

  assert.deepEqual(inheritPrimaryAssetVoiceFields(propPrimary), {})

  const pageSource = readApp('pages/preview/script-to-video.vue')
  assert.match(pageSource, /submitAssetReferenceImageGeneration[\s\S]*?\.\.\.inheritPrimaryAssetVoiceFields\(primary\)/u)
  assert.match(pageSource, /createManagedAssetChild[\s\S]*?inheritPrimaryAssetVoiceFields\(primary\)[\s\S]*?\.\.\.inheritedVoice/u)
})
