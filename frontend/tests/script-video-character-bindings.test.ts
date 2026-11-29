import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as assetBindings from '../../backend/src/services/script-video-asset-bindings'
import type { PreviewCard } from '../app/utils/scriptVideoPreview'

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const setup = parse(page).descriptor.scriptSetup!.content
const tree = ts.createSourceFile('page.ts', setup, ts.ScriptTarget.Latest)
const summarizeAIErrorDeclaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'summarizeAIError')!
const summarizeAIError = runInNewContext(ts.transpileModule(summarizeAIErrorDeclaration.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + '\nsummarizeAIError') as (message: string) => string

test('整集检查汇总分段素材，保留非素材建议并打开该段对应位置', async () => {
  const names = new Set(['editingWarningEditor', 'editingWarnings', 'openWarningCard', 'segmentCheckEditor',
    'segmentMaterialWarningCodes', 'isSegmentMaterialWarning', 'storyboardAdviceGroups', 'episodeMaterialChecks', 'openSegmentCheck'])
  const source = tree.statements.filter(node =>
    ts.isFunctionDeclaration(node) && names.has(node.name?.text || '') ||
    ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => names.has(declaration.name.getText(tree))))
  const { outputText } = ts.transpileModule(source.map(node => node.getText(tree)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const first = { id: 'first', shots: [], prompt: '' }
  const second = { id: 'second', shots: [{ id: 'shot' }], prompt: '现有视频提示词' }
  const third = { id: 'third', shots: [{ id: 'shot' }], prompt: '第三段提示词' }
  const selectedCardId = { value: first.id }
  const editorTab = { value: 'preview' }
  let focused = false
  let openedChecks = false
  const room = runInNewContext(outputText + '\n;({ storyboardAdviceGroups, episodeMaterialChecks, openWarningCard, openSegmentCheck })', {
    ref: () => ({ value: { focus() { focused = true }, openSegmentChecks() { openedChecks = true } } }),
    computed: (get: () => unknown) => ({ get value() { return get() } }),
    cards: { value: [first, second, third] }, assets: { value: [] }, selectedCardId, editorTab, nextTick: async () => {},
    episodeKey: { value: 'project/episode' }, batchVideoAssetBindingCheck: { value: { cardIds: [second.id] } },
    batchVideoVoicesByCard: { value: new Map([[second.id, ['阿离']]]) },
    currentProject: { value: {} }, currentEpisode: { value: { number: 20, storyboardMode: 'cultivation' } },
    videoPromptMode: { value: 'inline' }, confirmedScript: { value: '已确认剧本' },
    deliveryOptions: () => ({}),
    validatePreviewCards(written: unknown[], _assets: unknown[], options: { episodeNumber?: number; scope?: string; storyboardMode?: string }) {
      assert.deepEqual(Array.from(written), [second, third])
      assert.equal(options.episodeNumber, 20)
      assert.equal(options.scope, 'prefix')
      assert.equal(options.storyboardMode, 'cultivation')
      return { warnings: [
        { code: 'SOURCE_ROLE_MISSING_VISUAL', message: '场次存在未写入分镜的人物。' },
        { code: 'CULTIVATION_SHOT_FORMAT', message: '镜头 1 需要完整的配音指令、音效和情绪提示。', cardId: second.id },
        { code: 'ASSET_PLAN_AMBIGUOUS', message: '请确认本镜造型。', cardId: second.id },
        { code: 'UNBOUND_ASSET', message: '请绑定道具。', cardId: second.id },
        { code: 'ASSET_GAP', message: '请补齐图片。', cardId: third.id },
      ] }
    },
  })
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(room.episodeMaterialChecks.value), [
    { cardId: second.id, number: 2, confirmAssets: true, advisoryAssets: true, missingVoices: ['阿离'] },
    { cardId: third.id, number: 3, confirmAssets: false, advisoryAssets: true, missingVoices: [] },
  ])
  assert.deepEqual(plain(room.storyboardAdviceGroups.value.map((group: { segmentNumber?: number; warnings: { code: string }[] }) =>
    [group.segmentNumber ?? null, group.warnings.map(issue => issue.code)])),
  [[null, ['SOURCE_ROLE_MISSING_VISUAL']], [2, ['CULTIVATION_SHOT_FORMAT']]])
  await room.openSegmentCheck('unknown')
  assert.equal(openedChecks, false)
  const jumpToChecks = room.openSegmentCheck(second.id)
  assert.equal(editorTab.value, 'prompt')
  assert.equal(selectedCardId.value, second.id)
  assert.equal(openedChecks, false)
  await jumpToChecks
  assert.equal(openedChecks, true)
  selectedCardId.value = first.id
  await room.openWarningCard('unknown')
  assert.equal(selectedCardId.value, first.id)
  assert.equal(focused, false)
  await room.openWarningCard(second.id)
  assert.equal(selectedCardId.value, second.id)
  assert.equal(editorTab.value, 'shots')
  assert.equal(focused, true)
})

test('制作页按来源场次列出候选，只接受可用的具体素材并保存本片段的明确选择', () => {
  const editor = readFileSync(new URL('../app/components/ScriptVideoPreviewEditor.vue', import.meta.url), 'utf8')
  const program = ts.createSourceFile('editor.ts', parse(editor).descriptor.scriptSetup!.content, ts.ScriptTarget.Latest)
  const names = new Set(['projectAssetsById', 'assetBindingRows', 'hasBindingConflicts', 'confirmAssetBinding', 'actionWarnings'])
  const handlers = program.statements.filter(node =>
    ts.isFunctionDeclaration(node) && names.has(node.name?.text || '') ||
    ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => names.has(declaration.name.getText(program))))
  const { outputText } = ts.transpileModule(handlers.map(node => node.getText(program)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const props: {card: PreviewCard; assets: { id: string; name: string; kind: string; image: string }[]} = {
    card: {
      id: 'courtyard', title: '庭院', duration: 5, summary: '', assetIds: ['plain'], status: 'draft', version: 1, combat: false,
      prompt: '镜头 01（0–5秒）\n画面与动作：林青进入庭院。',
      shots: [{id: 'shot', duration: 5, camera: '', action: '林青进入庭院。', dialogue: '无台词', visualAssetIds: []}],
      assetBindingRequirements: [{key: 'courtyard/hero', kind: 'character', label: '林青', episodeNumber: 3, sceneId: '3-02', sceneTitle: '庭院',
        candidateIds: ['plain', 'red', 'no-image', 'deleted']}],
    },
    assets: [
      {id: 'plain', name: '林青_常服', kind: 'character', image: '/plain.png'},
      {id: 'red', name: '林青_红衣', kind: 'character', image: '/red.png'},
      {id: 'no-image', name: '林青_便装', kind: 'character', image: ''},
      {id: 'other', name: '侍卫', kind: 'character', image: '/other.png'},
      {id: 'other-kind', name: '庭院', kind: 'scene', image: '/other-kind.png'},
    ],
  }
  let updates = 0
  const controls = runInNewContext(outputText + '\n;({ assetBindingRows, confirmAssetBinding, actionWarnings })', {
    ...assetBindings, props, computed: (getter: () => unknown) => ({get value() { return getter() }}),
    isGenerating: {value: false}, overLimit: {value: false}, totalDuration: {value: 5},
    closeBindingCandidatePreview() {},
    emit: (event: string, next: PreviewCard) => { assert.equal(event, 'update'); updates++; props.card = next },
  })
  const row = controls.assetBindingRows.value[0]
  assert.equal(row.source, '第 3 集 · 庭院')
  assert.deepEqual(Array.from(row.candidates, (candidate: {id:string}) => candidate.id), ['plain', 'red', 'no-image'])
  assert.deepEqual(Array.from(row.otherOptions, (option: {value:string}) => option.value), ['other'])
  assert.equal(row.conflict, true)
  assert.equal(controls.actionWarnings.value.length, 1)

  for (const id of ['deleted', 'no-image', 'other-kind']) controls.confirmAssetBinding('courtyard/hero', id)
  assert.equal(updates, 0)
  controls.confirmAssetBinding('courtyard/hero', 'red')
  assert.equal(updates, 1)
  assert.equal(props.card.assetBindingRequirements?.[0].assetId, 'red')
  assert.equal(props.card.assetBindingRequirements?.[0].confirmed, true)
  assert.deepEqual(props.card.assetIds, ['red'])
  assert.match(props.card.prompt, /林青_红衣进入庭院/u)
  assert.equal(controls.assetBindingRows.value.length, 0)
  assert.equal(controls.actionWarnings.value.length, 0)

  props.card = {...props.card, assetBindingRequirements: [{...props.card.assetBindingRequirements![0], assetId: undefined, candidateIds: ['deleted']}]}
  assert.equal(controls.assetBindingRows.value[0].hasUsableCandidates, false)
  assert.equal(controls.assetBindingRows.value[0].conflict, false)
  assert.match(controls.actionWarnings.value[0], /补齐/u)
  controls.confirmAssetBinding('courtyard/hero', 'red')
  assert.equal(updates, 2)
  assert.deepEqual(props.card.assetBindingRequirements![0].candidateIds, ['deleted', 'red'])
})

test('状态提示说明失败原因，长候选列表仅在详情呈现', () => {
  const error = '请确定七天的造型：' + '锦衣卫众、阿勒图雅亲卫'.repeat(60)
  assert.equal(summarizeAIError(error), '上次 AI 编排要求确认人物造型。')
  assert.equal(summarizeAIError('模型输出格式不完整。；cards.0.duration 应为数字'), 'cards.0.duration 应为数字')
  assert.ok(summarizeAIError('模型连接失败 ' + 'a'.repeat(200)).length <= 60)
})

test('旧时长取舍显示暂停原因，涉及人物身份的澄清仍按原问题展示', () => {
  const history = '本集为单一场景，共27句对白。最小排法实测约需 210 秒，比原稿预计120秒多约90秒。请确认取舍：A. 按约210秒编排；B. 压到约180秒。'
  assert.equal(summarizeAIError(history), '上次编排因时长确认暂停。')
  assert.equal(summarizeAIError('已确认大纲中有两段台词无法在30秒内按自然语速完整说完。请确认处理方式。'), '上次分镜因台词超时暂停。')
  const characterQuestion = '预计时长120秒。请确认取舍：这句台词由顾凌天还是周虎说？'
  assert.equal(summarizeAIError(characterQuestion), characterQuestion)
})

test('逐镜候选只保存实际角色和用途，视觉可选择沿用到下一次变化', () => {
  const path = new URL('../app/components/ScriptVideoPreviewEditor.vue', import.meta.url)
  const source = parse(readFileSync(path, 'utf8')).descriptor.scriptSetup!.content
  const program = ts.createSourceFile('editor.ts', source, ts.ScriptTarget.Latest)
  const names = ['shotMaterialUsage', 'canUseShotMaterial', 'confirmShotMaterial']
  const declarations = program.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text || ''))
  const { outputText } = ts.transpileModule(declarations.map(node => node.getText(program)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  })
  const visual = { shotId: 'shot-1', code: 'ASSET_PLAN_AMBIGUOUS', usage: 'visual', candidateIds: ['plain', 'red', 'missing'], evidence: [] }
  const speaker = { ...visual, usage: 'speaker' }
  const candidates = new Map(['plain', 'red', 'missing'].map(id => [id, { id, kind: 'character', image: id === 'missing' ? '' : `/${id}.png` }]))
  const nextShot = { shotId: 'shot-2', assetId: 'plain', usage: 'visual', scope: 'shot' }
  const firstShot = { shotId: 'shot-1', assetId: 'plain', usage: 'visual', scope: 'shot' }
  const props = { card: {
    assetPlan: { issues: [visual, speaker] }, assetOverrides: [firstShot, nextShot], shots: [{ id: 'shot-1' }, { id: 'shot-2' }],
  } }
  let saves = 0
  const select = runInNewContext(outputText + '\nconfirmShotMaterial', {
    props, isGenerating: { value: false }, projectAssetsById: { value: candidates },
    closeBindingCandidatePreview() {},
    emit(event: string, card: typeof props.card) { assert.equal(event, 'update'); saves++; props.card = JSON.parse(JSON.stringify(card)); props.card.assetPlan.issues = [visual, speaker] },
  })
  select(visual, 'missing', 'until-change')
  select(visual, 'outside', 'shot')
  assert.equal(saves, 0)
  select(visual, 'red', 'until-change')
  assert.deepEqual(props.card.assetOverrides, [nextShot, { ...firstShot, assetId: 'red', scope: 'until-change' }])
  select(speaker, 'plain', 'until-change')
  assert.deepEqual(props.card.assetOverrides.at(-1), { ...firstShot, usage: 'speaker' })
  assert.equal(props.card.assetOverrides[1].scope, 'until-change')
})
