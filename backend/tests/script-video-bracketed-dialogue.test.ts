import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractCustomPromptSpokenText,
  extractCustomTemplateShots,
  resolveCustomSegmentTitle,
} from '../src/services/script-video-custom-template.js'
import { buildScriptVideoDelivery } from '../src/services/script-video-delivery.js'
import { extractScriptVideoPromptDuration } from '../src/services/script-video-capabilities.js'
import { normalizeScriptVideoFinalPromptEdit } from '../src/services/script-video-final-prompt-edit.js'
import type { ScriptVideoAsset, ScriptVideoCard } from '../src/services/script-video-types.js'

const ASSETS: ScriptVideoAsset[] = [
  {
    id: 'asset-tang',
    name: '唐启元',
    kind: 'character',
    image: '/static/uploads/tang.png',
    voiceAudio: { url: '/static/uploads/tang.mp3', name: '唐启元音色.mp3' },
  },
  {
    id: 'asset-liu',
    name: '刘建',
    kind: 'character',
    image: '/static/uploads/liu.png',
    voiceAudio: { url: '/static/uploads/liu.mp3', name: '刘建音色.mp3' },
  },
  {
    id: 'asset-office',
    name: '鑫盛公司办公区-夜',
    kind: 'scene',
    image: '/static/uploads/office.png',
  },
  {
    id: 'asset-blade',
    name: '猎杀之刃',
    kind: 'prop',
    image: '/static/uploads/blade.png',
  },
]

