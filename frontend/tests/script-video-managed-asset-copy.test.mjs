import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import { buildScriptVideoAssetPackage } from '../../backend/src/services/script-video-asset-package.ts'
import { scriptVideoPrimaryAssetIds, scriptVideoPrimaryPackageVersion, scriptVideoVisibleAssetPackages } from '../app/utils/scriptVideoEpisodeAssets.ts'
import { insertCreatedManagedAsset } from '../app/utils/scriptVideoManagedAssetCreate.ts'
import {
  buildCopiedManagedAsset,
  nextCopiedManagedAssetName,
  nextCopiedManagedAssetVersionLabel,
  validateManagedAssetCopy,
} from '../app/utils/scriptVideoManagedAssetCopy.ts'

const readApp = rel => readFileSync(new URL(`../app/${rel}`, import.meta.url), 'utf8')

test('复制资产命名按末尾数字递增并跨主/子资产全库去重，子资产版本名同样递增去重', () => {
  const existing = [
    { id: 'c1', name: '方闲', kind: 'character' },
    { id: 'c2', name: '方闲2', kind: 'character' },
    { id: 'c3', name: '方闲_战损', kind: 'character' },
    { id: 'p1', name: '青瓷茶盏', kind: 'prop' },
    { id: 'p2', name: '青瓷茶盏2', kind: 'prop' },
  ]

  // 方闲 & 方闲2 均已存在 -> 跳过 2 得 方闲3
  assert.equal(nextCopiedManagedAssetName('方闲', 'character', existing), '方闲3')
  // 复制带尾数字的 方闲2 -> 递增为 方闲3，而不是 方闲22
  assert.equal(nextCopiedManagedAssetName('方闲2', 'character', existing), '方闲3')
  // 复制子资产 -> 往后 + 数字
  assert.equal(nextCopiedManagedAssetName('方闲_战损', 'character', existing), '方闲_战损2')
  // 跨分类也不重名（已有 青瓷茶盏2）
  assert.equal(nextCopiedManagedAssetName('青瓷茶盏', 'scene', existing), '青瓷茶盏3')

  // 子资产版本标签递增去重
  assert.equal(nextCopiedManagedAssetVersionLabel(undefined, ['默认']), '变体')
  assert.equal(nextCopiedManagedAssetVersionLabel(undefined, ['默认', '变体']), '变体2')
  assert.equal(nextCopiedManagedAssetVersionLabel('战损', ['默认', '战损']), '战损2')
  assert.equal(nextCopiedManagedAssetVersionLabel('战损2', ['默认', '战损', '战损2']), '战损3')
})

