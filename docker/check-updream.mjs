// 用真实 CLI 和本地模拟接口验证 Linux 镜像，不访问上游或创建付费任务。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { promisify } from 'node:util'

const script = process.argv[2]
const project = '1900000000000000123'
const task = '9f1c2d3e-0000-4000-8000-00000000abcd'
const model = { value: 'sed2', label: '测试模型', min_tier: 'pro' }
const key = 'sk-local-image-build-test'
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${key}`)
  res.setHeader('content-type', 'application/json')
  const reply = data => res.end(JSON.stringify(data))
  switch (`${req.method} ${req.url}`) {
    case 'GET /api/auth/me': return reply({ data: { user_level: 2 } })
    case 'GET /api/user/account': return reply({ data: {} })
    case 'GET /api/ai/video-models': return reply({ models: [model] })
    case 'GET /api/projects?page=1&size=100':
      return reply({ page: 1, size: 100, total: 1, projects: [{ project_id: project, name: '测试项目' }] })
    case 'POST /api/ai/generate-video/async': {
      let body = ''
      for await (const chunk of req) body += chunk
      assert.equal(req.headers['idempotency-key'], 'image-build-test')
      assert.ok(body.includes(project))
      assert.equal(JSON.parse(body).prompt, '测试视频')
      return reply({ task_id: task, status: 'pending' })
    }
    case `GET /api/ai/task/${task}`: return reply({ status: 'completed', result_urls: ['https://example.org/test.mp4'] })
    default: assert.fail(`未预期的请求 ${req.method} ${req.url}`)
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: '/nonexistent', USERPROFILE: '/nonexistent',
  UPDREAM_BASE_URL: `http://127.0.0.1:${server.address().port}/api`, UPDREAM_API_KEY: key,
}
async function run(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [script, ...args], { env, timeout: 60_000, windowsHide: true })
  const result = JSON.parse(stdout)
  assert.equal(result.schema, 'updream.cli/v1')
  assert.equal(result.ok, true)
  return result.data
}
try {
  assert.equal((await run('auth', 'status')).authenticated, true)
  assert.equal((await run('model', 'list', '--type', 'video')).models[0].value, model.value)
  assert.equal((await run('model', 'get', model.value, '--type', 'video')).model.min_tier, 'pro')
  assert.equal((await run('project', 'list', '--page', '1', '--size', '100')).projects[0].project_id, project)
  const job = await run('--project', project, 'generate', 'video', '--model', model.value, '--prompt=测试视频',
    '--param', 'duration=5', '--idempotency-key', 'image-build-test')
  assert.equal(job.task_id, task)
  assert.equal((await run('--project', project, 'task', 'get', task)).status, 'completed')
  console.log(`Updream 验证通过 (${process.platform} ${process.arch}, Node ${process.version})`)
} finally {
  server.close()
}
