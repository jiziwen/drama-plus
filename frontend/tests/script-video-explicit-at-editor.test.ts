import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as preview from '../app/utils/scriptVideoPreview'
import * as validation from '../app/utils/scriptVideoPreviewValidation'
import { finalPromptImageKind, type FinalPromptDelivery } from '../app/utils/scriptVideoClient'
import * as deliveryModule from '../../backend/src/services/script-video-delivery'
import * as finalPromptEditModule from '../../backend/src/services/script-video-final-prompt-edit'
import * as mentionsModule from '../../backend/src/services/script-video-mentions'
import * as styleModule from '../../backend/src/services/script-video-style'
import * as voiceViewModule from '../app/utils/scriptVideoPromptVoiceView'
import * as referenceVideos from '../app/utils/scriptVideoReferenceVideos'
import * as blackReference from '../../backend/src/services/script-video-black-reference'
import * as checkMessagesModule from '../app/utils/scriptVideoCheckMessages'
import * as bindingsModule from '../../backend/src/services/script-video-asset-bindings'

const filename = 'ScriptVideoPreviewEditor.vue'
const source = readFileSync(new URL('../app/components/' + filename, import.meta.url), 'utf8')
const script = compileScript(parse(source, { filename }).descriptor, { id: 'editor-at-test', inlineTemplate: true })
const { outputText } = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })

const menu = { name: 'MentionTextarea' }
const component: any = {}
const modules: Record<string, unknown> = {
  vue,
  'lucide-vue-next': { Film: 'Film', Headphones: 'Headphones', LoaderCircle: 'LoaderCircle', Upload: 'Upload', X: 'X', ZoomIn: 'ZoomIn' },
  './MentionTextarea.vue': { default: menu },
  '~/composables/useMedia': { thumbOf: (url: string) => url },
  '~/composables/useScriptVideoAudioPreview': { activateScriptVideoAudio() {}, deactivateScriptVideoAudio() {} },
  '~/utils/scriptVideoPreview': preview,
  '~/utils/scriptVideoPreviewValidation': validation,
  '~/utils/scriptVideoPromptVoiceView': voiceViewModule,
  '~/utils/scriptVideoReferenceVideos': referenceVideos,
  '../../../backend/src/services/script-video-black-reference': blackReference,
  '~/utils/scriptVideoCheckMessages': checkMessagesModule,
  '~/utils/scriptVideoClient': { finalPromptImageKind },
  '../../../backend/src/services/script-video-delivery': deliveryModule,
  '../../../backend/src/services/script-video-final-prompt-edit': finalPromptEditModule,
  '../../../backend/src/services/script-video-mentions': mentionsModule,
  '../../../backend/src/services/script-video-style': styleModule,
  '../../../backend/src/services/script-video-asset-bindings': bindingsModule,
}
runInNewContext(outputText, {
  exports: component,
  setTimeout,
  clearTimeout,
  window: { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
  require: (id: string) => modules[id],
})

function flatten(node: any): any[] {
  if (!node) return []
  if (Array.isArray(node)) return node.flatMap(flatten)
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(flatten) : [])]
}

function textOf(node: any): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node?.type === vue.Comment) return ''
  return node?.children ? textOf(node.children) : ''
}

test('编辑区在两种模式下都展示带 @ 的规范正文并着色，最终提示词弹窗区分置前/逐处并对 @ 着色', () => {
  const scene: preview.PreviewAsset = { id: 'scene', kind: 'scene', name: '雷劫荒地', image: '/static/scene.png' }
  const fang: preview.PreviewAsset = {
    id: 'fang', kind: 'character', name: '方闲_白袍造型', image: '/static/fang.png',
    voiceAudio: { name: '方闲.mp3', url: '/static/fang.mp3' },
  }
  const stone: preview.PreviewAsset = { id: 'stone', kind: 'prop', name: '巨石', image: '/static/stone.png' }
  const assetList = [scene, fang, stone]
  const editableBody = '动作：@方闲_白袍造型落在@雷劫荒地，击碎@巨石。\n【配音指令】：@方闲_白袍造型｜男｜青年｜清朗｜淡定｜中｜正常｜对白（1/1）｜普通话｜「开始。」'

  for (const promptMode of ['reference-guide', 'inline'] as const) {
    const guideBody = '动作：方闲_白袍造型落在雷劫荒地，击碎巨石。\n【配音指令】：方闲_白袍造型｜男｜青年｜清朗｜淡定｜中｜正常｜对白（1/1）｜普通话｜「开始。」'
    const prompt = promptMode === 'reference-guide'
      ? `参考素材：\n@图片1 是 雷劫荒地 的场景布局参考图。\n@图片2 是 方闲_白袍造型 的人物造型参考图。\n@图片3 是 巨石 的道具形态参考图。\n@音频1 是 方闲_白袍造型 的配音音色参考。\n\n${guideBody}`
      : '动作：@图片2方闲_白袍造型落在@图片1雷劫荒地，击碎@图片3巨石。\n【配音指令】：@图片2方闲_白袍造型｜男｜青年｜清朗，音色参考@音频1｜淡定｜中｜正常｜对白（1/1）｜普通话｜「开始。」'

    const delivery: FinalPromptDelivery = {
      source: 'preview',
      prompt,
      editableBody,
      images: [
        { index: 1, tag: '@图片1', key: 'image:scene', name: '雷劫荒地', url: scene.image },
        { index: 2, tag: '@图片2', key: 'image:fang', name: '方闲_白袍造型', url: fang.image },
        { index: 3, tag: '@图片3', key: 'image:stone', name: '巨石', url: stone.image },
      ],
      audios: [{ index: 1, tag: '@音频1', key: 'audio:fang', name: '方闲_白袍造型', url: fang.voiceAudio!.url }],
      missingVoices: [],
    }
    const card: preview.PreviewCard = {
      id: 'c1', title: '片段1', summary: '', duration: 6, assetIds: ['scene', 'fang', 'stone'],
      shots: [], prompt: editableBody, status: 'draft', version: 1, combat: false,
    }
    const props = vue.reactive({ card, assets: assetList, tab: 'prompt' as const, finalPrompt: { delivery }, promptMode })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) {
        if (event === 'update' && next && typeof next === 'object' && 'id' in next) props.card = next
      },
    })
    const nodes = () => flatten(draw({}, []))
    const tabButtons = flatten(nodes().find(n => n.type === 'nav')).filter(n => n.type === 'button')
    tabButtons.find(n => n.children === '视频提示词')?.props?.onClick?.()
    const field = nodes().find(n => n.type === menu)

    // 1. 两种模式下编辑框显示完全一致的 @ 资产名正文，且所有 @ 都有着色范围
    assert.equal(field.props['model-value'], editableBody)
    const editorRanges = field.props['resolve-preview-ranges'](editableBody) as Array<{ start: number; end: number }>
    assert.equal(editorRanges.length, 4)

    // 2. 最终提示词弹窗完整保留目标模式文本，且 @ 全部渲染为带资产类型属性的着色 span
    const modalPre = nodes().find(n => n.props?.class === 'sv-final-prompt-dialog-text')
    assert.equal(textOf(modalPre), prompt)
    const tokens = flatten(modalPre).filter(n => {
      const cls = n.props?.class
      return (typeof cls === 'string' && cls.split(/\s+/u).includes('sv-final-prompt-token'))
        || (Array.isArray(cls) && cls.includes('sv-final-prompt-token'))
    })
    const tokenPairs = tokens.map(n => [textOf(n), n.props['data-reference-asset-kind']])
    if (promptMode === 'reference-guide') {
      assert.deepEqual(tokenPairs, [
        ['@图片1', 'scene'],
        ['@图片2', 'character'],
        ['@图片3', 'prop'],
        ['@音频1', 'audio'],
      ])
    } else {
      assert.deepEqual(tokenPairs, [
        ['@图片2', 'character'],
        ['@图片1', 'scene'],
        ['@图片3', 'prop'],
        ['@图片2', 'character'],
        ['@音频1', 'audio'],
      ])
    }
  }
})

