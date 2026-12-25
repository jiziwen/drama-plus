import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  normalizeScriptVideoAspectRatio,
  resolveScriptVideoAspectRatio,
  scriptVideoModelAspectRatios,
} from '../src/services/script-video-aspect-ratio.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'

test('项目默认视频比例 defaultVideoAspectRatio 持久化、拒绝非法值并自动继承到新建分集', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-aspect-ratio-'))
  const store = new ScriptVideoStore(dir)
  try {
    const project = await store.create('竖屏短剧测试')

    // 非法比例报错
    await assert.rejects(
      () => store.applyChanges(project.id, {
        clientId: 'editor',
        sequence: 1,
        changes: [{ target: 'project', fields: { 'settings.defaultVideoAspectRatio': '99:1' } }],
      }),
      /项目默认视频比例无效/,
    )

    // 写入合法默认比例 9:16
    const updated = await store.applyChanges(project.id, {
      clientId: 'editor',
      sequence: 2,
      changes: [{ target: 'project', fields: { 'settings.defaultVideoAspectRatio': '9:16' } }],
    })
    assert.equal(updated.project.settings?.defaultVideoAspectRatio, '9:16')

    // 新增分集自动继承项目默认比例
    const withNewEp = await store.applyChanges(project.id, {
      clientId: 'editor',
      sequence: 3,
      changes: [{
        target: 'episode',
        id: 'episode-2',
        fields: { id: 'episode-2', number: 2, title: '第 2 集', script: '', confirmedScript: '', cards: [] },
      }],
    })
    const ep2 = withNewEp.project.episodes.find(e => e.id === 'episode-2')
    assert.equal(ep2?.aspectRatio, '9:16')

    // 分集独立覆盖支持 21:9 / adaptive 并拦截非法值
    const overridden = await store.applyChanges(project.id, {
      clientId: 'editor',
      sequence: 4,
      changes: [{ target: 'episode', id: 'episode-2', fields: { aspectRatioOverride: '21:9' } }],
    })
    assert.equal(overridden.project.episodes.find(e => e.id === 'episode-2')?.aspectRatioOverride, '21:9')

    await assert.rejects(
      () => store.applyChanges(project.id, {
        clientId: 'editor',
        sequence: 5,
        changes: [{ target: 'episode', id: 'episode-2', fields: { aspectRatioOverride: 'bad' } }],
      }),
      /分集视频比例覆盖无效/,
    )

    // 取消项目默认比例后正常回落
    const cleared = await store.applyChanges(project.id, {
      clientId: 'editor',
      sequence: 6,
      changes: [{ target: 'project', unset: ['settings.defaultVideoAspectRatio'] }],
    })
    assert.equal(cleared.project.settings?.defaultVideoAspectRatio, undefined)
    assert.equal(normalizeScriptVideoAspectRatio(' 3:4 '), '3:4')
    assert.equal(
      resolveScriptVideoAspectRatio({
        projectDefault: '21:9',
        supported: scriptVideoModelAspectRatios('volcengine', 'doubao-seedance-1-5-pro'),
      }),
      '16:9',
    )
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
