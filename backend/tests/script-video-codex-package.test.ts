import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  parseScriptVideoCodexPackages, ScriptVideoCodexPackageError, scriptVideoCodexAssetDigest, scriptVideoCodexCatalogOf,
  validateScriptVideoCodexCatalog, validateScriptVideoCodexStoryboards,
  type ScriptVideoCodexAssetPackage, type ScriptVideoCodexStoryboardPackage,
} from '../src/services/script-video-codex-package.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import { sourceDialogue } from '../src/services/script-video-types.js'

const load = <T>(filename: string): T => JSON.parse(readFileSync(new URL(`./fixtures/codex-production/${filename}.json`, import.meta.url), 'utf8'))
const assetPackage = () => load<ScriptVideoCodexAssetPackage>('assets')
const storyboard = (id = 'e03') => load<ScriptVideoCodexStoryboardPackage>(id)
const validate = (assets: ScriptVideoCodexAssetPackage, ...boards: ScriptVideoCodexStoryboardPackage[]) => {
  const parsed = parseScriptVideoCodexPackages([...boards, assets])
  const catalog = scriptVideoCodexCatalogOf(parsed.assetPackage!)
  validateScriptVideoCodexCatalog(catalog)
  validateScriptVideoCodexStoryboards(parsed, catalog)
  return catalog
}
function reports(code: string, path: RegExp) {
  return (error: unknown) => error instanceof ScriptVideoCodexPackageError &&
    error.issues.some(issue => issue.code === code && path.test(issue.path))
}

test('文本样包可联校，画外角色和仅提及对象分开，书房日夜共用主体', () => {
  const night = storyboard(), day = storyboard('e04')
  const catalog = validate(assetPackage(), night, day)
  assert.ok(night.cards[0].shots[0].speakerAssetIds.includes('fang-incognito'))
  assert.ok(!night.cards[0].shots[0].visualAssetIds.includes('fang-incognito'))
  assert.ok(!catalog.episodes.get('e03')!.allowedAssetIds.includes('keeper-default'))
  assert.ok(catalog.episodes.get('e04')!.allowedAssetIds.includes('keeper-default'))
  assert.equal(catalog.assets.get('study-day')!.subjectId, catalog.assets.get('study-night')!.subjectId)
  validateScriptVideoCodexStoryboards(parseScriptVideoCodexPackages([night]), catalog)
})

test('跨项目、重复分集和未知媒体字段在解析阶段定位', () => {
  const assets = assetPackage(), board = storyboard()
  assert.throws(() => parseScriptVideoCodexPackages([assets, { ...board, projectKey: 'another' }]), reports('PROJECT_MISMATCH', /packages\[1\]\.projectKey/))
  assert.throws(() => parseScriptVideoCodexPackages([board, board]), reports('STORYBOARD_DUPLICATE', /packages\[1\]/))
  assert.throws(() => parseScriptVideoCodexPackages([{ ...board, cards: [{ ...board.cards[0], videoUrl: '/static/video.mp4' }] }]),
    reports('PACKAGE_FORMAT', /packages\[0\]\.cards\[0\]/))
})

test('跨集和悬空引用精确定位到镜头，分镜缺集与资产过期可区分', () => {
  const board = storyboard(), assets = assetPackage()
  board.cards[0].shots[0].visualAssetIds.push('study-day', 'bogus')
  assert.throws(() => validate(assets, board), reports('ASSET_OUTSIDE_EPISODE', /storyboards\.e03\.cards\[0\]\.shots\[0\]\.visualAssetIds/))
  assert.throws(() => validate(assets, board), reports('ASSET_MISSING', /storyboards\.e03\.cards\[0\]\.shots\[0\]\.visualAssetIds/))
  assert.throws(() => validate(assets, { ...storyboard(), episodeId: 'e99' }), reports('EPISODE_MISSING', /storyboards\.e99/))
  assets.assets[0].voiceDescription = { text: '更新后的声线' }
  assert.throws(() => validate(assets, storyboard()), reports('ASSET_DIGEST_MISMATCH', /storyboards\.e03\.dependencies/))
})

test('UTF-16 引句偏移、场次及逐镜匹配按相同正文版本校验', () => {
  const assets = assetPackage(), board = storyboard()
  const episode = assets.episodes[0]
  const prefix = '😺\n'
  episode.script = prefix + episode.script
  episode.scriptDigest = board.scriptDigest = episodeAssetSourceDigest(episode.script)
  for (const evidence of [...episode.evidence, ...board.cards[0].shots[0].evidence]) evidence.offset += prefix.length
  validate(assets, board)
  board.cards[0].shots[0].evidence[0].offset--
  assert.throws(() => validate(assets, board), reports('SOURCE_QUOTE_MISMATCH', /shots\[0\]\.evidence\[0\]/))
  board.cards[0].shots[0].evidence[0].offset++
  board.cards[0].shots[0].evidence[0].sceneId = '4-01'
  assert.throws(() => validate(assets, board), reports('SOURCE_SCENE_MISMATCH', /shots\[0\]\.evidence\[0\]/))
  assert.throws(() => validate(assets, board), reports('ASSET_OUTSIDE_SCENE', /shots\[0\]\.evidence\[0\]/))
})

test('书房场头不会被当作台词，真实对白的冒号和画外音标签仍被识别', () => {
  const script = '1-1 场景：绣坊，夜，内。\r\n阿岑（画外音）：门外是谁？\r\n阿秋：是我。'
  assert.deepEqual(sourceDialogue(script, true), [
    { speaker: '阿岑', voiceMode: '画外音', text: '门外是谁？' },
    { speaker: '阿秋', text: '是我。' },
  ])
})

test('分镜结构拒绝镜头时长不足，资产摘要忽略别名数组顺序', () => {
  const board = storyboard(), assets = assetPackage()
  board.cards[0].shots[0].duration--
  assert.throws(() => validate(assets, board), reports('DUR009', /packages\[0\]\.cards/))
  const a = assets.assets[0]
  assert.equal(scriptVideoCodexAssetDigest(a), scriptVideoCodexAssetDigest({ ...a, aliases: a.aliases!.toReversed() }))
})

test('声明了对白落点时必须对应原剧本中的对白', () => {
  const board = storyboard()
  board.cards[0].dialogueThrough = { line: 2, endCue: '还没回来。' }
  validate(assetPackage(), board)
  board.cards[0].dialogueThrough.line = 3
  assert.throws(() => validate(assetPackage(), board), reports('DIALOGUE_BOUNDARY_INVALID', /cards\[0\]\.dialogueThrough/))
})

test('逐镜登记的场次须与小李读取的场景说明一致', () => {
  const assets = assetPackage(), board = storyboard()
  assets.episodes[0].script += '\n3-02 回廊 夜 内'
  board.scriptDigest = assets.episodes[0].scriptDigest = episodeAssetSourceDigest(assets.episodes[0].script)
  board.cards[0].scene = '3-02 回廊 夜 内'
  assert.throws(() => validate(assets, board), reports('SHOT_SCENE_PLAN_MISMATCH', /shots\[0\]\.sceneId/))
})