test('最终提示词弹窗移入 @图片/@音频/@视频 可预览图片、音频和视频，且右侧每段可移除与恢复黑屏占位视频', () => {
  const fang: preview.PreviewAsset = {
    id: 'fang', kind: 'character', name: '方闲_白袍造型', image: '/static/fang.png',
    voiceAudio: { name: '方闲.mp3', url: '/static/fang.mp3' },
  }
  const delivery: FinalPromptDelivery = {
    source: 'preview',
    prompt: '参考素材：\n@图片1 是 方闲_白袍造型 的人物造型参考图。\n@音频1 是 方闲_白袍造型 的配音音色参考。\n@视频1 为纯黑占位视频。\n\n动作：方闲_白袍造型登场。',
    editableBody: '动作：@方闲_白袍造型登场。',
    images: [{ index: 1, tag: '@图片1', key: 'image:fang', name: '方闲_白袍造型', url: fang.image }],
    videos: [{ index: 1, tag: '@视频1', key: 'video:black-placeholder', name: '黑屏占位视频', url: '/static/system/seedance-black-ref-2s.mp4' }],
    audios: [{ index: 1, tag: '@音频1', key: 'audio:fang', name: '方闲_白袍造型', url: fang.voiceAudio!.url }],
    missingVoices: [],
  }
  const card: preview.PreviewCard = {
    id: 'c2', title: '片段2', summary: '', duration: 15, assetIds: ['fang'],
    shots: [], prompt: '动作：@方闲_白袍造型登场。', status: 'draft', version: 1, combat: false,
  }
  const props = vue.reactive({ card, assets: [fang], tab: 'prompt' as const, finalPrompt: { delivery }, promptMode: 'reference-guide' as const })
  const draw = component.default.setup(props, {
    expose() {},
    emit(event: string, next: any) {
      if (event === 'update' && next && typeof next === 'object' && 'id' in next) props.card = next
    },
  })
  const nodes = () => flatten(draw({}, []))
  const fakeEvent = { currentTarget: { getBoundingClientRect: () => ({ left: 40, top: 80, bottom: 100 }) } }

  // 1. 移入 @图片1 / @音频1 / @视频1 分别渲染 img / audio / video 预览
  const findToken = (label: string) =>
    nodes().find(n => n.props?.class?.includes?.('sv-final-prompt-token') && textOf(n) === label)

  findToken('@图片1')!.props.onMouseenter(fakeEvent)
  assert.ok(nodes().some(n => n.type === 'img' && n.props?.class === 'sv-final-prompt-hover-image' && n.props?.src === fang.image))

  findToken('@音频1')!.props.onMouseenter(fakeEvent)
  assert.ok(nodes().some(n => n.type === 'audio' && n.props?.src === fang.voiceAudio!.url))

  findToken('@视频1')!.props.onMouseenter(fakeEvent)
  assert.ok(nodes().some(n => n.type === 'video' && n.props?.class === 'sv-final-prompt-hover-video' && n.props?.src === '/static/system/seedance-black-ref-2s.mp4'))

  // 2. 右侧每段可删除和恢复黑屏占位视频
  const removeBtn = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '本段移除 黑屏占位视频')
  assert.ok(removeBtn)
  removeBtn.props.onClick({ stopPropagation() {} })
  assert.equal(props.card.excludeBlackVideoReference, true)

  // 当 delivery.videos 清空后显示「恢复」入口，点击可恢复
  props.finalPrompt = { delivery: { ...delivery, videos: [] } }
  const restoreBtn = nodes().find(n => n.type === 'button' && n.props?.class === 'sv-system-reference-restore')
  assert.ok(restoreBtn)
  restoreBtn.props.onClick()
  assert.equal(props.card.excludeBlackVideoReference, undefined)
})

for (const [videoProvider, videoModel, slot] of [['jimeng', 'jimeng-seedance-2.6', 2], ['libtv', 'star-video2.6', 1]] as const)
test(`${videoProvider} 手动视频可从 @ 菜单引用，保存及恢复草稿按上传标识预览，不显示黑屏按钮`, () => {
  const id = '26a8b010-7777-4456-9900-111111111111'
  const video = { name: '走位.mov', url: `/static/uploads/${id}.mov` }
  const binding = { tag: `@视频${slot}`, key: `video:${id}`, name: video.name }
  const delivery: FinalPromptDelivery = {
    source: 'preview', prompt: '参考走位。', images: [], audios: [], missingVoices: [],
    videos: [{ ...video, ...binding, index: slot }],
  }
  const card: preview.PreviewCard = {
    id: 'c4', title: '片段4', summary: '', duration: 12, assetIds: [], referenceVideos: [video],
    shots: [], prompt: delivery.prompt, status: 'draft', version: 1, combat: false,
  }
  const props = vue.reactive({ card, assets: [], tab: 'prompt', finalPrompt: { delivery } as { delivery?: FinalPromptDelivery },
    videoProvider, videoModel })
  function renderEditor() {
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: preview.PreviewCard) { if (event === 'update') props.card = next },
    })
    return flatten(draw({}, []))
  }
  const nodes = renderEditor()
  assert.ok(!nodes.some(node => node.props?.class === 'sv-assets sv-system-references'))
  const field = nodes.find(node => node.type === menu)
  const option = field.props.options.find((o: any) => o.kind === 'video')
  assert.equal(option.group, '参考视频')
  assert.equal(option.previewOnly, false)
  assert.equal(option.value, '视频' + slot)
  const text = `参考@${option.value} 的走位。`
  field.props['onUpdate:modelValue'](text, { value: text }, undefined, option)
  assert.deepEqual({ ...props.card.finalPromptEdit?.references[0] }, binding)
  delete props.finalPrompt.delivery
  const local = renderEditor().find(node => node.type === menu)
  assert.equal(local.props.options.find((o: any) => o.kind === 'video').videoUrl, video.url)
  assert.equal(local.props['resolve-preview-ranges'](text)[0].id, 'final-video-0')
})

