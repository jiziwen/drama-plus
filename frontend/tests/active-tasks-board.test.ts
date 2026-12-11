import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterActiveTasks,
  filterHistoryTasks,
  formatHistoryTime,
  formatTaskElapsed,
  resolveTaskTargetRoute,
  type ActiveTaskHistoryItem,
  type ActiveTaskItem,
} from '../app/utils/activeTasksBoard'

const sampleItems: ActiveTaskItem[] = [
  {
    id: '1',
    type: 'video',
    title: '片段 10 · 筹建东瀛公司',
    projectId: 'p1',
    projectTitle: '大楚权谋',
    episodeLabel: '第 63 集',
    episodeId: 'e1',
    cardId: 'c1',
    status: 'running',
    stage: '视频渲染中',
    provider: 'LibTV',
    model: 'seedance_2.5',
    elapsedSec: 360,
    progress: 70,
    slow: true,
    upstreamId: 'libtv_1',
    startedAt: '2026-12-10T03:00:00Z',
    owner: 'admin',
    targetRoute: '/script-to-video?project=p1&episode=e1',
  },
  {
    id: '2',
    type: 'image',
    title: '资产参考图 · 楚逸_龙袍',
    projectId: 'p2',
    projectTitle: '修仙录',
    episodeLabel: '项目资产库',
    episodeId: null,
    cardId: null,
    status: 'queued',
    stage: '排队等待执行',
    provider: '即梦生图',
    model: 'jimeng-4.0',
    elapsedSec: 12,
    progress: null,
    slow: false,
    upstreamId: '#2',
    startedAt: '2026-12-10T03:05:00Z',
    owner: 'admin',
    targetRoute: '/script-to-video?project=p2',
  },
]

test('formatTaskElapsed 正确格式化秒/分/小时与空值', () => {
  assert.equal(formatTaskElapsed(null), '—')
  assert.equal(formatTaskElapsed(25), '25秒')
  assert.equal(formatTaskElapsed(125), '2分05秒')
  assert.equal(formatTaskElapsed(3665), '1时01分')
})

test('filterActiveTasks 支持类型、项目、状态（含耗时较长）与关键词组合筛选', () => {
  assert.equal(filterActiveTasks(sampleItems, { type: 'video', project: 'all', status: 'all', search: '' }).length, 1)
  assert.equal(filterActiveTasks(sampleItems, { type: 'all', project: '修仙录', status: 'queued', search: '' }).length, 1)
  assert.equal(filterActiveTasks(sampleItems, { type: 'all', project: 'all', status: 'slow', search: '' }).length, 1)
  assert.equal(filterActiveTasks(sampleItems, { type: 'all', project: 'all', status: 'all', search: 'libtv_1' }).length, 1)
  assert.equal(filterActiveTasks(sampleItems, { type: 'asset', project: 'all', status: 'all', search: '' }).length, 0)
})

const sampleHistory: ActiveTaskHistoryItem[] = [
  {
    id: 'h1',
    type: 'video',
    title: '片段 03 · 客栈伏击',
    projectId: 'p1',
    projectTitle: '大楚权谋',
    episodeLabel: '第 3 集',
    episodeId: 'e3',
    cardId: 'c3',
    provider: 'LibTV',
    model: 'seedance_2.5',
    durationSec: 180,
    startedAt: '2026-12-10T10:00:00Z',
    finishedAt: '2026-12-10T10:03:00Z',
    ok: true,
    upstreamId: 'libtv_ok_1',
    owner: 'admin',
    targetRoute: '/script-to-video?project=p1&episode=e3',
  },
  {
    id: 'h2',
    type: 'image',
    title: '资产参考图 · 青瓷茶盏',
    projectId: 'p2',
    projectTitle: '修仙录',
    episodeLabel: '项目资产库',
    episodeId: null,
    cardId: null,
    provider: '即梦 CLI',
    model: 'jimeng-3.0',
    durationSec: 45,
    startedAt: '2026-12-09T08:00:00Z',
    finishedAt: '2026-12-09T08:00:45Z',
    ok: false,
    reason: '通道并发超限 429',
    upstreamId: 'jm_err_2',
    owner: 'admin',
    targetRoute: '/script-to-video?project=p2',
  },
]

test('filterHistoryTasks 支持类型、项目、成败状态与失败原因检索', () => {
  assert.equal(filterHistoryTasks(sampleHistory, { type: 'all', project: 'all', status: 'ok', search: '' }).length, 1)
  assert.equal(filterHistoryTasks(sampleHistory, { type: 'all', project: 'all', status: 'fail', search: '' }).length, 1)
  assert.equal(filterHistoryTasks(sampleHistory, { type: 'image', project: '修仙录', status: 'fail', search: '429' }).length, 1)
  assert.equal(filterHistoryTasks(sampleHistory, { type: 'all', project: 'all', status: 'all', search: 'libtv_ok_1' }).length, 1)
})

test('resolveTaskTargetRoute 按当前新版/旧版主题自动补齐 interface 参数且保留原参数', () => {
  assert.equal(
    resolveTaskTargetRoute('/script-to-video?project=p1&episode=e3', 'cinematic'),
    '/script-to-video?project=p1&episode=e3&interface=cinematic',
  )
  assert.equal(
    resolveTaskTargetRoute('/script-to-video?project=p1&episode=e3&preview=cinematic', 'classic'),
    '/script-to-video?project=p1&episode=e3&interface=classic',
  )
  assert.equal(resolveTaskTargetRoute(null, 'cinematic'), null)
})

test('formatHistoryTime 正确区分今天、昨天与更早日期', () => {
  const now = new Date(2026, 11, 11, 16, 0, 0).getTime()
  const todayIso = new Date(2026, 11, 11, 9, 5, 0).toISOString()
  const yesterdayIso = new Date(2026, 11, 10, 21, 30, 0).toISOString()
  const earlierIso = new Date(2026, 11, 5, 14, 15, 0).toISOString()
  assert.equal(formatHistoryTime(todayIso, now), '今天 09:05')
  assert.equal(formatHistoryTime(yesterdayIso, now), '昨天 21:30')
  assert.equal(formatHistoryTime(earlierIso, now), '12-05 14:15')
})
