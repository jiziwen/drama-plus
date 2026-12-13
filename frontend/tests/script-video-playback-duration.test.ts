import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playbackDurationLabel } from '../app/utils/scriptVideoPlaybackDuration'

test('小时显示和明细按项目累计，不按天归零，短视频不会显示成零', () => {
  const stats = { seconds: 4500, measured: 300, pending: 0, unavailable: 0 }
  const estimated = { ...stats, estimatedSeconds: 9010 }
  assert.equal(playbackDurationLabel(estimated).short, '预计 2.50 · 实际 1.25 小时')
  assert.match(playbackDurationLabel(estimated).detail, /预计 2 小时 30 分 10 秒[\s\S]*实际已出片 1 小时 15 分 0 秒/)
  assert.match(playbackDurationLabel({ ...estimated, pending: 1 }).short, /预计 2.50 小时 · 实际统计中/)
  assert.equal(playbackDurationLabel(stats).short, '已出片 1.25 小时')
  assert.match(playbackDurationLabel({ ...stats, seconds: 90061.25 }).detail, /25 小时 1 分 1 秒/)
  assert.match(playbackDurationLabel({ ...stats, seconds: 12 }).short, /<0.01 小时/)
  assert.match(playbackDurationLabel({ ...stats, pending: 1 }).short, /统计中/)
  assert.match(playbackDurationLabel({ ...stats, unavailable: 2 }).detail, /2 段无法读取/)
  assert.doesNotMatch(playbackDurationLabel({ ...stats, unavailable: 1, measured: 0, seconds: 0 }).short, /0.00/)
})
