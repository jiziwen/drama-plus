import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ScriptVideoGenerationInput } from '../src/services/script-video-generation.js'
import type { ScriptVideoReferenceSettings } from '../src/services/script-video-reference-settings.js'

const script = '场景：外墙\n时间：早晨\n天气/环境：室外散射光'
const card = (id: string) => ({ id, title: id, scene: '外墙｜早晨', version: 2, status: 'draft', duration: 2,
  prompt: '小旗停步。', assetIds: [], shots: [{ id: id + '-1', duration: 2,
    camera: '平视固定', action: '小旗半抬右手扶住门闩。', dialogue: '无对白。' }] })

test('跨集参考帧只在手选后用于预览、导出和生成', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-episode-frames-'))
  process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = path.join(root, 'static')
  process.env.MYSQL_AUTO_IMPORT = 'false'
  const { ScriptVideoStore } = await import('../src/services/script-video-store.js')
  const stores = new Set<InstanceType<typeof ScriptVideoStore>>()
  const getQueue = Object.getOwnPropertyDescriptor(ScriptVideoStore.prototype, 'queue')!.get!
  t.mock.getter(ScriptVideoStore.prototype, 'queue', function (this: InstanceType<typeof ScriptVideoStore>) {
    stores.add(this)
    return getQueue.call(this)
  })
  const { createScriptVideoRoutes } = await import('../src/routes/script-video.js')
  const { scriptVideoOpeningImage } = await import('../src/services/script-video-generation.js')
  const { db } = await import('../src/db/index.js')
  const store = new ScriptVideoStore(path.join(root, 'projects'))
  stores.add(store)
  t.after(async () => {
    await Promise.all([...stores].map(item => item.close()))
    db.$client.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const videos = path.join(root, 'static/videos')
  await fs.mkdir(videos, { recursive: true })
  const ffmpeg = process.env.FFMPEG_BIN || createRequire(import.meta.url)('ffmpeg-static')
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x747474:s=160x90:r=12:d=2',
    '-vf', 'drawgrid=w=12:h=10:t=2:c=0x494949', '-c:v', 'libx264', path.join(videos, 'prior.mp4')])
  for (const name of ['archived', 'newer', 'result', 'result-next']) await fs.copyFile(path.join(videos, 'prior.mp4'), path.join(videos, name + '.mp4'))
  const videoUrl = '/static/videos/prior.mp4', archivedUrl = '/static/videos/archived.mp4', newerUrl = '/static/videos/newer.mp4'
  const { id } = await store.create('跨集参考帧')
  const { priorId, episodeId } = await store.mutate(id, record => {
    const previous = record.project.episodes[0]
    previous.number = 1
    previous.confirmed = true
    previous.confirmedScript = script
    previous.cards = [
      { ...card('earlier'), status: 'ready', videoUrl: newerUrl },
      { ...card('prior-last'), status: 'ready', videoUrl,
        videoVersions: [{ url: archivedUrl, duration: 2 }, { url: videoUrl, duration: 2 }],
        ending: '小旗半抬右手扶住门闩。下一段从本段尾帧继续。' },
    ]
    const now = new Date().toISOString()
    previous.tasks = [{ id: 'prior-job', cardId: 'prior-last', cardVersion: 2, taskId: 101,
      status: 'completed', videoUrl, duration: 2, createdAt: now }]
    record.jobs.push({ id: 'prior-job', projectId: id, episodeId: previous.id, cardId: 'prior-last', cardVersion: 2,
      taskId: 101, action: 'video', status: 'completed', videoDuration: 2, createdAt: now, updatedAt: now })
    const next = { ...structuredClone(previous), id: 'next-episode', title: '第二集', number: 2, tasks: [], cards: [
      { ...card('next-first'), opening: '同一镜头续接上一段尾帧，小旗半抬右手扶住门闩。' }, card('next-second'),
    ] }
    record.project.episodes.push(next, { ...structuredClone(next), id: 'unrelated', title: '第三集', number: 3, cards: [] })
    return { documentChanged: true, result: { priorId: previous.id, episodeId: next.id } }
  })
  const accepted: ScriptVideoGenerationInput[] = []
  const unused = () => { throw new Error('不应调用文本生成或恢复服务') }
  const app = createScriptVideoRoutes(store, {
    generateScriptVideoOutline: unused, generateScriptVideoCards: unused, reviseScriptVideoCard: unused,
    recoverVideoTask: unused, assertScriptVideoFormal() {},
    async getScriptVideoGeneration(taskId) {
      return { taskId, status: 'completed', stage: 'completed',
        videoUrl: taskId === 101 ? videoUrl : taskId === 501 ? '/static/videos/result.mp4' : '/static/videos/result-next.mp4' }
    },
    async startScriptVideoGeneration(input) {
      const taskId = 501 + accepted.length
      accepted.push(input)
      const source = input.continuationSource
      const imageUrl = source && await scriptVideoOpeningImage(source)
      assert.ok(!source || imageUrl)
      return { taskId, status: 'processing', lightingRanges: input.lightingRanges?.slice(), ...(source && imageUrl && { continuation: {
        previousCardId: source.previousCardId, previousTaskId: source.previousTaskId, previousVideoUrl: source.videoUrl,
        ...(source.sourceEpisodeId && { previousEpisodeId: source.sourceEpisodeId }),
        ...(source.manualSeconds !== undefined && { manualSeconds: source.manualSeconds }), mode: 'reference', imageUrl,
      } }) }
    },
  })
  const base = '/projects/' + id + '/episodes/' + episodeId, framesRoute = '/cards/next-first/reference-frames'
  const headers = { 'Content-Type': 'application/json', 'X-Script-Video-Session': '12345678-1234-4567-8234-123456789012' }
  const post = (route: string, body: object) => app.request(base + route, { method: 'POST', headers, body: JSON.stringify(body) })
  async function read(route: string, body: object = {}) {
    const response = await post(route, body)
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.json()).data
  }
  const settings = (value?: ScriptVideoReferenceSettings) => store.mutate(id, record => {
    const target = record.project.episodes.find(episode => episode.id === episodeId).cards[0]
    if (value) target.referenceFrameSettings = value
    else delete target.referenceFrameSettings
    return { documentChanged: true, result: null }
  })
  const submit = () => post('/cards/next-first/video', { expectedCardVersion: 2, configId: 1,
    model: 'seedance2.5-ae-480p', aspectRatio: '16:9', resolution: '480p' })

  await t.test('分集上下文只加载相邻两集，并保持上一集文档和任务只读', async () => {
    const scoped = await store.episodeSnapshot(id, episodeId)
    const references = await store.episodeSnapshot(id, episodeId, true)
    assert.deepEqual(scoped.project.episodes.map(episode => episode.id), [episodeId])
    assert.deepEqual(references.project.episodes.map(episode => episode.id), [priorId, episodeId])
    assert.equal(references.episodeRevision, scoped.episodeRevision)
    assert.equal(references.jobs.find(job => job.id === 'prior-job')?.episodeId, priorId)
    const before = (await store.get(id)).episodes.find(episode => episode.id === priorId)
    await store.mutateEpisode(id, episodeId, record => {
      record.project.episodes.find(episode => episode.id === priorId).title = '不能被本集保存覆盖'
      record.jobs.find(job => job.id === 'prior-job')!.status = 'failed'
      record.project.episodes.find(episode => episode.id === episodeId).title = '第二集制作'
      return { documentChanged: true, result: null }
    }, true)
    assert.deepEqual((await store.get(id)).episodes.find(episode => episode.id === priorId), before)
    assert.equal((await store.listJobs(id, priorId)).find(job => job.id === 'prior-job')?.status, 'completed')
    assert.equal((await store.get(id)).episodes.find(episode => episode.id === episodeId).title, '第二集制作')
  })

  await t.test('跨集续接与同场只提供成片候选，未选帧时预览和导出不附图', async () => {
    const selected = await read(framesRoute, { scope: 'automatic' })
    assert.deepEqual([selected.tail.state, selected.lighting[0].state], ['off', 'off'])
    assert.equal(selected.tail.videoUrl, undefined)
    assert.equal(selected.projectSources, undefined)
    const catalog = await read(framesRoute)
    assert.equal(catalog.previousPlayableSource.videoUrl, videoUrl)
    for (const row of [catalog.tail, catalog.lighting[0]]) {
      assert.equal(row.videoUrl, videoUrl)
      assert.match(row.sourceLabel, /上一集.*第 2 段/u)
      assert.equal(row.imageUrl, undefined)
    }
    const preview = await read('/final-prompt', { cardId: 'next-first', cardVersion: 2 })
    assert.deepEqual(preview.images, [])
    assert.equal(preview.pending, undefined)
    const exported = await read('/continuations', { cardIds: ['next-first'] })
    assert.deepEqual(exported.continuations, {})
    assert.equal(exported.lightingRanges['next-first'][0].imageUrl, undefined)
  })

  await t.test('上一集末段排队时可直接提交首段，仍可另外手选已有成片', async () => {
    store.queue.reserve(id, priorId, headers['X-Script-Video-Session'], 'remake-last', ['prior-last'])
    try {
      const submission = await submit()
      assert.equal(submission.status, 201, await submission.clone().text())
      assert.equal(accepted.length, 1)
      assert.equal(accepted[0].continuationSource, undefined)
      assert.ok(accepted[0].lightingRanges?.every(range => !range.imageUrl))
      const completed = await app.request('/projects/' + id + '/video/501')
      assert.equal(completed.status, 200, await completed.clone().text())
      const tail = (await read(framesRoute, { kind: 'tail', seconds: 0.25, expectedVideoUrl: videoUrl })).candidate
      const light = (await read(framesRoute, { kind: 'lighting', startShot: 1, seconds: 0.5, expectedVideoUrl: videoUrl })).candidate
      await settings({ tail: { mode: 'manual', videoUrl, seconds: tail.seconds },
        lighting: { '1': { mode: 'manual', videoUrl, seconds: light.seconds } } })
      await store.mutate(id, record => {
        const prior = record.project.episodes.find(episode => episode.id === priorId).cards[1]
        prior.videoUrl = newerUrl
        prior.videoVersions.push({ url: newerUrl, duration: 2 })
        return { documentChanged: true, result: null }
      })
      const manual = await read(framesRoute)
      assert.deepEqual([manual.tail.state, manual.lighting[0].state], ['ready', 'ready'])
      assert.deepEqual([manual.tail.imageUrl, manual.lighting[0].imageUrl], [tail.imageUrl, light.imageUrl])
      assert.equal(manual.tail.videoUrl, videoUrl, '上一集换成新成片后仍保留明确选择的旧版')
      const preview = await read('/final-prompt', { cardId: 'next-first', cardVersion: 2 })
      assert.deepEqual(new Set(preview.images.map((item: { url: string }) => item.url)), new Set([tail.imageUrl, light.imageUrl]))
      const exported = await read('/continuations', { cardIds: ['next-first'] })
      assert.equal(exported.continuations['next-first'].previousCardId, 'prior-last')
      assert.equal(exported.continuations['next-first'].imageUrl, tail.imageUrl)
      assert.equal(exported.lightingRanges['next-first'][0].imageUrl, light.imageUrl)
    } finally {
      store.queue.release(id, priorId, headers['X-Script-Video-Session'], 'remake-last')
      await settings()
    }
    const cleared = await read(framesRoute)
    assert.deepEqual([cleared.tail.state, cleared.lighting[0].state], ['off', 'off'])
    assert.deepEqual([cleared.tail.imageUrl, cleared.lighting[0].imageUrl], [undefined, undefined])
  })

  await t.test('旧版未指定来源的手选设置仍校验相邻成片归属', async () => {
    const current = (await store.get(id)).episodes.find(episode => episode.id === priorId)
    await store.mutate(id, record => {
      const previous = record.project.episodes.find(episode => episode.id === priorId)
      const last = previous.cards[1]
      last.status = 'draft'
      delete last.videoUrl
      last.videoVersions = []
      previous.tasks = []
      return { documentChanged: true, result: null }
    })
    try {
      const unselected = await read(framesRoute)
      assert.equal(unselected.tail.videoUrl, undefined)
      assert.equal(unselected.previousPlayableSource.videoUrl, newerUrl)
      await settings({ tail: { mode: 'manual', videoUrl: newerUrl, seconds: 0.25 },
        lighting: { '1': { mode: 'manual', videoUrl: newerUrl, seconds: 0.5 } } })
      const invalid = await read(framesRoute)
      assert.deepEqual([invalid.tail.state, invalid.lighting[0].state], ['missing', 'missing'])
      assert.deepEqual([invalid.tail.imageUrl, invalid.lighting[0].imageUrl], [undefined, undefined])
      const preview = await read('/final-prompt', { cardId: 'next-first', cardVersion: 2 })
      assert.ok(preview.warnings.some((message: string) => message.includes('手选尾帧')))
      const submission = await submit()
      assert.equal(submission.status, 422, await submission.clone().text())
      assert.equal((await submission.json()).errorCode, 'REFERENCE_FRAME_UNAVAILABLE')
    } finally {
      await store.mutate(id, record => {
        const previous = record.project.episodes.find(episode => episode.id === priorId)
        previous.cards[1] = current.cards[1]
        previous.tasks = current.tasks
        return { documentChanged: true, result: null }
      })
      await settings()
    }
  })

  await t.test('已提交的手选帧锁定版本，来源脚本或正片更新不将结果标成历史', async () => {
    const choice = { mode: 'manual' as const, videoUrl: newerUrl, seconds: 0.25, sourceCardId: 'prior-last', sourceEpisodeId: priorId }
    await settings({ tail: choice, lighting: { '1': { ...choice, seconds: 0.5 } } })
    try {
      const submission = await submit()
      assert.equal(submission.status, 201, await submission.clone().text())
      assert.equal(accepted.length, 2)
      assert.equal(accepted[1].continuationSource?.videoUrl, newerUrl)
      assert.ok(accepted[1].lightingRanges?.[0].imageUrl)
      await store.mutate(id, record => {
        const prior = record.project.episodes.find(episode => episode.id === priorId).cards[1]
        prior.videoUrl = videoUrl
        prior.shots[0].action = '小旗半抬右手扶住门闩，左手握住钥匙。'
        return { documentChanged: true, result: null }
      })
      const before = (await store.get(id)).episodes.find(episode => episode.id === priorId)
      const completed = await app.request('/projects/' + id + '/video/502')
      assert.equal(completed.status, 200, await completed.clone().text())
      const project = await store.get(id)
      const episode = project.episodes.find(episode => episode.id === episodeId)
      assert.equal(episode.cards[0].status, 'ready')
      assert.equal(episode.cards[0].videoUrl, '/static/videos/result-next.mp4')
      const task = episode.tasks.find((item: { taskId?: number }) => item.taskId === 502)
      assert.equal(task.continuation.previousVideoUrl, newerUrl)
      assert.ok(task.lightingRanges[0].imageUrl)
      assert.equal(task.staleResult, undefined)
      assert.deepEqual(project.episodes.find(episode => episode.id === priorId), before)
    } finally {
      await settings()
    }
  })

  await t.test('下一集首段无需查询仍在生成的上一集末段', async () => {
    const refreshedProject = await store.create('跨集来源任务刷新')
    const refreshedId = refreshedProject.id
    const { sourceEpisodeId, nextEpisodeId } = await store.mutate(refreshedId, record => {
      const previous = record.project.episodes[0]
      previous.confirmed = true
      previous.confirmedScript = script
      previous.cards = [{ ...card('refresh-last'), ending: '小旗半抬右手扶住门闩。下一段从本段尾帧继续。' }]
      const next = { ...structuredClone(previous), id: 'refresh-next', title: '第二集', number: 2, tasks: [], cards: [
        { ...card('refresh-first'), opening: '同一镜头续接上一段尾帧，小旗半抬右手扶住门闩。' },
      ] }
      record.project.episodes.push(next)
      return { documentChanged: true, result: { sourceEpisodeId: previous.id, nextEpisodeId: next.id } }
    })
    const statusReads: number[] = []
    const refreshedInputs: ScriptVideoGenerationInput[] = []
    const refreshApp = createScriptVideoRoutes(store, {
      generateScriptVideoOutline: unused, generateScriptVideoCards: unused, reviseScriptVideoCard: unused,
      recoverVideoTask: unused, assertScriptVideoFormal() {},
      async getScriptVideoGeneration(taskId) {
        statusReads.push(taskId)
        return { taskId, status: 'processing', stage: 'polling' }
      },
      async startScriptVideoGeneration(input) {
        refreshedInputs.push(input)
        return { taskId: 700 + refreshedInputs.length, status: 'processing' }
      },
    })
    const submitRefresh = (episodeId: string, cardId: string) => refreshApp.request('/projects/' + refreshedId + '/episodes/' + episodeId + '/cards/' + cardId + '/video', {
      method: 'POST', headers, body: JSON.stringify({ expectedCardVersion: 2, configId: 1,
        model: 'seedance2.5-ae-480p', aspectRatio: '16:9', resolution: '480p' }),
    })
    const sourceSubmission = await submitRefresh(sourceEpisodeId, 'refresh-last')
    assert.equal(sourceSubmission.status, 201, await sourceSubmission.clone().text())
    assert.equal((await store.listJobs(refreshedId, sourceEpisodeId))[0].status, 'running')
    const nextSubmission = await submitRefresh(nextEpisodeId, 'refresh-first')
    assert.equal(nextSubmission.status, 201, await nextSubmission.clone().text())
    assert.equal(refreshedInputs.length, 2)
    assert.equal(refreshedInputs[1].continuationSource, undefined)
    assert.ok(refreshedInputs[1].lightingRanges?.every(range => !range.imageUrl))
    assert.deepEqual(statusReads, [])
    assert.equal((await store.listJobs(refreshedId, sourceEpisodeId))[0].status, 'running')
  })

  await t.test('上下集同批完成时，上一集重做不影响下一集手选旧版本', async () => {
    const simultaneousProject = await store.create('跨集同批出片')
    const simultaneousId = simultaneousProject.id
    const { sourceEpisodeId, nextEpisodeId } = await store.mutate(simultaneousId, record => {
      const previous = record.project.episodes[0]
      previous.confirmed = true
      previous.confirmedScript = script
      previous.cards = [{ ...card('simultaneous-last'), status: 'ready', videoUrl, videoVersions: [{ url: videoUrl, duration: 2 }],
        ending: '小旗半抬右手扶住门闩。下一段从本段尾帧继续。' }]
      const next = { ...structuredClone(previous), id: 'simultaneous-next', title: '第二集', number: 2, tasks: [], cards: [
        { ...card('simultaneous-first'), status: 'ready', videoUrl: '/static/videos/result.mp4', videoVersions: [{ url: '/static/videos/result.mp4', duration: 2 }],
          referenceFrameSettings: { tail: { mode: 'manual', videoUrl, seconds: 0.25, sourceCardId: 'simultaneous-last', sourceEpisodeId: previous.id } },
          opening: '同一镜头续接上一段尾帧，小旗半抬右手扶住门闩。' },
      ] }
      record.project.episodes.push(next)
      return { documentChanged: true, result: { sourceEpisodeId: previous.id, nextEpisodeId: next.id } }
    })
    let completed = false
    const simultaneousApp = createScriptVideoRoutes(store, {
      generateScriptVideoOutline: unused, generateScriptVideoCards: unused, reviseScriptVideoCard: unused,
      recoverVideoTask: unused, assertScriptVideoFormal() {},
      async getScriptVideoGeneration(taskId) {
        return completed
          ? { taskId, status: 'completed', stage: 'completed', videoUrl: taskId === 801 ? newerUrl : '/static/videos/result-next.mp4' }
          : { taskId, status: 'processing', stage: 'polling' }
      },
      async startScriptVideoGeneration(input) {
        const source = input.continuationSource
        if (!source) return { taskId: 801, status: 'processing' }
        assert.equal(source.videoUrl, videoUrl)
        const imageUrl = await scriptVideoOpeningImage(source)
        assert.ok(imageUrl)
        return { taskId: 802, status: 'processing', lightingRanges: input.lightingRanges?.slice(), continuation: {
          previousCardId: source.previousCardId, previousVideoUrl: source.videoUrl, mode: 'reference', imageUrl,
          previousEpisodeId: source.sourceEpisodeId, manualSeconds: source.manualSeconds,
        } }
      },
    })
    const submitSimultaneous = (episodeId: string, cardId: string) => simultaneousApp.request('/projects/' + simultaneousId + '/episodes/' + episodeId + '/cards/' + cardId + '/video', {
      method: 'POST', headers, body: JSON.stringify({ expectedCardVersion: 2, configId: 1,
        model: 'seedance2.5-ae-480p', aspectRatio: '16:9', resolution: '480p' }),
    })
    // 先提交下集，使持久化任务顺序与剧情顺序相反。
    const nextSubmission = await submitSimultaneous(nextEpisodeId, 'simultaneous-first')
    assert.equal(nextSubmission.status, 201, await nextSubmission.clone().text())
    const sourceSubmission = await submitSimultaneous(sourceEpisodeId, 'simultaneous-last')
    assert.equal(sourceSubmission.status, 201, await sourceSubmission.clone().text())
    assert.deepEqual((await store.listJobs(simultaneousId)).map(job => job.taskId), [802, 801])
    completed = true
    const refreshed = await simultaneousApp.request('/projects/' + simultaneousId)
    assert.equal(refreshed.status, 200, await refreshed.clone().text())
    const project = (await refreshed.json()).data
    const previous = project.episodes.find((episode: { id: string }) => episode.id === sourceEpisodeId)
    const next = project.episodes.find((episode: { id: string }) => episode.id === nextEpisodeId)
    assert.equal(previous.cards[0].videoUrl, newerUrl)
    assert.equal(previous.tasks.find((task: { taskId?: number }) => task.taskId === 801).staleResult, undefined)
    assert.equal(next.cards[0].videoUrl, '/static/videos/result-next.mp4')
    const result = next.tasks.find((task: { taskId?: number }) => task.taskId === 802)
    assert.equal(result.status, 'completed')
    assert.equal(result.continuation.previousVideoUrl, videoUrl)
    assert.equal(result.staleResult, undefined)
  })

  await t.test('首段可手选上一集任一已有成片，保存后预览、导出和生成使用同一帧', async () => {
    const { id: projectId } = await store.create('上一集整集手选')
    const historicalUrl = '/static/videos/result-next.mp4'
    const { targetId } = await store.mutate(projectId, record => {
      const oldest = record.project.episodes[0]
      oldest.number = 1
      oldest.confirmed = true
      oldest.confirmedScript = script
      oldest.cards = [{ ...card('older-clip'), status: 'ready', videoUrl: archivedUrl }]
      const previous = { ...structuredClone(oldest), id: 'whole-previous', title: '第二集', number: 2, cards: [
        { ...card('previous-first'), status: 'ready', videoUrl },
        card('previous-historical'),
        card('previous-last'),
      ] }
      const now = new Date().toISOString()
      previous.tasks = [{ id: 'historical-render', cardId: 'previous-historical', cardVersion: 1, taskId: 901,
        status: 'completed', staleResult: true, videoUrl: historicalUrl, duration: 2, createdAt: now }]
      record.jobs.push({ id: 'historical-render', projectId, episodeId: previous.id, cardId: 'previous-historical',
        cardVersion: 1, taskId: 901, action: 'video', status: 'completed', staleResult: true, videoDuration: 2, createdAt: now, updatedAt: now })
      const target = { ...structuredClone(previous), id: 'whole-target', title: '第三集', number: 3, tasks: [], cards: [
        { ...card('whole-first'), opening: '同一镜头续接上一段尾帧，小旗半抬右手扶住门闩。' },
        card('whole-second'),
      ] }
      record.project.episodes.push(previous, target)
      return { documentChanged: true, result: { targetId: target.id } }
    })
    const wholeBase = '/projects/' + projectId + '/episodes/' + targetId
    const firstRoute = '/cards/whole-first/reference-frames'
    const secondRoute = '/cards/whole-second/reference-frames'
    const request = (route: string, body: object = {}) => app.request(wholeBase + route, { method: 'POST', headers, body: JSON.stringify(body) })
    async function wholeRead(route: string, body: object = {}) {
      const response = await request(route, body)
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.json()).data
    }
    const final = () => wholeRead('/final-prompt', { cardId: 'whole-first', cardVersion: 2 })
    const initial = await wholeRead(firstRoute)
    assert.equal(initial.tail.imageUrl, undefined)
    assert.ok(initial.lighting.every((row: { imageUrl?: string }) => !row.imageUrl))
    assert.deepEqual((initial.previousEpisodeSources ?? []).map(({ cardId, videoUrl }: { cardId: string; videoUrl: string }) => ({ cardId, videoUrl })), [
      { cardId: 'previous-first', videoUrl }, { cardId: 'previous-historical', videoUrl: historicalUrl },
    ])
    assert.match(initial.previousEpisodeSources[0].sourceLabel, /上一集.*第 1 段/u)
    assert.match(initial.previousEpisodeSources[1].sourceLabel, /上一集.*第 2 段/u)
    assert.deepEqual((await final()).images, [])
    const second = await wholeRead(secondRoute)
    assert.equal(second.previousEpisodeSources, undefined)
    assert.equal(second.tail.videoUrl, undefined)

    const seek = { kind: 'tail', seconds: 0.25, sourceCardId: 'previous-first', expectedVideoUrl: videoUrl }
    for (const [route, candidate] of [
      [firstRoute, { ...seek, expectedVideoUrl: historicalUrl }],
      [firstRoute, { ...seek, sourceCardId: 'previous-last' }],
    ] as const) {
      const rejected = await request(route, candidate)
      assert.equal(rejected.status, 409, await rejected.clone().text())
      assert.equal((await rejected.json()).errorCode, 'REFERENCE_FRAME_SOURCE_CHANGED')
    }
    for (const [route, candidate] of [
      [firstRoute, { ...seek, sourceCardId: 'older-clip', expectedVideoUrl: archivedUrl }],
      [secondRoute, seek],
    ] as const) {
      const selected = await wholeRead(route, candidate)
      assert.ok(selected.candidate.imageUrl, '任意片段可明确选择当前项目其它集的成片')
      assert.equal(selected.candidate.sourceCardId, candidate.sourceCardId)
    }
    const tail = (await wholeRead(firstRoute, seek)).candidate
    const light = (await wholeRead(firstRoute, { kind: 'lighting', startShot: 1, seconds: 0.5,
      sourceCardId: 'previous-historical', expectedVideoUrl: historicalUrl })).candidate
    assert.equal(tail.sourceCardId, 'previous-first')
    assert.equal(light.sourceCardId, 'previous-historical')
    assert.equal(tail.seconds, 0.25)
    assert.equal(light.seconds, 0.5)
    assert.ok(tail.imageUrl && light.imageUrl)
    assert.notEqual(tail.imageUrl, light.imageUrl)

    const referenceFrameSettings = {
      tail: { mode: 'manual', videoUrl: tail.videoUrl, seconds: tail.seconds, sourceCardId: tail.sourceCardId },
      lighting: { '1': { mode: 'manual', videoUrl: light.videoUrl, seconds: light.seconds, sourceCardId: light.sourceCardId } },
    }
    const saved = await app.request('/projects/' + projectId + '/changes', {
      method: 'PATCH', headers, body: JSON.stringify({
        clientId: 'manual-cross-episode-editor', sequence: 1, loadedEpisodeIds: [targetId],
        changes: [{ target: 'card', episodeId: targetId, id: 'whole-first', fields: { referenceFrameSettings } }],
      }),
    })
    assert.equal(saved.status, 200, await saved.clone().text())
    assert.deepEqual((await store.get(projectId)).episodes[2].cards[0].referenceFrameSettings, referenceFrameSettings)
    await store.mutate(projectId, record => {
      const source = record.project.episodes[1].cards[0]
      source.videoUrl = newerUrl
      source.videoVersions = [{ url: videoUrl, duration: 2 }, { url: newerUrl, duration: 2 }]
      return { documentChanged: true, result: null }
    })
    const outdated = await request(firstRoute, { ...seek, kind: 'lighting', startShot: 1 })
    assert.equal(outdated.status, 409, await outdated.clone().text())
    assert.equal((await outdated.json()).errorCode, 'REFERENCE_FRAME_SOURCE_CHANGED')
    assert.deepEqual((await wholeRead(firstRoute, seek)).candidate, tail)
    const manual = await wholeRead(firstRoute)
    assert.equal(manual.previousEpisodeSources[0].videoUrl, newerUrl)
    assert.equal(manual.tail.videoUrl, videoUrl, '已保存的取帧仍锁在原成片版本')
    assert.equal(manual.tail.imageUrl, tail.imageUrl)
    assert.equal(manual.lighting[0].imageUrl, light.imageUrl)
    assert.deepEqual(new Set((await final()).images.map((item: { url: string }) => item.url)), new Set([tail.imageUrl, light.imageUrl]))
    const delivered = await wholeRead('/continuations', { cardIds: ['whole-first'] })
    assert.equal(delivered.continuations['whole-first'].previousCardId, 'previous-first')
    assert.equal(delivered.continuations['whole-first'].imageUrl, tail.imageUrl)
    assert.equal(delivered.lightingRanges['whole-first'][0].imageUrl, light.imageUrl)
    const count = accepted.length
    const generate = () => request('/cards/whole-first/video', { expectedCardVersion: 2, configId: 1,
      model: 'seedance2.5-ae-480p', aspectRatio: '16:9', resolution: '480p' })
    const submission = await generate()
    assert.equal(submission.status, 201, await submission.clone().text())
    assert.equal(accepted.length, count + 1)
    assert.equal(accepted[count].continuationSource?.previousCardId, 'previous-first')
    assert.equal(accepted[count].continuationSource?.manualSeconds, tail.seconds)
    assert.equal(accepted[count].lightingRanges?.[0].imageUrl, light.imageUrl)
    const taskId = 500 + accepted.length
    assert.equal((await app.request('/projects/' + projectId + '/video/' + taskId)).status, 200)
    const episode = (await store.get(projectId)).episodes[2]
    const task = episode.tasks.find((item: { taskId?: number }) => item.taskId === taskId)
    assert.equal(task.continuation.imageUrl, tail.imageUrl)
    assert.equal(task.lightingRanges[0].imageUrl, light.imageUrl)
    assert.equal(task.staleResult, undefined)
    await store.mutate(projectId, record => {
      const source = record.project.episodes[1].cards[0]
      source.videoVersions = [{ url: newerUrl, duration: 2 }]
      return { documentChanged: true, result: null }
    })
    const invalidated = await final()
    assert.ok(invalidated.warnings.some((message: string) => message.includes('手选尾帧')))
    assert.ok(!invalidated.images.some((item: { url: string }) => item.url === tail.imageUrl))
    const blocked = await generate()
    assert.equal(blocked.status, 422)
    assert.equal((await blocked.json()).errorCode, 'REFERENCE_FRAME_UNAVAILABLE')
    assert.equal(accepted.length, count + 1)
  })
})
