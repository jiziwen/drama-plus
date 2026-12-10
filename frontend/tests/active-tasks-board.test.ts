import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterActiveTasks,
  formatTaskElapsed,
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