test('本段参考素材支持移入浮层预览、点击缩略图看大图/试听以及点击名称或弹窗直达资产详情', async () => {
  const fang: preview.PreviewAsset = { id: 'fang', kind: 'character', name: '方闲_白袍造型', image: '/static/fang.png' }
  const missing: preview.PreviewAsset = { id: 'stone', kind: 'prop', name: '巨石', image: '' }
  const card: preview.PreviewCard = {
    id: 'c3', title: '片段3', summary: '', duration: 6, assetIds: ['fang', 'stone'],
    shots: [], prompt: '动作：@方闲_白袍造型靠近@巨石。', status: 'draft', version: 1, combat: false,
  }
  const detailCalls: string[] = []
  const props = vue.reactive({ card, assets: [fang, missing], tab: 'prompt' as const, promptMode: 'reference-guide' as const })
  const draw = component.default.setup(props, {
    expose() {},
    emit(event: string, payload: any) {
      if (event === 'open-asset-detail') detailCalls.push(String(payload))
    },
  })
  const nodes = () => flatten(draw({}, []))
  // 1. 移入素材主区域触发原图浮层预览，移出关闭
  const mains = nodes().filter(n => n.type === 'div' && n.props?.class === 'sv-reference-main')
  assert.equal(mains.length, 2)
  mains[0].props.onPointerenter({
    pointerType: 'mouse',
    currentTarget: { getBoundingClientRect: () => ({ left: 900, top: 160, bottom: 196 }) },
  })
  assert.ok(nodes().some(n => n.type === 'figure' && n.props?.class === 'sv-binding-candidate-preview'))
  mains[0].props.onPointerleave()
  assert.ok(!nodes().some(n => n.type === 'figure' && n.props?.class === 'sv-binding-candidate-preview'))

  // 2. 点击有图素材的缩略图打开大图弹窗，并可从弹窗点击「查看详情」进入详情
  const fangThumb = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '查看参考图 方闲_白袍造型')
  assert.ok(fangThumb)
  await fangThumb.props.onClick()
  const detailInModal = nodes().find(n => n.type === 'button' && textOf(n).trim() === '查看详情')
  assert.ok(detailInModal)
  detailInModal.props.onClick({})
  assert.deepEqual(detailCalls, ['fang'])

  // 3. 点击名称区域直接进入资产详情
  const fangNameBtn = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '进入资产详情 方闲_白袍造型')
  assert.ok(fangNameBtn)
  fangNameBtn.props.onClick({})
  assert.deepEqual(detailCalls, ['fang', 'fang'])

  // 4. 无图资产点击缩略图也直接进入资产详情，不会无法点击
  const missingThumb = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '进入资产详情 巨石' && n.props?.class === 'sv-reference-thumb')
  assert.ok(missingThumb)
  missingThumb.props.onClick({})
  assert.deepEqual(detailCalls, ['fang', 'fang', 'stone'])
})

test('正文显式 @引用了未生图资产（即使不在本集白名单中），右侧参考素材显示缺图占位且本段检查报缺少参考图，可进详情或移除', () => {
  const street: preview.PreviewAsset = { id: 'street', kind: 'scene', name: '皇城·城门长街-日', image: '/static/street.png' }
  const liu: preview.PreviewAsset = { id: 'liu', kind: 'character', name: '柳清灵', image: '/static/liu.png' }
  const passerby: preview.PreviewAsset = { id: 'passerby', kind: 'character', name: '行人', image: '' }
  const card: preview.PreviewCard = {
    id: 'c4',
    title: '片段4',
    summary: '',
    duration: 8,
    assetIds: ['street', 'liu'],
    shots: [{ id: 's1', duration: 8, camera: '中景', action: '柳清灵走过城门长街，看着行人经过。', dialogue: '', visualAssetIds: ['street', 'liu'] }],
    prompt: '场景：@皇城·城门长街-日。\n动作：@柳清灵 先看着街心走过的 @行人。',
    status: 'draft',
    version: 1,
    combat: false,
    assetPlan: {
      assetIds: ['street', 'liu'],
      imageAssetIds: ['street', 'liu'],
      speakerAssetIds: [],
      audioAssetIds: [],
      openingAssetIds: [],
      shots: [{ shotId: 's1', visualAssetIds: ['street', 'liu'], speakerAssetIds: [], audioAssetIds: [] }],
      issues: [
        { code: 'ASSET_PLAN_MISSING', name: '行人', candidateIds: ['passerby'], message: '请补齐「行人」对应的素材。', usage: 'visual', evidence: [] },
      ],
    },
  }
  const detailCalls: string[] = []
  const props = vue.reactive({
    card,
    assets: [street, liu, passerby],
    episodeAssetIds: ['street', 'liu'],
    tab: 'prompt' as const,
    promptMode: 'reference-guide' as const,
  })
  const draw = component.default.setup(props, {
    expose() {},
    emit(event: string, payload: any) {
      if (event === 'open-asset-detail') detailCalls.push(String(payload))
      if (event === 'update' && payload && typeof payload === 'object' && 'id' in payload) props.card = payload
    },
  })
  const nodes = () => flatten(draw({}, []))

  // 1. 右侧本段参考素材出现「行人」缺图占位，显示「角色 · 缺少参考图」而非「配图」
  const cards = nodes().filter(n => n.type === 'div' && String(n.props?.class ?? '').includes('sv-asset selected'))
  assert.equal(cards.length, 3)
  const passerbyCard = cards.find(n => textOf(n).includes('行人'))
  assert.ok(passerbyCard)
  assert.match(textOf(passerbyCard), /角色 · 缺少参考图/u)
  assert.ok(!textOf(passerbyCard).includes('配图'))

  // 2. 本段检查里合并去重显示「行人」缺少参考图
  const checks = nodes().find(n => n.props?.class === 'sv-segment-checks')
  assert.ok(checks)
  const checkItems = flatten(checks).filter(n => n.type === 'li').map(n => textOf(n).trim())
  assert.deepEqual(checkItems.filter(text => text.includes('行人')), ['「行人」缺少参考图。'])

  // 3. 点击缺图占位卡片可直接进入资产详情
  const detailBtn = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '进入资产详情 行人' && n.props?.class === 'sv-reference-view')
  assert.ok(detailBtn)
  detailBtn.props.onClick({})
  assert.deepEqual(detailCalls, ['passerby'])

  // 4. 点击移除按钮可将无图 @行人 移出本段参考，同时清理正文 @ 并消除缺图占位
  const removeBtn = nodes().find(n => n.type === 'button' && n.props?.['aria-label'] === '移除参考素材 行人')
  assert.ok(removeBtn)
  removeBtn.props.onClick()
  assert.ok(props.card.excludedAssetIds?.includes('passerby'))
  assert.ok(!props.card.prompt.includes('@行人'))
  const cardsAfter = nodes().filter(n => n.type === 'div' && String(n.props?.class ?? '').includes('sv-asset selected'))
  assert.equal(cardsAfter.length, 2)
})

