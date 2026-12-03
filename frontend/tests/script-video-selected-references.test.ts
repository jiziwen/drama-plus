import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import { finalPromptImageKind, type FinalPromptDelivery } from '../app/utils/scriptVideoClient'
import * as checkMessages from '../app/utils/scriptVideoCheckMessages'
import * as preview from '../app/utils/scriptVideoPreview'
import * as promptVoiceView from '../app/utils/scriptVideoPromptVoiceView'
import * as validation from '../app/utils/scriptVideoPreviewValidation'
import * as assetBindings from '../../backend/src/services/script-video-asset-bindings'
import { buildScriptVideoDelivery, getScriptVideoPromptVoices, sortScriptVideoReferenceAssets } from '../../backend/src/services/script-video-delivery'
import * as finalPromptEdit from '../../backend/src/services/script-video-final-prompt-edit'
import { isScriptVideoPromptUpload, scriptVideoAudioReferences } from '../../backend/src/services/script-video-mentions'
import { getScriptVideoStylePreset, scriptVideoPromptStylePrefix, splitScriptVideoPromptStyle } from '../../backend/src/services/script-video-style'
import { officialScriptVideoUrl } from '../../backend/src/services/script-video-versions'

const filename = 'ScriptVideoPreviewEditor.vue'
const source = readFileSync(new URL('../app/components/' + filename, import.meta.url), 'utf8')
const script = compileScript(parse(source, {filename}).descriptor, {id: 'editor', inlineTemplate: true})
const { outputText } = ts.transpileModule(script.content, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}})
const component: any = {}
const menu = { name: 'MentionTextarea' }
let nextId = 0
const modules: Record<string, unknown> = {
  vue: { ...vue, useId: () => `editor-${++nextId}`, resolveComponent: (name: string) => name, withDirectives: (node: unknown) => node,
    onMounted() {}, onBeforeUnmount() {} },
  'lucide-vue-next': { Film: 'Film', Headphones: 'Headphones', LoaderCircle: 'LoaderCircle', Upload: 'Upload', X: 'X', ZoomIn: 'ZoomIn' },
  './MentionTextarea.vue': { default: menu },
  '~/utils/scriptVideoClient': { finalPromptImageKind },
  '~/utils/scriptVideoCheckMessages': checkMessages,
  '~/utils/scriptVideoPreview': preview,
  '~/utils/scriptVideoPromptVoiceView': promptVoiceView,
  '~/utils/scriptVideoPreviewValidation': validation,
  '../../../backend/src/services/script-video-delivery': { getScriptVideoPromptVoices, sortScriptVideoReferenceAssets },
  '../../../backend/src/services/script-video-final-prompt-edit': finalPromptEdit,
  '../../../backend/src/services/script-video-asset-bindings': assetBindings,
  '../../../backend/src/services/script-video-mentions': { isScriptVideoPromptUpload, scriptVideoAudioReferences },
  '../../../backend/src/services/script-video-style': { splitScriptVideoPromptStyle },
  '../../../backend/src/services/script-video-versions': { officialScriptVideoUrl },
}
runInNewContext(outputText, {exports: component, require: (id: string) => modules[id], window: { innerWidth: 400, innerHeight: 300 }})

function flatten(node: any): any[] {
  if (!node || typeof node !== 'object') return []
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(flatten) : [])]
}
const makeAsset = (id: string, name: string): preview.PreviewAsset => ({id, name, kind:'character', image: '/static/' + id + '.png'})
const assets = [makeAsset('guard','侍卫'), makeAsset('night','侍卫_夜行'), makeAsset('other','第三人')]
type EditorTab = 'shots' | 'prompt' | 'revise' | 'continuity' | 'preview'
function setup(ids: string[], { tab, openPrompt = true, completedTaskVideoUrl, assetList = assets, episodeAssetIds, referencePanelTarget, segmentChecksTarget, finalPrompt, videoVoiceWarning, promptMode }: {
  tab?: EditorTab; openPrompt?: boolean; completedTaskVideoUrl?: string; assetList?: preview.PreviewAsset[]; episodeAssetIds?: string[]; referencePanelTarget?: HTMLElement; segmentChecksTarget?: HTMLElement
  finalPrompt?: { delivery?: FinalPromptDelivery; error?: string }; videoVoiceWarning?: string; promptMode?: 'reference-guide' | 'inline'
} = {}) {
  const card: preview.PreviewCard = {id:'c', title:'片段', summary:'', duration:3, assetIds:ids, shots:[], prompt:'@侍卫_夜行 入场。', status:'draft', version:1, combat:false}
  const props = vue.reactive({card, assets: assetList, tab, completedTaskVideoUrl, episodeAssetIds, referencePanelTarget, segmentChecksTarget, finalPrompt, videoVoiceWarning, promptMode,
    canUploadPromptMedia: false, uploadingPromptMedia: undefined as 'image' | 'audio' | undefined})
  const tabChanges: EditorTab[] = []
  const uploadedMedia: { file: File; kind: 'image' | 'audio' }[] = []
  const draw = component.default.setup(props, {expose() {}, emit(event: string, next: preview.PreviewCard | EditorTab | File, kind?: 'image' | 'audio') {
    if (event === 'update' && typeof next !== 'string' && 'id' in next) props.card = next
    if (event === 'update:tab' && typeof next === 'string') {
      tabChanges.push(next)
      if (props.tab !== undefined) props.tab = next
    }
    if (event === 'upload-prompt-media' && next instanceof File && kind) uploadedMedia.push({ file: next, kind })
  }})
  function nodes() { return flatten(draw({}, [])) }
  function tabButtons() { return flatten(nodes().find(n => n.type === 'nav')).filter(n => n.type === 'button') }
  if (openPrompt) tabButtons().find(n => n.children === '视频提示词').props.onClick()
  return {props, nodes, tabButtons, tabChanges, uploadedMedia, names: () => nodes().filter(n => n.type === 'button' && n.props?.['aria-label']?.startsWith('移除参考素材')).map(n => n.props['aria-label'])}
}

function editPrompt(textarea: any, text: string) {
  return textarea.props['onUpdate:modelValue'](text, { value: text, selectionStart: text.length, selectionEnd: text.length })
}

test('提示词里只改机位时保留镜头已确认的配图', () => {
  const card = setup(['guard']).props.card
  card.prompt = '镜头 01（0–3秒）\n景别／机位／运动：中景，从门侧缓推。\n画面与动作：他回过头。'
  card.shots = [{ id: 'shot', duration: 3, camera: '中景，从门侧缓推。', action: '他回过头。', dialogue: '', visualAssetIds: ['guard'] }]
  const reframed = preview.replacePreviewPrompt(card, card.prompt.replace('从门侧缓推', '从窗边平移'))
  assert.deepEqual(reframed.shots[0].visualAssetIds, ['guard'])
  const newAction = preview.replacePreviewPrompt(card, card.prompt.replace('他回过头', '房间空无一人'))
  assert.equal(newAction.shots[0].visualAssetIds, undefined)
})

test('直接打开本地旧稿时，参考素材列表排除只出现在机位的自动绑图', () => {
  const crowd = makeAsset('crowd', '茶铺喝茶看客群')
  const editor = setup(['guard', crowd.id], { assetList: [assets[0]!, crowd] })
  editor.props.card.prompt = '镜头 01（0–3秒）\n景别／机位／运动：从@茶铺喝茶看客群旁缓推。\n画面与动作：@侍卫回身。'
  editor.props.card.shots = [{ id: 'shot', duration: 3, camera: '从@茶铺喝茶看客群旁缓推。',
    action: '@侍卫回身。', dialogue: '', visualAssetIds: ['guard', crowd.id] }]
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])

  editor.props.card.manualAssetIds = [crowd.id]
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫', '移除参考素材 茶铺喝茶看客群'])
})

test('最终稿手动引用的本集外道具会出现在右栏，移除时保留正文', () => {
  const lamp: preview.PreviewAsset = { id: 'final-lamp', kind: 'prop', name: '新灯笼', image: '/static/final-lamp.png' }
  const editor = setup([], { assetList: [lamp], episodeAssetIds: [] })
  editor.props.card.prompt = '灯笼照亮前路。'
  editor.props.card.finalPromptEdit = { text: '提起@新灯笼。继续前行。', references: [] }
  assert.deepEqual(editor.names(), ['移除参考素材 新灯笼'])
  editor.nodes().find(node => node.props?.['aria-label'] === '移除参考素材 新灯笼').props.onClick()
  assert.equal(editor.props.card.finalPromptEdit?.text, '提起新灯笼。继续前行。')
  assert.deepEqual(editor.names(), [])
})

test('切换分段等待最终提示词时显示加载状态不闪回逐处引用，就绪后渲染编辑框并可复制', () => {
  const editor = setup(['night'], { finalPrompt: {} })
  const field = () => editor.nodes().find(node => node.type === menu)
  const copy = () => editor.nodes().find(node => node.type === 'button' && typeof node.children === 'string' && node.children.trim() === '复制提示词')
  const loading = () => editor.nodes().some(node => node.props?.class === 'sv-prompt-loading')
  assert.equal(field(), undefined)
  assert.ok(loading())
  assert.equal(copy().props.disabled, true)

  const delivery: FinalPromptDelivery = { source: 'preview', prompt: '侍卫转身。', images: [], audios: [], missingVoices: [] }
  editor.props.finalPrompt = { delivery }
  assert.equal(field().props.inert, undefined)
  assert.equal(field().props['model-value'], delivery.prompt)
  assert.equal(copy().props.disabled, false)
  assert.ok(!loading())
})

test('提示词请求失败或需要手动编辑时仍可使用输入框', () => {
  const editor = setup(['night'], { finalPrompt: { error: '同步失败' } })
  const field = () => editor.nodes().find(node => node.type === menu)
  assert.equal(field().props.inert, undefined)
  assert.ok(editor.nodes().some(node => node.children === '重新加载'))

  editor.props.finalPrompt = {}
  editor.props.card.promptNeedsSync = true
  assert.equal(field().props.inert, undefined)
  editor.props.card.promptNeedsSync = false
  editor.props.card.finalPromptEdit = { text: '保留我编辑的提示词。', references: [] }
  assert.equal(field().props.inert, undefined)
  assert.equal(field().props['model-value'], '保留我编辑的提示词。')
})

test('最终提示词失焦并刷新后仍能撤销删除，也能重做', () => {
  const delivery: FinalPromptDelivery = { source: 'preview', prompt: '侍卫转身。', images: [], audios: [], missingVoices: [] }
  const editor = setup([], { finalPrompt: { delivery } })
  const field = () => editor.nodes().find(node => node.type === menu)
  field().props.onFocus()
  const shortened = '侍卫。'
  editPrompt(field(), shortened)
  field().props.onCommit(shortened, true)
  editor.props.finalPrompt = { delivery: { ...delivery, prompt: shortened } }
  assert.equal(field().props['model-value'], shortened)

  field().props.onFocus()
  field().props.onHistory('undo')
  assert.equal(editor.props.card.finalPromptEdit, undefined)
  assert.equal(field().props['model-value'], delivery.prompt)
  field().props.onHistory('redo')
  assert.equal(editor.props.card.finalPromptEdit?.text, shortened)
})

test('右栏移除参考素材后可从面板或提示词工具撤销并恢复原绑定', () => {
  const prop: preview.PreviewAsset = { id: 'blanket', kind: 'prop', name: '被子', image: '/static/blanket.png' }
  const inferred = makeAsset('inferred', '从镜头推断的角色')
  const editor = setup([prop.id], { assetList: [prop, inferred] })
  const original = { text: '推开@被子。', references: [{ key: 'image:blanket', tag: '@被子', name: '被子', named: true as const }] }
  editor.props.card.finalPromptEdit = original
  editor.props.card.shots = [{ id: 'shot', duration: 3, camera: '', action: '推开被子', dialogue: '', visualAssetIds: [prop.id] }]
  editor.props.card.manualAssetIds = [prop.id]
  editor.nodes().find(node => node.props?.['aria-label'] === '移除参考素材 被子').props.onClick()
  assert.deepEqual(editor.names(), [])
  assert.equal(editor.props.card.finalPromptEdit?.text, '推开被子。')

  const removed = editor.props.card
  editor.props.card = { ...removed, version: removed.version + 1, manualAssetIds: [], assetIds: [inferred.id],
    shots: [{ ...removed.shots[0]!, camera: '平视' }] }
  const panel = () => editor.nodes().find(node => node.props?.['aria-label'] === '本段参考' && node.props?.onKeydown)
  let prevented = 0
  panel().props.onKeydown({ key: 'z', ctrlKey: true, target: { closest: () => ({}) }, preventDefault: () => prevented++ })
  assert.equal(prevented, 0)
  panel().props.onKeydown({ key: 'z', ctrlKey: true, preventDefault: () => prevented++ })
  assert.equal(prevented, 1)
  assert.deepEqual(editor.props.card.finalPromptEdit, original)
  assert.deepEqual(Array.from(editor.props.card.assetIds), [prop.id, inferred.id])
  assert.deepEqual(editor.props.card.shots[0]?.visualAssetIds, [prop.id])
  assert.equal(editor.props.card.shots[0]?.camera, '平视')
  assert.ok(editor.names().includes('移除参考素材 被子'))

  panel().props.onKeydown({ key: 'z', metaKey: true, shiftKey: true, preventDefault: () => prevented++ })
  assert.ok(!editor.names().includes('移除参考素材 被子'))
  const undo = editor.nodes().find(node => node.type === 'button' && node.children === '撤销')
  assert.equal(undo.props.disabled, false)
  undo.props.onClick()
  assert.ok(editor.names().includes('移除参考素材 被子'))
})

