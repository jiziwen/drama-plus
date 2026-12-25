import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { inspectJimengDraftNodeOutput } from '../src/services/jimeng-operation-status.js'
import { waitForJimengVideo } from '../src/services/jimeng-operation-poll.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'

test('inspectJimengDraftNodeOutput waits until a Web-generated video succeeds and picks the latest one', () => {
  assert.deepEqual(inspectJimengDraftNodeOutput({ nodeId: 'node_abc', resources: [] }), { state: 'pending' })

  // Uploaded reference videos or failed/running web runs should stay pending so retries on Web UI still sync.
  assert.deepEqual(inspectJimengDraftNodeOutput({
    nodeId: 'node_abc',
    resources: [
      { resourceId: 'ref_vid', type: 'video', source: 'uploaded', status: 'success', createdAt: 100 },
      { resourceId: 'web_fail', type: 'video', source: 'generated', status: 'failed', submitId: 'web-sub-1', createdAt: 200 },
      { resourceId: 'web_running', type: 'video', source: 'generated', status: 'running', submitId: 'web-sub-2', createdAt: 300 },
    ],
  }), { state: 'pending' })

  // Once a Web-generated video completes (with any Web submitId), pick the newest completed resource.
  assert.deepEqual(inspectJimengDraftNodeOutput({
    nodeId: 'node_abc',
    resources: [
      { resourceId: 'web_old', type: 'video', source: 'generated', status: 'success', submitId: 'web-sub-1', createdAt: 1000, video: { durationSeconds: 23.07 } },
      { resourceId: 'web_new', type: 'video', source: 'generated', status: 'success', submitId: 'web-sub-2', createdAt: 2000, video: { durationSeconds: 30.08 } },
    ],
  }), { state: 'completed', resourceId: 'web_new', duration: 30.08 })
})

test('waitForJimengVideo uses custom draft-only timeout message', async () => {
  const result = await waitForJimengVideo(
    async () => ({ state: 'pending' }),
    () => true,
    {
      waitMs: 5,
      intervalMs: 2,
      timeoutMessage: '等待即梦网页端生成超时，可点击同步成片。',
    },
  )
  assert.deepEqual(result, {
    state: 'unconfirmed',
    message: '等待即梦网页端生成超时，可点击同步成片。',
  })
})

test('ScriptVideoStore persists and validates settings.jimengDraftOnly', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-jimeng-draft-store-'))
  const store = new ScriptVideoStore(root)
  t.after(async () => {
    await store.close()
    await fs.rm(root, { force: true, recursive: true })
  })
  const created = await store.create('即梦草稿开关测试')

  const enabled = await store.update(created.id, {
    ...created,
    settings: { ...created.settings, jimengDraftOnly: true },
  }, created.revision)
  assert.equal(enabled.settings?.jimengDraftOnly, true)

  const reloaded = await store.get(created.id)
  assert.equal(reloaded.settings?.jimengDraftOnly, true)

  const disabled = await store.update(created.id, {
    ...reloaded,
    settings: { ...reloaded.settings, jimengDraftOnly: false },
  }, reloaded.revision)
  assert.equal(disabled.settings?.jimengDraftOnly, false)

  await assert.rejects(
    store.update(created.id, {
      ...disabled,
      settings: { ...disabled.settings, jimengDraftOnly: 'true' as unknown as boolean },
    }, disabled.revision),
    /即梦仅推草稿设置无效/,
  )
})