test('手贴分镜按项目全名补齐本集外场景、角色造型、群众、道具和生物，编辑框、右栏和交付一致', () => {
  const assets: preview.PreviewAsset[] = [
    { id: 'gate', name: '云州城门募兵处·外景·日', kind: 'scene', image: '/gate.png' },
    { id: 'camp', name: '云州城外流民窝棚区·外景·日', kind: 'scene', image: '/camp.png' },
    { id: 'armor', name: '苏夜_黑金重甲染血黑披风', kind: 'character', image: '/armor.png' },
    { id: 'shirt', name: '苏夜_破旧单衣', kind: 'character', image: '/shirt.png' },
    { id: 'linen', name: '苏夜_破烂麻衣', kind: 'character', image: '/linen.png' },
    { id: 'brother', name: '苏小弟_破旧薄袄', kind: 'character', image: '/brother.png' },
    { id: 'crowd', name: '流民恶徒两名（群众）', kind: 'character', isCrowd: true, image: '/crowd.png' },
    { id: 'mat', name: '破草席', kind: 'prop', image: '/mat.png' },
    { id: 'fox', name: '白狐', kind: 'creature', image: '/fox.png' },
    { id: 'pole', name: '木桩', kind: 'prop', image: '/pole.png' },
  ]
  const episodeAssetIds = ['gate', 'armor', 'brother']
  const pasted = [
    '分镜1-02-1 | 场次1-02（上） | 24秒 | 云州城外流民窝棚区·外景·日 · 苏夜_破烂麻衣、@苏小弟_破旧薄袄 | 雪泥',
    '场景：云州城外流民窝棚区·外景·日（初冬早雪，木桩，180°主轴线：苏夜_破烂麻衣与@苏小弟_破旧薄袄在画面左侧）',
    '人物：苏夜_破烂麻衣、@苏小弟_破旧薄袄、流民恶徒两名（前景核心严格≤4人，远处虚化）',
    '道具：破草席（破旧，半埋雪中）',
    '【生物】：白狐(雪地里)',
    '【复合运镜】：苏夜_破烂麻衣走近破草席，白狐跳开。苏夜回头。',
    '【台词】：「苏夜_破烂麻衣、白狐、破草席。」',
  ].join('\n')
  const expected = pasted.replace(/云州城外流民窝棚区·外景·日|苏夜_破烂麻衣|破草席|白狐/gu,
    (name, offset) => offset < pasted.indexOf('【台词】') ? '@' + name : name)
    .replace('流民恶徒两名', '@流民恶徒两名（群众）')
  const wanted = ['camp', 'linen', 'brother', 'crowd', 'mat', 'fox']
  for (const mode of ['source', 'inline', 'reference-guide'] as const) {
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: [], shots: [], prompt: '', status: 'draft', version: 1, combat: false }
    const promptMode = mode === 'source' ? 'inline' : mode
    const delivery: FinalPromptDelivery = { source: 'preview', prompt: '旧稿', editableBody: '旧稿',
      images: [], audios: [], missingVoices: [] }
    const props = vue.reactive({ card, assets, episodeAssetIds, tab: 'prompt', promptMode,
      finalPrompt: mode === 'source' ? undefined : { delivery } })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') props.card = next },
    })
    const nodes = () => flatten(draw({}, []))
    const field = () => nodes().find(n => n.type === menu)
    const syncCalls: unknown[][] = []
    field().ref.r.value = { syncDisplay: (...args: unknown[]) => syncCalls.push(args), editingPosition() {}, focusEditor() {} }
    field().props.onFocus()
    field().props['onUpdate:modelValue'](pasted, { selectionStart: pasted.length, selectionEnd: pasted.length, selectionDirection: 'none' })
    assert.equal(field().props['model-value'], expected, mode)
    assert.deepEqual(syncCalls.at(-1), [expected, expected.length, expected.length, 'none'])
    const ranges = field().props['resolve-preview-ranges'](expected) as { start: number; end: number; id: string }[]
    for (const asset of assets.filter(asset => wanted.includes(asset.id))) {
      const tag = '@' + asset.name
      assert.equal(ranges.filter(hit => hit.id === asset.id && expected.slice(hit.start, hit.end) === tag).length,
        expected.split(tag).length - 1, mode + ' 高亮 ' + tag)
    }
    field().props.onCommit(expected, true)
    // 源稿失焦后还会按本镜已绑定的唯一造型展开角色简称。
    if (mode === 'source') assert.equal(props.card.prompt, expected.replace('苏夜回头', '@苏夜_破烂麻衣回头'))
    else assert.equal(props.card.finalPromptEdit?.text, expected)
    const labels = nodes().map(n => n.props?.['aria-label'])
    for (const asset of assets) assert.equal(labels.includes('移除参考素材 ' + asset.name), wanted.includes(asset.id), mode + asset.id)
    const result = deliveryModule.buildScriptVideoDelivery(props.card, assets, { promptMode, episodeAssetIds })
    assert.deepEqual(result.images.map(item => item.id).sort(), [...wanted].sort(), mode)
    assert.ok(result.prompt.includes('「苏夜_破烂麻衣、白狐、破草席。」'))
  }
})

