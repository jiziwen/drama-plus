import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'

test('即梦提交响应丢失后通过持久化的 run_id 查询原任务，不重复提交', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jimeng-agent-recovery-'))
  process.env.HUOBAO_DATA_DIR = root
  process.env.STORAGE_PATH = path.join(root, 'static')
  process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
  process.env.MYSQL_AUTO_IMPORT = 'false'
  const { db, schema } = await import('../src/db/index.js')
  const { generateVideo, recoverVideoTask, isGenerationTaskActive, canRecoverOriginalVideoTask } = await import('../src/services/generation.js')
  const original = globalThis.fetch
  let runId = ''
  let submissions = 0
  const queries: any[] = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body))
    if (url.endsWith('/video/submit')) {
      submissions++
      runId = body.run_id
      const stored = db.select().from(schema.sysTask).where(eq(schema.sysTask.taskId, `run:${runId}`)).get()
      assert.ok(stored, 'run_id must be persisted before sending')
      assert.equal(stored.stage, 'submitting')
      throw new TypeError('connection lost after request')
    }
    if (url.endsWith('/video/query')) {
      assert.equal(init?.method, 'POST')
      queries.push(body)
      return Response.json({ code: '0', data: { status: 'FAILED', err_code: 'test', err_msg: '上游已确认失败' } })
    }
    throw new Error(`unexpected request ${url}`)
  }
  try {
    const now = new Date().toISOString()
    const config = db.insert(schema.aiServiceConfigs).values({ serviceType: 'video', provider: 'jimeng-agent', name: 'test',
      baseUrl: 'https://jimeng.jianying.com', apiKey: JSON.stringify({ accessKey: 'ak', secretKey: 'sk' }),
      model: JSON.stringify(['seedance20']), isActive: true, createdAt: now, updatedAt: now }).returning().get()
    const id = await generateVideo({ configId: config.id, model: 'seedance20', prompt: '测试画面', duration: 5 })
    const wait = async () => {
      const deadline = Date.now() + 5000
      while (isGenerationTaskActive(id) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(isGenerationTaskActive(id), false)
    }
    await wait()
    const failed = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!
    assert.equal(failed.errorCode, 'submission_unknown')
    assert.equal(failed.taskId, `run:${runId}`)
    assert.equal(canRecoverOriginalVideoTask(failed), true)
    await recoverVideoTask(id)
    await wait()
    const result = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!
    assert.equal(result.errorCode, 'generation_failed')
    assert.match(result.errorMsg || '', /上游已确认失败/)
    assert.equal(submissions, 1)
    assert.deepEqual(queries, [{ run_id: runId }])
  } finally {
    globalThis.fetch = original
    await fs.rm(root, { recursive: true, force: true })
  }
})
