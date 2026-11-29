import assert from 'node:assert/strict'
import test from 'node:test'
import { planScriptVideoCardBindings } from '../src/services/script-video-asset-bindings.js'
import { selectScriptVideoEpisodeAssets } from '../src/services/script-video-episode-assets.js'
import { getScriptVideoContentWarnings, type ScriptVideoAsset, type ScriptVideoCard } from '../src/services/script-video-types.js'

const script = '20-1\n场景：门房\n人物：周青、洛水、韩远\n△ 洛水推门拦住周青，韩远接过一封信。\n周青：「等柳风来再找短剑。」\n老王（VO）：外面有人。'
const assets: ScriptVideoAsset[] = [
  { id: 'zhou', name: '周青', kind: 'character' }, { id: 'luo', name: '洛水', kind: 'character' },
  { id: 'liu', name: '柳风', kind: 'character' }, { id: 'wang', name: '老王', kind: 'character' },
  { id: 'sword', name: '短剑', kind: 'prop' }, { id: 'room', name: '门房', kind: 'scene' },
]
const input = { script, assets, episodeNumber: 20 }
const card = (id: string, action = '周青望向门外。', dialogue = '周青：「等柳风来再找短剑。」'): ScriptVideoCard => ({
  id, title: '门边等候', duration: 5, summary: '周青望向门外。', assetIds: ['zhou', 'luo', 'liu', 'sword'], combat: false,
  prompt: `镜头 01（0–5秒）\n画面与动作：${action}\n对白／音效：${dialogue}`,
  status: 'draft', version: 1, scene: '门房｜20-01｜镜头1', sourceSceneIds: ['20-01'],
  shots: [{ id: 'shot', duration: 5, camera: '固定', action, dialogue, visualAssetIds: ['zhou', 'luo'], speakerAssetIds: ['zhou'] }],
})
const coverage = (cards: ScriptVideoCard[], scope: 'episode' | 'prefix' = 'episode') => getScriptVideoContentWarnings({ ...input, cards, scope })
  .filter(issue => issue.code.startsWith('SOURCE_ROLE_MISSING'))

test('候选与片段绑定共用原稿证据，剔除只在台词里提名的人和道具', () => {
  assert.deepEqual(selectScriptVideoEpisodeAssets(input).map(asset => asset.id), ['zhou', 'luo', 'wang', 'room'])
  const draft = card('first')
  draft.shots[0].visualAssetIds = ['zhou', 'liu', 'sword']
  const planned = planScriptVideoCardBindings(draft, input)
  assert.ok(!planned.assetIds.includes('liu') && !planned.assetIds.includes('sword'))
  assert.ok(planned.shots[0].visualAssetIds?.includes('zhou'))
  assert.ok(!planned.shots[0].visualAssetIds?.includes('liu') && !planned.shots[0].visualAssetIds?.includes('sword'))
})

test('漏角色按原文动作和声音提示，已挂素材和只有画外声分别处理', () => {
  const issues = coverage([card('first', '周青望向门外。', '周青：「等柳风来再找短剑。」\n老王（画外）：外面有人。')])
  assert.deepEqual(issues.map(issue => [issue.code, issue.cardId]), [
    ['SOURCE_ROLE_MISSING_VISUAL', 'first'], ['SOURCE_ROLE_MISSING_VISUAL', 'first'],
  ])
  assert.match(issues[0].message, /20-01.*洛水.*推门/u)
  assert.match(issues[1].message, /韩远.*接过一封信/u)
  assert.ok(coverage([card('first')]).some(issue => issue.code === 'SOURCE_ROLE_MISSING_SPEECH' && issue.message.includes('老王')))
})

test('同场多段合并核对，待生成后续片段时不报角色遗漏', () => {
  const first = card('first')
  const second = card('second', '洛水推门拦住周青，韩远接过一封信。', '老王（VO）：外面有人。')
  assert.deepEqual(coverage([first, second]), [])
  assert.deepEqual(coverage([first], 'prefix'), [])
})

test('楼下传来的角色声音需要对应发声，不能要求画外角色入镜', () => {
  const offscreenScript = '20-1\n场景：门房\n人物：周青、老王（画外音）\n△ 周青推开门。楼下传来老王的声音。\n老王（VO）：外面有人。'
  const warnings = (dialogue: string) => getScriptVideoContentWarnings({
    ...input, script: offscreenScript, cards: [card('first', '周青推开门。', dialogue)],
  }).filter(issue => issue.code.startsWith('SOURCE_ROLE_MISSING'))

  assert.deepEqual(warnings('老王（VO）：外面有人。'), [])
  assert.deepEqual(warnings('无台词').map(issue => issue.code), ['SOURCE_ROLE_MISSING_SPEECH'])
})