test('同文重贴第1集-第1段的旧稿，在源稿和最终编辑稿中都能找回第31项角色子资产', () => {
  const name = '苏夜_破烂麻衣'
  const assets: preview.PreviewAsset[] = [
    ...Array.from({ length: 28 }, (_, i) => ({ id: 'p' + i, name: '其他道具' + i, kind: 'prop' as const, image: '/p.png' })),
    { id: 'armor', name: '苏夜_黑金重甲染血黑披风', kind: 'character', image: '/armor.png' },
    { id: 'shirt', name: '苏夜_破旧单衣', kind: 'character', assetIdentity: '苏夜｜子资产', image: '/shirt.png' },
    { id: 'linen', name, kind: 'character', assetIdentity: '苏夜｜子资产 2', image: '/linen.png' },
  ]
  const title = '第1集-第1段 | 23秒 | 云州城外流民窝棚区·外景·日 · 苏夜_破烂麻衣、苏小弟 | 雪地'
  const body = Array.from({ length: 27 }, () => '【动作】：苏夜_破烂麻衣抬头。').join('\n')
  for (const mode of ['source', 'direct', 'trailing', 'header'] as const) {
    const original = [title, mode === 'header' ? '【主轴线】：' + name : '人物：' + name + (mode === 'trailing' ? '@' : '') + '、苏小弟', body].join('\n')
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: [], shots: [], prompt: original, status: 'draft', version: 1, combat: false,
      ...(mode !== 'source' && { finalPromptEdit: { text: original, bodyOnly: true as const, references: [] } }) }
    const props = vue.reactive({ card, assets, episodeAssetIds: ['armor'], tab: 'prompt', promptMode: 'inline' })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') props.card = next },
    })
    const field = () => flatten(draw({}, [])).find(n => n.type === menu)
    field().ref.r.value = { syncDisplay() {}, editingPosition() {}, focusEditor() {} }
    field().props.onFocus()
    field().props['onUpdate:modelValue'](original, { selectionStart: original.length, selectionEnd: original.length })
    const expected = original.replace('衣@、', '衣、').replaceAll(name, '@' + name)
    assert.equal(field().props['model-value'], expected, mode)
    field().props.onCommit(expected, true)
    assert.equal((props.card.finalPromptEdit?.text ?? props.card.prompt).split('@' + name).length - 1, 29, mode)
    const delivered = deliveryModule.buildScriptVideoDelivery(props.card, assets, { promptMode: 'inline' })
    assert.deepEqual(delivered.images.map(item => item.id), ['linen'], mode)
  }
})

test('手贴第 2 段旧稿和延后加载的道具自动进入编辑区与参考栏，不改原文、不另发保存', async () => {
  const name = '半块黑糠饼'
  const stake = { id: 'stake', name: '断裂尖木桩', kind: 'prop' as const, image: '/stake.png' }
  const cake = { id: 'cake', name, kind: 'prop' as const, image: '/cake.png' }
  const original = [
    '分镜1-02-2｜场次1-02（下）｜25秒｜云州城外',
    '场景：地上散落半截@断裂尖木桩。',
    '道具：断裂尖木桩、半块黑糠饼、远处云州高大城门',
    '【动作】：半块黑糠饼掉落。手伸向半块黑糠饼。',
  ].join('\n')
  const expected = original.replaceAll(name, '@' + name)
  for (const mode of ['source', 'body', 'preview'] as const) for (const late of [false, true]) {
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: ['stake'], shots: [], prompt: original, status: 'draft', version: 1, combat: false,
      ...(mode === 'body' && { finalPromptEdit: { text: original, bodyOnly: true as const, references: [] } }) }
    const delivery: FinalPromptDelivery = { source: 'preview', prompt: original, editableBody: original,
      images: [], audios: [], missingVoices: [] }
    const props = vue.reactive({ card, assets: late ? [stake] : [stake, cake], episodeAssetIds: ['stake'],
      tab: 'prompt', promptMode: 'inline', finalPrompt: mode === 'preview' ? { delivery } : undefined })
    const updates: any[] = []
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') updates.push(next) },
    })
    const nodes = () => flatten(draw({}, []))
    const field = () => nodes().find(n => n.type === menu)
    const remaps: number[] = []
    field().ref.r.value = {
      remapDisplay(from: string, to: string, move: (pos: number) => number) {
        if (from === original && to === expected) remaps.push(move(original.indexOf('掉落')))
      },
      syncDisplay() {}, editingPosition() {}, focusEditor() {},
    }
    if (late) assert.equal(field().props['model-value'], original)
    field().props.onFocus()
    if (late) {
      props.assets.push(cake)
      await vue.nextTick()
      assert.deepEqual(remaps, [expected.indexOf('掉落')], mode)
    }
    assert.equal(field().props['model-value'], expected, mode)
    assert.ok(nodes().some(node => node.props?.['aria-label'] === '移除参考素材 ' + name), mode)
    field().props.onCommit(expected, true)
    assert.equal(field().props['model-value'], expected, mode)
    assert.equal(card.finalPromptEdit?.text ?? card.prompt, original, mode)
    assert.equal(updates.length, 0, mode)
  }
})

test('粘贴后才加载的道具不打断原稿与最终正文的撤销和重做', async () => {
  const cake: preview.PreviewAsset = { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/cake.png' }
  const original = '道具：半块黑糠饼'
  const marked = '道具：@半块黑糠饼'
  for (const direct of [false, true]) {
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: [], shots: [], prompt: '', status: 'draft', version: 1, combat: false,
      ...(direct && { finalPromptEdit: { text: '', bodyOnly: true as const, references: [] } }) }
    const props = vue.reactive({ card, assets: [] as preview.PreviewAsset[], tab: 'prompt', promptMode: 'inline' })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') props.card = next },
    })
    const field = () => flatten(draw({}, [])).find(n => n.type === menu)
    field().ref.r.value = { syncDisplay() {}, editingPosition() {}, focusEditor() {}, remapDisplay() {} }
    field().props.onFocus()
    field().props['onUpdate:modelValue'](original, { selectionStart: original.length, selectionEnd: original.length })
    await vue.nextTick()
    assert.equal(field().props['model-value'], original)
    props.assets.push(cake)
    await vue.nextTick()
    assert.equal(field().props['model-value'], marked)
    assert.equal(field().props.onHistory('undo'), true)
    assert.equal(field().props['model-value'], '')
    assert.equal(field().props.onHistory('redo'), true)
    assert.equal(field().props['model-value'], marked)
  }
})

