import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('两种模式按剧本版本复用提取结果，分镜交付仅使用逐镜清单', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'script-video-direct-route-'))
  process.env.SQLITE_PATH = path.join(directory, 'app.sqlite3')
  process.env.HUOBAO_DATA_DIR = directory
  process.env.STORAGE_PATH = path.join(directory, 'static')
  process.env.WORKSPACE_PATH = path.join(directory, 'workspace')
  const { ScriptVideoStore, defaultScriptVideoStoreDirectory } = await import('../src/services/script-video-store.js')
  const { createScriptVideoRoutes, scriptVideoStore } = await import('../src/routes/script-video.js')
  const { extractScriptVideoAssets } = await import('../src/services/script-video-asset-extraction.js')
  const { buildScriptVideoDelivery } = await import('../src/services/script-video-delivery.js')
  const { db } = await import('../src/db/index.js')
  const store = new ScriptVideoStore(path.join(directory, 'projects'))
  const extractionSkill = await readFile(new URL('../workspace/skills/script-to-video/资产提取.md', import.meta.url), 'utf8')
  let extractionCalls = 0
  let validatedScript: string | undefined
  let revisedScript: string | undefined
  try {
    assert.match(defaultScriptVideoStoreDirectory(), /script-video[\\/]storyboards$/u)
    await mkdir(path.join(directory, 'static', 'uploads'), { recursive: true })
    const imageFixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64')
    const app = createScriptVideoRoutes(store, {
      extractScriptVideoAssets: input => extractScriptVideoAssets(input, async ({ instructions }) => {
        assert.ok(instructions.includes(extractionSkill))
        extractionCalls++
        return JSON.stringify({ assets: ['阿明', '白画扇'].map(name => ({
          name, kind: 'character', assetIdentity: name, aliases: [], imagePrompt: `${name}的标准造型。`,
        })) })
      }),
      generateScriptVideoCards: async (input, _runner, options) => {
        assert.equal(input.outline, undefined)
        const [ming, watcher] = ['阿明', '白画扇'].map(name => input.assets.find(asset => asset.name === name)!.id)
        assert.ok(input.episodeAssetIds?.includes(ming))
        await options!.onProgress!({ phase: 'generating', completed: 0, total: 1 }, { cards: [] })
        return { attempts: 1, skillReads: [], production: { characters: [] }, cards: [{
          id: 'segment-one', title: '入场', duration: 10, summary: '阿明沿小路前进。', combat: false,
          assetIds: [watcher, ming], status: 'draft', version: 1,
          prompt: '镜头 01（0–10秒）\n景别／机位／运动：从@白画扇所在的路口拍。\n画面与动作：@阿明沿小路前进。',
          shots: [{ id: 'shot-one', duration: 10, camera: '从@白画扇所在的路口拍。', action: '@阿明沿小路前进。', dialogue: '无台词', visualAssetIds: [watcher, ming] }],
        }] }
      },
      assertScriptVideoFormal: input => { validatedScript = input.script; return 0 },
      reviseScriptVideoCard: async ({ script, card }) => {
        revisedScript = script
        return { card, summary: '调整镜头', warnings: [], skillReads: [], attempts: 1 }
      },
    })
    for (const storyboardMode of ['original', 'cultivation']) {
      const project = await store.create(storyboardMode)
      const episode = project.episodes[0]
      assert.equal(project.assets.length, 0)
      episode.script = '1-1\n人物：阿明、白画扇\n△阿明沿小路前进。'
      await store.update(project.id, project, project.revision)
      const requestJson = (route: string, body: object) => app.request(route, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      if (storyboardMode === 'cultivation') {
        const extractionRoute = `/projects/${project.id}/assets/extract`
        assert.equal((await requestJson(extractionRoute, {})).status, 201)
        for (let i = 0; i < 100 && !(await store.episode(project.id, episode.id)).episode.assetExtractionReady; i++) {
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        const { episode: prepared } = await store.episode(project.id, episode.id)
        assert.equal(prepared.assetExtractionReady, true)
        assert.deepEqual(prepared.cards, [])
        assert.equal((await store.summary(project.id)).episodes[0].assetExtractionReady, true)
      }
      const draft = await store.get(project.id)
      draft.episodes[0].confirmed = true
      draft.episodes[0].confirmedScript = draft.episodes[0].script
      await store.update(draft.id, draft, draft.revision)
      const storyRoute = `/projects/${project.id}/episodes/${episode.id}/storyboard`
      const waitForJob = async (jobId: string) => {
        let finished = await store.getJob(project.id, jobId)
        for (let i = 0; i < 100 && !['completed', 'failed'].includes(finished.status); i++) {
          await new Promise(resolve => setTimeout(resolve, 10))
          finished = await store.getJob(project.id, jobId)
        }
        assert.equal(finished.status, 'completed', finished.error)
        return finished
      }
      const generate = async (phase: 'extracting' | 'planning') => {
        const response = await requestJson(storyRoute, { storyboardMode })
        assert.equal(response.status, 201)
        const { data: job } = await response.json() as any
        assert.equal(job.progress.phase, phase)
        assert.equal(job.progress.total, 0)
        return waitForJob(job.id)
      }
      const priorCalls = extractionCalls
      const finished = await generate(storyboardMode === 'cultivation' ? 'planning' : 'extracting')
      assert.equal(extractionCalls - priorCalls, storyboardMode === 'cultivation' ? 0 : 1)
      if (storyboardMode === 'original') {
        await generate('planning')
        assert.equal(extractionCalls - priorCalls, 1)
      }
      const saved = await store.get(project.id)
      const result = saved.episodes[0]
      assert.equal(result.storyboardMode, storyboardMode)
      assert.equal(result.stage, 'production')
      assert.equal(finished.progress?.total, result.cards.length)
      assert.deepEqual(saved.assetPackage.subjects.map((subject: { name: string }) => subject.name), ['阿明', '白画扇'])
      assert.deepEqual(result.assetPlan.issues.map((issue: { name: string }) => issue.name), ['阿明'])
      for (const asset of saved.assets) await writeFile(path.join(directory, 'static', 'uploads', `${asset.id}.png`), imageFixture)
      await store.mutateAssets(project.id, items => ({ result: undefined, assets: items.map(item => ({
        ...item, image: `/static/uploads/${item.id}.png`, imageStatus: 'completed',
      })) }))
      const { episodes: [withImages], assets } = await store.get(project.id)
      assert.deepEqual(withImages.assetPlan.issues, [])
      for (const promptMode of ['inline', 'reference-guide'] as const) {
        const delivery = buildScriptVideoDelivery(withImages.cards[0], assets, { promptMode })
        assert.deepEqual(delivery.images.map(asset => asset.name), ['阿明'])
        assert.deepEqual(delivery.imageBindings.map(binding => binding.assetId), withImages.cards[0].assetPlan.imageAssetIds)
        const preview = await app.request(`/projects/${project.id}/episodes/${episode.id}/final-prompt`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
            cardId: withImages.cards[0].id, cardVersion: withImages.cards[0].version, promptMode,
          }),
        })
        assert.equal(preview.status, 200)
        const { data } = await preview.json() as any
        assert.deepEqual(data.images.map((image: { name: string; index: number }) => [image.name, image.index]), [['阿明', 1]])
      }
      if (storyboardMode === 'cultivation') {
        const changed = await store.get(project.id)
        changed.episodes[0].script += '\n△远处风吹过树梢。'
        await store.update(changed.id, changed, changed.revision)
        assert.equal((await store.episode(project.id, episode.id)).episode.assetExtractionReady, false)
        const next = await store.get(project.id)
        next.episodes[0].confirmedScript = next.episodes[0].script
        await store.update(next.id, next, next.revision)
        await generate('extracting')
        assert.deepEqual((await store.get(project.id)).assets.map(asset => [asset.id, asset.image]), assets.map(asset => [asset.id, asset.image]))
      }
      const { episode: approved } = await store.episode(project.id, episode.id)
      const editedScript = approved.confirmedScript + '\n△门外有人经过。'
      const edit = await app.request(`/projects/${project.id}/changes`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: 'script-editor', sequence: 1, loadedEpisodeIds: [episode.id], changes: [
          { target: 'episode', id: episode.id, fields: { script: editedScript, confirmed: false } },
        ] }),
      })
      assert.equal(edit.status, 200)
      const root = `/projects/${project.id}/episodes/${episode.id}`
      const cardId = approved.cards[0].id
      validatedScript = undefined
      assert.equal((await requestJson(root + '/validate', { cardIds: [cardId] })).status, 200)
      assert.equal(validatedScript, approved.confirmedScript)
      revisedScript = undefined
      const revision = await requestJson(root + '/revisions', { cardId, instruction: '调整镜头' })
      assert.equal(revision.status, 201)
      await waitForJob(((await revision.json()) as any).data.id)
      assert.equal(revisedScript, approved.confirmedScript)
      const regenerate = await requestJson(storyRoute, { storyboardMode })
      assert.equal(regenerate.status, 400)
      assert.match(((await regenerate.json()) as any).message, /确认剧本/)
      const { episode: edited } = await store.episode(project.id, episode.id)
      assert.equal(edited.confirmed, false)
      assert.equal(edited.script, editedScript)
      assert.equal(edited.confirmedScript, approved.confirmedScript)
      assert.deepEqual(edited.cards, approved.cards)
    }
    assert.equal(extractionCalls, 3)
  } finally {
    await store.close()
    await scriptVideoStore.close()
    db.$client.close()
    await rm(directory, { recursive: true, force: true })
  }
})