test('右栏移除参考图后在提示词手动引用，连续撤销能恢复原稿和原绑定', () => {
  const prop: preview.PreviewAsset = { id: 'blanket', kind: 'prop', name: '被子', image: '/static/blanket.png' }
  const delivery: FinalPromptDelivery = { source: 'preview', prompt: '推开@图片1被子。',
    images: [{ index: 1, key: 'image:blanket', name: '被子', tag: '@图片1', url: prop.image }], audios: [], missingVoices: [] }
  const editor = setup([prop.id], { assetList: [prop], finalPrompt: { delivery } })
  editor.props.card.prompt = '推开@被子。'
  editor.nodes().find(node => node.props?.['aria-label'] === '移除参考素材 被子').props.onClick()
  const withoutReference = { ...delivery, prompt: '推开被子。', images: [] }
  editor.props.finalPrompt = { delivery: withoutReference }
  const field = () => editor.nodes().find(node => node.type === menu).props
  field().onFocus()
  const option = field().options.find((choice: { id: string }) => choice.id === prop.id)
  const text = '推开@被子。'
  field()['onUpdate:modelValue'](text, { value: text, selectionStart: text.length, selectionEnd: text.length }, undefined, option)
  assert.equal(editor.props.card.excludedAssetIds, undefined)

  field().onHistory('undo')
  assert.equal(editor.props.card.finalPromptEdit, undefined)
  assert.deepEqual(editor.props.card.excludedAssetIds, [prop.id])
  field().onHistory('undo')
  assert.equal(editor.props.card.prompt, '推开@被子。')
  assert.deepEqual(Array.from(editor.props.card.assetIds), [prop.id])
  assert.deepEqual(editor.names(), ['移除参考素材 被子'])
})

test('待确认素材按钮悬停和键盘聚焦显示原图，只有点击提交选择', async () => {
  const wooden: preview.PreviewAsset = { id: 'wooden', kind: 'prop', name: '县衙待客木椅', image: '/static/wooden.png', originalName: '木椅' }
  const rocking: preview.PreviewAsset = { id: 'rocking', kind: 'prop', name: '客房木摇椅', image: '/static/rocking.png', originalName: '木椅' }
  const editor = setup([], { assetList: [wooden, rocking] })
  editor.props.card = {
    ...editor.props.card,
    prompt: '镜头1（0–3秒）\n画面与动作：木椅挡住视线。',
    shots: [{ id: 'shot', duration: 3, camera: '', action: '木椅挡住视线。', dialogue: '', visualAssetIds: [] }],
    assetBindingRequirements: [{ key: 'chair', kind: 'prop', label: '木椅', candidateIds: [wooden.id, rocking.id] }],
  }
  await vue.nextTick()
  const buttons = editor.nodes().filter(node => node.type === 'button' && node.props?.onPointerenter && node.props.class !== 'sv-reference-view')
  const figure = () => editor.nodes().find(node => node.type === 'figure' && node.props?.class === 'sv-binding-candidate-preview')
  const image = () => flatten(figure()).find(node => node.type === 'img')
  const event = { currentTarget: { getBoundingClientRect: () => ({ left: 330, top: 225, bottom: 255 }) } }
  buttons[0].props.onPointerenter({ ...event, pointerType: 'mouse' })
  assert.equal(image()?.props.src, wooden.image)
  assert.equal(figure()?.props.style.left, '92px')
  assert.ok(parseInt(figure()?.props.style.top) < 225)
  assert.deepEqual(editor.props.card.assetIds, [])
  image()?.props.onError()
  assert.equal(image(), undefined)
  buttons[1].props.onPointerenter({ ...event, pointerType: 'mouse' })
  assert.equal(image()?.props.src, rocking.image)
  buttons[1].props.onPointerleave()
  assert.equal(figure(), undefined)
  buttons[1].props.onFocus(event)
  assert.equal(image()?.props.src, rocking.image)
  buttons[1].props.onClick()
  assert.equal(figure(), undefined)
  assert.equal(editor.props.card.assetBindingRequirements?.[0].assetId, rocking.id)
})

test('待确认的夏叶在提示词中定位，选择完整造型会保存并进入配图', async () => {
  const first = { ...makeAsset('human', '夏叶（渡劫后人形）'), aliases: ['夏叶'] }
  const second = { ...makeAsset('black', '夏叶（黑裙造型）'), aliases: ['夏叶'] }
  const editor = setup([], { assetList: [first, second] })
  const prompt = '前镜回顾：夏叶站在门口。\n画面与动作：夏叶进门。\n对白／音效：夏叶：“夏叶点头。”'
  editor.props.card = { ...editor.props.card, prompt }
  await vue.nextTick()
  const field = editor.nodes().find(node => node.type === menu)
  const display = field.props['model-value']
  const unresolved = field.props['resolve-preview-ranges'](display).filter((hit: { resolve?: boolean }) => hit.resolve)
  assert.equal(unresolved.length, 3)
  assert.equal(display.slice(unresolved[1].start, unresolved[1].end), '夏叶')
  assert.deepEqual(Array.from(unresolved[1].candidateIds), ['human', 'black'])
  const selected = display.slice(0, unresolved[1].start) + `@${second.name}` + display.slice(unresolved[1].end)
  editPrompt(field, selected)
  assert.ok(editor.props.card.assetIds.includes(second.id))
  assert.ok(editor.props.card.prompt.includes(`画面与动作：@${second.name}进门。`))
  assert.ok(editor.props.card.prompt.includes('“夏叶点头。”'))
  assert.deepEqual(buildScriptVideoDelivery(editor.props.card, [first, second]).images.map(image => image.id), [second.id])
})

test('没有候选的场景和未知显式引用只显示状态，仍可手工引用背景', async () => {
  const background: preview.PreviewAsset = { id: 'hall', kind: 'scene', name: '临安·红尘客栈大堂', image: '/static/hall.png' }
  const roles = ['歪捕头', '壮汉'].map((name, index) => ({ ...makeAsset(`role-${index}`, name), aliases: ['头'] }))
  const editor = setup([], { assetList: [background, ...roles] })
  const prompt = '场景：场景一：客栈堂内｜4-1｜白昼｜镜头1–1\n镜头1（0–3秒）\n画面与动作：门帘轻晃。有人点头，手持@未知道具。'
  editor.props.card = { ...editor.props.card, prompt, shots: [
    { id: 's', duration: 3, camera: '固定机位。', action: '门帘轻晃。', dialogue: '' },
  ] }
  await vue.nextTick()
  const field = editor.nodes().find(node => node.type === menu)
  const display = field.props['model-value']
  assert.equal(field.props['resolve-preview-ranges'](display).filter((hit: { resolve?: boolean }) => hit.resolve).length, 0)
  const messages = editor.nodes().find(node => node.props?.class === 'sv-check-messages')
  assert.match(renderedText(messages), /缺少「客栈堂内」的场景参考图/u)
  assert.match(renderedText(messages), /找不到素材 @未知道具/u)
  assert.ok(!editor.nodes().some(node => node.type === 'button' && node.children === '定位待确认素材'))
  editPrompt(field, display.replace('客栈堂内', `@${background.name}`).replace('，手持@未知道具', ''))
  assert.ok(editor.props.card.assetIds.includes(background.id))
  assert.deepEqual(buildScriptVideoDelivery(editor.props.card, [background]).images.map(image => image.id), [background.id])
})

test('结构化场景有两个实际存在的候选才显示自动选择标记', async () => {
  const first: preview.PreviewAsset = { id: 'first', kind: 'scene', name: '临安·红尘客栈大堂', image: '/static/first.png' }
  const second: preview.PreviewAsset = { id: 'second', kind: 'scene', name: '建安·红尘客栈大堂', image: '/static/second.png' }
  const editor = setup([], { assetList: [first, second] })
  editor.props.card = { ...editor.props.card, prompt: '场景：场景一：红尘客栈大堂｜4-1｜白昼｜镜头1–1\n镜头1（0–3秒）\n画面与动作：门帘轻晃。',
    shots: [{ id: 'shot', duration: 3, camera: '', action: '门帘轻晃。', dialogue: '' }],
  }
  await vue.nextTick()
  const field = editor.nodes().find(node => node.type === menu)
  const display = field.props['model-value']
  const [range] = field.props['resolve-preview-ranges'](display).filter((hit: { resolve?: boolean }) => hit.resolve)
  assert.equal(display.slice(range.start, range.end), '红尘客栈大堂')
  assert.equal(range.kind, 'scene')
  assert.deepEqual(Array.from(range.candidateIds), ['first', 'second'])
})

test('候选只剩一个真实资产时，保留补齐入口而不打开冲突按钮和预览', async () => {
  const editor = setup(['guard'], { assetList: [assets[0]!] })
  editor.props.card = { ...editor.props.card, prompt: '画面与动作：侍卫入场。',
    shots: [{ id: 'shot', duration: 3, camera: '中景', action: '侍卫入场。', dialogue: '' }], assetBindingRequirements: [
    { key: 'guard', kind: 'character', label: '侍卫', assetId: 'deleted', confirmed: true, candidateIds: ['guard', 'guard', 'deleted'] },
  ] }
  await vue.nextTick()
  const checks = editor.nodes().find(node => node.props?.class === 'sv-segment-checks')
  assert.match(renderedText(checks), /补齐本片段素材/u)
  assert.ok(!editor.nodes().some(node => node.type === 'button' && node.children === '查看本段问题'))
  assert.equal(editor.nodes().find(node => node.props?.class === 'sv-button sv-primary').props.disabled, false)
  assert.ok(!editor.nodes().some(node => node.type === 'button' && node.props?.onPointerenter && node.props.class !== 'sv-reference-view'))
  const details = editor.nodes().find(node => node.type === 'details' && node.props?.class === 'sv-asset-binding-other')
  assert.equal(details?.props.open, false)
  const chooser = flatten(details).find(node => node.type === 'BaseSelect')
  assert.deepEqual(Array.from(chooser.props.options, (option: { value: string }) => option.value), ['guard'])
  chooser.props['onUpdate:modelValue']('guard')
  assert.equal(editor.props.card.assetBindingRequirements?.[0].assetId, 'guard')
})

test('同类参考素材没有出镜先后时保留已绑定素材的选择顺序', () => {
  const editor = setup(['night','guard'])
  editor.props.card.prompt = '镜头 01（0–3秒）\n画面与动作：风掠过空地。'
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫_夜行', '移除参考素材 侍卫'])
})

test('本段参考素材和最终图片编号先按类别、再按各类的出场顺序排列', () => {
  const assetList: preview.PreviewAsset[] = [
    { ...makeAsset('late-prop', '印章'), kind: 'prop' },
    { ...makeAsset('late-scene', '客栈'), kind: 'scene' },
    makeAsset('late-role', '掌柜'),
    { ...makeAsset('creature', '黄狗'), kind: 'creature' },
    { ...makeAsset('early-prop', '油灯'), kind: 'prop' },
    makeAsset('early-role', '店小二'),
    { ...makeAsset('early-scene', '山道'), kind: 'scene' },
  ]
  const ids = assetList.map(asset => asset.id)
  const editor = setup(ids, { assetList })
  const firstAction = '@店小二 在 @山道 拿着 @油灯 ，@黄狗 跟在身边。'
  const secondAction = '@掌柜 在 @客栈 拿起 @印章 。'
  Object.assign(editor.props.card, {
    duration: 6,
    manualAssetIds: ids,
    prompt: `人物：@掌柜 、@店小二 。\n镜头 01（0–3秒）\n画面与动作：${firstAction}\n镜头 02（3–6秒）\n画面与动作：${secondAction}`,
    shots: [
      { id: '1', duration: 3, camera: '固定', action: firstAction, dialogue: '', visualAssetIds: ['early-role', 'early-scene', 'early-prop', 'creature'] },
      { id: '2', duration: 3, camera: '固定', action: secondAction, dialogue: '', visualAssetIds: ['late-role', 'late-scene', 'late-prop'] },
    ],
  })
  const expected = ['山道', '客栈', '店小二', '掌柜', '黄狗', '油灯', '印章']
  assert.deepEqual(editor.names(), expected.map(name => `移除参考素材 ${name}`))
  const result = buildScriptVideoDelivery(editor.props.card, assetList)
  assert.deepEqual(result.images.map(asset => asset.name), expected)
  assert.match(result.prompt, /@图片3店小二.*@图片1山道.*@图片6油灯.*@图片5黄狗/u)
  assert.match(result.prompt, /@图片4掌柜.*@图片2客栈.*@图片7印章/u)
  assert.deepEqual(editor.props.card.assetIds, ids)
})

