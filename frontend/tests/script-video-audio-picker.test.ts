import test from 'node:test'
import assert from 'node:assert/strict'
import { filterProjectAudio, referenceAudioError } from '../app/utils/scriptVideoAudioPicker.ts'

test('音频库按项目、类型和名称搜索，去重不隐藏其他造型名或来源项目', () => {
  const a = { projectId: 'a', projectTitle: '族谱', assetId: '1', kind: 'character' as const, name: '小满_长衫',
    audio: { name: 'Sample.wav', url: '/static/uploads/a.wav' } }
  const b = { ...a, assetId: '2', name: '小满_短打' }
  const c = { ...a, projectId: 'b', projectTitle: '短剧', kind: 'audio' as const, name: '参考音' }
  const items = [a, b, c]
  assert.deepEqual(filterProjectAudio(items, '', '', ''), [a, c])
  assert.deepEqual(filterProjectAudio(items, 'a', '族谱 短打 sample', ''), [b])
  assert.deepEqual(filterProjectAudio(items, '', '', 'audio'), [c])
  assert.deepEqual(filterProjectAudio(items, 'b', '长衫', ''), [])
})

test('本地音频校验保持 MP3 / WAV 和 15 MB 的上传限制', () => {
  assert.equal(referenceAudioError({ name: 'a.MP3', size: 15 * 1024 * 1024 }), '')
  assert.equal(referenceAudioError({ name: 'a.wav', size: 1 }), '')
  assert.ok(referenceAudioError({ name: 'a.wav', size: 0 }))
  assert.ok(referenceAudioError({ name: 'a.wav', size: 15 * 1024 * 1024 + 1 }))
  assert.ok(referenceAudioError({ name: 'a.txt', size: 12 }))
})
