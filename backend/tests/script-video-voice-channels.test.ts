import assert from 'node:assert/strict'
import test from 'node:test'
import { voiceChannelsForProvider } from '../src/services/script-video-voice-channels.js'

test('同平台独立渠道可复用模型配置，账号身份保持独立且同名可区分', () => {
  const accounts = [{ id: 'first', name: '演示' }, { id: 'second', name: '演示' }]
  const rows = [{ id: 12, name: '主服务', accountId: 'first', isActive: true, visible: true }]
  for (const platform of ['jimeng', 'libtv'] as const) {
    const options = voiceChannelsForProvider(platform, accounts, rows)
    assert.deepEqual(options.map(o => [o.configId, o.accountId]), [[12, 'first'], [12, 'second']])
    assert.notEqual(options[0]!.label, options[1]!.label)
  }
})

test('已停用或不在当前可见分组的渠道不能借用其他渠道的配置', () => {
  const accounts = ['first', 'private', 'disabled'].map(id => ({ id, name: id }))
  const rows = accounts.map(({ id }, index) => ({
    id: index + 1, name: id, accountId: id, isActive: id !== 'disabled', visible: id !== 'private',
  }))
  const options = voiceChannelsForProvider('jimeng', accounts, rows)
  assert.deepEqual(options.map(o => [o.configId, o.disabledReason]), [[1, ''], [3, '服务已停用']])
  assert.equal(voiceChannelsForProvider('libtv', accounts, [])[0]!.disabledReason, '未配置视频服务')
})
