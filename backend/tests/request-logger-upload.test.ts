import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import { requestLogger } from '../src/middleware/logger.js'

test('requestLogger skips cloning and logging multipart binary uploads', async () => {
  const app = new Hono().use('*', requestLogger).post('/api/v1/upload/image', async c => {
    const body = await c.req.parseBody()
    const file = body['file']
    return c.json({ ok: file instanceof File, size: file instanceof File ? file.size : 0 })
  })

  const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
  const form = new FormData()
  form.set('file', new File([payload], 'asset.png', { type: 'image/png' }))
  const req = new Request('http://localhost/api/v1/upload/image', { method: 'POST', body: form })
  let cloned = false
  req.clone = () => {
    cloned = true
    throw new Error('should not clone binary upload request')
  }

  const logs: string[] = []
  const originalLog = console.log
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  try {
    const res = await app.fetch(req)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true, size: payload.byteLength })
  } finally {
    console.log = originalLog
  }

  assert.equal(cloned, false)
  assert.equal(logs.some(line => line.includes('body:')), false)
  assert.equal(logs.some(line => line.includes('/api/v1/upload/image') && line.includes('200')), true)
})