test('构建复制副本：清空原图等重新生图、保留提示词与底图、区分主资产解绑音色档案与子资产继承主资产声音', () => {
  const voiceProfile = {
    id: '22222222-2222-4222-8222-222222222222',
    key: 'character:方闲:adult',
    character: '方闲',
    ageStage: 'adult',
    clues: [],
    conflicts: [],
    observations: [],
  }
  const primary = {
    id: 'c-main',
    subjectId: 'sub-fang',
    name: '方闲',
    kind: 'character',
    image: '/static/uploads/fang.png',
    imagePrompt: '青年书生玄青长袍',
    baseAssetId: 'base-1',
    aliases: ['玄衣少年'],
    sourceEpisodes: [1, 2],
    voiceAudio: { url: '/static/uploads/fang.mp3', name: 'fang.mp3' },
    voiceMode: 'reference',
    voiceDescription: { text: '清朗男声' },
    voiceProfile,
  }
  const child = {
    id: 'c-child',
    subjectId: 'sub-fang',
    name: '方闲_战损',
    kind: 'character',
    versionLabel: '战损',
    assetIdentity: '方闲｜战损',
    image: '/static/uploads/fang-hurt.png',
    imagePrompt: '青年书生破损长袍',
  }
  const existing = [primary, child]
  const primaryIds = new Set(['c-main'])

  // 1. 主资产复制为独立主资产：清空原图、保留提示词/底图/声音参考，但解绑原 voiceProfile，清除别名与分集来源
  const copiedAsPrimary = buildCopiedManagedAsset({
    id: 'c-copy-main',
    source: primary,
    primary,
    subjectName: '方闲',
    targetSubjectId: 'sub-new-primary',
    role: 'primary',
    rawName: '方闲2',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(copiedAsPrimary.image, '')
  assert.equal(copiedAsPrimary.imagePrompt, '青年书生玄青长袍')
  assert.equal(copiedAsPrimary.baseAssetId, 'base-1')
  assert.equal(copiedAsPrimary.subjectId, 'sub-new-primary')
  assert.equal(copiedAsPrimary.versionLabel, undefined)
  assert.equal(copiedAsPrimary.aliases, undefined)
  assert.equal(copiedAsPrimary.sourceEpisodes, undefined)
  assert.deepEqual(copiedAsPrimary.voiceAudio, primary.voiceAudio)
  assert.equal(copiedAsPrimary.voiceMode, 'reference')
  assert.deepEqual(copiedAsPrimary.voiceDescription, primary.voiceDescription)
  assert.equal(copiedAsPrimary.voiceProfile, undefined, '独立主资产不应共享原角色的 voiceProfile.id')

  // 2. 主资产复制为当前主体的子资产：共享 subjectId、清空原图、继承主资产声音与 voiceProfile
  const copiedAsChild = buildCopiedManagedAsset({
    id: 'c-copy-child',
    source: primary,
    primary,
    subjectName: '方闲',
    targetSubjectId: 'sub-fang',
    role: 'child',
    rawName: '方闲2',
    versionLabel: '变体',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(copiedAsChild.image, '')
  assert.equal(copiedAsChild.imagePrompt, '青年书生玄青长袍')
  assert.equal(copiedAsChild.subjectId, 'sub-fang')
  assert.equal(copiedAsChild.versionLabel, '变体')
  assert.equal(copiedAsChild.assetIdentity, '方闲｜变体')
  assert.deepEqual(copiedAsChild.voiceAudio, primary.voiceAudio)
  assert.deepEqual(copiedAsChild.voiceProfile, primary.voiceProfile)
  assert.notEqual(copiedAsChild.voiceProfile, primary.voiceProfile)

  // 3. 子资产复制为同主体子资产：继承主资产声音（即便原子资产自身未填声音）
  const copiedChildSibling = buildCopiedManagedAsset({
    id: 'c-copy-child-2',
    source: child,
    primary,
    subjectName: '方闲',
    targetSubjectId: 'sub-fang',
    role: 'child',
    rawName: '方闲_战损2',
    versionLabel: '战损2',
    existingAssets: existing,
    primaryAssetIds: primaryIds,
  })
  assert.equal(copiedChildSibling.image, '')
  assert.equal(copiedChildSibling.imagePrompt, '青年书生破损长袍')
  assert.deepEqual(copiedChildSibling.voiceAudio, primary.voiceAudio)
  assert.deepEqual(copiedChildSibling.voiceProfile, primary.voiceProfile)
})

test('方案 B 详情内复制交互：主资产可切换为当前主体子资产，重名拦截，复制完成后切入副本详情并聚焦提示词', async () => {
  const formSource = readApp('components/ScriptVideoManagedAssetCopyForm.vue')
  const formParsed = parse(formSource).descriptor
  assert.doesNotMatch(formParsed.template.content, /<select\b/iu)
  assert.match(formParsed.template.content, /value="primary"/u)
  assert.match(formParsed.template.content, /value="child"/u)
  assert.match(formParsed.template.content, /role="alert"/u)

  const pageSource = readApp('pages/preview/script-to-video.vue')
  const { template, scriptSetup } = parse(pageSource).descriptor
  assert.match(template.content, /@click="beginManagedAssetCopy\(editingManagedAsset\.asset\)"[\s\S]*?复制资产/u)
  assert.match(template.content, /<ScriptVideoManagedAssetCopyForm\s+v-else-if="managedAssetCopyDraft && editingManagedAsset"/u)

  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const wanted = new Set(['beginManagedAssetCopy', 'cancelManagedAssetCopy', 'confirmManagedAssetCopy'])
  const snippets = tree.statements
    .filter(node => ts.isFunctionDeclaration(node) && wanted.has(node.name?.text ?? ''))
    .map(node => node.getText(tree))
  assert.equal(snippets.length, 3)

  const { outputText } = ts.transpileModule(snippets.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })

  const projectAssets = vue.ref([
    {
      id: 'cup-main',
      name: '青瓷茶盏',
      kind: 'prop',
      image: '/static/uploads/cup.png',
      imagePrompt: '影青釉盖碗茶盏，纯白背景',
    },
    {
      id: 'beast-main',
      name: '九尾灵狐',
      kind: 'creature',
      image: '/static/uploads/fox.png',
      imagePrompt: '雪白九尾灵狐，纯白背景',
      voiceAudio: { url: '/static/uploads/fox.wav', name: 'fox.wav' },
      voiceMode: 'reference',
    },
  ])
  const projectAssetPackages = vue.computed(() =>
    scriptVideoVisibleAssetPackages(buildScriptVideoAssetPackage(projectAssets.value), projectAssets.value),
  )
  const primaryAssetImageIds = vue.computed(() => scriptVideoPrimaryAssetIds(projectAssetPackages.value))
  const editingAssetId = vue.ref('beast-main')
  const editingManagedAsset = vue.computed(() => {
    const subject = projectAssetPackages.value.find(group => group.versions.some(v => v.assetId === editingAssetId.value))
    const version = subject?.versions.find(v => v.assetId === editingAssetId.value)
    if (!subject || !version) return undefined
    const primary = scriptVideoPrimaryPackageVersion(subject)
    return { ...version, primary: primary.assetId === version.assetId }
  })
  const managedAssetChildDraft = vue.ref(undefined)
  const managedAssetMergeDraft = vue.ref(undefined)
  const managedAssetCopyDraft = vue.ref(undefined)
  const assetManageKind = vue.ref('creature')
  const assetManageSearch = vue.ref('')
  const addingAliasForAssetId = vue.ref('')
  const aliasInputDraft = vue.ref('')
  const syncedDialogs = []
  const savedProjects = []
  const errors = []
  const successes = []
  let idSeq = 0

  const sandbox = {
    managedAssetChildDraft,
    managedAssetMergeDraft,
    managedAssetCopyDraft,
    managedAssetCopyButton: vue.ref({ focus() {} }),
    assetManageKind,
    assetManageSearch,
    addingAliasForAssetId,
    aliasInputDraft,
    editingAssetId,
    editingManagedAsset,
    projectAssetPackages,
    primaryAssetImageIds,
    managedAssetPrimary: scriptVideoPrimaryPackageVersion,
    currentProject: vue.computed(() => ({ id: 'proj-1', assets: projectAssets.value })),
    requireSharedProjectEdit: () => true,
    previewId: prefix => `${prefix}-${++idSeq}`,
    nextCopiedManagedAssetName,
    nextCopiedManagedAssetVersionLabel,
    validateManagedAssetCopy,
    buildCopiedManagedAsset,
    insertCreatedManagedAsset,
    nextTick: vue.nextTick,
    wakeVoicePoll: () => {},
    loadVoiceGenerationOptions: async () => {},
    syncManagedAssetEditorDialog: async (id, selector) => { syncedDialogs.push({ id, selector }) },
    saveProjectNow: async id => { savedProjects.push(id) },
    toast: { error: msg => errors.push(msg), success: msg => successes.push(msg) },
  }

  const api = runInNewContext(
    `${outputText}\n({ beginManagedAssetCopy, cancelManagedAssetCopy, confirmManagedAssetCopy })`,
    sandbox,
  )

  // 1. 打开主资产「九尾灵狐」的复制配置表单
  api.beginManagedAssetCopy(projectAssets.value[1])
  assert.equal(managedAssetCopyDraft.value.isSourcePrimary, true)
  assert.equal(managedAssetCopyDraft.value.defaultName, '九尾灵狐2')
  assert.equal(managedAssetCopyDraft.value.defaultVersionLabel, '变体')

  // 2. 重名提交拦截（与另一主资产「青瓷茶盏」重名）
  api.confirmManagedAssetCopy({ name: '青瓷茶盏', role: 'child', versionLabel: '变体' })
  assert.equal(projectAssets.value.length, 2)
  assert.match(errors[0], /已存在同名主资产「青瓷茶盏」（道具），资产不能同名/u)

  // 3. 将主资产「九尾灵狐」切换复制为当前主体的子资产：清空原图、继承声音、自动聚焦生图提示词
  api.confirmManagedAssetCopy({ name: '九尾灵狐2', role: 'child', versionLabel: '赤焰形态' })
  await vue.nextTick()
  assert.equal(managedAssetCopyDraft.value, undefined)
  assert.equal(projectAssets.value.length, 3)
  const copiedChild = projectAssets.value.find(item => item.name === '九尾灵狐2')
  assert.ok(copiedChild)
  assert.equal(copiedChild.image, '')
  assert.equal(copiedChild.imagePrompt, '雪白九尾灵狐，纯白背景')
  assert.equal(copiedChild.versionLabel, '赤焰形态')
  assert.equal(copiedChild.subjectId, projectAssets.value[1].subjectId)
  assert.deepEqual(copiedChild.voiceAudio, projectAssets.value[1].voiceAudio)
  assert.equal(primaryAssetImageIds.value.has(copiedChild.id), false, '切换为子资产后应挂在原主资产下')
  assert.equal(editingAssetId.value, copiedChild.id)
  assert.deepEqual(syncedDialogs[0], { id: copiedChild.id, selector: '.vp-asset-image-prompt textarea' })
  assert.deepEqual(savedProjects, ['proj-1'])

  // 4. 在新子资产上再复制并切换为独立主资产：名称递增为 九尾灵狐3，独立 subjectId 并置顶
  api.beginManagedAssetCopy(copiedChild)
  assert.equal(managedAssetCopyDraft.value.isSourcePrimary, false)
  assert.equal(managedAssetCopyDraft.value.defaultName, '九尾灵狐3')
  api.confirmManagedAssetCopy({ name: '九尾灵狐3', role: 'primary', versionLabel: '' })
  await vue.nextTick()
  const copiedPrimary = projectAssets.value[0]
  assert.equal(copiedPrimary.name, '九尾灵狐3')
  assert.equal(copiedPrimary.image, '')
  assert.equal(primaryAssetImageIds.value.has(copiedPrimary.id), true, '独立为主资产后应为主资产并置顶')
  assert.notEqual(copiedPrimary.subjectId, projectAssets.value.find(a => a.id === 'beast-main').subjectId)
})
