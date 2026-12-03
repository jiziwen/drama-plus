import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { ScriptVideoAIError } from '../src/services/script-video-ai.js'

test('batched retry endpoints retain accepted cards and reset only an explicitly retried exhausted segment', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'script-video-segment-retry-'))
  const beforeDb = process.env.SQLITE_PATH, beforeData = process.env.HUOBAO_DATA_DIR
  process.env.SQLITE_PATH = path.join(directory, 'fixture.sqlite3')
  process.env.HUOBAO_DATA_DIR = directory
  const store = new ScriptVideoStore(path.join(directory, 'projects'))
  let closeDatabase: (() => void) | undefined
  let closeDefaultStore: (() => Promise<void>) | undefined
  try {
    const { createScriptVideoRoutes, scriptVideoStore } = await import('../src/routes/script-video.js')
    const { db, schema } = await import('../src/db/index.js')
    closeDatabase = () => db.$client.close()
    closeDefaultStore = () => scriptVideoStore.close()
    const now = new Date().toISOString()
    const [config] = db.insert(schema.aiServiceConfigs).values({ serviceType: 'text', provider: 'openai',
      name: 'Segment scope fixture', baseUrl: 'https://www.aicost.me/v1', apiKey: 'fixture', model: '["fixture-model"]',
      createdAt: now, updatedAt: now }).returning().all()
    const session = randomUUID()
    const headers = { 'content-type': 'application/json', 'X-Script-Video-Session': session }
    const production = { coreRhythm: '连续动作', characters: [] }
    for (const mode of ['retryCurrentSegment', 'restartAfterRepairs', 'ordinary-interruption'] as const) {
      let project = await store.create(mode)
      const episode = project.episodes[0]
      episode.script = episode.confirmedScript = '阿明推门进入院中。'
      episode.confirmed = episode.outlineConfirmed = true
      episode.cards = ['one', 'two', 'three', 'four'].map(id => ({ id, title: id, summary: id,
        duration: 30, shots: [], assetIds: [], prompt: '', version: 1, status: 'draft' }))
      project = await store.update(project.id, project, project.revision)
      const drafts = episode.cards.map((card: any) => ({ ...card, shots: [{ duration: 30 }], prompt: '已生成 ' + card.id }))
      let calls = 0
      const interrupted = mode === 'ordinary-interruption'
      const storyboardMode = mode === 'restartAfterRepairs' ? 'original' : undefined
      const app = createScriptVideoRoutes(store, {
        assertScriptVideoFormal: () => 0,
        generateScriptVideoCards: async (input, _runner, options) => {
          calls++
          assert.equal(input.storyboardMode, storyboardMode ?? 'cultivation')
          assert.equal(options?.batchSize, 1)
          if (calls === 1) {
            await options!.onProgress!({ phase: 'repairing', batchSize: 1, completed: 3, total: 4,
              repairAttempts: interrupted ? 5 : 3, ...(interrupted && { segmentRepairAttempts: 2 }), currentCardId: 'four' }, {
              cards: drafts.slice(0, 3), production, repairAttempts: interrupted ? 5 : 3,
              ...(interrupted && { repairCardId: 'four', segmentRepairAttempts: 2 }),
              candidate: { production, cards: drafts },
            })
            throw new ScriptVideoAIError(interrupted ? 'MODEL_TIMEOUT' : 'STORYBOARD_REPAIRS_EXHAUSTED', '第4段尚待修复')
          }
          assert.equal(options!.checkpoint?.cards.length, 3)
          assert.deepEqual(options!.checkpoint?.candidate?.cards, drafts)
          assert.deepEqual(options!.checkpoint?.cards, drafts.slice(0, 3))
          assert.equal(options!.checkpoint?.repairAttempts, interrupted ? 5 : 3)
          assert.equal(options!.checkpoint?.segmentRepairAttempts, interrupted ? 2 : 0)
          return { cards: drafts, production, attempts: 1, skillReads: [] }
        },
      })
      const root = `http://localhost/projects/${project.id}/episodes/${episode.id}`
      const post = (suffix: string, body: unknown) => app.request(root + suffix, { method: 'POST', headers,
        body: JSON.stringify(body) })
      assert.equal((await post('/lock', {})).status, 200)
      const common = { configId: config.id, model: 'fixture-model', storyboardMode }
      assert.equal((await post('/storyboard', { ...common, storyboardMode: 'unknown' })).status, 400)
      const first = await post('/storyboard', common)
      assert.equal(first.status, 201)
      const firstJob = ((await first.json()) as any).data
      assert.equal(firstJob.storyboardMode, storyboardMode ?? 'cultivation')
      const firstId = firstJob.id
      const waitForJob = async (id: string) => {
        for (let count = 0; count < 100; count++) {
          const current = await store.getJob(project.id, id)
          if (current.status === 'completed' || current.status === 'failed') return current
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        assert.fail('offline job did not finish')
      }
      assert.equal((await waitForJob(firstId)).status, 'failed')
      if (!interrupted) {
        const noReset = await post('/storyboard', { ...common, resumeFromJobId: firstId })
        assert.equal(noReset.status, 409, 'exhausted budgets require explicit continuation')
      } else {
        const invalidReset = await post('/storyboard', { ...common, resumeFromJobId: firstId, retryCurrentSegment: true })
        assert.equal(invalidReset.status, 409, 'ordinary interruptions cannot silently receive a new budget')
      }
      const stale = await post('/storyboard', { ...common, model: 'changed', resumeFromJobId: firstId,
        ...(!interrupted && { retryCurrentSegment: true }) })
      assert.equal(stale.status, 409)
      assert.match(((await stale.json()) as any).message, /文字模型已变化/)
      const otherMode = await post('/storyboard', { ...common, storyboardMode: storyboardMode ? 'cultivation' : 'original',
        resumeFromJobId: firstId, ...(!interrupted && { retryCurrentSegment: true }) })
      assert.equal(otherMode.status, 409)
      assert.match(((await otherMode.json()) as any).message, /分镜模式已变化/)
      assert.equal(calls, 1)
      const continued = await post('/storyboard', { ...common, resumeFromJobId: firstId,
        ...(mode === 'retryCurrentSegment' && { retryCurrentSegment: true }),
        ...(mode === 'restartAfterRepairs' && { restartAfterRepairs: true }) })
      assert.equal(continued.status, 201)
      const nextId = ((await continued.json()) as any).data.id
      assert.equal((await waitForJob(nextId)).status, 'completed')
      assert.equal(calls, 2)
      assert.equal((await store.get(project.id)).episodes[0].cards[0].prompt, drafts[0].prompt)
    }

    // UI-only project settings (textSelection / storyboardMode / defaultVideoResolution / customStylePresets)
    // and implicit vs explicit global default text model must NOT falsely reject breakpoint resume.
    {
      let project = await store.create('resume-ui-settings')
      const episode = project.episodes[0]
      episode.script = episode.confirmedScript = '阿明推门进入院中。'
      episode.confirmed = episode.outlineConfirmed = true
      episode.cards = ['one', 'two'].map(id => ({ id, title: id, summary: id,
        duration: 30, shots: [], assetIds: [], prompt: '', version: 1, status: 'draft' }))
      project = await store.update(project.id, project, project.revision)
      const drafts = episode.cards.map((card: any) => ({ ...card, shots: [{ duration: 30 }], prompt: '已生成 ' + card.id }))
      let calls = 0
      const app = createScriptVideoRoutes(store, {
        assertScriptVideoFormal: () => 0,
        generateScriptVideoCards: async (_input, _runner, options) => {
          calls++
          if (calls === 1) {
            await options!.onProgress!({ phase: 'generating', batchSize: 1, completed: 1, total: 2, currentCardId: 'two' }, {
              cards: drafts.slice(0, 1), production,
            })
            throw new ScriptVideoAIError('MODEL_TIMEOUT', '第2段超时')
          }
          assert.equal(options!.checkpoint?.cards.length, 1)
          return { cards: drafts, production, attempts: 1, skillReads: [] }
        },
      })
      const root = `http://localhost/projects/${project.id}/episodes/${episode.id}`
      const post = (suffix: string, body: unknown) => app.request(root + suffix, { method: 'POST', headers, body: JSON.stringify(body) })
      assert.equal((await post('/lock', {})).status, 200)
      // Initial run explicitly sends the default configId/model
      const first = await post('/storyboard', { configId: config.id, model: 'fixture-model', combatEnabled: false })
      assert.equal(first.status, 201)
      const firstId = ((await first.json()) as any).data.id
      for (let i = 0; i < 100; i++) {
        if ((await store.getJob(project.id, firstId)).status === 'failed') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      // Mutate UI-only project settings (textSelection, storyboardMode, defaultVideoResolution, customStylePresets)
      let updated = await store.get(project.id)
      updated.settings = {
        ...updated.settings,
        textSelection: `${config.id}:fixture-model`,
        storyboardMode: 'cultivation',
        defaultVideoResolution: '720P',
        combatEnabled: false,
        systemPrompt: '',
      }
      await store.update(project.id, updated, updated.revision, session)
      // Resume omits configId/model (e.g. before frontend options loaded) -> resolves to same global default & succeeds
      const resumed = await post('/storyboard', { resumeFromJobId: firstId })
      assert.equal(resumed.status, 201, await resumed.clone().text())
      const resumedId = ((await resumed.json()) as any).data.id
      for (let i = 0; i < 100; i++) {
        if ((await store.getJob(project.id, resumedId)).status === 'completed') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert.equal((await store.getJob(project.id, resumedId)).status, 'completed')
      assert.equal(calls, 2)
    }

    // Canceling a rolling storyboard job after segments are saved preserves the checkpoint
    // without writing partial cards to the episode, and allows resuming from the next segment.
    {
      let project = await store.create('cancel-preserves-checkpoint')
      const episode = project.episodes[0]
      episode.script = episode.confirmedScript = '阿明推门进入院中。'
      episode.confirmed = true
      episode.cards = []
      project = await store.update(project.id, project, project.revision)
      const root = `http://localhost/projects/${project.id}/episodes/${episode.id}`
      const savedTwo = ['seg-1', 'seg-2'].map((id, idx) => ({
        id, title: `第1集·分镜${idx + 1}`, summary: id, duration: 15,
        shots: [{ id: `s-${idx}`, duration: 15, camera: '中景', action: '动作', dialogue: '' }],
        assetIds: [], combat: false, prompt: `第${idx + 1}段提示词`, preservePromptFormat: true, version: 1, status: 'draft',
      }))
      const segThree = {
        id: 'seg-3', title: '第1集·分镜3', summary: 'seg-3', duration: 10,
        shots: [{ id: 's-2', duration: 10, camera: '远景', action: '离开', dialogue: '' }],
        assetIds: [], combat: false, prompt: '第3段提示词', preservePromptFormat: true, version: 1, status: 'draft',
      }
      const gate = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
      const receivedCheckpoints: number[] = []
      const app = createScriptVideoRoutes(store, {
        assertScriptVideoFormal: () => 0,
        generateScriptVideoCards: async ({ signal }, _runner, options) => {
          const prior = options?.checkpoint?.cards ?? []
          receivedCheckpoints.push(prior.length)
          if (receivedCheckpoints.length === 1) {
            await options!.onProgress!(
              { phase: 'generating', completed: 2, total: 0, batchSize: 1 },
              { cards: savedTwo, attempts: 2 },
            )
            gate.started.resolve()
            await gate.release.promise
            signal?.throwIfAborted()
          }
          return { cards: [...prior, segThree], production, attempts: 1, skillReads: [] }
        },
      })
      const post = (suffix: string, body?: unknown) => app.request(root + suffix, {
        method: 'POST', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      assert.equal((await post('/lock', {})).status, 200)
      const first = await post('/storyboard', { configId: config.id, model: 'fixture-model' })
      assert.equal(first.status, 201)
      const firstId = ((await first.json()) as any).data.id
      await gate.started.promise
      const cancelRes = await app.request(`http://localhost/projects/${project.id}/jobs/${firstId}/cancel`, {
        method: 'POST', headers,
      })
      assert.equal(cancelRes.status, 200)
      const canceledJob = ((await cancelRes.json()) as any).data
      assert.equal(canceledJob.status, 'canceled')
      assert.equal(canceledJob.resumable, true)
      assert.equal(canceledJob.progress?.completed, 2)
      gate.release.resolve()
      // Partial segments stay in checkpoint only and must NOT appear in episode.cards before full completion.
      assert.equal((await store.get(project.id)).episodes[0].cards.length, 0)

      // Resume from canceled checkpoint continues from segment 3 and commits all 3 cards only upon completion.
      const resumed = await post('/storyboard', { configId: config.id, model: 'fixture-model', resumeFromJobId: firstId })
      assert.equal(resumed.status, 201, await resumed.clone().text())
      const resumedId = ((await resumed.json()) as any).data.id
      for (let i = 0; i < 100; i++) {
        if ((await store.getJob(project.id, resumedId)).status === 'completed') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert.equal((await store.getJob(project.id, resumedId)).status, 'completed')
      assert.deepEqual(receivedCheckpoints, [0, 2])
      assert.deepEqual((await store.get(project.id)).episodes[0].cards.map((c: any) => c.id), ['seg-1', 'seg-2', 'seg-3'])
    }

    // Asset updates (voice upload, alias/import) during storyboard generation must NOT discard
    // a finished storyboard as STALE; real script edits still produce STALE, which view=restore
    // exposes with staleCardCount (including legacy STALE jobs) and apply-stale adopts cleanly.
    {
      let project = await store.create('stale-relax-and-apply')
      const episode = project.episodes[0]
      episode.script = episode.confirmedScript = '方闲推门进屋。'
      episode.confirmed = true
      episode.cards = []
      project.assets = [
        { id: 'fx', kind: 'character', name: '方闲', image: '/static/fx.png', sourceEpisodes: [1] },
      ]
      project = await store.update(project.id, project, project.revision)
      const root = `http://localhost/projects/${project.id}/episodes/${episode.id}`
      const builtCards = ['c-1', 'c-2'].map((id, idx) => ({
        id, title: `第1集·分镜${idx + 1}`, summary: id, duration: 15,
        shots: [{ id: `s-${idx}`, duration: 15, camera: '中景', action: '@方闲推门。', dialogue: '' }],
        assetIds: ['fx'], combat: false, prompt: `第${idx + 1}段`, preservePromptFormat: true, version: 1, status: 'draft',
      }))
      const gate1 = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
      const gate2 = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() }
      let runCount = 0
      const app = createScriptVideoRoutes(store, {
        assertScriptVideoFormal: () => 0,
        generateScriptVideoCards: async () => {
          runCount++
          const gate = runCount === 1 ? gate1 : gate2
          gate.started.resolve()
          await gate.release.promise
          return { cards: builtCards, production, attempts: 1, skillReads: [] }
        },
      })
      const post = (suffix: string, body?: unknown) => app.request(root + suffix, {
        method: 'POST', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      assert.equal((await post('/lock', {})).status, 200)

      // Run 1: upload voice + add alias + import new asset while storyboard is running -> must commit cleanly!
      const r1 = await post('/storyboard', { configId: config.id, model: 'fixture-model' })
      assert.equal(r1.status, 201)
      const j1 = ((await r1.json()) as any).data.id
      await gate1.started.promise
      let mid = await store.get(project.id)
      mid.assets[0].voiceAudio = { url: '/static/uploads/fx.mp3', name: '方闲.mp3', mimeType: 'audio/mpeg', duration: 4 }
      mid.assets[0].aliases = ['闲儿']
      mid.assets.push({ id: 'extra', kind: 'prop', name: '茶杯', image: '/static/cup.png', sourceEpisodes: [1] })
      mid = await store.update(project.id, mid, mid.revision, session)
      gate1.release.resolve()
      for (let i = 0; i < 100; i++) {
        const s = await store.getJob(project.id, j1)
        if (s.status === 'completed' || s.status === 'failed') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const done1 = await store.getJob(project.id, j1)
      assert.equal(done1.status, 'completed', done1.error)
      assert.equal((await store.get(project.id)).episodes[0].cards.length, 2)

      // Run 2: edit script while running -> produces STALE with preserved cards -> view=restore reports staleCardCount -> apply-stale adopts!
      const r2 = await post('/storyboard', { configId: config.id, model: 'fixture-model' })
      assert.equal(r2.status, 201)
      const j2 = ((await r2.json()) as any).data.id
      await gate2.started.promise
      let edited = await store.get(project.id)
      edited.episodes[0].script = '方闲推门进屋，顺手倒茶。'
      edited.episodes[0].confirmedScript = edited.episodes[0].script
      edited = await store.update(project.id, edited, edited.revision, session)
      gate2.release.resolve()
      for (let i = 0; i < 100; i++) {
        const s = await store.getJob(project.id, j2)
        if (s.status === 'completed' || s.status === 'failed') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const done2 = await store.getJob(project.id, j2)
      assert.equal(done2.status, 'failed')
      assert.equal(done2.code, 'STALE')
      assert.equal(done2.staleResult, true)
      assert.equal(done2.staleCardCount, 2)

      // Strip staleCardCount from DB to simulate an older online STALE job -> view=restore must still compute staleCardCount=2!
      await store.mutate(project.id, record => {
        const targetJob = record.jobs.find(item => item.id === j2)
        if (targetJob) delete targetJob.staleCardCount
        return { result: null }
      })
      const restoredList = ((await (await app.request(`http://localhost/projects/${project.id}/jobs?episodeId=${episode.id}&view=restore`)).json()) as any).data
      const restoredStale = restoredList.find((item: any) => item.id === j2)
      assert.equal(restoredStale.code, 'STALE')
      assert.equal(restoredStale.staleResult, true)
      assert.equal(restoredStale.staleCardCount, 2)
      assert.equal(restoredStale.result, undefined)

      // Apply stale result -> adopts cards and marks job completed
      const applyRes = await app.request(`http://localhost/projects/${project.id}/jobs/${j2}/apply-stale`, {
        method: 'POST', headers,
      })
      assert.equal(applyRes.status, 200, await applyRes.clone().text())
      const appliedData = ((await applyRes.json()) as any).data
      assert.equal(appliedData.cardCount, 2)
      assert.equal(appliedData.job.status, 'completed')
      assert.equal(appliedData.job.staleResult, undefined)
      assert.equal((await store.get(project.id)).episodes[0].cards.length, 2)
    }
  } finally {
    await store.close()
    await closeDefaultStore?.()
    closeDatabase?.()
    if (beforeDb === undefined) delete process.env.SQLITE_PATH; else process.env.SQLITE_PATH = beforeDb
    if (beforeData === undefined) delete process.env.HUOBAO_DATA_DIR; else process.env.HUOBAO_DATA_DIR = beforeData
    await rm(directory, { recursive: true, force: true })
  }
})
