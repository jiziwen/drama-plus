import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isLocalAgyHost } from '../app/utils/agyAvailability'
import { fetchAgyCliTextOptions } from '../app/utils/agyCliClient'
import { api } from '../app/composables/useApi'

test('Agy controls are available only on local development and desktop hosts', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) assert.equal(isLocalAgyHost(host), true)
  for (const host of ['shuiqing.tech', 'localhost.example.org', '192.168.1.4', '']) {
    assert.equal(isLocalAgyHost(host), false)
  }
})

test('without a local browser origin, model selection never requests Agy status', async t => {
  const get = t.mock.method(api, 'get', async () => ({}))
  assert.deepEqual(await fetchAgyCliTextOptions(), [])
  assert.equal(get.mock.callCount(), 0)
})