test('编辑最终提示词时按资产引用身份为图片编号分类，音频保留独立类型', () => {
  const scene = { ...makeAsset('road', '山道'), kind: 'scene' } as const
  const actor = makeAsset('actor', '过路人')
  const creature = { ...makeAsset('dog', '黄狗'), kind: 'creature' } as const
  const prop = { ...makeAsset('lamp', '油灯'), kind: 'prop', image: 'static/lamp.png' } as const
  const assetList = [scene, actor, creature, prop]
  const prompt = '@图片1 山道、@图片2 过路人、@图片3 黄狗、@图片4 油灯、@音频5 脚步声。'
  const editor = setup(assetList.map(asset => asset.id), { assetList, finalPrompt: { delivery: {
    source: 'preview', prompt, missingVoices: [],
    images: assetList.map((asset, index) => ({
      index: index + 1, tag: `@图片${index + 1}`, name: asset.name,
      ...(asset.id === 'lamp' ? { url: '/static/lamp.png' } : { key: `image:${asset.id}`, url: '' }),
    })),
    audios: [{ index: 5, tag: '@音频5', key: 'audio:steps', name: '脚步声', url: '/static/steps.wav' }],
  } } })
  const textarea = editor.nodes().find(node => node.type === menu)
  const ranges = textarea.props['resolve-preview-ranges'](prompt) as Array<{ id: string }>
  const options = textarea.props.options as Array<{ id: string; kind: string }>
  assert.deepEqual(Array.from(ranges, ({ id }) => options.find(option => option.id === id)?.kind),
    ['scene', 'character', 'creature', 'prop', 'audio'])
})

test('最终提示词保留附件编号和首帧顺序，生成提示去重且默认折叠', () => {
  const filename = 'ScriptVideoFinalPrompt.vue'
  const source = readFileSync(new URL('../app/components/' + filename, import.meta.url), 'utf8')
  const script = compileScript(parse(source, { filename }).descriptor, { id: 'final-prompt', inlineTemplate: true })
  const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const component: any = {}
  const finalPromptModules: Record<string, unknown> = {
    vue: modules.vue,
    'lucide-vue-next': { Headphones: 'Headphones', Image: 'Image' },
    '~/utils/scriptVideoClient': { finalPromptImageKind },
    '~/composables/useMedia': { thumbOf: (url: string) => url },
    '~/composables/useScriptVideoAudioPreview': { useScriptVideoAudioPreview: () => ({ stopAudioPreview() {} }) },
  }
  runInNewContext(outputText, { exports: component, clearTimeout, require: (id: string) => finalPromptModules[id] })
  const images = [
    { index: 1, name: '山道', url: '/road.png', key: 'image:road' },
    { index: 2, name: '油灯', url: '/lamp.png' },
    { index: 3, name: '风格参考', url: '/style.png', category: 'style' },
  ] as const
  const props = vue.reactive({
    prompt: '@图片1山道，@图片2油灯，@图片3风格参考，@音频4脚步。',
    workspace: false,
    notices: [] as string[],
    styleSection: undefined as { name: string; text: string; bodyStart: number } | undefined,
    images: [...images],
    assets: [
      { id: 'road', name: '山道', kind: 'scene', image: '/road.png' },
      { id: 'lamp', name: '油灯', kind: 'prop', image: 'lamp.png' },
      { id: 'same-path', name: '风格参考', kind: 'scene', image: '/style.png' },
    ],
    firstFrame: { name: '上一段尾帧', url: '/frame.png' },
    audios: [{ index: 4, name: '脚步', url: '/steps.wav', tag: '@音频4' }],
  })
  const draw = component.default.setup(props, { expose() {} })
  function nodes() { return flatten(draw({}, [])) }
  function galleryReferences() {
    return nodes().filter(node => node.props?.['data-reference']).map(node => [node.props['data-reference'], node.props['aria-label']])
  }
  assert.deepEqual(galleryReferences(), [
    ['image-1', '@图片1 山道'], ['image-2', '@图片2 油灯'], ['first-frame', '首帧 上一段尾帧'],
    ['image-3', '@图片3 风格参考'], ['audio-4', '@音频4 脚步'],
  ])
  assert.deepEqual(nodes().filter(node => node.props?.class === 'sv-prompt-mention').map(node => node.props['aria-label']),
    ['@图片1 山道', '@图片2 油灯', '@图片3 风格参考', '@音频4 脚步'])
  assert.deepEqual(nodes().filter(node => node.props?.class === 'sv-prompt-mention')
    .map(node => node.props['data-reference-asset-kind']), ['scene', 'prop', undefined, undefined])
  assert.deepEqual(nodes().filter(node => node.props?.['data-reference'])
    .map(node => node.props['data-reference-asset-kind']), ['scene', 'prop', undefined, undefined, undefined])
  props.images = images.filter(image => !('category' in image))
  assert.deepEqual(galleryReferences().map(([id]) => id), ['image-1', 'image-2', 'first-frame', 'audio-4'])

  function textOf(node: any): string {
    if (typeof node === 'string') return node
    if (typeof node?.children === 'string') return node.children
    return Array.isArray(node?.children) ? node.children.map(textOf).join('') : ''
  }
  const renderedPrompt = () => textOf(nodes().find(node => node.props?.class === 'sv-prompt-text'))
  const prefix = '【风格】\n柔和自然光。\n\n'
  const body = '以@图片1作为山道参考。\n音效：[steps.wav]。'
  props.prompt = prefix + body
  props.styleSection = { name: '自然风格', text: prefix, bodyStart: prefix.length }
  props.audios[0].tag = '[steps.wav]'

  assert.ok(nodes().some(node => node.type === 'ScriptVideoPromptStyle'))
  assert.equal(renderedPrompt(), body.replace('[steps.wav]', '@音频4'))
  props.workspace = true
  assert.ok(!nodes().some(node => node.type === 'ScriptVideoPromptStyle'))
  assert.equal(renderedPrompt(), props.prompt)
  assert.ok(nodes().some(node => node.props?.class === 'sv-prompt-mention' && node.children === '[steps.wav]'))
  assert.deepEqual(galleryReferences().at(-1), ['audio-4', '[steps.wav] 脚步'])
  nodes().find(node => node.props?.['data-reference'] === 'audio-4').props.onClick({})
  assert.equal(nodes().find(node => node.type === 'audio').props.src, '/steps.wav')

  const noticePanel = () => nodes().find(node => node.props?.class === 'sv-generation-notices')
  assert.equal(noticePanel(), undefined)
  props.notices = ['缺少参考图。', '  缺少参考图。 ', '', '尾帧正在准备。']
  const panel = noticePanel()
  assert.equal(panel.type, 'details')
  assert.equal(panel.props.open, undefined)
  assert.equal(flatten(panel).find(node => node.type === 'summary').children, '生成提示（2 项）')
  assert.deepEqual(flatten(panel).filter(node => node.type === 'li').map(node => node.children), ['缺少参考图。', '尾帧正在准备。'])
  const displayed = nodes()
  const panelIndex = displayed.findIndex(node => node.props?.class === 'sv-generation-notices')
  assert.ok(panelIndex < displayed.findIndex(node => node.props?.class === 'sv-prompt-media'))
  assert.ok(panelIndex < displayed.findIndex(node => node.props?.class === 'sv-prompt-text'))
})

test('右栏参考在切换编辑标签后仍可展开本段全部素材', () => {
  const assetList = [...assets, ...Array.from({ length: 6 }, (_, index) => makeAsset(`extra-${index}`, `额外素材${index}`))]
  const referencePanelTarget = vue.markRaw({}) as HTMLElement
  const editor = setup(assetList.map(asset => asset.id), { assetList, referencePanelTarget })
  const referencePanel = () => editor.nodes().find(node => node.type === vue.Teleport && node.props?.to === referencePanelTarget)

  assert.equal(referencePanel().props.disabled, false)
  assert.equal(editor.names().length, 8)
  editor.tabButtons().find(node => node.children === '连续性').props.onClick()
  assert.equal(referencePanel().props.disabled, false)
  assert.equal(editor.names().length, 8)
  editor.nodes().find(node => node.type === 'button' && node.children === '展开全部 9 项素材').props.onClick()
  assert.equal(editor.names().length, 9)
})

test('点参考图打开预览，只有独立的移除按钮改变素材绑定', async () => {
  const editor = setup(['night', 'guard'])
  const card = editor.props.card
  const view = editor.nodes().find(node => node.props?.['aria-label'] === '查看参考图 侍卫_夜行')
  await view.props.onClick()
  const dialog = editor.nodes().find(node => node.type === 'dialog')
  assert.equal(flatten(dialog).find(node => node.type === 'img').props.src, assets[1]!.image)
  assert.equal(editor.props.card, card)
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫_夜行', '移除参考素材 侍卫'])

  editor.nodes().find(node => node.props?.['aria-label'] === '移除参考素材 侍卫_夜行').props.onClick()
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['guard'])
})

test('本段参考图可悬停或键盘预览，切段和打开大图时关闭浮层', async () => {
  const missing = { ...assets[0]!, image: '' }
  const picture = assets[1]!
  const audio: preview.PreviewAsset = { id: 'rain', name: '雨声', kind: 'audio', image: '/static/cover.png',
    voiceAudio: { url: '/static/rain.wav', name: '雨声.wav' } }
  const editor = setup([missing.id, picture.id, audio.id], { assetList: [missing, picture, audio] })
  editor.props.card.prompt += '\n音效：@雨声'
  const assetButton = (label: string) => editor.nodes().find(node => node.props?.['aria-label'] === label)
  const reference = assetButton('查看参考图 侍卫_夜行')
  const figure = () => editor.nodes().find(node => node.props?.class === 'sv-binding-candidate-preview')
  const image = () => flatten(figure()).find(node => node.type === 'img')
  const currentTarget = { getBoundingClientRect: () => ({ left: 330, top: 225, bottom: 255 }), matches: () => true }

  assetButton('查看参考图 侍卫').props.onPointerenter({ currentTarget, pointerType: 'mouse' })
  assetButton('试听音频 雨声').props.onPointerenter({ currentTarget, pointerType: 'mouse' })
  reference.props.onPointerenter({ currentTarget, pointerType: 'touch' })
  reference.props.onFocus({ type: 'focus', currentTarget: { ...currentTarget, matches: () => false } })
  assert.equal(figure(), undefined)

  reference.props.onPointerenter({ currentTarget, pointerType: 'mouse' })
  assert.equal(image().props.src, picture.image)
  reference.props.onPointerleave()
  assert.equal(figure(), undefined)
  reference.props.onFocus({ type: 'focus', currentTarget })
  assert.equal(image().props.src, picture.image)
  reference.props.onBlur()
  assert.equal(figure(), undefined)

  reference.props.onFocus({ type: 'focus', currentTarget })
  editor.props.card = { ...editor.props.card, id: 'another-segment' }
  await vue.nextTick()
  assert.equal(figure(), undefined)

  reference.props.onPointerenter({ currentTarget, pointerType: 'mouse' })
  await reference.props.onClick()
  assert.equal(figure(), undefined)
  assert.equal(flatten(editor.nodes().find(node => node.type === 'dialog')).find(node => node.type === 'img').props.src, picture.image)
})

test('编辑正式镜头后配图随画面更新，保留候选和未修改的发声角色', () => {
  const editor = setup(['night', 'guard'])
  Object.assign(editor.props.card, {
    openingRecap: '侍卫_夜行刚退场。',
    opening: '切到空门廊。',
    openingAssetIds: [],
    prompt: '前镜回顾：侍卫_夜行刚退场。\n←承上：切到空门廊。\n镜头 01（0–3秒）\n画面与动作：@侍卫 入场。\n对白／音效：@侍卫：“走吧。”',
    shots: [{ id: 'shot', duration: 3, camera: '中景', action: '@侍卫 入场。', dialogue: '@侍卫：“走吧。”', visualAssetIds: ['guard'], speakerAssetIds: ['guard'] }],
  })
  const status = (name: string) => flatten(editor.nodes().find(node => node.props?.['aria-label'] === `查看参考图 ${name}`)).find(node => node.type === 'small')?.children
  assert.match(status('侍卫_夜行'), /配图/)
  assert.match(status('侍卫'), /配图/)

  editor.tabButtons().find(n => n.children === '正式分镜').props.onClick()
  editor.nodes().find(n => n.type === 'button' && n.children === '编辑镜头').props.onClick()
  const duration = editor.nodes().find(n => n.props?.['aria-label'] === '镜头 1 时长（秒）')
  duration.props.onChange({ target: { value: '4' } })
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.visualAssetIds ?? []), ['guard'])
  const camera = editor.nodes().find(n => n.props?.['aria-label'] === '镜头 1 景别／机位／运动')
  camera.props.onInput({ target: { value: '从门边转成侧面近景。' } })
  assert.equal(editor.props.card.shots[0]!.camera, '从门边转成侧面近景。')
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.visualAssetIds ?? []), ['guard'])
  const action = editor.nodes().find(n => n.props?.['aria-label'] === '镜头 1 画面与动作')
  action.props.onInput({ target: { value: '@第三人 从门外进来。' } })
  editor.tabButtons().find(n => n.children === '视频提示词').props.onClick()
  assert.equal(editor.props.card.promptNeedsSync, true)
  assert.equal(editor.props.card.shots[0]!.visualAssetIds, undefined)
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.speakerAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['night', 'guard', 'other'])
  assert.match(status('侍卫_夜行'), /配图/)
  assert.match(status('侍卫'), /配图/)
  assert.match(status('第三人'), /配图/)
})