test('【台词】与【信息音频】行精准匹配说话人音频（兼容时间前缀、裸名同段补齐、原声延续、系统播报不串音）', () => {
  const prompt = [
    '### 第1集-第1段 | 14.0秒 | 鑫盛公司办公区·夜 · 唐启元 vs 刘建 | 试用期威逼怒火冲顶',
    '',
    '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印。',
    '',
    '- **场景**：@鑫盛公司办公区-夜（惨白日光灯照着压抑办公区）',
    '- **人物**：@唐启元、@刘建',
    '- **道具**：@猎杀之刃',
    '- **特效基准**：纯写实办公室冷白侧光，不使用冲击帧。',
    '',
    '#### [镜头1] 0.0–4.2s｜4.2s｜唐启元指点时间拒加班｜正侧近景',
    '- **【复合运镜】**：0.0–4.2s 正侧近景捕捉 @唐启元 点向电脑右下角时间数字。',
    '- **【极速动势与拆招】**：【承接上镜】唐启元 转过头直视 刘建，恳切而清晰地提出明天再改。',
    '- **【锚定特效与碰撞】**：惨白顶灯与电脑冷光交织，写实捕捉唇线，不使用冲击帧。',
    '- **【环境反馈】**：旁边两张隔板后微微传来转椅轻转的细响。',
    '- **【音效】**：1.0s 手臂抬起衣料摩擦声、桌面轻点「啪」提示声。',
    '- **【台词】**：0.4–4.0s｜唐启元｜「刘经理，快十一点了，明天再改吧。」｜疲惫隐忍、语调平实却带着底线试探。',
    '- **【信息音频】**：无。',
    '',
    '[镜头2] 4.2–9.6s | 5.4s | 刘建笑意骤冷俯身压近 | 正面近景推进',
    '- **【复合运镜】**：4.2–9.6s 切回【画面右侧】刘建 正面近景缓慢俯身朝【画面左侧】镜头压近。',
    '- **【极速动势与拆招】**：【承接上镜】刘建 脸上的假笑骤然收净，故意俯身压低重心凑近唐启元耳侧。',
    '- **【锚定特效与碰撞】**：纯写实光影，不使用冲击帧。',
    '- **【环境反馈】**：压迫气场瞬间扩散。',
    '- **【音效】**：4.5s 俯身撑桌边缘的闷轻掌声。',
    '- **【台词】**：4.6–9.4s｜@刘建｜「公司是在培养你。试用期还有半个月满，你这态度，我可没法替你跟总监说好话。」｜冲着@唐启元笑意骤冷、字字威逼（跨镜起，本镜覆「公司是在培养你。」）。',
    '- **【信息音频】**：无。',
    '',
    '#### [镜头3] 9.6–14.0s｜4.4s｜系统错位激活播报｜侧面穿焦特写',
    '- **【复合运镜】**：9.6–14.0s 侧面近景穿焦眼前光幕。',
    '- **【极速动势与拆招】**：【承接上镜】唐启元 猛攥鼠标指节发白。',
    '- **【锚定特效与碰撞】**：淡蓝全息界面微光，不使用冲击帧。',
    '- **【环境反馈】**：办公区空调低鸣。',
    '- **【音效】**：10.0s 清脆电子提示音「叮！」。',
    '- **【台词】**：刘建原声延续收尾（9.6–10.8s，覆「我可没法替你跟总监说好话。」）。',
    '- **【信息音频】**：11.0–13.8s｜系统面板｜【叮！正道魁首系统已激活！】｜剧内仅@唐启元脑海可闻。',
  ].join('\n')

  const parsedShots = extractCustomTemplateShots(prompt, 14)
  assert.equal(parsedShots.duration, 14)
  assert.equal(parsedShots.shots.length, 3)
  assert.deepEqual(parsedShots.shots.map(s => s.duration), [4.2, 5.4, 4.4])
  assert.equal(extractScriptVideoPromptDuration(prompt, 14), 14)

  const title = resolveCustomSegmentTitle('第1集·第1段', prompt, '')
  assert.ok(title.length >= 4 && !title.startsWith('第1集'))

  const card: ScriptVideoCard = {
    id: 'card-1',
    title,
    duration: parsedShots.duration,
    summary: '唐启元拒加班遭刘建威逼，系统激活。',
    opening: '',
    scene: '鑫盛公司办公区-夜',
    characters: '唐启元、刘建',
    independentGeneration: '',
    ending: '',
    assetIds: ASSETS.map(a => a.id),
    preservePromptFormat: true,
    shots: parsedShots.shots,
    prompt,
  }

  // 逐处引用模式（inline）：唐启元（裸名补齐）和刘建（显式@）均绑定音频，且情绪备注里的“冲着@唐启元”不会重复插入音频
  const inline = buildScriptVideoDelivery(card, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(inline.voices.length, 2)
  assert.match(inline.prompt, /0\.4–4\.0s｜@图片\d+唐启元 @音频1｜「刘经理，快十一点了，明天再改吧。」/)
  assert.match(inline.prompt, /4\.6–9\.4s｜@图片\d+刘建 @音频2｜「公司是在培养你。/)
  assert.match(inline.prompt, /冲着@图片\d+唐启元笑意骤冷/)
  assert.doesNotMatch(inline.prompt, /冲着@图片\d+唐启元 @音频/)

  // 素材说明置前模式（reference-guide）：顶部生成两条配音音色参考
  const guide = buildScriptVideoDelivery(card, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'reference-guide',
  })
  assert.equal(guide.voices.length, 2)
  assert.match(guide.prompt, /@音频1 是 唐启元 的配音音色参考/)
  assert.match(guide.prompt, /@音频2 是 刘建 的配音音色参考/)

  // 手动编辑往返（finalPromptEdit）：自动注入的 @音频N 不会污染规范正文
  const savedEdit = normalizeScriptVideoFinalPromptEdit({
    text: inline.prompt,
    promptMode: 'inline',
    references: [
      ...inline.images.map((asset, idx) => ({
        tag: `@图片${idx + 1}`,
        key: `image:${asset.id}`,
        name: asset.name,
      })),
      ...inline.voices.map((voice, idx) => ({
        tag: `@音频${idx + 1}`,
        key: `audio:${voice.asset.id}`,
        name: voice.asset.name,
      })),
    ],
  })
  const roundtrip = buildScriptVideoDelivery({ ...card, finalPromptEdit: savedEdit }, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(roundtrip.voices.length, 2)
  assert.doesNotMatch(roundtrip.editableBody, /@音频\d+/)

  // 单镜仅有系统播报（备注含“仅@唐启元脑海可闻”）时，绝不把唐启元误判为说话人
  const systemOnlyCard: ScriptVideoCard = {
    ...card,
    id: 'card-sys',
    duration: 4.4,
    shots: [parsedShots.shots[2]!],
    prompt: [
      '- **场景**：@鑫盛公司办公区-夜',
      '- **人物**：@唐启元',
      '#### [镜头1] 0.0–4.4s｜4.4s｜系统播报｜侧面特写',
      '- **【台词】**：无。',
      '- **【信息音频】**：0.4–4.0s｜系统面板｜【叮！正道魁首系统已激活！】｜剧内仅@唐启元脑海可闻。',
    ].join('\n'),
  }
  const sysDelivery = buildScriptVideoDelivery(systemOnlyCard, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(sysDelivery.voices.length, 0)

  // 剧本台词覆盖提取：精准提取【台词】与【信息音频】内容，忽略音效拟声词与原声延续标签
  const spoken = extractCustomPromptSpokenText(prompt)
  assert.equal(spoken.hasExplicitDialogueFields, true)
  assert.match(spoken.text, /刘经理快十一点了明天再改吧/)
  assert.match(spoken.text, /公司是在培养你试用期还有半个月满/)
  assert.match(spoken.text, /叮正道魁首系统已激活/)
  assert.doesNotMatch(spoken.text, /原声延续/)
  assert.doesNotMatch(spoken.text, /啪/)
})

test('【信息音频】角色画外音与同行分号多说话人各自准确匹配音频', () => {
  const prompt = [
    '- **场景**：@鑫盛公司办公区-夜',
    '- **人物**：@唐启元、@刘建',
    '#### [镜头1] 0.0–6.0s｜6.0s｜双人交锋与画外音｜近景',
    '- **【台词】**：0.0–2.4s｜@刘建原声收尾（「还不快改！」）；2.4–4.2s｜@唐启元｜「嘶，好吵。」｜极度冷漠。',
    '- **【信息音频】**：4.2–6.0s｜唐启元（画外音）｜「从今天起，规矩我定。」｜低沉透寒。',
  ].join('\n')

  const card: ScriptVideoCard = {
    id: 'card-multi',
    title: '双人交锋',
    duration: 6,
    summary: '双人交锋',
    opening: '',
    scene: '鑫盛公司办公区-夜',
    characters: '唐启元、刘建',
    independentGeneration: '',
    ending: '',
    assetIds: ['asset-tang', 'asset-liu', 'asset-office'],
    preservePromptFormat: true,
    shots: extractCustomTemplateShots(prompt, 6).shots,
    prompt,
  }

  const inline = buildScriptVideoDelivery(card, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(inline.voices.length, 2)
  assert.match(inline.prompt, /0\.0–2\.4s｜@图片\d+刘建 @音频\d+原声收尾/)
  assert.match(inline.prompt, /2\.4–4\.2s｜@图片\d+唐启元 @音频\d+｜「嘶，好吵。」/)
  assert.match(inline.prompt, /4\.2–6\.0s｜@图片\d+唐启元 @音频\d+（画外音）｜「从今天起，规矩我定。」/)
})

test('纯文本无 Markdown 装饰符号（无 ###/####/-/**）的适配版输出同样完整解析镜头、标题与角色配音', () => {
  const plainPrompt = [
    '第1集-第1段｜8.0秒｜鑫盛公司办公区·夜 · 唐启元 vs 刘建｜深夜拒加班硬顶主管',
    '',
    '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印。',
    '',
    '场景：@鑫盛公司办公区-夜（惨白日光灯照着压抑办公区）',
    '人物：@唐启元、@刘建',
    '道具：@猎杀之刃',
    '特效基准：纯写实办公室冷白侧光，不使用冲击帧。',
    '',
    '[镜头1] 0.0–4.0s｜4.0s｜唐启元指点时间拒加班｜正侧近景',
    '【复合运镜】：0.0–4.0s 正侧近景捕捉 @唐启元 点向时间数字。',
    '【极速动势与拆招】：【承接上段】唐启元 转头直视 刘建。',
    '【锚定特效与碰撞】：纯写实冷光，不使用冲击帧。',
    '【环境反馈】：隔板后安静无声。',
    '【音效】：1.0s 桌面轻点提示声。',
    '【台词】：0.4–3.8s｜@唐启元｜「刘经理，快十一点了，明天再改吧。」｜疲惫隐忍。',
    '【信息音频】：无。',
    '',
    '[镜头2] 4.0–8.0s｜4.0s｜刘建俯身施压｜正面近景',
    '【复合运镜】：4.0–8.0s 正面近景推进。',
    '【极速动势与拆招】：【承接上镜】刘建 俯身压近。',
    '【锚定特效与碰撞】：纯写实光影，不使用冲击帧。',
    '【环境反馈】：压迫感扩散。',
    '【音效】：4.2s 撑桌闷响。',
    '【台词】：4.3–7.8s｜刘建｜「公司是在培养你。」｜笑意骤冷。',
    '【信息音频】：无。',
  ].join('\n')

  const parsedShots = extractCustomTemplateShots(plainPrompt, 8)
  assert.equal(parsedShots.duration, 8)
  assert.equal(parsedShots.shots.length, 2)
  assert.deepEqual(parsedShots.shots.map(s => s.duration), [4, 4])

  const card: ScriptVideoCard = {
    id: 'card-plain',
    title: resolveCustomSegmentTitle('第1集·第1段', plainPrompt, ''),
    duration: 8,
    summary: '深夜拒加班硬顶主管',
    opening: '',
    scene: '鑫盛公司办公区-夜',
    characters: '唐启元、刘建',
    independentGeneration: '',
    ending: '',
    assetIds: ASSETS.map(a => a.id),
    preservePromptFormat: true,
    shots: parsedShots.shots,
    prompt: plainPrompt,
  }

  const inline = buildScriptVideoDelivery(card, ASSETS, {
    provider: 'libtv',
    model: 'seedance-2.5',
    promptMode: 'inline',
  })
  assert.equal(inline.voices.length, 2)
  assert.doesNotMatch(inline.prompt, /\*\*|###/)
  assert.match(inline.prompt, /0\.4–3\.8s｜@图片\d+唐启元 @音频1｜「刘经理，快十一点了，明天再改吧。」/)
  assert.match(inline.prompt, /4\.3–7\.8s｜@图片\d+刘建 @音频2｜「公司是在培养你。」/)
})

