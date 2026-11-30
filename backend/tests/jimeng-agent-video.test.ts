import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { JimengAgentVideoAdapter } from '../src/services/adapters/jimeng-agent-video.ts'
import { scriptVideoCapabilities } from '../src/services/script-video-capabilities.ts'
import { scriptVideoModelResolutions } from '../src/services/script-video-resolution.ts'
import { sanitizeCallData } from '../src/services/api-call-log.ts'

const adapter = new JimengAgentVideoAdapter()
const config = { provider: 'jimeng-agent', baseUrl: 'https://evil.example', apiKey: JSON.stringify({ accessKey: 'test-access', secretKey: 'test-secret' }), model: 'seedance20' }

test('即梦 OpenAPI 直出组装签名提交和 POST 查询，解析并保留任务编号', () => {
  const request = adapter.buildGenerateRequest(config, { id: 1, prompt: 'scene', duration: 8, aspectRatio: '9:16', resolution: '1080p',
    referenceImageUrls: '["https://example.com/a.png","asset://ref1"]', referenceVideoUrls: '["https://example.com/v.mp4"]', generateAudio: false })
  assert.equal(request.url, 'https://jimeng.jianying.com/agent_openapi/v1/video/submit')
  assert.match(request.body.run_id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(request.body, { capability_key: 'direct_model', action_key: 'generate_video', run_id: request.body.run_id, input: {
    prompt: 'scene', model: 'seedance20', duration: 8, ratio: '9:16', resolution: '1080P', generate_type: 'reference', generate_audio: false,
    image_url_list: ['https://example.com/a.png', 'asset://ref1'], video_url_list: ['https://example.com/v.mp4'],
  } })
  assert.equal(request.headers['X-Agent-Body-SHA256'], createHash('sha256').update(JSON.stringify(request.body)).digest('hex'))
  assert.deepEqual(adapter.parseGenerateResponse({ code: '0', data: { task_id: 'task-1' } }), { isAsync: true, taskId: 'task-1' })
  const query = adapter.buildPollRequest(config, 'task-1')
  assert.equal(query.method, 'POST')
  assert.deepEqual(query.body, { task_id: 'task-1' })
  assert.deepEqual(adapter.buildPollRequest(config, adapter.parseGenerateResponse({ code: '0', data: { run_id: 'run-1' } }).taskId!).body, { run_id: 'run-1' })
  assert.deepEqual(adapter.parsePollResponse({ code: '0', data: { status: 'SUCCESS', video_artifact: { url: 'https://example.com/v.mp4', duration: 8 } } }),
    { status: 'completed', videoUrl: 'https://example.com/v.mp4', duration: 8 })
  assert.equal(adapter.parsePollResponse({ code: '0', data: { status: 'FAILED', err_code: 'E', err_msg: '失败' } }).error, '即梦视频生成失败：失败（E）')
  assert.throws(() => adapter.parseGenerateResponse({ code: '5', message: '额度不足' }), /额度不足/)
})

test('首尾帧、模型限制和不支持的字段在提交前校验', () => {
  const base = { id: 1, prompt: 'scene' }
  const frame = adapter.buildGenerateRequest(config, { ...base, firstFrameUrl: 'https://example.com/first.png', lastFrameUrl: 'https://example.com/last.png' })
  assert.equal(frame.body.input.generate_type, 'first_last_frame')
  assert.deepEqual(frame.body.input.image_url_list, ['https://example.com/first.png', 'https://example.com/last.png'])
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, lastFrameUrl: 'https://example.com/last.png' }), /首帧/)
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, firstFrameUrl: 'https://example.com/first.png', referenceAudioUrls: '["https://example.com/a.mp3"]' }), /不能与参考素材/)
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, referenceImageUrls: '["data:image/png;base64,QQ=="]' }), /公网/)
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, referenceImageUrls: '["http://127.0.0.1/file"]' }), /公网/)
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, duration: 16 }), /时长/)
  assert.throws(() => adapter.buildGenerateRequest(config, { ...base, seed: 2 }), /不支持/)
  assert.equal(scriptVideoCapabilities('jimeng-agent', 'seedance25_flash')?.maxDuration, 30)
  assert.deepEqual(scriptVideoModelResolutions('jimeng-agent', 'seedance20'), ['480P', '720P', '1080P', '4K'])
})

test('日志不保留 OpenAPI 签名和密钥', () => {
  const safe = sanitizeCallData({ 'X-Agent-Access-Key': 'ak', 'X-Agent-Signature': 'sig', 'X-Agent-Nonce': 'nonce', secretKey: 'sk' })
  assert.deepEqual(Object.values(safe), ['[已隐藏]', '[已隐藏]', '[已隐藏]', '[已隐藏]'])
})
