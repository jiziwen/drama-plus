import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import type { PlaybackDuration } from '../src/services/script-video-playback-duration.js'

test('全项目按选用视频的真实时长累加，切换版本和删除分集后更新，忽略预设秒数', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sv-playback-'))
  process.env.SQLITE_PATH = join(root, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = join(root, 'static')
  const videos = join(root, 'static/videos')
  await mkdir(videos, { recursive: true })
  const { default: app, scriptVideoStore: store } = await import('../src/routes/script-video.js')
  const { db } = await import('../src/db/index.js')
  const { ffmpegPath } = await import('../src/utils/ffmpeg.js')
  t.after(async () => {
    await store.close()
    db.$client.close()
    await rm(root, { recursive: true, force: true })
  })
  for (const [name, duration] of [['one', 1.25], ['two', 2.5]]) {
    execFileSync(ffmpegPath, ['-loglevel', 'error', '-f', 'lavfi', '-i',
      `color=s=96x54:r=24:d=${duration}`, '-c:v', 'libx264', join(videos, name + '.mp4')], { windowsHide: true })
  }
  const { id } = await store.create('计时样片')
  const url = `/projects/${id}/playback-duration`
  const read = async () => {
    for (let i = 0; i < 100; i++) {
      const res = await app.request(url)
      assert.equal(res.status, 200)
      const stats: PlaybackDuration = (await res.json()).data
      if (!stats.pending) return stats
      await pause(50)
    }
    assert.fail('视频时长统计超时')
  }
  assert.deepEqual(await read(), { estimatedSeconds: 0, seconds: 0, measured: 0, unavailable: 0, pending: 0 })
  const one = '/static/videos/one.mp4', two = '/static/videos/two.mp4'
  const card = (id: string, videoUrl?: string) => ({
    id, title: id, scene: '样片', version: 1, duration: 15, prompt: '空镜', shots: [], assetIds: [],
    status: videoUrl ? 'ready' : 'draft', videoUrl,
  })
  await store.mutate(id, ({ project }) => {
    const first = project.episodes[0]
    project.episodes.push({ ...first, id: 'ep2', number: 2, cards: [
      { ...card('b', two), status: 'draft', videoVersions: [{ url: two, duration: 14 }] },
      card('c', '/static/videos/missing.mp4'),
    ] })
    first.cards = [{ ...card('a', one), videoVersions: [{ url: one }, { url: two }] }, card('draft')]
    return { documentChanged: true, result: null }
  })
  assert.deepEqual(await read(), { estimatedSeconds: 60, seconds: 3.75, measured: 2, unavailable: 1, pending: 0 })
  await store.mutate(id, ({ project }) => {
    project.episodes[0].cards[0].videoUrl = two
    project.episodes[0].cards[1].duration = 12.5
    return { documentChanged: true, result: null }
  })
  assert.deepEqual(await read(), { estimatedSeconds: 57.5, seconds: 5, measured: 2, unavailable: 1, pending: 0 })
  await store.mutate(id, ({ project }) => {
    project.episodes.pop()
    return { documentChanged: true, result: null }
  })
  assert.deepEqual(await read(), { estimatedSeconds: 27.5, seconds: 2.5, measured: 1, unavailable: 0, pending: 0 })
  assert.equal((await app.request('/projects/not-here/playback-duration')).status, 404)
})