test('手写分镜主动删除清单中最后一个 @ 后重开不补回，重新输入 @ 后恢复', () => {
  const examples: [string, preview.PreviewAsset][] = [
    ['人物', { id: 'linen', name: '苏夜_破烂麻衣', kind: 'character', assetIdentity: '苏夜｜子资产 2', image: '/linen.png' }],
    ['道具', { id: 'cake', name: '半块黑糠饼', kind: 'prop', image: '/cake.png' }],
    ['人物', { id: 'crowd', name: '流民（群众）', kind: 'character', isCrowd: true, image: '/crowd.png' }],
    ['场景', { id: 'gate', name: '城门·外景·日', kind: 'scene', image: '/gate.png' }],
    ['生物', { id: 'fox', name: '雪原白狐', kind: 'creature', image: '/fox.png' }],
    ['音频', { id: 'wind', name: '寒风实录', kind: 'audio', image: '', voiceAudio: { name: '寒风.wav', url: '/wind.wav' } }],
  ]
  for (const [kind, asset] of examples) for (const direct of [false, true]) {
    const assets = [asset]
    const text = kind + '：' + asset.name
    const marked = kind + '：@' + asset.name
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: [], shots: [], prompt: direct ? text : marked, status: 'draft', version: 1, combat: false,
      ...(direct && { finalPromptEdit: { text: marked, bodyOnly: true as const, references: [] } }) }
    const props = vue.reactive({ card, assets, tab: 'prompt', promptMode: 'inline' })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') props.card = next },
    })
    const field = () => flatten(draw({}, [])).find(n => n.type === menu)
    field().ref.r.value = { syncDisplay() {}, editingPosition() {}, focusEditor() {} }
    field().props.onFocus()
    field().props['onUpdate:modelValue'](text, { selectionStart: 3, selectionEnd: 3 })
    field().props.onCommit(text, true)
    assert.equal(props.card.finalPromptEdit?.text ?? props.card.prompt, text)
    assert.ok(props.card.excludedAssetIds?.includes(asset.id), asset.name)
    assert.equal(deliveryModule.recoverManualAssetReferences(props.card, assets), undefined, direct ? '编辑稿' : '原稿')
    field().props.onFocus()
    field().props['onUpdate:modelValue'](marked, { selectionStart: 4, selectionEnd: 4 })
    field().props.onCommit(marked, true)
    assert.ok(!props.card.excludedAssetIds?.includes(asset.id), asset.name)
    const delivered = deliveryModule.buildScriptVideoDelivery(props.card, assets)
    const ids = asset.kind === 'audio' ? delivered.voices.map(item => item.asset.id) : delivered.images.map(item => item.id)
    assert.deepEqual(ids, [asset.id])
    // 整段粘贴原文只差一个 @ 时不能被当成用户删除引用。
    field().props.onFocus()
    const beforePaste = field().props['model-value']
    field().props['onUpdate:modelValue'](text, { selectionStart: text.length, selectionEnd: text.length },
      { selectionStart: 0, selectionEnd: beforePaste.length })
    assert.equal(field().props['model-value'], beforePaste, asset.name)
  }
})

test('清单匹配保留名称括号、嵌套说明、全角符号和唯一别名，已有 @ 和长名不重复标注', () => {
  const assets: preview.PreviewAsset[] = [
    { id: 'lane', name: '北街·外景·夜', kind: 'scene', image: '/night.png' },
    { id: 'day', name: '北街·外景·日', kind: 'scene', image: '/day.png' },
    { id: 'fox', name: '白狐（幼年）', kind: 'creature', image: '/fox.png' },
    { id: 'fox2', name: '白狐', kind: 'creature', image: '/adult.png' },
    { id: 'lead', name: '苏夜_破烂麻衣', kind: 'character', image: '/linen.png' },
    { id: 'mat', name: '破草席', aliases: ['旧草席'], kind: 'prop', image: '/mat.png' },
    { id: 'tea', name: '茶盏', kind: 'prop', image: '/tea.png' },
    { id: 'snow', name: '雪花', kind: 'prop', image: '/snow.png' },
  ]
  const text = [
    '- **背景**: 北街·外景·夜（风雪（远景），雪花，路人）',
    '【角色】：苏夜－破烂麻衣（左侧）',
    '生物: 白狐(幼年)（躲在街角）',
    '道具：旧草席、@茶盏、破草席',
    '【动作】：苏夜_破烂麻衣端起茶盏，走过破草席。白狐藏在北街·外景·日的画里。',
    '【台词】：「苏夜_破烂麻衣，旧草席和茶盏。」',
  ].join('\r\n')
  const card = { prompt: '', assetIds: [], duration: 5, shots: [], manuallyAdded: true as const }
  const hits = deliveryModule.repeatedScriptVideoImageMentions(text, card, assets, { episodeAssetIds: [] }, true)
  assert.deepEqual(hits.map(hit => [text.slice(hit.start, hit.end), hit.id]), [
    ['北街·外景·夜', 'lane'], ['苏夜－破烂麻衣', 'lead'], ['白狐(幼年)', 'fox'], ['旧草席', 'mat'],
    ['破草席', 'mat'], ['苏夜_破烂麻衣', 'lead'], ['茶盏', 'tea'], ['破草席', 'mat'],
  ])
})

test('清单匹配支持只有首行列明场景与造型的长分镜，反复编辑不重复加 @，不从故事梗概取素材', () => {
  const assets: preview.PreviewAsset[] = [
    { id: 'camp', name: '云州城外流民窝棚区·外景·日', kind: 'scene', image: '/camp.png' },
    { id: 'lead', name: '苏夜_破烂麻衣', kind: 'character', image: '/linen.png' },
    { id: 'other', name: '苏夜_黑甲', kind: 'character', image: '/armor.png' },
    { id: 'mat', name: '破草席', kind: 'prop', image: '/mat.png' },
  ]
  const text = [
    '分镜1-02-1｜场次1-02（上）｜24秒｜云州城外流民窝棚区_外景_日 · 苏夜_破烂麻衣｜破草席',
    ...Array.from({ length: 3 }, () => '【复合运镜】：云州城外流民窝棚区·外景·日。'),
    ...Array.from({ length: 35 }, () => '【动作】：苏夜_破烂麻衣抬头。' + '寒风吹过。'.repeat(55)),
  ].join('\n')
  const card = { prompt: '', assetIds: [], duration: 5, shots: [], manuallyAdded: true as const }
  const hits = deliveryModule.repeatedScriptVideoImageMentions(text, card, assets, { episodeAssetIds: ['other'] }, true)
  assert.equal(hits.filter(hit => hit.id === 'camp').length, 4)
  assert.equal(hits.filter(hit => hit.id === 'lead').length, 36)
  assert.equal(hits.length, 40)
  const saved = hits.reduceRight((body, hit) => body.slice(0, hit.start) + '@' + hit.name + body.slice(hit.end), text)
  assert.deepEqual(deliveryModule.repeatedScriptVideoImageMentions(saved, card, assets, {}, true), [])
  const delivered = deliveryModule.buildScriptVideoDelivery({ ...card, prompt: saved }, assets, { promptMode: 'inline' })
  assert.deepEqual(delivered.images.map(item => item.id).sort(), ['camp', 'lead'])
})

