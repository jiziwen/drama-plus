import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mediaObjectKey } from '../src/services/media-object-key.js'
import { createCosMediaRequest, resolveCosRoute } from '../src/services/media-cos-transport.js'
import { PassThrough, Readable } from 'node:stream'
import type { ClientRequest, IncomingMessage } from 'node:http'
import type { RequestOptions } from 'node:https'
import { createCosMediaStore } from '../src/services/media-cos.js'
import { text } from 'node:stream/consumers'
import { verifyCosProbe } from '../src/maintenance/media-cos-check.js'

test('已保存的项目路径和浏览器旧链接对应同一个成都媒体对象，不保存查询签名', () => {
  for (const value of ['static/videos/结尾 1.mp4', '/static/videos/%E7%BB%93%E5%B0%BE%201.mp4?sig=hidden#t=2']) {
    assert.equal(mediaObjectKey(value), 'prod/server/static/videos/结尾 1.mp4')
  }
  for (const value of ['//static/a', '/static//a', 'https://cdn.example/static/a', '/static/%2e%2e/user',
    '/static/%252e%252e/file', '/static/a%2Fb', 'static/%5cfoo', 'static/a%00b', 'static/.env',
    'static/%FF', 'static/%3Fabc', 'static/file.', 'static/folder/', 'static/' + '图'.repeat(400)]) {
    assert.throws(() => mediaObjectKey(value))
  }
})

const bucket = { bucket: 'test-private-1250000000', region: 'ap-chengdu' }
const config = { ...bucket, secretId: 'example-id', secretKey: 'example-secret' }

test('只读复测仅可读取已有测试对象，拒绝正式媒体和读回内容不一致的对象', async () => {
  const key = 'preflight/0123456789abcdeffedcba9876543210.txt'
  let data = 'drama-test'
  const store = createCosMediaStore(async input => {
    assert.equal(input.key, key)
    assert.ok(input.method === 'HEAD' || input.method === 'GET')
    const range = input.headers?.range
    const response = Object.assign(new PassThrough(), range
      ? { statusCode: 206, headers: { 'content-length': '3', 'content-range': 'bytes 1-3/10' } }
      : { statusCode: 200, headers: { 'content-length': '10' } })
    response.end(input.method === 'HEAD' ? '' : range ? 'ram' : data)
    return response as unknown as IncomingMessage
  })
  await assert.rejects(verifyCosProbe(store, 'prod/server/static/videos/a.mp4'), /测试对象/)
  await verifyCosProbe(store, key)
  data = 'drama-fake'
  await assert.rejects(verifyCosProbe(store, key), /不符/)
})

test('先拒绝越界对象、无防覆盖头的写请求和绕开鉴权的自定义请求头', async () => {
  const send = createCosMediaRequest(config, { resolve: async () => { throw Error('不应发起解析') } })
  for (const key of ['backups/db', 'prod/server/static/../keys', 'prod/server/static/%2E', 'preflight/../file']) {
    await assert.rejects(send({ method: 'HEAD', key }), /对象键/)
  }
  const key = mediaObjectKey('static/uploads/a.mp4')
  await assert.rejects(send({ method: 'PUT', key, body: Readable.from(['abcd']) }), /覆盖/)
  await assert.rejects(send({ method: 'GET', key, headers: { Host: 'external.example' } }), /请求头/)
})

test('COS 签名包含域名和字节范围，HTTPS 直接连接已验证的内网 IP，保持原域名证书校验', async () => {
  const requests: RequestOptions[] = []
  const store = createCosMediaStore(createCosMediaRequest(config, {
    resolve: async () => ['169.254.0.47'],
    send(options, receive) {
      requests.push(options)
      const req = new PassThrough()
      req.once('finish', () => {
        const response = Object.assign(new PassThrough(), {
          headers: { 'content-length': '3', 'content-range': 'bytes 1-3/10' }, statusCode: 206,
        })
        receive(response as unknown as IncomingMessage)
        response.end('ram')
      })
      return req as unknown as ClientRequest
    },
  }))
  const result = await store.read(mediaObjectKey('/static/videos/序 1.mp4?t=1'), { range: 'bytes=1-3' })
  assert.equal(await text(result.body), 'ram')
  assert.equal(requests.length, 1)
  const options = requests[0]
  assert.equal(options.hostname, '169.254.0.47')
  assert.equal(options.port, 443)
  assert.equal(options.servername, 'test-private-1250000000.cos.ap-chengdu.myqcloud.com')
  assert.equal(options.rejectUnauthorized, true)
  assert.equal(options.path, '/prod/server/static/videos/%E5%BA%8F%201.mp4')
  const headers = options.headers as Record<string, string>
  assert.equal(headers.host, options.servername)
  assert.equal(headers.range, 'bytes=1-3')
  assert.match(headers.authorization, /q-header-list=host;range&/)
  assert.doesNotMatch(headers.authorization, /example-secret/)
})

test('仅使用成都默认域名和已核对的内网线路，拒绝公网、混合解析、代理主机和异地配置', async () => {
  const host = 'test-private-1250000000.cos.ap-chengdu.myqcloud.com'
  assert.deepEqual(await resolveCosRoute(bucket, async name => {
    assert.equal(name, host)
    return ['169.254.0.47']
  }), { host, address: '169.254.0.47' })
  for (const result of [[], ['203.0.113.5'], ['169.254.0.47', '203.0.113.6'], ['169.254.169.254'], ['127.0.0.1'], ['::1']]) {
    await assert.rejects(resolveCosRoute(bucket, async () => result), /内网/)
  }
  for (const bad of [{ ...bucket, region: 'ap-beijing' }, { ...bucket, bucket: 'a@external.example' }]) {
    await assert.rejects(resolveCosRoute(bad, async () => ['169.254.0.47']), /配置/)
  }
})