test('直接修改视频提示词时让引用按新提示词重新判定', async () => {
  const editor = setup(['night', 'guard'])
  Object.assign(editor.props.card, {
    openingRecap: '侍卫_夜行在前镜退场。',
    openingAssetIds: ['guard'],
    shots: [{ id: 'shot', duration: 3, camera: '中景', action: '@侍卫 入场。', dialogue: '@侍卫：“走吧。”', visualAssetIds: ['guard'], speakerAssetIds: ['guard'] }],
  })
  const textarea = editor.nodes().find(n => n.type === menu)
  await editPrompt(textarea, '前镜回顾：侍卫_夜行在前镜退场。\n镜头 01（0–3秒）\n画面与动作：@第三人 来到门前。')
  assert.equal(editor.props.card.openingAssetIds, undefined)
  assert.equal(editor.props.card.shots[0]!.visualAssetIds, undefined)
  assert.equal(editor.props.card.shots[0]!.speakerAssetIds, undefined)
  assert.equal(editor.props.card.openingRecap, '侍卫_夜行在前镜退场。')
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['night', 'guard', 'other'])
})

test('添加复述和等待对象时保留逐镜绑定，正文人物仍作为模型参考', async () => {
  const editor = setup(['guard', 'night'])
  const prompt = [
    '人物：侍卫_夜行在话中被提及。',
    '镜头 01（0–1秒）',
    '画面与动作：@侍卫在门边。',
    '对白／音效：@侍卫：“侍卫_夜行已经离开了。”',
    '镜头 02（1–3秒）',
    '画面与动作：@侍卫_夜行从墙后走过。',
    '对白／音效：无对白。',
  ].join('\n')
  Object.assign(editor.props.card, { prompt, shots: [
    { id: 'shot-1', duration: 1, camera: '近景', action: '@侍卫在门边。', dialogue: '@侍卫：“侍卫_夜行已经离开了。”',
      visualAssetIds: ['guard'], speakerAssetIds: ['guard'] },
    { id: 'shot-2', duration: 2, camera: '中景', action: '@侍卫_夜行从墙后走过。', dialogue: '无对白。',
      visualAssetIds: ['night'], speakerAssetIds: [] },
  ] })
  const textarea = () => editor.nodes().find(node => node.type === menu)
  const recapEdit = prompt.replace('在话中被提及', '只在报信中被提及')
  await editPrompt(textarea(), recapEdit)
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.visualAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.speakerAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.shots[1]!.visualAssetIds ?? []), ['night'])

  const actionEdit = recapEdit.replace('@侍卫在门边。', '@侍卫在门边，继续等待第三人。')
  await editPrompt(textarea(), actionEdit)
  textarea().props.onCommit(actionEdit)
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.visualAssetIds ?? []), ['guard'])
  assert.deepEqual(new Set(validation.getPreviewMaterialUse(editor.props.card, assets, {}).imageIds), new Set(['guard', 'night', 'other']))
  assert.match(editor.props.card.prompt, /继续等待@第三人。/u)
  assert.match(editor.props.card.prompt, /“侍卫_夜行已经离开了。”/u)

  const manualEdit = actionEdit.replace('@侍卫在门边', '@第三人在门边')
  await editPrompt(textarea(), manualEdit)
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.speakerAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.shots[1]!.visualAssetIds ?? []), ['night'])
  const used = validation.getPreviewMaterialUse(editor.props.card, assets, {})
  assert.deepEqual(new Set(used.imageIds), new Set(['other', 'night', 'guard']))
  assert.deepEqual(used.speakerIds, ['guard'])
})

test('正式分镜的补充画面引用立即出现在参考素材，并带入最终提示词', async () => {
  const pendant: preview.PreviewAsset = { id: 'pendant', name: '玉佩', kind: 'prop', image: '/static/pendant.png' }
  const assetList = [...assets, pendant]
  const base = '镜头 01（0–3秒）\n画面与动作：@侍卫 站在门边。\n对白／音效：@侍卫：“@第三人 还没来。”'
  for (const prompt of [
    base + '\n补充镜头指示：近距离展示 @玉佩 。',
    base + '\n近距离展示 @玉佩 。',
    base.replace('@侍卫：“@第三人 还没来。”', '无。') + '\n桌面摆放 @玉佩 。',
    base.replace('@侍卫：“@第三人 还没来。”', '无对白。仅保留旗布轻响 @玉佩 '),
    base + '；画面与动作：手持 @玉佩 。',
    '独立生成：近距离展示 @玉佩 。\n' + base,
    '参考图：@玉佩 \n' + base,
  ]) {
    const editor = setup(['guard'], { assetList })
    Object.assign(editor.props.card, { prompt: base, shots: [
      { id: 'shot', duration: 3, camera: '中景', action: '侍卫站在门边。', dialogue: '侍卫：“@第三人 还没来。”',
        visualAssetIds: ['guard'], speakerAssetIds: ['guard'] },
    ] })
    await editPrompt(editor.nodes().find(n => n.type === menu), prompt)
    assert.deepEqual(Array.from(editor.props.card.assetIds), ['guard', 'pendant'])
    assert.deepEqual(editor.names(), ['移除参考素材 侍卫', '移除参考素材 玉佩'])
    assert.match(flatten(editor.nodes().find(n => n.props?.['aria-label'] === '查看参考图 玉佩'))
      .find(n => n.type === 'small')?.children, /配图/)
    const result = buildScriptVideoDelivery(editor.props.card, assetList)
    assert.deepEqual(result.images.map(asset => asset.id), ['guard', 'pendant'])
    assert.match(result.prompt, /@图片2玉佩/u)
    assert.doesNotMatch(result.prompt, /@图片\d+第三人/u)
  }
})

test('冷暖色预设折叠显示，编辑正文后仍保存完整风格内容与素材引用', async () => {
  for (const id of ['cool', 'warm']) {
    const editor = setup(['guard'])
    const preset = getScriptVideoStylePreset(id)!
    const prefix = scriptVideoPromptStylePrefix(preset).replaceAll('\r\n', '\n')
    const body = '画面与动作：@侍卫 守门。'
    editor.props.card.prompt = prefix + '\n\n' + body
    const textarea = editor.nodes().find(n => n.type === menu)
    assert.equal(textarea.props['model-value'], body)
    const detail = editor.nodes().find(n => n.type === 'ScriptVideoPromptStyle')
    assert.equal(detail.props.preset.name, preset.name)
    const edited = '画面与动作：@第三人 推门。'
    await editPrompt(textarea, edited)
    const current = editor.nodes().find(n => n.type === menu)
    const hit = current.props['resolve-preview-ranges'](edited).find((ref: { id: string }) => ref.id === 'other')
    assert.equal(edited.slice(hit.start, hit.end), '@第三人')
    current.props.onCommit(edited, true)
    assert.equal(editor.props.card.prompt, prefix + '\n\n' + edited)
    assert.deepEqual(Array.from(editor.props.card.assetIds), ['guard', 'other'])

    editor.props.card.manuallyAdded = true
    await editPrompt(editor.nodes().find(n => n.type === menu), '')
    assert.equal(editor.nodes().find(n => n.type === menu).props['model-value'], '')
    assert.equal(editor.nodes().find(n => n.type === 'button' && n.props?.class === 'sv-button sv-primary').props.disabled, true)
  }
})

test('移除绑定也会从开场、逐镜配图和声音标注移除该素材', () => {
  const editor = setup(['guard', 'night'])
  Object.assign(editor.props.card, {
    manualAssetIds: ['guard', 'night'],
    openingAssetIds: ['guard', 'night'],
    prompt: '←承上：@侍卫 和 @侍卫_夜行 站在门边。\n镜头 01（0–3秒）\n画面与动作：@侍卫_夜行 推门。\n对白／音效：@侍卫_夜行：“随我来。”',
    shots: [{ id: 'shot', duration: 3, camera: '中景', action: '@侍卫_夜行 推门。', dialogue: '@侍卫_夜行：“随我来。”', visualAssetIds: ['guard', 'night'], speakerAssetIds: ['night'] }],
  })
  editor.nodes().find(n => n.props?.['aria-label'] === '移除参考素材 侍卫_夜行').props.onClick()
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.manualAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.excludedAssetIds ?? []), ['night'])
  assert.deepEqual(Array.from(editor.props.card.openingAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.visualAssetIds ?? []), ['guard'])
  assert.deepEqual(Array.from(editor.props.card.shots[0]!.speakerAssetIds ?? []), [])
})

test('手动改绑只标记新加入的素材，取消时清除手动选择', () => {
  const card = setup(['guard', 'night']).props.card
  card.manualAssetIds = ['night']
  const selected = preview.rebindCardAssets(card, ['guard', 'night', 'other'], assets)
  assert.deepEqual(selected.manualAssetIds, ['night', 'other'])
  assert.deepEqual(card.manualAssetIds, ['night'])

  const cleared = preview.rebindCardAssets(selected, ['guard'], assets)
  assert.equal(cleared.manualAssetIds, undefined)
  assert.deepEqual(cleared.excludedAssetIds, ['night', 'other'])
})

test('空片段可通过全项目 @ 菜单新增素材，移除后不影响同名前缀或配图顺序', async () => {
  const editor = setup([])
  editor.props.card.prompt = ''
  assert.ok(editor.nodes().some(n => n.children === '本片段尚无可用参考素材'))
  const textarea = editor.nodes().find(n => n.type === menu)
  assert.deepEqual(Array.from(textarea.props.options, (x: {value: string}) => x.value), ['侍卫','侍卫_夜行','第三人'])
  await editPrompt(textarea, '@第三人 离开。@侍卫_夜行 与 @侍卫 留下。')
  assert.deepEqual(editor.names(), ['移除参考素材 第三人', '移除参考素材 侍卫_夜行', '移除参考素材 侍卫'])
  editor.nodes().find(n => n.props?.['aria-label'] === '移除参考素材 侍卫').props.onClick()
  assert.deepEqual(editor.names(), ['移除参考素材 第三人', '移除参考素材 侍卫_夜行'])
  assert.equal(editor.props.card.prompt, '@第三人 离开。@侍卫_夜行 与 侍卫 留下。')
})

test('正式分镜只显示本段参考，手写的新 @ 可以加入本集外素材', async () => {
  const editor = setup(['guard', 'other'], { episodeAssetIds: ['guard', 'night'] })
  const card = editor.props.card
  card.prompt = '镜头 01（0–3秒）\n画面与动作：@侍卫 守门。'
  card.shots = [{ id: 'shot', duration: 3, camera: '', action: '@侍卫 守门。', dialogue: '', visualAssetIds: ['guard'] }]
  card.assetPlan = { cardId: card.id, assetIds: ['guard'], imageAssetIds: ['guard'], openingAssetIds: [],
    speakerAssetIds: [], audioAssetIds: [], issues: [],
    shots: [{ shotId: 'shot', visualAssetIds: ['guard'], speakerAssetIds: [], audioAssetIds: [], bindings: [] }],
  }
  const textarea = () => editor.nodes().find(node => node.type === menu)
  const outside = textarea().props.options.find((option: { value: string }) => option.value === '第三人')
  assert.equal(outside?.menuGroup, '本集外素材')
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])

  const text = card.prompt + '第三人从门外经过。'
  await editPrompt(textarea(), text)
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])
  assert.doesNotMatch(editor.props.card.prompt, /@第三人/u)

  const camera = '镜头 01（0–3秒）\n景别／机位／运动：绕过@第三人取景。\n画面与动作：@侍卫 守门。'
  await editPrompt(textarea(), camera)
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])

  const manual = '镜头 01（0–3秒）\n画面与动作：@侍卫 跟 @第三人 一起守门。'
  await editPrompt(textarea(), manual)
  assert.ok(editor.names().includes('移除参考素材 第三人'))
  assert.equal(editor.props.card.manualReferenceAssetIds, undefined, '手写引用的持久化记录由服务端更新')
  const view = textarea()
  const hit = view.props['resolve-preview-ranges'](view.props['model-value']).find((item: { id: string }) => item.id === 'other')
  assert.equal(view.props['model-value'].slice(hit.start, hit.end), '@第三人')

  await editPrompt(textarea(), manual.replace('@第三人', '第三人'))
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])
})

test('给旧提示词补标点时，已有的集外自动标注不会被当成本次手写选择', () => {
  const card = setup(['guard']).props.card
  card.prompt = '画面与动作：@侍卫 和 @第三人 停下。'
  const result = validation.inspectPreviewPromptEdit(card, card.prompt.replace('停下。', '停下！'), assets, { episodeAssetIds: ['guard'] })
  assert.deepEqual(result.pendingReferenceIds, [])
  assert.ok(!result.mentions.some(hit => hit.id === 'other'))
})

function renderedText(node: any): string {
  if (typeof node === 'string') return node
  if (node?.type === vue.Comment) return ''
  if (Array.isArray(node?.children)) return node.children.map(renderedText).join('')
  return typeof node?.children === 'string' ? node.children : ''
}