test('清单匹配不猜重名和短名，不恢复排除项、不误绑上传图、音频、旁白和括号中的词', () => {
  const assets: preview.PreviewAsset[] = [
    { id: 'one', name: '木剑', kind: 'prop', image: '/one.png' },
    { id: 'two', name: '木剑', kind: 'prop', image: '/two.png' },
    { id: 'minus', name: '破草席', kind: 'prop', image: '/minus.png' },
    { id: 'audio', name: '风声', kind: 'audio', image: '' },
    { id: 'upload', name: '截图', kind: 'prop', image: '/upload.png', requiresPromptMention: true },
    { id: 'a', name: '苏夜_黑甲', aliases: ['将军', '苏夜'], kind: 'character', image: '/a.png' },
    { id: 'b', name: '苏夜_麻衣', aliases: ['将军'], kind: 'character', image: '/b.png' },
    { id: 'note', name: '木门', kind: 'prop', image: '/note.png' },
    { id: 'gate', name: '城门·外景·日', kind: 'scene', image: '/gate.png' },
    { id: 'base', name: '城门', kind: 'scene', image: '/base.png' },
  ]
  const text = [
    '人物：苏夜、将军、苏夜_铁甲、木门',
    '场景：城门·外景·夜、城门（夜）',
    '道具：木剑、截图、风声、破草席、泥雪（远景、木门、暗处）',
    '【旁白】：「苏夜_麻衣就在城门·外景·日。」',
    '有人经过木门。',
  ].join('\n')
  const card = { prompt: '', assetIds: [], excludedAssetIds: ['minus'], duration: 5, shots: [], manuallyAdded: true as const }
  assert.deepEqual(deliveryModule.repeatedScriptVideoImageMentions(text, card, assets, { episodeAssetIds: ['one'] }, true), [])
})

test('粘贴、编辑自动补全同段道具 @，光标和撤销正确，不改台词、长名或未引用素材', async () => {
  const prop: preview.PreviewAsset = { id: 'cake', name: '半块黑糖饼', kind: 'prop', image: '/static/cake.png' }
  const assets = [prop, { ...prop, id: 'bag', name: '半块黑糖饼包装' }, { ...prop, id: 'mat', name: '破草席' }]
  const body = [
    '场景：泥雪路面',
    '道具：@半块黑糖饼、泥雪',
    '',
    '【环境反馈】：半块黑糖饼剧烈晃动。',
    '【台词】：「半块黑糖饼，别掉！」',
    '[镜头5] 11.4–14.4s',
    '【复合运镜】：贴雪跟拍脱手滚落的半块黑糖饼停在泥雪间。',
    '破草席旁是半块黑糖饼包装。',
  ].join('\n')
  for (const mode of ['source', 'reference-guide', 'inline'] as const) {
    const card: preview.PreviewCard = { id: 'manual', title: '新的片段', summary: '', duration: 5, manuallyAdded: true,
      assetIds: ['cake'], shots: [], prompt: body, status: 'draft', version: 1, combat: false }
    const promptMode = mode === 'source' ? 'inline' : mode
    const generated = deliveryModule.buildScriptVideoDelivery(card, assets, { promptMode })
    assert.deepEqual(generated.images.map(a => a.id), ['cake'])
    if (promptMode === 'inline') assert.equal(generated.prompt.match(/@图片1半块黑糖饼/g)?.length, 3)
    const delivery: FinalPromptDelivery = { source: 'preview', prompt: generated.prompt, editableBody: generated.editableBody,
      images: [{ index: 1, key: 'image:cake', tag: '@图片1', name: prop.name, url: prop.image }], audios: [], missingVoices: [] }
    const props = vue.reactive({ card, assets, tab: 'prompt', promptMode, finalPrompt: mode === 'source' ? undefined : { delivery } })
    const draw = component.default.setup(props, {
      expose() {},
      emit(event: string, next: any) { if (event === 'update') props.card = next },
    })
    const nodes = () => flatten(draw({}, []))
    const field = () => nodes().find(n => n.type === menu)
    assert.equal(field().props['model-value'], body)
    const hits = Array.from(field().props['resolve-preview-ranges'](body) as { start: number; end: number; id: string }[])
    assert.deepEqual(hits.filter(hit => hit.id === prop.id).map(hit => body.slice(hit.start, hit.end)),
      ['@半块黑糖饼', '半块黑糖饼', '半块黑糖饼'], mode)
    assert.equal(props.card.prompt, body)
    assert.ok(!nodes().some(n => n.type === 'button' && textOf(n).includes('补全 @')))
    const original = mode === 'source' ? '' : body
    if (mode === 'source') props.card = { ...card, prompt: '', assetIds: [] }
    const syncCalls: unknown[][] = []
    field().ref.r.value = { syncDisplay: (...args: unknown[]) => syncCalls.push(args), editingPosition() {}, focusEditor() {} }
    field().props.onFocus()
    const pasted = mode === 'source' ? body.replace('@半块黑糖饼', '半块黑糖饼')
      : mode === 'inline' ? body.replace('剧烈', '轻轻') : body + '半块黑糖饼静止。'
    const caret = mode === 'inline' ? pasted.indexOf('轻轻') + 2 : pasted.length
    field().props['onUpdate:modelValue'](pasted, { selectionStart: caret, selectionEnd: caret, selectionDirection: 'none' })
    const expected = pasted.replace(/(?<!@)半块黑糖饼(?=、|剧烈|轻轻|停在|静止)/gu, '@半块黑糖饼')
    assert.equal(field().props['model-value'], expected)
    const moved = mode === 'inline' ? expected.indexOf('轻轻') + 2 : expected.length
    assert.deepEqual(syncCalls.at(-1), [expected, moved, moved, 'none'])
    assert.equal(mode === 'source' ? props.card.prompt : props.card.finalPromptEdit?.text, expected)
    const after = deliveryModule.buildScriptVideoDelivery(props.card, assets, { promptMode })
    assert.deepEqual(after.images.map(a => a.id), ['cake'])
    assert.equal(after.prompt, deliveryModule.buildScriptVideoDelivery({ ...card, prompt: expected, finalPromptEdit: undefined }, assets, { promptMode }).prompt)
    await nodes().find(n => n.type === 'button' && textOf(n) === '撤销').props.onClick()
    assert.equal(field().props['model-value'], original)
    // 单独去掉一个同名引用后，编辑别处再失焦也不应补回这个 @。
    field().props['onUpdate:modelValue'](expected, { selectionStart: expected.length, selectionEnd: expected.length })
    const removed = expected.replace('@半块黑糖饼停在', '半块黑糖饼停在')
    const position = removed.indexOf('半块黑糖饼停在')
    field().props['onUpdate:modelValue'](removed, { selectionStart: position, selectionEnd: position })
    assert.equal(field().props['model-value'], removed)
    const longer = removed.replace('泥雪路面', '积满泥雪的路面')
    field().props['onUpdate:modelValue'](longer, { selectionStart: 10, selectionEnd: 10 })
    assert.equal(field().props['model-value'], longer)
    const more = longer + '半块黑糖饼落地。'
    const saved = more.replace('半块黑糖饼落地', '@半块黑糖饼落地')
    field().props['onUpdate:modelValue'](more, { selectionStart: more.length, selectionEnd: more.length })
    assert.equal(field().props['model-value'], saved)
    field().props.onCommit(saved, true)
    assert.equal(mode === 'source' ? props.card.prompt : props.card.finalPromptEdit?.text, saved)
  }
})

