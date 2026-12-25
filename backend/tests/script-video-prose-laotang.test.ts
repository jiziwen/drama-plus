import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildScriptVideoDelivery,
  getScriptVideoMaterialUse,
  getScriptVideoVoiceInputs,
  type ScriptVideoDeliveryAsset,
  type ScriptVideoDeliveryCard,
} from '../src/services/script-video-delivery.js'
import {
  assertScriptVideoCards,
  hasInvalidScriptVideoTimeline,
} from '../src/services/script-video-types.js'
import { promptHasTailPanoramicBlocking } from '../src/services/script-video-tail-blocking.js'
import { formatJimengScriptPrompt } from '../src/services/jimeng-reference-labels.js'

const ep20Assets: ScriptVideoDeliveryAsset[] = [
  { id: 'scene-yard', name: '青溪镇青瓦小院_室外_白天', kind: 'scene', image: '/static/yard.jpg' },
  { id: 'scene-kitchen', name: '青溪镇小院厨房_室内_白天', kind: 'scene', image: '/static/kitchen.jpg' },
  { id: 'scene-room', name: '青溪镇小院东厢房_室内_白天', kind: 'scene', image: '/static/room.jpg' },
  {
    id: 'anyu',
    name: '安渔_青溪素雅襦裙',
    kind: 'character',
    image: '/static/anyu.jpg',
    voiceMode: 'reference',
    voiceAudio: { url: '/static/anyu.mp3', name: '视频+19_提取人声_修剪.mp3' },
  },
  {
    id: 'shiqi-short',
    name: '十七_夏日短打_半敞湿衫',
    kind: 'character',
    image: '/static/shiqi-short.jpg',
    voiceMode: 'reference',
    voiceAudio: { url: '/static/shiqi.mp3', name: '12月22日(2).mp3' },
  },
  {
    id: 'shiqi-robe',
    name: '十七_玄黑广袖敞怀新衫',
    kind: 'character',
    image: '/static/shiqi-robe.jpg',
    voiceMode: 'reference',
    voiceAudio: { url: '/static/shiqi.mp3', name: '12月22日(2).mp3' },
  },
  { id: 'cola', name: '小黑狗可乐_幼犬', kind: 'creature', image: '/static/cola.jpg' },
  { id: 'cloth', name: '细葛布', kind: 'prop', image: '/static/cloth.jpg' },
  { id: 'tape', name: '软尺', kind: 'prop', image: '/static/tape.jpg' },
  { id: 'big-melon', name: '大西瓜', kind: 'prop', image: '/static/big-melon.jpg' },
  { id: 'knife', name: '菜刀', kind: 'prop', image: '/static/knife.jpg' },
  { id: 'tray', name: '木盘', kind: 'prop', image: '/static/tray.jpg' },
  { id: 'axe', name: '十七的柴斧', kind: 'prop', image: '/static/axe.jpg' },
  { id: 'bucket', name: '木桶', kind: 'prop', image: '/static/bucket.jpg' },
  { id: 'towel', name: '布巾', kind: 'prop', image: '/static/towel.jpg' },
  { id: 'melon', name: '西瓜', kind: 'prop', image: '/static/melon.jpg' },
]

const jimengOptions = { provider: 'jimeng', model: 'jimeng-seedance-2.5' }

function makeLaoTangCard(prompt: string, assetIds: string[], duration = 30): ScriptVideoDeliveryCard {
  return {
    prompt,
    duration,
    assetIds,
    preservePromptFormat: true,
    shots: [{ duration, camera: '—', action: prompt, dialogue: '' }],
  }
}