test('缺参考图和音频会标红右栏的本段检查，单段生成按钮可用', () => {
  const scene: preview.PreviewAsset = { id: 'scene', name: '庭院', kind: 'scene', image: '' }
  const segmentChecksTarget = vue.markRaw({}) as HTMLElement
  const editor = setup(['scene'], {
    assetList: [scene],
    segmentChecksTarget,
    videoVoiceWarning: '缺少角色参考音频：侍卫。请上传角色声音。',
  })
  const card = editor.props.card
  card.prompt = '庭院里风吹过。'
  card.shots = [{ id: 'shot', duration: 3, camera: '中景', action: '侍卫入场', dialogue: '' }]
  card.assetPlan = {
    cardId: card.id, assetIds: ['scene'], imageAssetIds: [], openingAssetIds: [], speakerAssetIds: [], audioAssetIds: [],
    shots: [],
    issues: [{ code: 'ASSET_PLAN_MISSING', usage: 'visual', shotId: 'shot', name: '庭院', candidateIds: ['scene'],
      message: '请补齐「庭院」对应的素材。', evidence: [] }],
  }
  const nodes = editor.nodes()
  const checksOutlet = nodes.find(node => node.type === vue.Teleport && node.props?.to === segmentChecksTarget)
  assert.equal(checksOutlet.props.disabled, false)
  const checks = flatten(checksOutlet).find(node => node.props?.class === 'sv-segment-checks')
  assert.equal(checks.props['data-has-issues'], true)
  assert.match(renderedText(checks), /「庭院」缺少参考图/u)
  assert.match(renderedText(checks), /缺少角色参考音频：侍卫/u)
  const footer = nodes.find(node => node.type === 'footer')
  assert.equal(flatten(footer).find(node => node.props?.class === 'sv-button sv-primary').props.disabled, false)
  assert.ok(!flatten(footer).some(node => node.children === '查看本段问题'))
  assert.doesNotMatch(renderedText(footer), /缺少参考图|缺少角色参考音频/u)

  editor.props.videoVoiceWarning = undefined
  editor.props.assets[0]!.image = '/static/courtyard.png'
  card.assetPlan.issues = []
  card.assetPlan.shots = [{ shotId: 'shot', visualAssetIds: ['scene'], speakerAssetIds: [], audioAssetIds: [], bindings: [] }]
  const cleanChecks = editor.nodes().find(node => node.props?.class === 'sv-segment-checks')
  assert.match(renderedText(cleanChecks), /按镜头查看/u)
  assert.equal(cleanChecks.props['data-has-issues'], undefined)
})

test('生成按钮保留时长和提示词阻塞原因，切换标签也可见', () => {
  const editor = setup(['night'])
  const card = editor.props.card
  card.shots = [{ id: 'shot', duration: 31, camera: '中景', action: '侍卫入场', dialogue: '' }]
  card.prompt = '@没有登记的资产 入场。'
  card.promptNeedsSync = true
  for (const tab of ['正式分镜', '视频提示词', '连续性']) {
    editor.nodes().find(n => n.type === 'button' && n.children === tab).props.onClick()
    const nodes = editor.nodes()
    const footer = nodes.find(n => n.type === 'footer')
    const reason = flatten(footer).find(n => n.props?.role === 'status')
    const action = flatten(footer).find(n => n.type === 'button' && n.props?.class === 'sv-button sv-primary')
    const details = nodes.find(n => n.type === 'details' && n.props?.class === 'sv-segment-checks')
    const message = renderedText(details)
    assert.match(message, /找不到素材 @没有登记的资产/)
    assert.match(message, /超过单段 30 秒上限/)
    assert.match(message, /视频提示词待同步/)
    assert.equal(reason.props.class, 'sr-only')
    assert.match(reason.children, /超过单段 30 秒上限/)
    assert.equal(flatten(footer).find(n => n.type === 'button' && n.children === '查看本段问题').props['aria-controls'], details.props.id)
    assert.equal(action.props.disabled, true)
    assert.equal(action.props['aria-describedby'], reason.props.id)
    assert.equal(nodes.filter(n => n.props?.id === reason.props.id).length, 1)
  }

  card.shots[0]!.duration = 3
  card.prompt = '@侍卫_夜行 入场。'
  card.promptNeedsSync = false
  const nodes = editor.nodes()
  assert.equal(nodes.find(n => n.type === 'button' && n.props?.class === 'sv-button sv-primary').props.disabled, false)
  assert.ok(!nodes.some(n => n.props?.id === 'editor-validation'))
})

test('本段检查把同一缺图合为一项并标注两镜，保留逐镜候选和重试入口', async () => {
  const scene: preview.PreviewAsset = { id: 'scene', name: '庭院', kind: 'scene', image: '' }
  const missing = '请补齐「庭院」对应的素材。'
  const ambiguous = '请选择「侍卫」的具体版本。'
  const editor = setup(['scene', 'guard'], {
    assetList: [scene, ...assets],
    videoVoiceWarning: '缺少角色参考音频：侍卫。请上传角色声音。',
    finalPrompt: {
      error: '参考素材准备失败',
      delivery: { source: 'preview', prompt: '侍卫入场。', images: [], audios: [], missingVoices: ['侍卫'],
        pending: '等待上一段尾帧。', warnings: [missing, ambiguous, '找不到分镜绑定的资产或图片：庭院'] },
    },
  })
  const card = editor.props.card
  card.shots = ['first', 'second'].map(id => ({ id, duration: 3, camera: '', action: '', dialogue: '' }))
  card.assetPlan = {
    cardId: card.id, assetIds: ['scene', 'guard'], imageAssetIds: ['scene', 'guard'],
    openingAssetIds: [], speakerAssetIds: [], audioAssetIds: [],
    shots: card.shots.map(({ id }) => ({ shotId: id, sceneId: '1-01', visualAssetIds: ['scene'], speakerAssetIds: [], audioAssetIds: [], bindings: [] })),
    issues: [
      ...card.shots.map(({ id }) => ({ code: 'ASSET_PLAN_MISSING' as const, usage: 'visual' as const, shotId: id, name: '庭院',
        candidateIds: ['scene'], message: missing, evidence: [] })),
      { code: 'ASSET_PLAN_AMBIGUOUS', usage: 'visual', shotId: 'second', name: '侍卫',
        candidateIds: ['guard', 'night'], message: ambiguous, evidence: [] },
    ],
  }
  const nodes = editor.nodes()
  const checks = nodes.find(n => n.props?.class === 'sv-segment-checks')
  const checksText = renderedText(checks)
  assert.equal(checks.props.open, undefined)
  assert.equal(checksText.match(/「庭院」缺少参考图/g)?.length, 1)
  assert.match(checksText, /「庭院」缺少参考图。[^第]*本段第 1、2 镜/u)
  assert.equal(checksText.match(/缺少角色参考音频/g)?.length, 1)
  assert.match(checksText, /等待上一段尾帧/u)
  assert.match(checksText, /参考素材准备失败/u)
  assert.match(checksText, /重新加载/u)
  const byShot = flatten(checks).find(n => n.props?.class === 'sv-shot-materials')
  assert.match(renderedText(byShot), /第 1 镜.*第 2 镜/u)
  assert.doesNotMatch(renderedText(byShot), /缺少参考图|缺少图片|请补齐/u)
  assert.equal(checksText.match(/请选择「侍卫」的具体版本/g)?.length, 1)
  const candidates = flatten(byShot).find(n => n.props?.role === 'group')
  assert.deepEqual(flatten(candidates).filter(n => n.type === 'button').map(renderedText), ['侍卫', '侍卫_夜行'])
  const primary = nodes.find(n => n.type === 'button' && n.props?.class === 'sv-button sv-primary')
  assert.equal(primary.props.disabled, false)
  assert.ok(!nodes.some(n => n.type === 'button' && n.children === '查看本段问题'))
  const navigation: string[] = []
  const panel = { open: false, querySelector: () => ({ focus: () => navigation.push('focus'), scrollIntoView: () => navigation.push('scroll') }) }
  checks.ref.r.value = panel
  const conflictJump = nodes.find(n => n.type === 'button' && n.children === '去确认')
  await conflictJump.props.onClick()
  assert.equal(panel.open, true)
  assert.deepEqual(navigation, ['focus', 'scroll'])
  panel.open = false
  await nodes.find(n => n.props?.class?.includes?.('sv-reference-jump')).props.onClick()
  assert.equal(panel.open, true)
})

test('编辑器只绑定当前镜头和说话者，保留正文引用的缩略图位置', async () => {
  const editor = setup([])
  editor.props.card.shots = [{ id: 'shot', duration: 3, camera: '中景', action: '侍卫入场', dialogue: '' }]
  const textarea = editor.nodes().find(n => n.type === menu)
  const prompt = [
    '画面与动作：@侍卫 入场。',
    '对白／音效：@侍卫_夜行：“@第三人 还要去找 @未登记的场景。”',
    '→衔接至视频编号02：下一段转到@未登记的场景。',
  ].join('\n')
  await editPrompt(textarea, prompt)
  textarea.props.onCommit(prompt)
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫', '移除参考素材 侍卫_夜行'])
  assert.equal(editor.props.card.prompt, prompt)
  assert.equal(editor.nodes().find(n => n.type === 'button' && n.props?.class === 'sv-button sv-primary').props.disabled, false)
  const currentTextarea = editor.nodes().find(n => n.type === menu)
  const visual = currentTextarea.props['resolve-preview-ranges'](prompt).find((hit: { id: string }) => hit.id === 'guard')
  assert.equal(prompt.slice(visual.start, visual.end), '@侍卫')
})

test('视频提示词在对白和心声处显示音频引用，保存时保留原文', async () => {
  const assetList = assets.map(asset => ({
    ...asset, voiceAudio: { url: `/static/uploads/${asset.id}.wav`, name: `${asset.name}.wav` },
  }))
  const editor = setup(['guard', 'night', 'other'], { assetList })
  const original = [
    '镜头 01（0–3秒）',
    '画面与动作：@侍卫 和 @第三人 站在门边。',
    '对白／音效：@侍卫：“还没走。”；@侍卫_夜行（OS）：“我听见了。”',
  ].join('\n')
  editor.props.card.prompt = original
  const textarea = editor.nodes().find(n => n.type === menu)
  const displayed = textarea.props['model-value'] as string
  assert.match(displayed, /^画面与动作：@侍卫 和 @第三人 站在门边。$/mu)
  assert.match(displayed, /@侍卫 @音频1：“还没走。”；@侍卫_夜行 @音频2（OS）：“我听见了。”/u)
  const ranges = textarea.props['resolve-preview-ranges'](displayed) as { id: string; start: number; end: number }[]
  assert.deepEqual(Array.from(ranges)
    .filter(hit => hit.id.startsWith('voice-'))
    .map(hit => displayed.slice(hit.start, hit.end)), ['@音频1', '@音频2'])

  const edited = displayed.replace('还没走。', '快走吧。')
  await editPrompt(textarea, edited)
  textarea.props.onCommit(edited)
  assert.equal(editor.props.card.prompt, original.replace('还没走。', '快走吧。'))
  assert.match(editor.nodes().find(n => n.type === menu).props['model-value'], /@音频1.*快走吧。/u)
})

test('服务端规范的短 OS 首次显示音频与正确高亮，中文编辑保存保留原话和表演标记', async () => {
  const assetList = [assets[1]!, assets[2]!].map(asset => ({
    ...asset, voiceAudio: { url: '/static/uploads/' + asset.id + '.wav', name: asset.name + '.wav' },
  }))
  const editor = setup(['night', 'other'], { assetList })
  const original = [
    '镜头 01（0–3秒）',
    '画面与动作：@侍卫_夜行 和 @第三人 站在门边。',
    '对白／音效：@侍卫_夜行【克制】(OS) ：“第三人，先别走。”；@第三人【低声】：“我等你。”',
  ].join('\n')
  editor.props.card.prompt = original
  const field = () => editor.nodes().find(n => n.type === menu)
  const displayed = field().props['model-value'] as string
  assert.match(displayed, /@侍卫_夜行 @音频1【克制】\(OS\) ：“第三人，先别走。”/u)
  assert.match(displayed, /@第三人 @音频2【低声】：“我等你。”/u)
  assert.doesNotMatch(displayed, /内心 OS|角色闭口|嘴唇不动|不对口型/u)
  const ranges = field().props['resolve-preview-ranges'](displayed) as { start: number; end: number }[]
  assert.deepEqual(Array.from(ranges).map(hit => displayed.slice(hit.start, hit.end)),
    ['@侍卫_夜行', '@第三人', '@侍卫_夜行', '@音频1', '第三人', '@第三人', '@音频2'])

  field().props.onFocus()
  field().props.onCompositionstart()
  const edited = displayed.replace('先别走。', '先等等。')
  const composing = editPrompt(field(), edited)
  field().props.onCompositionend()
  await composing
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, original.replace('先别走。', '先等等。'))
  assert.match(field().props['model-value'], /@音频1【克制】\(OS\) ：“第三人，先等等。”/u)
  assert.match(field().props['model-value'], /@音频2【低声】：“我等你。”/u)
  assert.doesNotMatch(editor.props.card.prompt, /@音频\d+/u)
})

