import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeZip } from './fixtures/zip.mjs'
import {
  extractDocxXmlText,
  parsePastedScript,
  planScriptImport,
  readDocxText,
  readScriptImportFiles,
} from '../app/utils/scriptVideoScriptImport'

function makeDocx(paragraphs: string[], filename = '剧本.docx') {
  const body = paragraphs
    .map(line => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`)
    .join('')
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`
  return makeZip([{ name: 'word/document.xml', data: xml }], filename)
}

test('粘贴单集与多集剧本均可准确识别拆分', () => {
  const single = parsePastedScript('雨夜茶馆。\n沈青推门而入。', '初遇')
  assert.equal(single.episodes.length, 1)
  assert.equal(single.episodes[0]!.title, '初遇')
  assert.equal(single.episodes[0]!.number, undefined)

  const multi = parsePastedScript([
    '剧名说明',
    '第一集 初入山门',
    '阿明踏上青石台阶。',
    '第2集 秘境试炼',
    '长老展开卷轴。',
    'EP 3 剑阵开启',
    '灵剑齐鸣。',
  ].join('\n'))
  assert.equal(multi.episodes.length, 3)
  assert.deepEqual(multi.episodes.map(ep => [ep.number, ep.title]), [
    [1, '第一集 初入山门'],
    [2, '第2集 秘境试炼'],
    [3, 'EP 3 剑阵开启'],
  ])
  assert.match(multi.episodes[0]!.script, /剧名说明/u)
  assert.match(multi.episodes[2]!.script, /灵剑齐鸣/u)
})

test('DOCX 正文解析保留换行、制表符、实体转义并忽略修订删除内容', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>第1集 雾中客栈</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>林青</w:t><w:tab/><w:t>说：&quot;风 &amp; 雨&quot;</w:t><w:br/><w:t>推门而出。</w:t></w:r>
      <w:del><w:r><w:delText>废稿内容</w:delText></w:r></w:del>
    </w:p>
  </w:body>
</w:document>`
  const parsed = extractDocxXmlText(xml)
  assert.equal(parsed, '第1集 雾中客栈\n林青\t说："风 & 雨"\n推门而出。')

  const docx = makeDocx(['第1集 山雨', '阿明停下脚步。', '第2集 破局', '白画扇现身。'], '两集合集.docx')
  const text = await readDocxText(docx)
  assert.match(text, /第1集 山雨/u)
  const imported = await readScriptImportFiles([docx])
  assert.equal(imported.episodes.length, 2)
  assert.deepEqual(imported.episodes.map(ep => ep.number), [1, 2])
})

test('ZIP 与多文件混合导入支持 txt / md / docx 并跳过系统杂项', async () => {
  const docx = makeDocx(['第3集 决战', '剑气冲霄。'], 'ep03.docx')
  const docxBytes = Buffer.from(await docx.arrayBuffer())
  const archive = makeZip([
    { name: '__MACOSX/._ep01.txt', data: 'junk' },
    { name: 'scripts/第01集-起风.txt', data: '1-1 山谷\n风声呼啸。' },
    { name: 'scripts/ep02.md', data: '# 第2集 问剑\n师父点头。' },
    { name: 'scripts/ep03.docx', data: docxBytes },
    { name: 'scripts/cover.png', data: 'binary' },
  ], '全剧剧本.zip')

  const result = await readScriptImportFiles([archive])
  assert.equal(result.episodes.length, 3)
  assert.deepEqual(result.episodes.map(ep => ep.number), [1, 2, 3])
  assert.equal(result.skipped.length, 1)
  assert.match(result.skipped[0]!, /cover\.png/u)
})

test('含场次标记的章节文件按集号合并并统计预计时长', async () => {
  const ch1 = new File([
    '场次：1-01\n【本场预计时长】：12秒\n少年推门。\n场次：2-01\n【本场预计时长】：15秒\n长街灯火。',
  ], '第1章.txt')
  const ch2 = new File([
    '继续沿街奔跑。\n场次：2-02\n【本场预计时长】：10秒\n城门关闭。',
  ], '第2章.txt')

  const result = await readScriptImportFiles([ch1, ch2])
  assert.equal(result.sceneGrouped, true)
  assert.equal(result.episodes.length, 2)
  assert.deepEqual(result.episodes.map(ep => [ep.number, ep.expectedDuration]), [
    [1, 12],
    [2, 25],
  ])
  assert.match(result.episodes[1]!.script, /继续沿街奔跑/u)
})

test('导入规划保护已有分镜分集，并复用新建项目的初始空白分集', () => {
  const items = [
    { number: 1, title: '第1集 新稿', script: '剧本1' },
    { number: 2, title: '第2集 新稿', script: '剧本2' },
  ]

  // 新建项目仅有一个空白占位分集：智能合并时第 1 集复用它，第 2 集新增
  const freshPlan = planScriptImport(items, [
    { id: 'ep-blank', number: 1, title: '未命名分集', hasScript: false, hasStoryboard: false, hasVideo: false },
  ], 'merge')
  assert.deepEqual(freshPlan.map(row => [row.action, row.targetEpisodeId, row.number]), [
    ['update', 'ep-blank', 1],
    ['create', undefined, 2],
  ])

  // 第 1 集已有分镜受保护，第 2 集无分镜允许覆盖
  const protectedPlan = planScriptImport(items, [
    { id: 'ep-1', number: 1, title: '旧第1集', hasScript: true, hasStoryboard: true, hasVideo: false },
    { id: 'ep-2', number: 2, title: '旧第2集', hasScript: true, hasStoryboard: false, hasVideo: false },
  ], 'merge')
  assert.equal(protectedPlan[0]!.action, 'create')
  assert.equal(protectedPlan[0]!.protectedExisting, true)
  assert.equal(protectedPlan[0]!.number, 3)
  assert.equal(protectedPlan[1]!.action, 'update')
  assert.equal(protectedPlan[1]!.targetEpisodeId, 'ep-2')

  // 单集写入当前分集模式
  const currentPlan = planScriptImport([items[0]!], [
    { id: 'ep-1', number: 1, title: '旧第1集', hasScript: true, hasStoryboard: true, hasVideo: false },
  ], 'current', 'ep-1')
  assert.equal(currentPlan[0]!.action, 'update')
  assert.equal(currentPlan[0]!.targetEpisodeId, 'ep-1')
})
