import assert from 'node:assert/strict'
import test from 'node:test'
import { renderScriptVideoPrompt } from '../src/services/script-video-format.js'
import { getScriptVideoContentWarnings, sourceDialogue, type ScriptVideoCard } from '../src/services/script-video-types.js'

const raw = [
  '1-1 场景：荒庙，夜，内 人物：方闲_白袍造型、柳如烟',
  '氛围：荒庙里火光摇曳，外面偶有雷声。',
  '柳如烟：这位公子。',
  '△ 方闲侧脸，柳如烟前倾的身躯被托住。 方闲_白袍造型（语气清冷克制）：姑娘请自重。',
  '方闲_白袍造型（OS）：果然如此。',
  '柳如烟：知道了。',
].join('\r\n')
const expected = [
  { speaker: '柳如烟', text: '这位公子。' },
  { speaker: '方闲_白袍造型', text: '姑娘请自重。' },
  { speaker: '方闲_白袍造型', text: '果然如此。', voiceMode: '心声' },
  { speaker: '柳如烟', text: '知道了。' },
]

test('氛围字段非台词，动作行尾独立说话人无引号对白保留原顺序和心声', () => {
  assert.deepEqual(sourceDialogue(raw, true), expected)
})

test('已明确声明名字叫氛围的角色时，其行首对白仍是人声', () => {
  assert.deepEqual(sourceDialogue('人物：氛围\n氛围：我叫氛围。', true), [
    { speaker: '氛围', text: '我叫氛围。' },
  ])
})

test('动作行尾无声口型不是人声，带无声表演的心声仍保留', () => {
  const script = [
    '人物：甲',
    '甲：开门。',
    '△ 甲看向门。 甲（无声口型）：快走。',
    '△ 他抬头。 甲（内心OS，嘴唇不动）：别回头。',
    '甲（不出声）：这是口型。',
  ].join('\n')
  assert.deepEqual(sourceDialogue(script, true), [
    { speaker: '甲', text: '开门。' },
    { speaker: '甲', text: '别回头。', voiceMode: '心声' },
  ])
})

test('引号中的角色名、画内文字和没有明确角色的动作不变成人声', () => {
  const script = [
    '人物：方闲_白袍造型',
    '方闲_白袍造型：我在。',
    '△ 屏幕显示：“方闲_白袍造型：姑娘请自重。”',
    '△ 墙上写着“句号。 方闲_白袍造型：姑娘请自重。”',
    '△ 他看见告示：营业至夜。',
    '△ 门开了。 不知名人：快走。',
    '△ 纸上写道。 方闲_白袍造型是作者：错误冒号。',
  ].join('\n')
  assert.deepEqual(sourceDialogue(script, true), [{ speaker: '方闲_白袍造型', text: '我在。' }])
})

test('原有动作行引号对白回退仍有效，无声口型不能被回退收进人声', () => {
  const script = [
    '△ 方闲喊道：“快走！”',
    '△ 门被推开。 乙（无声口型）：“别出声。”',
  ].join('\n')
  assert.deepEqual(sourceDialogue(script, true), [{ speaker: '方闲喊道', text: '快走！' }])
})

test('同一行多人的引号对白保留有声及心声，跳过其中的无声口型', () => {
  const script = '甲：“出发。”；乙（无声口型）：“快走。”；甲（内心OS，嘴唇不动）：“听到了。”'
  assert.deepEqual(sourceDialogue(script, true), [
    { speaker: '甲', text: '出发。' },
    { speaker: '甲', text: '听到了。', voiceMode: '心声' },
  ])
  assert.deepEqual(sourceDialogue('乙（无声口型）：“快走。”；甲：“出发。”', true), [
    { speaker: '甲', text: '出发。' },
  ])
})

test('未引号对白中的明确舞台动作不朗读，括号中的真实话语保留', () => {
  const script = '夏叶_二次元Q版（提高声音）：不是骂人！草，是一种植物，（双手在胸口食指相碰，漏露出委屈形象）我就是路边的一颗杂草，不知道怎么就成精了\n甲：我想要（尤其是现在）这个。'
  assert.deepEqual(sourceDialogue(script, true), [
    { speaker: '夏叶_二次元Q版', text: '不是骂人！草，是一种植物，我就是路边的一颗杂草，不知道怎么就成精了' },
    { speaker: '甲', text: '我想要（尤其是现在）这个。' },
  ])
})

function card(lines: string[]): ScriptVideoCard {
  const c: ScriptVideoCard = {
    id: 'test', title: '对照', duration: 12, summary: '庙中谈话', assetIds: [], combat: false,
    status: 'draft', version: 1, opening: '庙中两人。', scene: '庙内，夜。', characters: '方闲、柳如烟。',
    independentGeneration: '火光摇曳。', ending: '两人仍在庙内。', prompt: '',
    shots: lines.map((dialogue, i) => ({ id: `s${i}`, duration: 3, camera: '近景', action: '两人看向彼此。', dialogue })),
  }
  c.prompt = renderScriptVideoPrompt(c, [])
  return c
}

test('原文完整镜头无错漏告警，删词与漏句仍告警', () => {
  const lines = ['柳如烟：这位公子。', '方闲_白袍造型：姑娘请自重。', '方闲_白袍造型(OS)：果然如此。', '柳如烟：知道了。']
  const warnings = (c: ScriptVideoCard) => getScriptVideoContentWarnings({ script: raw, assets: [], cards: [c] })
  assert.equal(warnings(card(lines)).some(x => /^DIALOGUE_(?:CHANGED|MISSING|SPEAKER|INNER_OS)$/.test(x.code)), false)
  assert.ok(warnings(card([lines[0], '方闲_白袍造型：请自重。', lines[2], lines[3]])).some(x => x.code === 'DIALOGUE_CHANGED'))
  assert.ok(warnings(card([lines[0], lines[2], lines[3], '无台词'])).some(x => x.code === 'DIALOGUE_CHANGED' || x.code === 'DIALOGUE_MISSING'))
})


test('动作行首招牌或物件引号不冒充无主对白，独立引号对白仍保留', () => {
  const script = [
    '人物：方闲_白袍造型',
    '方闲_白袍造型：进去看看。',
    '△“曜火酒楼”牌子还亮着，方闲推开门。',
    '△“夏叶”二字写在册上。',
    '△“别走！”这几个字刻在门后。',
    '△“伯伯”两个字被他咬得格外清楚。',
    '△青槐看看这几道“招牌菜”，按住翠绿指环。',
    '△往事回溯：昔日太子府中，太子妃静卧不动。',
    '“我在这里。”',
    '△“快走！”',
    '△ 他喊道：“等一等！”',
  ].join('\n')
  assert.deepEqual(sourceDialogue(script, true), [
    { speaker: '方闲_白袍造型', text: '进去看看。' },
    { speaker: '', text: '我在这里。' },
    { speaker: '', text: '快走！' },
    { speaker: '他喊道', text: '等一等！' },
  ])
})

test('正式对白外层直角引号保留内部中文引语，后句仍按原序核验', () => {
  const script = '柳湘灵：我还以为是“明月入怀”那样的字眼。\n姬展眉：说好就行。'
  const c = card(['柳湘灵：「我还以为是“明月入怀”那样的字眼。」', '姬展眉：「说好就行。」'])
  const warnings = getScriptVideoContentWarnings({ script, assets: [], cards: [c] })
  assert.deepEqual(warnings.filter(x => /^(?:DIALOGUE_|PROMPT_DIALOGUE_)/u.test(x.code)), [])
})