test('编辑续接对白的 OS 标记保留手写的内心字样和原有音色引用', async () => {
  const lead = { ...assets[0]!, voiceAudio: { url: '/static/uploads/guard.wav', name: '侍卫配音.wav' } }
  for (const marker of ['(内心OS)', '（内心 OS）', '内心 (OS)']) {
    const editor = setup(['guard'], { assetList: [lead] })
    const original = '镜头 01（0–3秒）\n画面与动作：@侍卫 站在门边。\n对白／音效：@侍卫（内心OS、续）【低沉／紧凑】 (OS)：“别回头。”'
    editor.props.card.prompt = original
    const field = () => editor.nodes().find(n => n.type === menu)
    field().props.onFocus()
    const displayed = field().props['model-value']
    assert.match(displayed, /@侍卫 @音频1（内心OS、续）/u)
    const edited = displayed.replace(' (OS)：', ` ${marker}：`)
    await editPrompt(field(), edited)
    field().props.onCommit(edited, true)
    assert.equal(editor.props.card.prompt, original.replace(' (OS)：', ` ${marker}：`))
    assert.equal(field().props['model-value'], edited)
  }
})

test('旧提示词首次打开即显示正式人物引用，预览位置和对白原话保持准确', () => {
  const editor = setup(['night', 'other'])
  const original = [
    '镜头 01（0–3秒）',
    '画面与动作：侍卫_夜行带第三人进门。',
    '对白／音效：侍卫_夜行：“第三人，跟上。”',
  ].join('\n')
  editor.props.card.prompt = original
  const textarea = editor.nodes().find(n => n.type === menu)
  const displayed = textarea.props['model-value'] as string
  assert.match(displayed, /画面与动作：@侍卫_夜行带@第三人进门。/u)
  assert.match(displayed, /对白／音效：@侍卫_夜行：“第三人，跟上。”/u)
  const ranges = textarea.props['resolve-preview-ranges'](displayed) as { id: string; start: number; end: number }[]
  assert.deepEqual(Array.from(ranges).map(hit => displayed.slice(hit.start, hit.end)),
    ['@侍卫_夜行', '@第三人', '@侍卫_夜行', '第三人'])
  textarea.props.onCommit(displayed, true)
  assert.equal(editor.props.card.prompt, displayed)
})

test('输入人物名自动补正式引用并映射光标，下一次编辑不会覆盖邻接文字', async () => {
  const editor = setup(['night'], { assetList: [{ ...assets[1]!, originalName: '侍卫' }] })
  editor.props.card.prompt = '画面与动作：门开。'
  const field = () => editor.nodes().find(n => n.type === menu)
  field().props.onFocus()
  const input = '画面与动作：侍卫推门。'
  const caret = '画面与动作：侍卫'.length
  const synced: unknown[][] = []
  field().ref.r.value = { syncDisplay: (...args: unknown[]) => synced.push(args) }
  field().props['onUpdate:modelValue'](input, { value: input, selectionStart: caret, selectionEnd: caret })
  const displayed = field().props['model-value'] as string
  assert.equal(displayed, '画面与动作：@侍卫_夜行推门。')
  assert.deepEqual(synced.at(-1)?.slice(0, 3), [displayed, caret + 4, caret + 4])
  const edited = displayed.replace('推门', '轻轻推门')
  await editPrompt(field(), edited)
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, edited)
})

test('回顾和独立生成中的人物写入正式引用与素材绑定，对白仅保留原话', async () => {
  const editor = setup(['night'])
  const original = [
    '前镜回顾：侍卫_夜行在门前站定。',
    '独立生成：第三人留在侍卫_夜行身侧。',
    '镜头 01（0–3秒）',
    '画面与动作：侍卫_夜行推门。',
    '对白／音效：侍卫_夜行：“第三人，跟上。”',
  ].join('\n')
  editor.props.card.prompt = original
  const field = () => editor.nodes().find(n => n.type === menu)
  const displayed = field().props['model-value'] as string
  assert.match(displayed, /前镜回顾：@侍卫_夜行在门前站定。/u)
  assert.match(displayed, /独立生成：@第三人留在@侍卫_夜行身侧。/u)
  assert.match(displayed, /对白／音效：@侍卫_夜行：“第三人，跟上。”/u)
  const edited = displayed.replace('在门前站定', '仍在门前站定')
  await editPrompt(field(), edited)
  assert.deepEqual(new Set(editor.props.card.assetIds), new Set(['night', 'other']))
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, edited)
  const ranges = field().props['resolve-preview-ranges'](edited) as { start: number; end: number }[]
  assert.deepEqual(Array.from(ranges).map(hit => edited.slice(hit.start, hit.end)),
    ['@侍卫_夜行', '@第三人', '@侍卫_夜行', '@侍卫_夜行', '@侍卫_夜行', '第三人'])
  const delivery = buildScriptVideoDelivery(editor.props.card, assets)
  assert.deepEqual(new Set(delivery.images.map(asset => asset.id)), new Set(['night', 'other']))
})

test('上传的项目音频是可选择的 @ 素材，填写后可预览并成为最终附件', async () => {
  const rain: preview.PreviewAsset = { id: 'rain', name: '素材-音频1', kind: 'audio', image: '',
    voiceAudio: { name: '音频1.wav', url: '/static/uploads/rain.wav' } }
  const editor = setup([], { assetList: [rain] })
  const field = () => editor.nodes().find(n => n.type === menu)
  const option = field().props.options.find((item: { id: string }) => item.id === rain.id)
  assert.equal(option.kind, 'audio')
  assert.equal(option.label, rain.name)
  assert.equal(option.previewOnly, undefined)
  assert.equal(option.audioUrl, rain.voiceAudio!.url)

  const text = `对白／音效：〈远处渐响 @${option.value}〉`
  await editPrompt(field(), text)
  field().props.onCommit(text, true)
  assert.equal(editor.props.card.prompt, text)
  assert.deepEqual(Array.from(editor.props.card.assetIds), [rain.id])
  const display = field().props['model-value']
  const range = field().props['resolve-preview-ranges'](display).find((item: { id: string }) => item.id === 'voice-1')
  assert.equal(display.slice(range.start, range.end), '@音频1')

  const delivery = buildScriptVideoDelivery(editor.props.card, [rain])
  assert.deepEqual(delivery.images, [])
  assert.equal(delivery.voices[0]?.asset.voiceAudio?.url, rain.voiceAudio!.url)
  assert.match(delivery.prompt, /远处渐响 @音频1/u)
})

test('本片段参考素材优先，手动选角色音色可补正文漏标并进入最终交付', async () => {
  const lead = { ...assets[0]!, voiceAudio: { url: '/static/uploads/guard.wav', name: '侍卫.wav' } }
  const setting: preview.PreviewAsset = { id: 'scene', name: '院落', kind: 'scene', image: '/static/court.png' }
  const rain: preview.PreviewAsset = { id: 'rain', name: '雨声', kind: 'audio', image: '',
    voiceAudio: { name: '雨声.wav', url: '/static/uploads/rain.wav' } }
  const assetList = [assets[1]!, setting, lead, rain]
  const editor = setup([setting.id, lead.id, rain.id], { assetList })
  const original = '镜头 01（0–3秒）\n画面与动作：@侍卫垂目；对白／音效：@侍卫【暗自心惊】(OS)：“别回头。”'
  editor.props.card.prompt = original
  const field = () => editor.nodes().find(n => n.type === menu)
  const selectable = Array.from(field().props.options).filter((option: any) => !option.previewOnly) as any[]
  assert.deepEqual(selectable.filter(option => option.menuGroup === '本片段参考素材').map(option => option.value),
    ['院落', '侍卫', '雨声', '音色[侍卫]'])
  assert.equal(selectable.at(-1)?.value, '侍卫_夜行')
  assert.doesNotMatch(field().props['model-value'], /@音频\d+/u)

  const voice = selectable.find(option => option.value === '音色[侍卫]')!
  assert.equal(voice.label, lead.name)
  assert.equal(voice.group, '角色音色')
  assert.equal(voice.image, lead.image)
  const edited = original.replace('【暗自心惊】', ` @${voice.value} 【暗自心惊】`)
  await editPrompt(field(), edited)
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, edited)
  assert.equal(voice.audioUrl, lead.voiceAudio.url)
  const display = field().props['model-value']
  const range = field().props['resolve-preview-ranges'](display).find((item: { id: string }) => item.id === 'voice-1')
  assert.equal(display.slice(range.start, range.end), '@音频1')
  assert.doesNotMatch(display, /音色\[侍卫\]/u)

  for (const promptMode of [undefined, 'reference-guide'] as const) {
    const delivery = buildScriptVideoDelivery(editor.props.card, assetList, { promptMode })
    assert.equal(delivery.voices.filter(voice => voice.asset.voiceAudio?.url === lead.voiceAudio.url).length, 1)
    if (promptMode === 'reference-guide') {
      assert.match(delivery.prompt, /@音频\d+ 是 侍卫[^\r\n]*的配音音色参考/u)
      assert.match(delivery.prompt, /侍卫[ \t]*【暗自心惊】/u)
      assert.doesNotMatch(delivery.prompt, /@音频\d+[ \t]*【暗自心惊】/u)
    } else {
      assert.match(delivery.prompt, /@音频\d+[ \t]*【暗自心惊】/u)
    }
    assert.doesNotMatch(delivery.prompt, /音色\[侍卫\]/u)
  }
})

test('本段实际使用的音频按编号在首屏，项目其余角色音色也可以选', async () => {
  const roleWithVoice = (id: string, name: string) => ({
    ...makeAsset(id, name), voiceAudio: { name: name + '.wav', url: '/static/uploads/' + id + '.wav' },
  })
  const candidates = Array.from({ length: 7 }, (_, i) => roleWithVoice('crowd-' + i, '候选角色' + i))
  const first = roleWithVoice('first', '赵峰')
  const second = roleWithVoice('second', '吴磊')
  const library = roleWithVoice('library', '其他分集角色')
  const rain: preview.PreviewAsset = { id: 'rain', name: '雨声', kind: 'audio', image: '',
    voiceAudio: { name: '雨声.wav', url: '/static/uploads/rain.wav' } }
  const assetList = [...candidates, library, first, second, rain]
  const editor = setup([...candidates.map(asset => asset.id), first.id, second.id], { assetList })
  const field = () => editor.nodes().find(n => n.type === menu)
  editor.props.card.prompt = '镜头 01（0–3秒）\n画面与动作：@赵峰 与 @吴磊站在门边。\n对白／音效：@赵峰：“起来。”；@吴磊：“遵命。”'
  const options = Array.from(field().props.options as {
    id: string; label: string; value: string; kind: string; audioNumber?: number; menuGroup?: string; previewOnly?: boolean
  }[]).filter(option => !option.previewOnly)
  const local = options.filter(option => option.menuGroup === '本片段参考素材')
  assert.equal(local.length, 2 * (candidates.length + 2))
  assert.ok(options.slice(0, local.length).every(option => option.menuGroup === '本片段参考素材'))
  assert.deepEqual(local.filter(option => option.kind === 'audio').slice(0, 2).map(option => [option.label, option.audioNumber]), [['赵峰', 1], ['吴磊', 2]])
  assert.equal(local[0]?.kind, 'character')
  const project = options.filter(option => option.menuGroup === '全项目音频')
  assert.deepEqual(project.map(option => option.label), ['雨声', '其他分集角色'])
  assert.equal(options.filter(option => option.id === 'audio-choice-second').length, 1)

  const voice = project.find(option => option.label === library.name)!
  const text = field().props['model-value'].replace('@吴磊 @音频2：', `@吴磊 @音频2 @${voice.value}：`)
  await editPrompt(field(), text)
  assert.match(field().props['model-value'], /@吴磊 @音频2：“遵命。”/u)
  assert.equal(buildScriptVideoDelivery(editor.props.card, assetList).voices[1]?.asset.id, library.id)
})

test('菜单按真实名称选音频，编辑器和最终提示词显示两位编号', async () => {
  const assetList: preview.PreviewAsset[] = Array.from({ length: 12 }, (_, i) => ({
    id: `audio-${i + 1}`, name: `录音文件-${i + 1}`, kind: 'audio', image: '',
    voiceAudio: { name: '参考.wav', url: `/static/uploads/recording-${i + 1}.wav` },
  }))
  const editor = setup(assetList.map(asset => asset.id), { assetList })
  const field = () => editor.nodes().find(n => n.type === menu)
  const original = '对白／音效：' + assetList.map(asset => `〈响起 @${asset.name}〉`).join('；')
  editor.props.card.prompt = original
  const display = field().props['model-value'] as string
  assert.match(display, /@音频11〉；〈响起 @音频12〉$/u)
  assert.doesNotMatch(display, /录音文件/u)
  const option = field().props.options.find((item: { id: string }) => item.id === 'audio-12')
  assert.equal(option.label, '录音文件-12')
  const delivery = buildScriptVideoDelivery(editor.props.card, assetList)
  assert.match(delivery.prompt, /@音频11〉；〈响起 @音频12〉$/u)
  assert.equal(delivery.voices[11]?.asset.id, 'audio-12')

  const edited = display.replace('@音频12〉', '@音频12 渐弱〉')
  await editPrompt(field(), edited)
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, original.replace('@录音文件-12〉', '@录音文件-12 渐弱〉'))
})