test('老唐第20集全部6段纯阶段分镜在两种模式下精准绑定男女主对白与OS音频，且不误绑小狗或拟声词', () => {
  const seg1Prompt = [
    '场景：@青溪镇青瓦小院_室外_白天 、@青溪镇小院厨房_室内_白天',
    '人物：@安渔_青溪素雅襦裙',
    '道具：@细葛布 、@软尺 、@大西瓜 、@菜刀 、@木盘 、@小黑狗可乐_幼犬',
    '剧情承接：@安渔_青溪素雅襦裙 正坐在石榴树浓荫下准备用 @细葛布 裁衣。',
    '',
    '第一阶段：',
    '端坐在右后墙角石榴树荫下手工长方桌左侧小矮凳上的 @安渔_青溪素雅襦裙 眉眼弯弯，揉了揉 @小黑狗可乐_幼犬 温热的脑袋。',
    '',
    '第二阶段：',
    '@安渔_青溪素雅襦裙 收回手低头看向 @细葛布 ，右手捏着 @软尺 无奈叹气，微偏过头俏皮自语：“哎，做发簪我手艺一绝，还是等晏清回来亲自量吧。”',
    '',
    '第四阶段：',
    '阴凉的 @青溪镇小院厨房_室内_白天 案板桌前，@安渔_青溪素雅襦裙 拎起 @菜刀 “咔嚓”一刀切开 @大西瓜 码进 @木盘 ，转身递瓜皮给摇尾的 @小黑狗可乐_幼犬 。',
    '',
    '29.5–30.0秒｜站位俯视：第29.5秒硬切至 @青溪镇小院厨房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  const seg2Prompt = [
    '场景：@青溪镇青瓦小院_室外_白天 、@青溪镇小院东厢房_室内_白天',
    '人物：@十七_夏日短打_半敞湿衫 、@十七_玄黑广袖敞怀新衫',
    '道具：@十七的柴斧 、@木桶 、@布巾 、@小黑狗可乐_幼犬',
    '',
    '第一阶段：',
    '@十七_夏日短打_半敞湿衫 握着 @十七的柴斧 劈柴。',
    '',
    '第二阶段：',
    '他提着 @木桶 迈步走向东厢房，趴在树荫下啃瓜皮的 @小黑狗可乐_幼犬 摇了摇尾巴。',
    '',
    '第三阶段：',
    '@十七_夏日短打_半敞湿衫 将 @木桶 搁在木架旁，取过 @布巾 拧干。他偏首闻了闻肩头汗气，双唇紧闭不开口说话，由温润极尽温柔轻缓的内心旁白呈现：“一身汗味太重，可不能熏着阿渔……”',
    '',
    '第四阶段：',
    '他擦净身子换上纯玄黑广袖新衫（切换为 @十七_玄黑广袖敞怀新衫 ）。',
    '',
    '29.5–30.0秒｜站位俯视：【承接上镜末态】第29.5秒硬切至 @青溪镇小院东厢房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  const seg3Prompt = [
    '场景：@青溪镇小院东厢房_室内_白天',
    '人物：@安渔_青溪素雅襦裙 、@十七_玄黑广袖敞怀新衫',
    '道具：@木盘 、@西瓜',
    '',
    '第一阶段：',
    '“吱呀”一声轻响，@安渔_青溪素雅襦裙 端着盛满 @西瓜 的 @木盘 轻快迈进门来，脆声唤道：“晏清，西瓜冰好了，快来吃两块解解暑——”尾音未落脚尖绊门槛前扑。正背对房门刚匆忙拢回半边衣襟的 @十七_玄黑广袖敞怀新衫 猛地旋身跨步，右臂揽住 @安渔_青溪素雅襦裙 纤细的腰际带入怀中，左手托稳 @木盘 搁上圆木桌。他紧张垂眸确认她无恙，嗓音温润轻缓带着一丝后怕：“小心。”',
    '',
    '第二阶段：',
    '@十七_玄黑广袖敞怀新衫 敞怀衣襟滑落臂弯。@安渔_青溪素雅襦裙 彻底怔在当场，白皙两颊浮起自然薄红，双唇紧闭不开口说话，由心跳微乱、羞窘的内心旁白呈现：“老天爷啊，我母胎solo这么久，哪经得起这种考验啊！”',
    '',
    '第四阶段：',
    '指尖触及旧疤的瞬间，@十七_玄黑广袖敞怀新衫 浑身剧烈一震。此时他双唇紧闭不开口说话，由极尽温柔轻缓、气息微乱的内心旁白呈现：“阿渔的手好凉……碰过的地方却像着了火，叫我动都不敢动。”他艰难压下呼吸，轻颤低唤：“阿、阿渔……”',
    '',
    '29.5–30.0秒｜站位俯视：【承接上镜末态】第29.5秒硬切至 @青溪镇小院东厢房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  const seg4Prompt = [
    '场景：@青溪镇小院东厢房_室内_白天',
    '人物：@安渔_青溪素雅襦裙 、@十七_玄黑广袖敞怀新衫',
    '道具：@木盘 、@西瓜',
    '剧情承接：@十七_玄黑广袖敞怀新衫 刚颤声低唤出“阿、阿渔……”，屋里气息让两人心跳失衡。',
    '',
    '第一阶段：',
    '听见他温润低唤，@安渔_青溪素雅襦裙 贴在 @十七_玄黑广袖敞怀新衫 胸口的指尖微缩。她双唇紧闭不开口说话，由心动羞怯的内心旁白呈现：“这个人长得这么好看，一逗就害羞。”',
    '',
    '第三阶段：',
    '@十七_玄黑广袖敞怀新衫 收紧双臂扣住 @安渔_青溪素雅襦裙 纤腰回吻。@十七_玄黑广袖敞怀新衫 紧蹙双眉，双唇相贴间未开口说话，由极尽温柔轻缓却透着隐忍失控边缘的内心旁白呈现：“不行……阿渔太软了，再这样下去，我真的会控制不住自己……”',
    '',
    '第四阶段：',
    '千钧一发之际，@十七_玄黑广袖敞怀新衫 猛地偏头撤离。他轻喘着热气，握住 @安渔_青溪素雅襦裙 搭在自己肩头的双手推开半寸安全距离。咫尺之间，他紧抿薄唇垂眸避开她湿润视线，温润却绷得极紧的嗓音轻颤落下钩子：“阿渔，不可。”@安渔_青溪素雅襦裙 错愕愣住。',
    '',
    '29.5–30.0秒｜站位俯视：【承接上镜末态】第29.5秒硬切至 @青溪镇小院东厢房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  const seg5Prompt = [
    '场景：@青溪镇小院东厢房_室内_白天',
    '人物：@十七_玄黑广袖敞怀新衫 、@安渔_青溪素雅襦裙',
    '道具：@木盘 、@西瓜',
    '剧情承接：@十七_玄黑广袖敞怀新衫 刚绷紧嗓音说出“阿渔，不可”。',
    '',
    '第一阶段：',
    '@安渔_青溪素雅襦裙 愣愣眨了眨水润杏眼，软着声音轻声发问：“啊？为什么呀？你不喜欢我亲你吗？”',
    '',
    '第二阶段：',
    '听见她的误解，@十七_玄黑广袖敞怀新衫 急得立刻抬头。撞入 @安渔_青溪素雅襦裙 眼底的是一双泛红微湿的黑眸。他喉结轻滚，脱口急辩：“不是！我……我很喜欢。可是，阿渔，我们还没有成亲。”',
    '',
    '第三阶段：',
    '@十七_玄黑广袖敞怀新衫 慌乱拢衣把衣扣系歪一颗。他双唇紧闭不开口说话，由极尽温柔轻缓的内心旁白流淌：“我生在死士营，绝不能轻薄委屈了心爱的姑娘。”',
    '',
    '第四阶段：',
    '@十七_玄黑广袖敞怀新衫 一边平复呼吸，一边小心翼翼抬起泛红眼尾偷瞧着 @安渔_青溪素雅襦裙 的神色，生怕惹她失落难过，嗓音轻软又满是忐忑：“阿渔，等、等以后……”半步之外的 @安渔_青溪素雅襦裙 弯起笑弧。',
    '',
    '29.5–30.0秒｜站位俯视：【承接上镜末态】第29.5秒硬切至 @青溪镇小院东厢房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  const seg6Prompt = [
    '场景：@青溪镇小院东厢房_室内_白天',
    '人物：@安渔_青溪素雅襦裙 、@十七_玄黑广袖敞怀新衫',
    '道具：@木盘 、@西瓜 、@小黑狗可乐_幼犬',
    '剧情承接：@十七_玄黑广袖敞怀新衫 刚忐忑低唤“阿渔，等、等以后……”。',
    '',
    '第一阶段：',
    '@安渔_青溪素雅襦裙 凝望着眼前呼吸犹自未平、连衣扣都系歪一颗却仍拼尽全力把朴素尊重捧给自己的 @十七_玄黑广袖敞怀新衫 ，双唇微抿未开口说话，由满心酸软甜蜜的内心旁白呈现：“古代人竟然真的这么纯情啊！想欺负。”她忍不住“噗嗤”一声轻笑出来。在 @十七_玄黑广袖敞怀新衫 紧张茫然的注视下，她笑意盈盈勾住他手指晃了晃，脆甜笃定地一拍板：“既然没成亲就不可以，那——我们就成亲吧！”',
    '',
    '第二阶段：',
    '@十七_玄黑广袖敞怀新衫 定格在原地，温润嗓音无法抑制地发抖：“阿渔，你……说什么？”看着他傻乎乎又虔诚动容的模样，@安渔_青溪素雅襦裙 踮起脚尖轻咬他泛红耳垂，一字一句落进他耳畔：“我说，咱们挑个好日子，咱们成亲！晏清，你愿意娶我吗？”',
    '',
    '第三阶段：',
    '半晌，高大硬朗的 @十七_玄黑广袖敞怀新衫 眼眶微湿，此时他双唇紧闭不开口说话，由极尽温柔轻缓、彻底破防的内心旁白呈现：“从黑暗死牢里无名无姓的兵器，到如今拥有姓名、拥有家，阿渔，这辈子我拿命护你。”下一刻，他再无半分克制迟疑，猛地张开结实有力的双臂，将眼前笑意明亮的 @安渔_青溪素雅襦裙 重新狠狠拥进温热宽阔的怀中，用哽咽嗓音坚定应诺：“愿意……我愿意！”',
    '',
    '第四阶段：',
    '门外 @小黑狗可乐_幼犬 凑到门缝边欢快地“汪汪”叫了两声。埋在他温热宽阔怀里的 @安渔_青溪素雅襦裙 忍不住“噗嗤”轻笑出声；环抱着她的 @十七_玄黑广袖敞怀新衫 微微垂眸明朗柔笑。',
    '',
    '29.5–30.0秒｜站位俯视：【承接上镜末态】第29.5秒硬切至 @青溪镇小院东厢房_室内_白天 正上方，90°垂直俯拍。',
  ].join('\n')

  // Seg 1: 安渔 only
  const card1 = makeLaoTangCard(seg1Prompt, ['scene-yard', 'scene-kitchen', 'anyu', 'cloth', 'tape', 'big-melon', 'knife', 'tray', 'cola'])
  const g1 = buildScriptVideoDelivery(card1, ep20Assets, { ...jimengOptions, promptMode: 'reference-guide' })
  const i1 = buildScriptVideoDelivery(card1, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(g1.voices.map(v => v.asset.id), ['anyu'])
  assert.deepEqual(i1.voices.map(v => v.asset.id), ['anyu'])
  assert.deepEqual(g1.missingVoices, [])
  assert.match(g1.prompt, /@音频1 是 安渔_青溪素雅襦裙 的配音音色参考/u)
  assert.match(i1.prompt, /俏皮自语（音色参考@音频1）：“哎，做发簪我手艺一绝/u)
  assert.doesNotMatch(i1.prompt, /音色参考@音频\d+）“咔嚓”/u)
  assert.equal(hasInvalidScriptVideoTimeline(seg1Prompt, 30), false)
  assert.equal(promptHasTailPanoramicBlocking(seg1Prompt), true)

  // Seg 2: 十七 OS only (no duplicate voice despite costume switch)
  const card2 = makeLaoTangCard(seg2Prompt, ['scene-yard', 'scene-room', 'shiqi-short', 'shiqi-robe', 'axe', 'bucket', 'towel', 'cola'])
  const g2 = buildScriptVideoDelivery(card2, ep20Assets, { ...jimengOptions, promptMode: 'reference-guide' })
  const i2 = buildScriptVideoDelivery(card2, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(g2.voices.map(v => v.asset.id), ['shiqi-short'])
  assert.deepEqual(i2.voices.map(v => v.asset.id), ['shiqi-short'])
  assert.match(g2.prompt, /@音频1 是 十七_夏日短打_半敞湿衫 的配音音色参考/u)
  assert.match(i2.prompt, /由温润极尽温柔轻缓的内心旁白呈现（音色参考@音频1）：“一身汗味太重/u)
  assert.equal(hasInvalidScriptVideoTimeline(seg2Prompt, 30), false)

  // Seg 3: 安渔 (@音频1) + 十七 (@音频2) — all 5 lines accurately attributed
  const card3 = makeLaoTangCard(seg3Prompt, ['scene-room', 'anyu', 'shiqi-robe', 'tray', 'melon'])
  const g3 = buildScriptVideoDelivery(card3, ep20Assets, { ...jimengOptions, promptMode: 'reference-guide' })
  const i3 = buildScriptVideoDelivery(card3, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(g3.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe'])
  assert.match(i3.prompt, /脆声唤道（音色参考@音频1）：“晏清，西瓜冰好了/u)
  assert.match(i3.prompt, /带着一丝后怕（音色参考@音频2）：“小心。”/u)
  assert.match(i3.prompt, /羞窘的内心旁白呈现（音色参考@音频1）：“老天爷啊/u)
  assert.match(i3.prompt, /气息微乱的内心旁白呈现（音色参考@音频2）：“阿渔的手好凉/u)
  assert.match(i3.prompt, /轻颤低唤（音色参考@音频2）：“阿、阿渔……”/u)

  // Seg 4: 安渔 (@音频1) + 十七 (@音频2) — recap quote skipped, object trap handled
  const card4 = makeLaoTangCard(seg4Prompt, ['scene-room', 'anyu', 'shiqi-robe', 'tray', 'melon'])
  const i4 = buildScriptVideoDelivery(card4, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(i4.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe'])
  assert.doesNotMatch(i4.prompt, /剧情承接：[^\n]*音色参考@音频/u)
  assert.match(i4.prompt, /由心动羞怯的内心旁白呈现（音色参考@音频1）：“这个人长得这么好看/u)
  assert.match(i4.prompt, /隐忍失控边缘的内心旁白呈现（音色参考@音频2）：“不行……阿渔太软了/u)
  assert.match(i4.prompt, /轻颤落下钩子（音色参考@音频2）：“阿渔，不可。”/u)

  // Seg 5: 十七 (@音频1) + 安渔 (@音频2) — order follows visual appearance (`人物：@十七、@安渔`)
  const card5 = makeLaoTangCard(seg5Prompt, ['scene-room', 'shiqi-robe', 'anyu', 'tray', 'melon'])
  const i5 = buildScriptVideoDelivery(card5, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  const anyuTag5 = i5.voices.findIndex(v => v.roles.some(r => r.id === 'anyu')) + 1
  const shiqiTag5 = i5.voices.findIndex(v => v.roles.some(r => r.id === 'shiqi-robe')) + 1
  assert.ok(anyuTag5 > 0 && shiqiTag5 > 0 && anyuTag5 !== shiqiTag5)
  assert.match(i5.prompt, new RegExp(`轻声发问（音色参考@音频${anyuTag5}）：“啊？为什么呀？`, 'u'))
  assert.match(i5.prompt, new RegExp(`脱口急辩（音色参考@音频${shiqiTag5}）：“不是！我……我很喜欢`, 'u'))
  assert.match(i5.prompt, new RegExp(`内心旁白流淌（音色参考@音频${shiqiTag5}）：“我生在死士营`, 'u'))
  assert.match(i5.prompt, new RegExp(`嗓音轻软又满是忐忑（音色参考@音频${shiqiTag5}）：“阿渔，等、等以后……”`, 'u'))

  // Seg 6: long modifier object trap + locative `在 @十七 注视下` + `将眼前笑意明亮的 @安渔` + no cola bark
  const card6 = makeLaoTangCard(seg6Prompt, ['scene-room', 'anyu', 'shiqi-robe', 'tray', 'melon', 'cola'])
  const g6 = buildScriptVideoDelivery(card6, ep20Assets, { ...jimengOptions, promptMode: 'reference-guide' })
  const i6 = buildScriptVideoDelivery(card6, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(g6.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe'])
  assert.deepEqual(g6.missingVoices, [])
  assert.match(i6.prompt, /由满心酸软甜蜜的内心旁白呈现（音色参考@音频1）：“古代人竟然真的这么纯情啊！想欺负。”/u)
  assert.match(i6.prompt, /脆甜笃定地一拍板（音色参考@音频1）：“既然没成亲就不可以/u)
  assert.match(i6.prompt, /无法抑制地发抖（音色参考@音频2）：“阿渔，你……说什么？”/u)
  assert.match(i6.prompt, /一字一句落进他耳畔（音色参考@音频1）：“我说，咱们挑个好日子/u)
  assert.match(i6.prompt, /彻底破防的内心旁白呈现（音色参考@音频2）：“从黑暗死牢里/u)
  assert.match(i6.prompt, /坚定应诺（音色参考@音频2）：“愿意……我愿意！”/u)
  assert.doesNotMatch(i6.prompt, /音色参考@音频\d+）“(?:噗嗤|汪汪)”/u)

  // Jimeng global renumbering works seamlessly on inline prose tags
  const jimengPrompt6 = formatJimengScriptPrompt(i6.prompt, i6.images.length, i6.voices.length, i6.videos.length)
  assert.ok(jimengPrompt6.includes(`（音色参考@音频${i6.images.length + i6.videos.length + 1}）：“古代人`))
  assert.ok(jimengPrompt6.includes(`（音色参考@音频${i6.images.length + i6.videos.length + 2}）：“愿意……我愿意！”`))
})

test('散文对白与OS极端变体全覆盖：同句快切、无冒号、后置归属、独立台词行、代词性别推断、静默氛围、画面开头与裸名', () => {
  const modernAssets: ScriptVideoDeliveryAsset[] = [
    { id: 'scene-hall', name: '宴会厅_室内_夜', kind: 'scene', image: '/static/hall.jpg' },
    {
      id: 'huo',
      name: '霍熠_黑色西装',
      kind: 'character',
      image: '/static/huo.jpg',
      voiceAudio: { url: '/static/huo.mp3', name: '霍熠.mp3' },
    },
    {
      id: 'xu',
      name: '许柚柚',
      kind: 'character',
      image: '/static/xu.jpg',
      // Deliberately omit gender cues on 许柚柚 so 2-person elimination deduction from male 霍熠_黑色西装 is tested
      voiceAudio: { url: '/static/xu.mp3', name: '许柚柚.mp3' },
    },
  ]

  const prompt = [
    '场景：@宴会厅_室内_夜',
    '人物：@霍熠_黑色西装 、@许柚柚',
    '',
    '第一阶段：',
    '画面特写给到 @霍熠_黑色西装 拽住 @许柚柚 的手腕：“你别走。”@许柚柚 甩开他的手：“放开我！”他声音发哑：“我求你了。”她冷笑一声：“太晚了。”',
    '',
    '第二阶段：',
    '屋里陷入静默，霍熠终于脱口而出“我错了”，随后又补了一句“别走”。他想起那句“再也不见”，眼眶微红。',
    '',
    '第三阶段：',
    '“站住！”@霍熠_黑色西装 急声喊道。“滚开！”@许柚柚 回道。',
    '',
    '第四阶段：',
    '@许柚柚 垂眸不语，心里暗想“他居然低头了”，随后无声做口型：“再见。”',
    '@霍熠_黑色西装 死死盯着她的背影。',
    '“（OS）我绝不会放你走。”',
  ].join('\n')

  const card = makeLaoTangCard(prompt, ['scene-hall', 'huo', 'xu'])
  const inline = buildScriptVideoDelivery(card, modernAssets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(inline.voices.map(v => v.asset.id), ['huo', 'xu'])

  // Stage 1: rapid same-line turn-taking (霍熠 -> 许柚柚 -> 他[霍熠] -> 她[许柚柚 via elimination]) + 画面开头 NOT skipped!
  assert.match(inline.prompt, /手腕（音色参考@音频1）：“你别走。”/u)
  assert.match(inline.prompt, /甩开他的手（音色参考@音频2）：“放开我！”/u)
  assert.match(inline.prompt, /他声音发哑（音色参考@音频1）：“我求你了。”/u)
  assert.match(inline.prompt, /她冷笑一声（音色参考@音频2）：“太晚了。”/u)

  // Stage 2: 静默 atmosphere does NOT suppress speech; bare base name `霍熠` + colonless `脱口而出` & `补了一句` bind; recap `想起那句` skipped
  assert.match(inline.prompt, /脱口而出（音色参考@音频1）“我错了”/u)
  assert.match(inline.prompt, /补了一句（音色参考@音频1）“别走”/u)
  assert.doesNotMatch(inline.prompt, /想起那句（音色参考@音频\d+）“再也不见”/u)

  // Stage 3: post-attributed consecutive quotes
  assert.match(inline.prompt, /（音色参考@音频1）“站住！”@图片2霍熠_黑色西装 急声喊道。/u)
  assert.match(inline.prompt, /（音色参考@音频2）“滚开！”@图片3许柚柚 回道。/u)

  // Stage 4: colonless OS binds, silent lip-sync skipped, standalone OS line binds to previous subject (霍熠)
  assert.match(inline.prompt, /心里暗想（音色参考@音频2）“他居然低头了”/u)
  assert.doesNotMatch(inline.prompt, /无声做口型（音色参考@音频\d+）：“再见。”/u)
  assert.match(inline.prompt, /（音色参考@音频1）“（OS）我绝不会放你走。”/u)
})

test('显式声明音色覆盖、缺配音提示、model模式、纯默片不挂音频，以及逐处模式编辑回环零残留', () => {
  const customAssets: ScriptVideoDeliveryAsset[] = [
    { id: 'scene-1', name: '东厢房', kind: 'scene', image: '/s.jpg' },
    {
      id: 'c-declared',
      name: '安渔',
      kind: 'character',
      image: '/a.jpg',
      voiceAudio: { url: '/default-a.mp3', name: '默认安渔.mp3' },
    },
    {
      id: 'audio-override',
      name: '温柔女声',
      kind: 'audio',
      image: '',
      voiceAudio: { url: '/override.mp3', name: '温柔女声.mp3' },
    },
    {
      id: 'c-missing',
      name: '无声配角',
      kind: 'character',
      image: '/m.jpg',
    },
    {
      id: 'c-model',
      name: '模型配角',
      kind: 'character',
      image: '/md.jpg',
      voiceMode: 'model',
    },
  ]

  // 1. Declared external audio override on prose speaker -> only override audio attached, reference-guide names 安渔
  const declaredCard = makeLaoTangCard(
    '人物：@安渔 的音色参考@温柔女声\n第一阶段：\n@安渔 轻笑一声，偏头自语：“这样真好。”',
    ['scene-1', 'c-declared', 'audio-override'],
  )
  const declaredGuide = buildScriptVideoDelivery(declaredCard, customAssets, { ...jimengOptions, promptMode: 'reference-guide' })
  assert.deepEqual(declaredGuide.voices.map(v => v.asset.id), ['audio-override'])
  assert.match(declaredGuide.prompt, /@音频1 是 安渔 的配音音色参考（声音素材：温柔女声）/u)

  // 2. Missing voice surfaces in missingVoices; model voice does not
  const missingCard = makeLaoTangCard(
    '第一阶段：\n@无声配角 轻声说道：“请问有人吗？”\n@模型配角 点点头回答道：“在这里。”',
    ['c-missing', 'c-model'],
  )
  const missingUse = getScriptVideoMaterialUse(missingCard, customAssets, jimengOptions)
  assert.deepEqual(missingUse.speakerIds.sort(), ['c-missing', 'c-model'].sort())
  assert.deepEqual(missingUse.missingVoices, ['无声配角'])
  assert.equal(getScriptVideoVoiceInputs(missingCard, customAssets, jimengOptions).get('c-model'), 'model')

  // 3. Silent action card attaches zero voices
  const silentCard = makeLaoTangCard(
    '第一阶段：\n@安渔 推开窗，微风吹动发丝，窗外树影摇曳。',
    ['c-declared'],
  )
  assert.deepEqual(buildScriptVideoDelivery(silentCard, customAssets, { ...jimengOptions, promptMode: 'inline' }).voices, [])

  // 4. Inline finalPromptEdit round-trip strips `（音色参考@音频N）` with zero leftover `（）` or duplicate tags
  const roundTripCard = makeLaoTangCard(
    '第一阶段：\n@安渔 收回手低头看向桌上的布料，无奈轻轻叹气自语：“还是等他回来再量尺寸吧。”',
    ['c-declared'],
  )
  const firstInline = buildScriptVideoDelivery(roundTripCard, customAssets, { ...jimengOptions, promptMode: 'inline' })
  assert.match(firstInline.prompt, /无奈轻轻叹气自语（音色参考@音频1）：“还是等他回来再量尺寸吧。”/u)
  const editedCard: ScriptVideoDeliveryCard = {
    ...roundTripCard,
    finalPromptEdit: {
      text: firstInline.prompt.replace('再量尺寸吧', '再仔细量尺寸吧'),
      promptMode: 'inline',
      references: [
        { key: 'image:c-declared', tag: '@图片1', name: '安渔' },
        { key: 'audio:c-declared', tag: '@音频1', name: '安渔' },
      ],
    },
  }
  const secondInline = buildScriptVideoDelivery(editedCard, customAssets, { ...jimengOptions, promptMode: 'inline' })
  assert.doesNotMatch(secondInline.editableBody, /音色参考|@音频1|（）/u)
  assert.match(secondInline.prompt, /无奈轻轻叹气自语（音色参考@音频1）：“还是等他回来再仔细量尺寸吧。”/u)
  assert.equal(secondInline.prompt.match(/音色参考@音频1/gu)?.length, 1)
})

test('校验门禁：纯老唐四阶段+末段俯视无 PROMPT_TIMELINE；preservePromptFormat 免除 DUR009，普通卡片仍严检 DUR009', () => {
  const stagePrompt = '第一阶段：\n@安渔_青溪素雅襦裙 轻声自语：“好热呀。”\n29.5–30.0秒｜站位俯视：90°垂直俯拍。'
  assert.equal(hasInvalidScriptVideoTimeline(stagePrompt, 30), false)
  // Invalid tail end (e.g. 29.5-31.0s on 30s card) still flagged
  assert.equal(hasInvalidScriptVideoTimeline('第一阶段：\n动作。\n29.5–31.0秒｜站位俯视：俯拍。', 30), true)

  // preservePromptFormat card with legacy stale 7-shot durations (22.8s != 30s) must NOT throw DUR009
  assert.doesNotThrow(() => {
    assertScriptVideoCards({
      script: '',
      assets: ep20Assets as any,
      cards: [{
        id: 'card-1',
        title: '第4段',
        summary: '老唐连续表演',
        combat: false,
        opening: '东厢房',
        scene: '东厢房',
        characters: '安渔',
        independentGeneration: '老唐连续表演',
        ending: '站位俯视',
        duration: 30,
        prompt: stagePrompt,
        assetIds: ['anyu'],
        preservePromptFormat: true,
        shots: [
          { id: 's1', duration: 10, camera: '近景', action: '动作1', dialogue: '' },
          { id: 's2', duration: 12.8, camera: '中景', action: '动作2', dialogue: '' },
        ],
      }],
    })
  })

  // Regular (non-preservePromptFormat) card MUST still throw DUR009 when sum(shots) !== duration
  assert.throws(() => {
    assertScriptVideoCards({
      script: '',
      assets: ep20Assets as any,
      cards: [{
        id: 'card-2',
        title: '普通段',
        summary: '常规分镜',
        combat: false,
        opening: '东厢房',
        scene: '东厢房',
        characters: '安渔',
        independentGeneration: '常规分镜',
        ending: '停在原位',
        duration: 30,
        prompt: stagePrompt,
        assetIds: ['anyu'],
        shots: [
          { id: 's1', duration: 10, camera: '近景', action: '动作1', dialogue: '' },
          { id: 's2', duration: 12.8, camera: '中景', action: '动作2', dialogue: '' },
        ],
      }],
    })
  }, /DUR009|逐镜时长之和与片段时长不符/u)

  // Manual non-preservePromptFormat card with 老唐 prose pasted in editor preserves prose & binds audio cleanly
  const manualLaoTangCard: ScriptVideoDeliveryCard = {
    prompt: '第一阶段：\n@安渔_青溪素雅襦裙 双唇紧闭，由内心旁白呈现：“真好看。”',
    duration: 30,
    assetIds: ['anyu'],
    manuallyAdded: true,
    shots: [],
  }
  const manualInline = buildScriptVideoDelivery(manualLaoTangCard, ep20Assets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(manualInline.voices.map(v => v.asset.id), ['anyu'])
  assert.match(manualInline.prompt, /由内心旁白呈现（音色参考@音频1）：“真好看。”/u)
})

test('显式行内发声标记【对白/OS/旁白：@角色】：双模式精准渲染、纯画外旁白不漏图、多人齐声、独立音色与编辑回环无损', () => {
  const voiceAssets: ScriptVideoDeliveryAsset[] = [
    ...ep20Assets,
    {
      id: 'narrator-sfx',
      name: '温柔女声旁白',
      kind: 'audio',
      image: '',
      voiceAudio: { url: '/static/narrator.mp3', name: '温柔女声旁白.mp3' },
    },
    {
      id: 'mute-role',
      name: '路人甲',
      kind: 'character',
      image: '/static/mute.jpg',
    },
  ]

  // 1. Marked dialogue + OS + chorus + offscreen narration (offscreen 十七 should NOT attach image when only in 【旁白：@十七】)
  const offscreenNarrationPrompt = [
    '场景：@青溪镇小院厨房_室内_白天',
    '人物：@安渔_青溪素雅襦裙',
    '',
    '第一阶段：',
    '@安渔_青溪素雅襦裙 切着西瓜，俏皮自语【对白：@安渔_青溪素雅襦裙 】：“好甜啊。”',
    '此时她双唇紧闭，由内心旁白呈现【OS：@安渔_青溪素雅襦裙 】：“等他回来一起吃。”',
    '画面拉远，回忆低语缓缓响起【旁白：@十七_玄黑广袖敞怀新衫 】：“那年盛夏，她笑得比日光还亮。”',
    '',
    '29.5–30.0秒｜站位俯视：90°垂直俯拍 @青溪镇小院厨房_室内_白天 。',
  ].join('\n')
  const offCard = makeLaoTangCard(offscreenNarrationPrompt, ['scene-kitchen', 'anyu'])
  const offGuide = buildScriptVideoDelivery(offCard, voiceAssets, { ...jimengOptions, promptMode: 'reference-guide' })
  const offInline = buildScriptVideoDelivery(offCard, voiceAssets, { ...jimengOptions, promptMode: 'inline' })

  // Offscreen narrator 十七 attaches voice audio, NOT visual image!
  assert.deepEqual(offGuide.images.map(a => a.id), ['scene-kitchen', 'anyu'])
  assert.deepEqual(offInline.images.map(a => a.id), ['scene-kitchen', 'anyu'])
  assert.deepEqual(offGuide.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe'])
  assert.deepEqual(offInline.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe'])

  // editableBody preserves exact raw markers with @
  assert.match(offGuide.editableBody, /【对白：@安渔_青溪素雅襦裙 】：“好甜啊。”/u)
  assert.match(offGuide.editableBody, /【OS：@安渔_青溪素雅襦裙 】：“等他回来一起吃。”/u)
  assert.match(offGuide.editableBody, /【旁白：@十七_玄黑广袖敞怀新衫 】：“那年盛夏/u)

  // reference-guide renders clean Chinese parentheticals with zero @ leaked into body
  assert.match(offGuide.prompt, /@音频1 是 安渔_青溪素雅襦裙 的配音音色参考/u)
  assert.match(offGuide.prompt, /@音频2 是 十七_玄黑广袖敞怀新衫 的配音音色参考/u)
  assert.match(offGuide.prompt.slice(offGuide.bodyStart), /俏皮自语（安渔_青溪素雅襦裙对白）：“好甜啊。”/u)
  assert.match(offGuide.prompt.slice(offGuide.bodyStart), /内心旁白呈现（安渔_青溪素雅襦裙内心OS）：“等他回来一起吃。”/u)
  assert.match(offGuide.prompt.slice(offGuide.bodyStart), /缓缓响起（十七_玄黑广袖敞怀新衫旁白）：“那年盛夏/u)
  assert.doesNotMatch(offGuide.prompt.slice(offGuide.bodyStart), /@|【(?:对白|OS|旁白)/u)

  // inline renders clean speaker + voice reference without duplicate @图片 or double （音色参考）
  assert.match(offInline.prompt, /俏皮自语（安渔_青溪素雅襦裙对白，音色参考@音频1）：“好甜啊。”/u)
  assert.match(offInline.prompt, /内心旁白呈现（安渔_青溪素雅襦裙内心OS，音色参考@音频1）：“等他回来一起吃。”/u)
  assert.match(offInline.prompt, /缓缓响起（十七_玄黑广袖敞怀新衫旁白，音色参考@音频2）：“那年盛夏/u)
  assert.equal(offInline.prompt.match(/音色参考@音频/gu)?.length, 3)

  // Round-trip from edited inline prompt restores canonical markers cleanly with zero duplication
  const roundTripEdit: ScriptVideoDeliveryCard = {
    ...offCard,
    finalPromptEdit: {
      text: offInline.prompt.replace('好甜啊', '真甜啊'),
      promptMode: 'inline',
      references: [
        { key: 'image:scene-kitchen', tag: '@图片1', name: '青溪镇小院厨房_室内_白天' },
        { key: 'image:anyu', tag: '@图片2', name: '安渔_青溪素雅襦裙' },
        { key: 'audio:anyu', tag: '@音频1', name: '安渔_青溪素雅襦裙' },
        { key: 'audio:shiqi-robe', tag: '@音频2', name: '十七_玄黑广袖敞怀新衫' },
      ],
    },
  }
  const rtInline = buildScriptVideoDelivery(roundTripEdit, voiceAssets, { ...jimengOptions, promptMode: 'inline' })
  assert.match(rtInline.editableBody, /【对白：@安渔_青溪素雅襦裙】：“真甜啊。”/u)
  assert.match(rtInline.editableBody, /【OS：@安渔_青溪素雅襦裙】：“等他回来一起吃。”/u)
  assert.match(rtInline.editableBody, /【旁白：@十七_玄黑广袖敞怀新衫】：“那年盛夏/u)
  assert.match(rtInline.prompt, /俏皮自语（安渔_青溪素雅襦裙对白，音色参考@音频1）：“真甜啊。”/u)
  assert.equal(rtInline.prompt.match(/音色参考@音频/gu)?.length, 3)

  // 2. Multi-speaker chorus + pure external audio asset + bare name fallback + missingVoices + mixed unmarked prose
  const mixedPrompt = [
    '场景：@青溪镇小院东厢房_室内_白天',
    '人物：@安渔_青溪素雅襦裙 、@十七_玄黑广袖敞怀新衫 、@路人甲',
    '',
    '第一阶段：',
    '两人相视一笑齐声应道【对白：@安渔_青溪素雅襦裙 、@十七_玄黑广袖敞怀新衫 】：“一言为定！”',
    '画外温柔女声缓缓落音【旁白：@温柔女声旁白 】：“故事由此展开。”',
    '【OS：十七】：“我一定会护她周全。”',
    '@路人甲 喊道【对白：@路人甲 】：“有人吗？”',
    '@安渔_青溪素雅襦裙 放下手里的茶杯，转身朝门口笑着补充道：“快进来吧。”',
  ].join('\n')
  const mixedCard = makeLaoTangCard(mixedPrompt, ['scene-room', 'anyu', 'shiqi-robe', 'mute-role'])
  const mixedInline = buildScriptVideoDelivery(mixedCard, voiceAssets, { ...jimengOptions, promptMode: 'inline' })
  assert.deepEqual(mixedInline.voices.map(v => v.asset.id), ['anyu', 'shiqi-robe', 'narrator-sfx'])
  assert.deepEqual(mixedInline.missingVoices, ['路人甲'])
  assert.match(mixedInline.prompt, /齐声应道（安渔_青溪素雅襦裙、十七_玄黑广袖敞怀新衫对白，音色参考@音频1、@音频2）：“一言为定！”/u)
  assert.match(mixedInline.prompt, /缓缓落音（旁白，音色参考@音频3）：“故事由此展开。”/u)
  assert.match(mixedInline.prompt, /（十七_玄黑广袖敞怀新衫内心OS，音色参考@音频2）：“我一定会护她周全。”/u)
  assert.match(mixedInline.prompt, /喊道（路人甲对白）：“有人吗？”/u)
  assert.match(mixedInline.prompt, /朝门口笑着补充道（音色参考@音频1）：“快进来吧。”/u)
})
