import assert from 'node:assert/strict'
import test from 'node:test'
import { TextModelJsonStringStream } from '../src/services/text-model-json-string.js'
import { normalizeTextModelJson } from '../src/services/text-model-structured-output.js'

test('only the selected string streams across keys, JSON escapes, and split surrogate pairs', () => {
  const stream = new TextModelJsonStringStream('answer')
  const parts = [' { "an', 'swer" : "答\\', 'n\\"句\\uD83', 'D', '\\uDE', '00"', ' }']
  assert.deepEqual(parts.map(part => stream.append(part)), ['', '答', '\n"句', '', '', '😀', ''])
  assert.deepEqual(JSON.parse(stream.json), { answer: '答\n"句😀' })
})

test('invalid and unfinished JSON emits only its decodable answer prefix', () => {
  const stream = new TextModelJsonStringStream('answer')
  assert.equal(stream.append('{"answer":"已有正文\\'), '已有正文')
  assert.equal(stream.append('q无效转义'), '')
  assert.throws(() => JSON.parse(stream.json), SyntaxError)
})

test('an unrelated field and a non-JSON response emit no answer text', () => {
  assert.equal(new TextModelJsonStringStream('answer').append('{"reasoning":"推理"}'), '')
  assert.equal(new TextModelJsonStringStream('answer').append('未包裹文本'), '')
})

test('a fenced JSON answer streams across split fences and a split language tag', () => {
  const stream = new TextModelJsonStringStream('answer')
  const fragments = ['`', '``J', 'S', 'ON\n{"an', 'swer":"第', '一句"', '}\n`', '``']
  assert.deepEqual(fragments.map(fragment => stream.append(fragment)), ['', '', '', '', '第', '一句', '', ''])
  assert.deepEqual(JSON.parse(normalizeTextModelJson(stream.json)), { answer: '第一句' })
})

test('JSON normalization preserves code fences inside the actual answer', () => {
  const answer = '示例\n```js\nconst x = 1\n```'
  const json = JSON.stringify({ answer })
  assert.equal(normalizeTextModelJson('  ```json\n' + json + '\n```\n'), json)
  assert.equal(normalizeTextModelJson('```\n' + json + '\n```'), json)
  assert.equal(normalizeTextModelJson(' \n' + json + '\n'), json)
  assert.throws(() => JSON.parse(normalizeTextModelJson('说明：\n```json\n' + json + '\n```')), SyntaxError)
})
