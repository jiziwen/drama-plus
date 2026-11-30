import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JimengOpenApiClient, JimengOpenApiError, signJimengOpenApiRequest } from '../src/services/jimeng-openapi.ts'

test('即梦 OpenAPI signature uses the exact UTF-8 body and canonical RFC3986 query', () => {
  const headers = signJimengOpenApiRequest({
    method: 'post', url: new URL('https://jimeng.jianying.com/agent_openapi/v1/video/submit?z=~&a=a+b&a=%21%2A'),
    body: '{"prompt":"测试"}', credentials: { accessKey: 'ak-test', secretKey: 'sk-test' },
    timestamp: '1700000000', nonce: 'nonce-123',
  })
  assert.equal(headers['X-Agent-Body-SHA256'], 'e8a448516989fcf938b06550b7b31b4cc31a13b4beacf38aae20a55836db0e1a')
  assert.equal(headers['X-Agent-Signature'], 'mpQnK-se332KWHILESm96Cqe73ahyPRKcpx6h7BYhBI')
  assert.equal(headers['X-Agent-Signature-Method'], 'HMAC-SHA256')
  assert.equal(headers['X-Agent-Version'], 'v1')
})

test('client posts JSON once and returns the complete response envelope', async () => {
  let calls = 0
  const client = new JimengOpenApiClient({ accessKey: 'ak', secretKey: 'sk' }, {
    fetch: async (input, init) => {
      calls++
      assert.equal(String(input), 'https://jimeng.jianying.com/agent_openapi/v1/novel/submit')
      assert.equal(init?.method, 'POST')
      assert.equal(init?.body, '{"run_id":"abc"}')
      assert.equal(init?.redirect, 'error')
      const headers = init?.headers as Record<string, string>
      assert.equal(headers['X-Agent-Access-Key'], 'ak')
      assert.ok(headers['X-Agent-Nonce'])
      assert.ok(headers['X-Agent-Signature'])
      return Response.json({ code: '0', message: 'success', request_id: 'req-1', data: { task_id: 'task-1' } })
    },
  })
  assert.deepEqual(await client.post('/agent_openapi/v1/novel/submit', { run_id: 'abc' }), {
    code: '0', message: 'success', request_id: 'req-1', data: { task_id: 'task-1' },
  })
  assert.equal(calls, 1)
})

test('client preserves upstream business errors and request ID', async () => {
  const body = { code: '10006', message: 'signature failed', request_id: 'req-2', data: null }
  const client = new JimengOpenApiClient({ accessKey: 'ak', secretKey: 'sk' }, { fetch: async () => Response.json(body) })
  await assert.rejects(client.post('/agent_openapi/v1/novel/query', {}), error => {
    assert.ok(error instanceof JimengOpenApiError)
    assert.equal(error.code, '10006')
    assert.equal(error.requestId, 'req-2')
    assert.equal(error.status, 200)
    assert.deepEqual(error.response, body)
    return true
  })
})

test('client reports invalid HTTP responses and refuses cross-origin paths', async () => {
  const client = new JimengOpenApiClient({ accessKey: 'ak', secretKey: 'sk' }, { fetch: async () => new Response('not json', { status: 502 }) })
  await assert.rejects(client.post('/agent_openapi/v1/novel/query', {}), (error: unknown) => error instanceof JimengOpenApiError && error.status === 502)
  await assert.rejects(client.post('//example.com/collect', {}), /路径/)
})