test('删除对白中的人物后能撤销并恢复音色与光标，也能重做删除', async () => {
  const lead = { ...assets[0]!, voiceAudio: { url: '/static/uploads/guard.wav', name: '参考.wav' } }
  const editor = setup([lead.id], { assetList: [lead] })
  editor.props.card.prompt = '镜头 01（0–3秒）\n画面与动作：@侍卫在门边。\n对白／音效：@侍卫：“别回头。”'
  const original = editor.props.card.prompt
  const field = () => editor.nodes().find(n => n.type === menu)
  const display = field().props['model-value'] as string
  const at = display.lastIndexOf('@侍卫')
  const before = at + '@侍卫'.length
  const removed = display.slice(0, at) + display.slice(before)
  const synced: unknown[][] = []
  field().ref.r.value = { syncDisplay: (...args: unknown[]) => synced.push(args),
    editingPosition: () => ({ selectionStart: at, selectionEnd: at, selectionDirection: 'none' }) }
  field().props.onFocus()
  field().props['onUpdate:modelValue'](removed, { value: removed, selectionStart: at, selectionEnd: at },
    { selectionStart: before, selectionEnd: before, selectionDirection: 'none' })
  assert.doesNotMatch(editor.props.card.prompt, /对白／音效：@侍卫/u)
  assert.doesNotMatch(field().props['model-value'], /@音频1/u)

  field().props.onCommit(field().props['model-value'], true)
  field().props.onFocus()
  field().props.onHistory('undo')
  assert.equal(editor.props.card.prompt, original)
  assert.equal(field().props['model-value'], display)
  assert.deepEqual(synced.at(-1)?.slice(0, 3), [display, before, before])
  field().props.onHistory('redo')
  assert.doesNotMatch(editor.props.card.prompt, /对白／音效：@侍卫/u)
})

test('删除手选音频编号会移除整条引用，撤销后仍对应原录音', async () => {
  const lead = { ...assets[0]!, voiceAudio: { url: '/static/uploads/guard.wav', name: '参考.wav' } }
  const editor = setup([lead.id], { assetList: [lead] })
  const field = () => editor.nodes().find(n => n.type === menu)
  const original = '对白／音效：@侍卫 @音色[侍卫]：“别回头。”'
  editor.props.card.prompt = original
  const display = field().props['model-value'] as string
  assert.equal(display, '对白／音效：@侍卫 @音频1：“别回头。”')
  await editPrompt(field(), display.replace('音频1', '音频'))
  assert.doesNotMatch(editor.props.card.prompt, /@音色/u)
  field().props.onHistory('undo')
  assert.equal(editor.props.card.prompt, original)
  assert.equal(buildScriptVideoDelivery(editor.props.card, [lead]).voices[0]?.asset.voiceAudio?.url, lead.voiceAudio.url)
})

test('手选音色只覆盖这一句，音频跟随素材替换，重复使用时只提交一次', () => {
  const guard = { ...assets[0]!, voiceAudio: { url: '/static/uploads/guard-new.wav', name: '侍卫.wav' } }
  const other = { ...assets[2]!, voiceAudio: { url: '/static/uploads/other.wav', name: '第三人.wav' } }
  const assetList = [guard, other]
  const { props } = setup([guard.id, other.id], { assetList })
  props.card.prompt = [
    '镜头 01（0–3秒）', '画面与动作：@第三人转身。',
    '对白／音效：@第三人 @音色[侍卫]：“先别走。”；@第三人：“我还有话说。”；@第三人 @音色[侍卫]：“你听。”',
  ].join('\n')

  const delivery = buildScriptVideoDelivery(props.card, assetList, { promptMode: 'reference-guide' })
  assert.deepEqual(delivery.voices.map(voice => voice.asset.voiceAudio?.url), [other.voiceAudio.url, guard.voiceAudio.url])
  assert.match(delivery.prompt, /@音频2 是 第三人 的配音音色参考/u)
  const dialogue = delivery.prompt.split('\n').find(line => line.includes('先别走。'))!
  assert.match(dialogue, /第三人[^：；]*：\{先别走。\}；第三人[^：；]*：\{我还有话说。\}；第三人[^：；]*：\{你听。\}/u)
  assert.doesNotMatch(dialogue, /@/u)
  assert.deepEqual(delivery.images.map(asset => asset.id), [other.id, guard.id], '素材说明置前保留已绑定的图片')
  assert.deepEqual(buildScriptVideoDelivery(props.card, assetList).images.map(asset => asset.id), [other.id], '借用声音不添加配图')
})

test('视频提示词在同一行紧接的两段对白各引用一次音频', () => {
  const assetList = assets.map(asset => ({
    ...asset, voiceAudio: { url: `/static/uploads/${asset.id}.wav`, name: `${asset.name}.wav` },
  }))
  const editor = setup(['guard', 'other'], { assetList })
  const original = [
    '镜头 01（0–3秒）',
    '画面与动作：@侍卫 和 @第三人 站在门边。',
    '对白／音效：@侍卫【吩咐】：“带第三人进来。”第三人【领命】：“是！”',
  ].join('\n')
  editor.props.card.prompt = original
  const textarea = editor.nodes().find(n => n.type === menu)
  const displayed = textarea.props['model-value'] as string
  assert.match(displayed, /@侍卫 @音频1【吩咐】：“带第三人进来。”@第三人 @音频2【领命】：“是！”/u)
  const ranges = textarea.props['resolve-preview-ranges'](displayed) as { id: string; start: number; end: number }[]
  assert.deepEqual(Array.from(ranges)
    .filter(hit => hit.id.startsWith('voice-'))
    .map(hit => displayed.slice(hit.start, hit.end)), ['@音频1', '@音频2'])
  assert.equal(editor.props.card.prompt, original)
})

test('编辑器给带门派前缀的对白补音频，保留画面与台词原文', () => {
  const elder = { ...makeAsset('elder', '大长老'), voiceAudio: { url: '/static/uploads/elder.wav', name: '大长老.wav' } }
  const editor = setup([elder.id], { assetList: [elder] })
  for (const speaker of ['听雪楼@大长老', '听雪楼大长老']) {
    const original = `镜头 01（0–3秒）\n画面与动作：听雪楼@大长老按住桌沿。\n对白／音效：${speaker}【男｜沉着脸责问】：「你这个师傅怎么当的，连徒弟都看不好！」`
    editor.props.card.prompt = original
    const textarea = editor.nodes().find(node => node.type === menu)
    const displayed = textarea.props['model-value'] as string
    assert.equal(displayed, original.replace(`${speaker}【`, '听雪楼@大长老 @音频1【'))
    const ranges = textarea.props['resolve-preview-ranges'](displayed) as { id: string; start: number; end: number }[]
    assert.deepEqual(Array.from(ranges).filter(hit => hit.id.startsWith('voice-'))
      .map(hit => displayed.slice(hit.start, hit.end)), ['@音频1'])
    assert.equal(editor.props.card.prompt, original)
  }
})

test('自动保存整理的提示词只在结束编辑后回填，编辑中的引用和换行保持原位', async () => {
  const editor = setup(['guard'])
  editor.props.card.prompt = '第一行\r\n画面与动作：@侍卫 守在门边。'
  await vue.nextTick()
  const editorField = () => editor.nodes().find(n => n.type === menu)
  editorField().props.onFocus()
  const typed = '@' + editorField().props['model-value']
  assert.equal(typed, '@第一行\n画面与动作：@侍卫 守在门边。')
  await editorField().props['onUpdate:modelValue'](typed, { value: typed, selectionStart: 1, selectionEnd: 1 })
  const stored = '统一风格\n\n' + typed
  editor.props.card = { ...editor.props.card, prompt: stored }
  await vue.nextTick()
  assert.equal(editorField().props['model-value'], typed)
  editorField().props.onCommit(typed, true)
  assert.equal(editorField().props['model-value'], stored)
  assert.equal(editor.props.card.prompt, stored)
})

test('编辑后失焦时，较早的属性回填不能盖掉刚输入的提示词', async () => {
  const editor = setup(['guard'])
  const field = () => editor.nodes().find(n => n.type === menu)
  const before = { ...editor.props.card, prompt: '镜头 09\n画面与动作：@侍卫 守在门边。' }
  editor.props.card = before
  field().props.onFocus()
  const edited = before.prompt.replace('守在门边', '走向城门')
  await editPrompt(field(), edited)

  editor.props.card = before
  await vue.nextTick()
  assert.equal(field().props['model-value'], edited)
  field().props.onCommit(edited, true)
  assert.equal(editor.props.card.prompt, edited)
  assert.equal(field().props['model-value'], edited)
})

test('没有待补引用的旧提示词失焦后保留原始换行', () => {
  const editor = setup(['guard'])
  const original = '镜头 01（0–3秒）\r\n画面与动作：@侍卫 推门。\r\n对白／音效：无对白。'
  editor.props.card.prompt = original
  const field = editor.nodes().find(n => n.type === menu)
  field.props.onFocus()
  field.props.onCommit(field.props['model-value'], true)
  assert.equal(editor.props.card.prompt, original)
})

test('编辑中的提示词在角色声音替换后立即试听新音频，保留原稿', async () => {
  const lead = { ...assets[0]!, voiceAudio: { url: '/static/uploads/old.wav', name: '原声.wav' } }
  const editor = setup(['guard'], { assetList: [lead] })
  const prompt = '镜头 01（0–3秒）\n画面与动作：@侍卫 站在门边。\n对白／音效：@侍卫：“走吧。”'
  editor.props.card.prompt = prompt
  const field = () => editor.nodes().find(n => n.type === menu)
  const audioUrl = () => field().props.options.find((option: { kind: string }) => option.kind === 'audio')?.audioUrl
  field().props.onFocus()
  const displayed = field().props['model-value']
  assert.equal(audioUrl(), '/static/uploads/old.wav')

  editor.props.assets = [{ ...lead, voiceAudio: { url: '/static/uploads/new.wav', name: '新声.wav' } }]
  await vue.nextTick()

  assert.equal(audioUrl(), '/static/uploads/new.wav')
  assert.equal(field().props['model-value'], displayed)
  field().props.onCommit(displayed, true)
  assert.equal(editor.props.card.prompt, prompt)
})

test('中文组合输入完成后才重算声音编号，且不把旧编号写入提示词', async () => {
  const [lead, other] = [assets[0]!, assets[2]!].map(asset => ({
    ...asset, voiceAudio: { url: `/static/uploads/${asset.id}.wav`, name: '参考.wav' },
  }))
  const editor = setup(['guard', 'other'], { assetList: [lead!, other!] })
  const prompt = '画面与动作：@侍卫 和 @第三人 站在门边。\n对白／音效：@侍卫：“走吧。”；@第三人：“好。”'
  editor.props.card.prompt = prompt
  const field = () => editor.nodes().find(n => n.type === menu)
  field().props.onFocus()
  field().props.onCompositionstart()
  const displayed = field().props['model-value'] as string
  assert.match(displayed, /@音频2/u)

  editor.props.assets = [{ ...lead!, voiceAudio: undefined }, other!]
  await vue.nextTick()
  assert.equal(field().props['model-value'], displayed)

  const composing = editPrompt(field(), displayed.replace('好。', '明白了。'))
  field().props.onCompositionend()
  await composing
  assert.equal(editor.props.card.prompt, prompt.replace('好。', '明白了。'))
  assert.doesNotMatch(field().props['model-value'], /@音频2/u)
  assert.match(field().props['model-value'], /第三人[^\n]*@音频1[^\n]*明白了。/u)
})

test('无外部状态时默认打开视频提示词，并保留本地切换', () => {
  const editor = setup([], { openPrompt: false })
  assert.deepEqual(editor.tabButtons().slice(0, 2).map(n => n.children), ['视频提示词', '正式分镜'])
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '视频提示词')
  editor.tabButtons().find(n => n.children === '正式分镜').props.onClick()
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '正式分镜')
  assert.deepEqual(editor.tabChanges, ['shots'])
})

test('AI 调整通过原有页签打开，保留外部恢复和返回提示词', () => {
  const editor = setup([], { tab: 'continuity', openPrompt: false })
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '连续性')
  assert.deepEqual(editor.tabChanges, [])
  editor.props.tab = 'prompt'
  assert.ok(editor.nodes().some(n => n.type === menu))
  const actions = editor.nodes().find(n => n.props?.class === 'sv-prompt-actions')
  assert.doesNotMatch(renderedText(actions), /让 AI 调整|放大编辑|上传图片|上传音频/u)
  const revise = editor.tabButtons().find(n => n.children === 'AI 调整')
  revise.props.onClick()
  assert.equal(editor.props.tab, 'revise')
  editor.nodes().find(n => n.type === 'ScriptVideoPreviewRevision').props.onClose()
  assert.equal(editor.props.tab, 'prompt')
  assert.deepEqual(editor.tabChanges, ['revise', 'prompt'])
})