test('编辑区删除资产名前的 @ 后不会自动补回 @ 或强制跳光标，且同步移出右侧参考素材', () => {
  const gate: preview.PreviewAsset = { id: 'gate', kind: 'scene', name: '洞门', image: '/static/gate.png' }
  const card: preview.PreviewCard = {
    id: 'c5',
    title: '片段5',
    summary: '',
    duration: 6,
    assetIds: ['gate'],
    shots: [{ id: 's1', duration: 6, camera: '中景', action: '红裙女子在洞门上空踏空回眸。', dialogue: '', visualAssetIds: ['gate'] }],
    prompt: '动作：红裙女子在@洞门上空踏空回眸。',
    status: 'draft',
    version: 1,
    combat: false,
  }
  const props = vue.reactive({ card, assets: [gate], tab: 'prompt' as const, promptMode: 'reference-guide' as const })
  const draw = component.default.setup(props, {
    expose() {},
    emit(event: string, payload: any) {
      if (event === 'update' && payload && typeof payload === 'object' && 'id' in payload) props.card = payload
    },
  })
  const nodes = () => flatten(draw({}, []))
  const field = () => nodes().find(n => n.type === menu)
  const syncCalls: unknown[] = []
  field().ref.r.value = { syncDisplay: (...args: unknown[]) => syncCalls.push(args) }

  // 模拟用户把光标放在 @ 后按 Backspace 删掉 @，文本变为「动作：红裙女子在洞门上空踏空回眸。」
  field().props['onUpdate:modelValue'](
    '动作：红裙女子在洞门上空踏空回眸。',
    { selectionStart: 8, selectionEnd: 8, selectionDirection: 'none' },
  )
  assert.equal(field().props['model-value'], '动作：红裙女子在洞门上空踏空回眸。')
  assert.equal(syncCalls.length, 0)
  const cards = nodes().filter(n => n.type === 'div' && String(n.props?.class ?? '').includes('sv-asset selected'))
  assert.equal(cards.length, 0)
})

test('直编模式编辑区高亮资产确认别名 @别名 并映射至主资产，且跳过跨资产重名歧义别名', () => {
  const dungeonNight: preview.PreviewAsset = {
    id: 'dungeon-night',
    kind: 'scene',
    name: '地牢最里间牢房_室内_夜',
    aliases: ['地牢最里间牢房_室内_白天', '重名地牢'],
    image: '/static/dungeon-night.png',
  }
  const otherScene: preview.PreviewAsset = {
    id: 'other-scene',
    kind: 'scene',
    name: '偏殿_室内_夜',
    aliases: ['重名地牢'],
    image: '/static/other-scene.png',
  }
  const hero: preview.PreviewAsset = {
    id: 'hero',
    kind: 'character',
    name: '十七_黑色夜行衣_重伤血迹',
    image: '/static/hero.png',
  }
  const editableBody = '场景：@地牢最里间牢房_室内_白天\n人物：@十七_黑色夜行衣_重伤血迹\n模糊：@重名地牢'
  const delivery: FinalPromptDelivery = {
    source: 'preview',
    prompt: '@图片1 地牢最里间牢房_室内_夜（场景布局），@图片2 十七_黑色夜行衣_重伤血迹（人物造型）\n\n场景：@图片1地牢最里间牢房_室内_白天\n人物：@图片2十七_黑色夜行衣_重伤血迹\n模糊：@重名地牢',
    editableBody,
    images: [
      { index: 1, tag: '@图片1', key: 'image:dungeon-night', name: '地牢最里间牢房_室内_夜', url: dungeonNight.image },
      { index: 2, tag: '@图片2', key: 'image:hero', name: '十七_黑色夜行衣_重伤血迹', url: hero.image },
    ],
    audios: [],
    missingVoices: [],
  }
  const card: preview.PreviewCard = {
    id: 'c-alias',
    title: '别名片段',
    summary: '',
    duration: 28,
    assetIds: ['dungeon-night', 'hero'],
    shots: [],
    prompt: editableBody,
    status: 'draft',
    version: 1,
    combat: false,
  }
  const props = vue.reactive({
    card,
    assets: [dungeonNight, otherScene, hero],
    tab: 'prompt' as const,
    finalPrompt: { delivery },
    promptMode: 'inline' as const,
  })
  const draw = component.default.setup(props, { expose() {}, emit() {} })
  const nodes = () => flatten(draw({}, []))
  const field = nodes().find(n => n.type === menu)
  const ranges = field.props['resolve-preview-ranges'](editableBody) as Array<{ id: string; start: number; end: number }>

  const matchedTokens = Array.from(ranges, r => [editableBody.slice(r.start, r.end), r.id])
  assert.deepEqual(matchedTokens, [
    ['@地牢最里间牢房_室内_白天', 'dungeon-night'],
    ['@十七_黑色夜行衣_重伤血迹', 'hero'],
  ])
  // option 列表应把 aliases 透传给 MentionTextarea，支持输入别名搜索
  const dungeonOpt = (field.props.options as Array<{ id: string; aliases?: string[] }>).find(o => o.id === 'dungeon-night')
  assert.deepEqual(Array.from(dungeonOpt?.aliases ?? []), ['地牢最里间牢房_室内_白天', '重名地牢'])
})
