import assert from 'node:assert/strict'
import test from 'node:test'
import { scanScriptVideoSourceEvidence } from '../src/services/script-video-source-evidence.js'

const character = (id: string, name: string, aliases: string[] = []) => ({ id, name, kind: 'character', aliases })

test('人物栏仅在双方均为已知角色时拆开与，保留原稿与幻境角色独立', () => {
  const source = [
    '18-2',
    '人物：方闲_白袍造型、幻境_假夏叶、明正卿与幻境_樊雨婷幻象',
    '△ 幻境_明正卿幻象握剑起身，向门边退去。',
    '幻境_樊雨婷幻象：要来了！',
  ].join('\r\n')
  const original = source
  const assets = [
    character('fang', '方闲_白袍造型'),
    character('false-xia', '幻境假夏叶', ['幻境_假夏叶']),
    character('ming', '明正卿'),
    character('false-ming', '幻境明正卿幻象', ['幻境_明正卿幻象']),
    character('false-fan', '幻境樊雨婷幻象', ['幻境_樊雨婷幻象']),
  ]
  const result = scanScriptVideoSourceEvidence(source, assets)
  assert.equal(source, original)
  assert.deepEqual(result.castEntries, ['方闲_白袍造型', '幻境_假夏叶', '明正卿', '幻境_樊雨婷幻象'])
  assert.deepEqual(result.declaredRoles, ['方闲_白袍造型', '幻境_假夏叶', '明正卿', '幻境_樊雨婷幻象'])
  const visuals = result.mentions.filter(hit => hit.usage === 'visual' && !hit.literal)
  assert.ok(visuals.some(hit => hit.id === 'false-ming' && source.slice(hit.start, hit.end) === '幻境_明正卿幻象'))
  assert.ok(!visuals.some(hit => hit.id === 'ming'), '现实明正卿不能从幻象动作中凭空入画')
  const speakers = result.mentions.filter(hit => hit.usage === 'speaker' && !hit.literal)
  assert.ok(speakers.some(hit => hit.id === 'false-fan' && source.slice(hit.start, hit.end) === '幻境_樊雨婷幻象'))
})

test('包含与的完整角色名、别名优先；缺一方或存在多种拆法不猜测', () => {
  const assets = [
    character('full', '阿与乐', ['小雨与小雪']), character('yu', '小雨'), character('xue', '小雪'),
    character('jia', '甲'), character('yi-bing', '乙与丙'), character('jia-yi', '甲与乙'), character('bing', '丙'),
    character('illusion', '幻境_假人'), { id: 'prop', name: '道具', kind: 'prop' },
  ]
  const source = '人物：阿与乐、小雨与小雪、小雨与陌生人、甲与乙与丙、小雨与道具、幻境与小雨、小雨（旧称）之外与小雪'
  assert.deepEqual(scanScriptVideoSourceEvidence(source, assets).castEntries,
    ['阿与乐', '小雨与小雪', '小雨与陌生人', '甲与乙与丙', '小雨与道具', '幻境与小雨', '小雨（旧称）之外与小雪'])
})

test('按别名拆分时保留角色标注且不改变无关人物', () => {
  const source = '人物：@小柳（VO）与@小何、路人'
  const assets = [character('liu', '柳湘灵', ['小柳']), character('he', '何生', ['小何']), character('passerby', '路人')]
  assert.deepEqual(scanScriptVideoSourceEvidence(source, assets).castEntries, ['小柳（VO）', '@小何', '路人'])
  assert.deepEqual(scanScriptVideoSourceEvidence(source, assets).declaredRoles, ['小柳', '小何', '路人'])
})