test('本段参考素材为空时也能从右栏上传图片和音频，并保留原上传事件', () => {
  const editor = setup([], { assetList: [], tab: 'shots', openPrompt: false })
  const uploadGroup = () => editor.nodes().find(n => n.props?.class === 'sv-reference-uploads')
  const panel = editor.nodes().find(n => n.props?.['aria-label'] === '本段参考' && n.type === 'section')
  const panelNodes = flatten(panel)
  const emptyIndex = panelNodes.findIndex(n => n.props?.class === 'sv-empty')
  assert.ok(emptyIndex >= 0)
  assert.ok(panelNodes.findIndex(n => n.props?.class === 'sv-reference-uploads') > emptyIndex)
  assert.doesNotMatch(renderedText(panel), /管理/u)
  const buttons = () => flatten(uploadGroup()).filter(n => n.type === 'button')
  assert.deepEqual(buttons().map(n => n.props.disabled), [true, true])
  editor.props.canUploadPromptMedia = true
  assert.deepEqual(buttons().map(renderedText), ['上传图片', '上传音频'])
  assert.deepEqual(buttons().map(n => n.props.disabled), [false, false])
  const inputs = flatten(uploadGroup()).filter(n => n.type === 'input' && n.props?.type === 'file')
  const image = new File(['image'], '参考图.png', { type: 'image/png' })
  const audio = new File(['audio'], '参考声.wav', { type: 'audio/wav' })
  const clicks: string[] = []
  inputs[0].ref.r.value = { click: () => clicks.push('image') }
  inputs[1].ref.r.value = { click: () => clicks.push('audio') }
  for (const button of buttons()) button.props.onClick()
  assert.deepEqual(clicks, ['image', 'audio'])
  for (const [index, file] of [image, audio].entries()) {
    const target = { files: [file], value: file.name }
    inputs[index].props.onChange({ target })
    assert.equal(target.value, '')
  }
  assert.deepEqual(editor.uploadedMedia, [{ file: image, kind: 'image' }, { file: audio, kind: 'audio' }])
  editor.props.uploadingPromptMedia = 'audio'
  assert.deepEqual(buttons().map(n => n.props.disabled), [true, true])
  assert.equal(renderedText(buttons()[1]), '上传中…')
})

test('预览标签待成片可用后恢复，等待期间打开视频提示词并保留原选择', () => {
  const editor = setup([], { tab: 'preview', openPrompt: false })
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '视频提示词')
  assert.equal(editor.props.tab, 'preview')
  assert.deepEqual(editor.tabChanges, [])
  editor.props.card.videoUrl = '/static/videos/ready.mp4'
  editor.props.card.status = 'ready'
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '成片预览')
  assert.equal(editor.nodes().find(n => n.type === 'video').props.src, '/static/videos/ready.mp4')

  editor.props.card.status = 'draft'
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '上一版成片')
  assert.equal(editor.nodes().find(n => n.type === 'video').props.src, '/static/videos/ready.mp4')
  assert.equal(editor.nodes().find(n => n.type === 'a' && n.props.download?.endsWith('.mp4')).props.href, '/static/videos/ready.mp4')
  editor.tabButtons().find(n => n.children === '正式分镜').props.onClick()
  editor.props.card.status = 'ready'
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '正式分镜')
  assert.deepEqual(editor.tabChanges, ['shots'])
})

test('分镜没有成片链接时仍能预览已完成的任务，新成片就绪后优先播放新链接', () => {
  const previousUrl = '/static/videos/previous.mp4'
  const editor = setup([], { openPrompt: false, completedTaskVideoUrl: previousUrl })
  editor.tabButtons().find(n => n.children === '上一版成片').props.onClick()
  assert.equal(editor.nodes().find(n => n.type === 'video').props.src, previousUrl)
  assert.equal(editor.props.card.videoUrl, undefined)
  assert.equal(editor.props.card.status, 'draft')

  const currentUrl = '/static/videos/current.mp4'
  editor.props.card.videoUrl = currentUrl
  editor.props.card.status = 'ready'
  assert.equal(editor.tabButtons().find(n => n.props['aria-pressed']).children, '成片预览')
  assert.equal(editor.nodes().find(n => n.type === 'video').props.src, currentUrl)
})

for (const promptMode of ['reference-guide', 'inline'] as const) {
  test(`${promptMode} 模式编辑区隐藏默认前缀仅展示正文，保存保留完整前缀且底部可查看最终提示词`, () => {
    const prefix = promptMode === 'reference-guide'
      ? '参考素材：\n@图片1 是 侍卫_夜行 的人物造型参考图。\n\n'
      : ''
    const body = promptMode === 'reference-guide'
      ? '画面：侍卫_夜行入场。'
      : '画面：@图片1侍卫_夜行入场。'
    const delivery: FinalPromptDelivery = {
      source: 'preview',
      prompt: prefix + body,
      ...(prefix && { bodyStart: prefix.length }),
      images: [{ index: 1, tag: '@图片1', key: 'image:night', name: '侍卫_夜行', url: '/static/night.png' }],
      audios: [], missingVoices: [],
    }
    const editor = setup(['night'], { promptMode, finalPrompt: { delivery } })
    const original = editor.props.card.prompt
    const fields = editor.nodes().filter(node => node.type === menu)
    assert.equal(fields.length, 1)
    const [field] = fields
    assert.equal(field.props['model-value'], body)
    assert.doesNotMatch(field.props['model-value'], /^参考素材：/u)
    assert.equal(field.props['resolve-preview-ranges'](delivery.prompt).length, 1)
    const buttons = editor.nodes().filter(node => node.type === 'button').map(node => String(node.children).trim())
    assert.ok(buttons.includes('复制提示词'))
    assert.ok(buttons.includes('最终提示词'))
    assert.ok(!buttons.some(label => ['送出预览', '编辑原稿', '编辑最终稿'].includes(label)))
    const modalPre = editor.nodes().find(node => node.props?.class === 'sv-final-prompt-dialog-text')
    const modalText = (node: any): string => typeof node === 'string' ? node
      : Array.isArray(node) ? node.map(modalText).join('') : node?.children ? modalText(node.children) : ''
    assert.equal(modalText(modalPre), delivery.prompt)

    field.props.onFocus()
    const editedBody = `${body}\n侍卫转身。`
    editPrompt(field, editedBody)
    assert.equal(editor.props.card.finalPromptEdit?.text, editedBody)
    assert.equal(editor.props.card.finalPromptEdit?.bodyOnly, true)
    assert.equal(editor.props.card.prompt, original)

    // 清空正文时不把隐藏前缀回弹进编辑框，右栏本段参考素材同步归零且禁用「生成视频」按钮
    editPrompt(field, '')
    assert.equal(editor.nodes().find(node => node.type === menu).props['model-value'], '')
    assert.equal(editor.props.card.finalPromptEdit?.text, '')
    assert.deepEqual(editor.names(), [])
    assert.equal(editor.nodes().find(node => node.type === 'button' && node.props?.class === 'sv-button sv-primary')?.props.disabled, true)
    editPrompt(field, '画面：@侍卫_夜行 重新入场。')
    assert.equal(editor.props.card.finalPromptEdit?.text, '画面：@侍卫_夜行 重新入场。')
    assert.deepEqual(editor.names(), ['移除参考素材 侍卫_夜行'])
  })

  test(`${promptMode} 编辑导入分镜可直接选中本集外的同名角色，其他引用和镜头照旧`, () => {
    const guest = makeAsset('guest', '来客')
    const selected = makeAsset('chosen-guest', '来客')
    const night = assets[1]!
    const delivery: FinalPromptDelivery = {
      source: 'preview', prompt: '画面：@图片1侍卫_夜行站在门口。',
      images: [{ index: 1, tag: '@图片1', key: 'image:night', name: night.name, url: night.image }],
      audios: [], missingVoices: [],
    }
    const editor = setup(['night'], { assetList: [night, guest, selected], episodeAssetIds: ['night'], promptMode, finalPrompt: { delivery } })
    const shot = { id: 's1', duration: 3, camera: '中景', action: '侍卫站在门口', dialogue: '', visualAssetIds: ['night'] }
    const planned = { shotId: shot.id, visualAssetIds: ['night'], speakerAssetIds: [], audioAssetIds: [], bindings: [] }
    editor.props.card.shots = [shot]
    editor.props.card.assetPlan = { cardId: 'c', assetIds: ['night'], imageAssetIds: ['night'], openingAssetIds: [],
      speakerAssetIds: [], audioAssetIds: [], shots: [planned], issues: [] }
    const original = structuredClone(vue.toRaw(editor.props.card))
    const field = () => editor.nodes().find(node => node.type === menu).props
    field().onFocus()
    editPrompt({ props: field() }, `${delivery.prompt}\n来客到了。`)
    assert.deepEqual(editor.names(), ['移除参考素材 侍卫_夜行'])
    const option = field().options.find((choice: { id: string }) => choice.id === selected.id)
    const text = `${delivery.prompt}\n@${option.value} 走进门。`
    field()['onUpdate:modelValue'](text, { value: text, selectionStart: text.length, selectionEnd: text.length }, undefined, option)
    const readRefs = () => finalPromptEdit.scriptVideoFinalPromptAssetIds(editor.props.card.finalPromptEdit!, editor.props.assets)
    assert.deepEqual(readRefs(), ['night', selected.id])
    assert.deepEqual(Array.from(field()['resolve-preview-ranges'](text), (range: { id: string }) => range.id), ['final-image-0', selected.id])
    assert.deepEqual(editor.props.card.shots, original.shots)
    assert.deepEqual(editor.props.card.assetPlan, original.assetPlan)
    assert.equal(editor.props.card.prompt, original.prompt)

    field().onHistory('undo')
    assert.deepEqual(readRefs(), ['night'])
    field().onHistory('redo')
    assert.deepEqual(readRefs(), ['night', selected.id])
    const built = buildScriptVideoDelivery(editor.props.card, editor.props.assets, { promptMode })
    assert.deepEqual(built.images.map(asset => asset.id), ['night', selected.id])
    assert.match(built.prompt, /来客\s*走进门。/u)
  })
}

test('方案 A：reference-guide 切回分段时编辑框仅显示正文并保留手写 @资产名高亮，同时最终提示词同步顶部参考素材', () => {
  const wounded = makeAsset('wounded', '夏叶·渡劫伤妆')
  const night = assets[1]!
  const delivery: FinalPromptDelivery = {
    source: 'preview',
    prompt: '参考素材：\n@图片1 是 侍卫_夜行 的人物造型参考图。\n@图片2 是 夏叶·渡劫伤妆 的人物造型参考图。\n\n画面：夏叶·渡劫伤妆 推门。',
    images: [
      { index: 1, tag: '@图片1', key: 'image:night', name: night.name, url: night.image },
      { index: 2, tag: '@图片2', key: 'image:wounded', name: wounded.name, url: wounded.image },
    ],
    audios: [], missingVoices: [],
  }
  const editor = setup(['night'], { assetList: [night, wounded], promptMode: 'reference-guide', finalPrompt: { delivery } })
  editor.props.card.finalPromptEdit = {
    text: '参考素材：\n@图片1 是 侍卫_夜行 的人物造型参考图。\n\n画面：@夏叶·渡劫伤妆 推门。',
    promptMode: 'reference-guide',
    references: [
      { tag: '@图片1', key: 'image:night', name: night.name },
      { tag: '@夏叶·渡劫伤妆', key: 'image:wounded', name: wounded.name, named: true },
    ],
  }
  const field = () => editor.nodes().find(node => node.type === menu)
  const displayed = field().props['model-value'] as string
  assert.equal(displayed, '画面：@夏叶·渡劫伤妆 推门。')
  const ranges = field().props['resolve-preview-ranges'](displayed) as { id: string; start: number; end: number }[]
  assert.ok(ranges.some(hit => displayed.slice(hit.start, hit.end) === '@夏叶·渡劫伤妆'))

  // 切换到逐处引用且服务端尚未返回新交付时，不回退展示旧的素材说明置前草稿，改为加载态
  editor.props.promptMode = 'inline'
  editor.props.finalPrompt = {}
  assert.equal(field(), undefined)
  assert.ok(editor.nodes().some(node => node.props?.class === 'sv-prompt-loading'))
})

test('右栏「+ 添加素材」可直接手动添加项目资产到本段并支持撤销', async () => {
  const extra = makeAsset('extra-prop', '新青铜灯')
  const editor = setup(['guard'], { assetList: [assets[0]!, extra] })
  assert.deepEqual(editor.names(), ['移除参考素材 侍卫'])
  const toggle = editor.nodes().find(n => n.type === 'button' && n.props?.class?.includes('sv-reference-add-toggle'))
  assert.ok(toggle)
  await toggle.props.onClick()
  const option = editor.nodes().find(n => n.type === 'button' && n.props?.class === 'sv-reference-picker-option')
  assert.ok(option)
  option.props.onClick()
  assert.ok(editor.props.card.assetIds.includes(extra.id))
  assert.ok(editor.props.card.manualAssetIds?.includes(extra.id))
  assert.ok(editor.names().includes('移除参考素材 新青铜灯'))

  const undo = editor.nodes().find(n => n.type === 'button' && n.children === '撤销')
  undo.props.onClick()
  assert.ok(!editor.props.card.assetIds.includes(extra.id))
})

test('打字过程从前缀 @侍卫 继续输入为 @侍卫_夜行 后，不会在 assetIds 残留基础形象绑定', async () => {
  const editor = setup([])
  editor.props.card.prompt = ''
  const textarea = () => editor.nodes().find(n => n.type === menu)
  await editPrompt(textarea(), '@侍卫')
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['guard'])
  await editPrompt(textarea(), '@侍卫_夜行 推门。')
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['night'])
  textarea().props.onCommit('@侍卫_夜行 推门。', true)
  assert.deepEqual(Array.from(editor.props.card.assetIds), ['night'])
})
