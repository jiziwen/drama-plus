import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AccessContext } from '../src/services/user-access.js'

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-agy-cli-'))
process.env.SQLITE_PATH = path.join(tmpRoot, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = tmpRoot
process.env.MYSQL_AUTO_IMPORT = 'false'

const {
  AGY_CLI_VIRTUAL_CONFIG_ID,
  assertAgyCliAllowed,
  getAgyCliMaxConcurrency,
  isAgyCliAllowed,
  isAgyCliConfigId,
  isAgyCliBinaryAvailable,
  resolveAgyCliBinary,
  parseTextSelectionKey,
  resolveScriptVideoTextSelection,
} = await import('../src/services/agy-cli-access.js')
const {
  applyAgyProxyEnv,
  classifyAgyError,
  createAgyConcurrencyLimiter,
  parseAgyModelsOutput,
  parseMacScutilProxyOutput,
} = await import('../src/services/agy-cli-protocol.js')
const { listAgyCliModels, resetAgyCliCaches, runAgyCliStream } = await import('../src/services/agy-cli.js')
const { createAgyCliLanguageModel, formatAgyCliPrompt } = await import('../src/agents/agy-cli-model.js')
const { receiveScriptVideoModelStream } = await import('../src/services/script-video-model-stream.js')
const { resolveScriptVideoTextModel } = await import('../src/agents/index.js')
const { runWithAccessContext } = await import('../src/services/user-access.js')
const agyCliRoute = (await import('../src/routes/agy-cli.js')).default

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  HUOBAO_DESKTOP: process.env.HUOBAO_DESKTOP,
  AGY_OWNER_USER: process.env.AGY_OWNER_USER,
  AGY_CLI_DISABLED: process.env.AGY_CLI_DISABLED,
  AGY_CLI_BIN: process.env.AGY_CLI_BIN,
  AGY_MAX_CONCURRENCY: process.env.AGY_MAX_CONCURRENCY,
}

function restoreEnv() {
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
}

after(async () => {
  restoreEnv()
  const { db } = await import('../src/db/index.js')
  db.$client.close()
  await fs.rm(tmpRoot, { recursive: true, force: true })
})

function makeCtx(overrides: Partial<AccessContext>): AccessContext {
  return {
    enforce: false,
    username: '',
    isAdmin: true,
    isLoopback: true,
    groups: [],
    groupIds: new Set(),
    ...overrides,
  }
}

test('isAgyCliAllowed enforces single-owner and local-loopback isolation', () => {
  delete process.env.AGY_OWNER_USER
  delete process.env.AGY_CLI_DISABLED

  // No AGY_OWNER_USER: allow local single-user and local admin only.
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: false, isLoopback: true })), true)
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'admin', isAdmin: true, isLoopback: true })), true)
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'member', isAdmin: false, isLoopback: true })), false)
  // Remote gateway (isLoopback=false) must be denied even for admin when AGY_OWNER_USER is unset.
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'admin', isAdmin: true, isLoopback: false })), false)
  assert.equal(isAgyCliAllowed(undefined), false)

  // Explicit AGY_OWNER_USER: only that exact username under multi-account mode.
  process.env.AGY_OWNER_USER = 'jiwen'
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'jiwen', isAdmin: false, isLoopback: true })), true)
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'jiwen', isAdmin: true, isLoopback: false })), true)
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'other', isAdmin: true, isLoopback: true })), false)
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: '', isAdmin: false, isLoopback: true })), false)

  // Hard disable flag overrides everything.
  process.env.AGY_CLI_DISABLED = '1'
  assert.equal(isAgyCliAllowed(makeCtx({ enforce: true, username: 'jiwen', isAdmin: true, isLoopback: true })), false)

  // Residual agy textConfigId falls back to default text model online when agy is disabled/unauthorized.
  assert.deepEqual(
    resolveScriptVideoTextSelection(
      { configId: AGY_CLI_VIRTUAL_CONFIG_ID, model: 'gemini-4-neon-high' },
      makeCtx({ enforce: true, username: 'member', isAdmin: false, isLoopback: false }),
    ),
    { configId: undefined, model: undefined, fellBackFromAgy: true },
  )
  // Normal DB configId is preserved untouched.
  assert.deepEqual(
    resolveScriptVideoTextSelection(
      { configId: 42, model: 'gpt-6.2-sol' },
      makeCtx({ enforce: true, username: 'member', isAdmin: false, isLoopback: false }),
    ),
    { configId: 42, model: 'gpt-6.2-sol', fellBackFromAgy: false },
  )
  restoreEnv()
})

test('production blocks Agy for the owner and rejects workflow calls before any work', async () => {
  const { createAgyWorkflowRoutes } = await import('../src/routes/agy-workflow.js')
  const workflow = createAgyWorkflowRoutes({} as Parameters<typeof createAgyWorkflowRoutes>[0])
  const owner = makeCtx({ enforce: true, username: 'owner' })
  try {
    process.env.NODE_ENV = 'production'
    delete process.env.HUOBAO_DESKTOP
    process.env.AGY_CLI_DISABLED = '0'
    process.env.AGY_OWNER_USER = 'owner'
    process.env.AGY_CLI_BIN = process.execPath
    assert.equal(isAgyCliAllowed(owner), false)
    assert.equal(isAgyCliBinaryAvailable(), false)
    assert.throws(() => resolveAgyCliBinary(), /禁用/)
    for (const route of [agyCliRoute, workflow]) {
      const status = await route.request('/status')
      assert.equal(status.status, 200)
      assert.equal((await status.json()).data.enabled, false)
    }
    assert.equal((await agyCliRoute.request('/refresh-models', { method: 'POST' })).status, 403)
    assert.equal((await workflow.request('/novel-to-script', { method: 'POST' })).status, 403)
    assert.equal((await workflow.request('/jobs/status')).status, 403)
    process.env.HUOBAO_DESKTOP = '1'
    assert.equal(isAgyCliAllowed(owner), true)
    assert.equal(isAgyCliBinaryAvailable(), true)
    process.env.AGY_CLI_DISABLED = '1'
    assert.equal(isAgyCliAllowed(owner), false)
  } finally {
    restoreEnv()
  }
})

test('protocol parsers handle models, macOS scutil proxy, selection keys, and error classes', () => {
  const models = parseAgyModelsOutput(`
\r⠋ Fetching available models...\r
gemini-4-neon-high             Gemini 4 Neon (High)
claude-sonnet-5-5-high         Claude Sonnet 5.5 (High)
  `)
  assert.deepEqual(models, [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  ])

  assert.equal(parseMacScutilProxyOutput('HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 17890\n'), 'http://127.0.0.1:17890')
  assert.equal(parseMacScutilProxyOutput('SOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 17890\n'), 'socks5://127.0.0.1:17890')
  assert.equal(parseMacScutilProxyOutput('HTTPEnable : 0\nHTTPSEnable : 0\n'), null)

  // Live macOS system proxy overrides stale shell HTTPS_PROXY and clears ALL_PROXY.
  const macOverStale: NodeJS.ProcessEnv = { HTTPS_PROXY: 'http://127.0.0.1:7890', ALL_PROXY: 'socks5://127.0.0.1:7890' }
  assert.equal(applyAgyProxyEnv(macOverStale, macOverStale, 'http://127.0.0.1:17890'), 'http://127.0.0.1:17890')
  assert.equal(macOverStale.HTTPS_PROXY, 'http://127.0.0.1:17890')
  assert.equal(macOverStale.ALL_PROXY, undefined)

  // Explicit AGY_HTTPS_PROXY=direct strips all proxy env vars.
  const directEnv: NodeJS.ProcessEnv = { HTTPS_PROXY: 'http://127.0.0.1:7890', all_proxy: 'socks5://127.0.0.1:7890' }
  assert.equal(applyAgyProxyEnv(directEnv, { ...directEnv, AGY_HTTPS_PROXY: 'direct' }, 'http://127.0.0.1:17890'), null)
  assert.equal(directEnv.HTTPS_PROXY, undefined)
  assert.equal(directEnv.all_proxy, undefined)

  assert.deepEqual(parseTextSelectionKey(`${AGY_CLI_VIRTUAL_CONFIG_ID}:gemini-4-neon-high`), {
    configId: AGY_CLI_VIRTUAL_CONFIG_ID,
    model: 'gemini-4-neon-high',
  })
  assert.equal(isAgyCliConfigId(AGY_CLI_VIRTUAL_CONFIG_ID), true)
  assert.equal(isAgyCliConfigId(1), false)

  assert.equal(classifyAgyError('403 PERMISSION_DENIED TOS_VIOLATION').code, 'FORBIDDEN')
  assert.equal(classifyAgyError('429 RESOURCE_EXHAUSTED').code, 'RATE_LIMIT')
  assert.equal(classifyAgyError('Post "https://daily-cloudcode-pa.googleapis.com": EOF').code, 'TRANSIENT')
  assert.equal(classifyAgyError('print-timeout exceeded after 600s').statusCode, 504)

  process.env.AGY_MAX_CONCURRENCY = '6'
  assert.equal(getAgyCliMaxConcurrency(), 6)
  process.env.AGY_MAX_CONCURRENCY = '99'
  assert.equal(getAgyCliMaxConcurrency(), 16)
  restoreEnv()
})

test('concurrency limiter respects max slots and cancels queued waiters cleanly', async () => {
  const limiter = createAgyConcurrencyLimiter(() => 2)
  const r1 = await limiter.acquire()
  const r2 = await limiter.acquire()
  assert.equal(limiter.activeCount, 2)

  const controller = new AbortController()
  const abortedWait = limiter.acquire(controller.signal)
  assert.equal(limiter.queuedCount, 1)
  controller.abort()
  await assert.rejects(abortedWait, /任务已取消/)
  assert.equal(limiter.queuedCount, 0)

  let thirdAcquired = false
  const thirdPromise = limiter.acquire().then((release) => {
    thirdAcquired = true
    return release
  })
  assert.equal(thirdAcquired, false)
  r1()
  const r3 = await thirdPromise
  assert.equal(thirdAcquired, true)
  assert.equal(limiter.activeCount, 2)
  r2()
  r3()
  assert.equal(limiter.activeCount, 0)
})

test('formatAgyCliPrompt preserves instructions, schema, and input data', () => {
  const prompt = formatAgyCliPrompt({
    prompt: [
      { role: 'system', content: '你是分镜师，请按 JSON Schema 交付严格 JSON。' },
      { role: 'user', content: [{ type: 'text', text: '{"episode":1}' }] },
    ],
    responseFormat: {
      type: 'json',
      schema: { type: 'object', properties: { cards: { type: 'array' } }, required: ['cards'] },
    },
  })
  assert.match(prompt, /严禁调用任何工具/)
  assert.match(prompt, /你是分镜师/)
  assert.match(prompt, /"cards"/)
  assert.match(prompt, /\{"episode":1\}/)
})

test('fake agy binary verifies streaming, pre-turn EOF retry, no-retry on 403, and resolver access check', async () => {
  const counterFile = path.join(tmpRoot, 'attempts.txt')
  const modeFile = path.join(tmpRoot, 'mode.txt')
  const fakeBin = path.join(tmpRoot, 'fake-agy.mjs')

  await fs.writeFile(fakeBin, `#!/usr/bin/env node
import fs from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'models') {
  console.log('gemini-4-neon-high   Gemini 4 Neon (High)')
  console.log('claude-sonnet-5-5-high   Claude Sonnet 5.5 (High)')
  process.exit(0)
}
const count = Number(fs.existsSync(${JSON.stringify(counterFile)}) ? fs.readFileSync(${JSON.stringify(counterFile)}, 'utf8') : '0') + 1
fs.writeFileSync(${JSON.stringify(counterFile)}, String(count))
const mode = fs.existsSync(${JSON.stringify(modeFile)}) ? fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim() : 'ok'

let stdin = ''
for await (const chunk of process.stdin) stdin += chunk
if (!stdin.includes('"event":"user"')) process.exit(2)

if (mode === 'eof-once' && count === 1) {
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: '', status: 'ERROR', error: 'Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF', num_turns: 0 } }))
  process.exit(1)
}
if (mode === 'forbidden') {
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: '', status: 'ERROR', error: '403 PERMISSION_DENIED TOS_VIOLATION', num_turns: 0 } }))
  process.exit(1)
}
if (mode === 'mid-stream-retry') {
  console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-retry', init: { model: 'gemini-4-neon-high' } }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', state: 'ACTIVE', text_delta: '{"segments":[{"title":"半截截断' } }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', state: 'ERROR' } }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'error_message', state: 'DONE' } }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 3, step_type: 'agent_response', state: 'ACTIVE', text_delta: '{"segments":[{"title":"完整成稿"}]' } }))
  console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 3, step_type: 'agent_response', state: 'DONE', text_delta: ',"episodeCompleted":true}' } }))
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-retry', status: 'SUCCESS', response: '{"segments":[{"title":"完整成稿"}],"episodeCompleted":true}', finished_reason: 'stop', num_turns: 1, duration_seconds: 1.5, usage: { input_tokens: 200, output_tokens: 40, thinking_tokens: 10, cache_read_tokens: 0, total_tokens: 240 } } }))
  process.exit(0)
}
console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-1', init: { model: 'gemini-4-neon-high' } }))
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: '{"ok":' } }))
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'true}' } }))
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-1', status: 'SUCCESS', response: '{"ok":true}', finished_reason: 'stop', num_turns: 1, duration_seconds: 0.2, usage: { input_tokens: 100, output_tokens: 10, thinking_tokens: 2, cache_read_tokens: 20, total_tokens: 110 } } }))
`, { mode: 0o755 })

  process.env.AGY_CLI_BIN = fakeBin
  delete process.env.AGY_OWNER_USER
  delete process.env.AGY_CLI_DISABLED
  resetAgyCliCaches()

  const models = await listAgyCliModels(true)
  assert.equal(models.length, 2)

  // 1) Pre-turn transient EOF retries once and succeeds via doStream + receiveScriptVideoModelStream.
  await fs.writeFile(counterFile, '0')
  await fs.writeFile(modeFile, 'eof-once')
  const model = createAgyCliLanguageModel('gemini-4-neon-high')
  const streamed = await receiveScriptVideoModelStream(model, {
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }],
  })
  assert.equal(streamed.finishReason.unified, 'stop')
  assert.deepEqual(streamed.content, [{ type: 'text', text: '{"ok":true}' }])
  assert.equal(await fs.readFile(counterFile, 'utf8'), '2')

  // 2) 403 FORBIDDEN must NOT retry.
  await fs.writeFile(counterFile, '0')
  await fs.writeFile(modeFile, 'forbidden')
  await assert.rejects(
    runAgyCliStream({ model: 'gemini-4-neon-high', prompt: 'test' }),
    /账号权限受限/,
  )
  assert.equal(await fs.readFile(counterFile, 'utf8'), '1')

  // 3) resolveScriptVideoTextModel allows authorized user and blocks unauthorized user (even for claude-* model IDs).
  await fs.writeFile(modeFile, 'ok')
  const allowedResolved = await runWithAccessContext(
    makeCtx({ enforce: true, username: 'admin', isAdmin: true, isLoopback: true }),
    () => resolveScriptVideoTextModel('claude-sonnet-5-5-high', AGY_CLI_VIRTUAL_CONFIG_ID, false),
  )
  assert.equal(allowedResolved.model.provider, 'agy-cli')
  assert.equal(allowedResolved.model.modelId, 'claude-sonnet-5-5-high')
  const generated = await allowedResolved.model.doGenerate({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
  })
  assert.equal(generated.finishReason.unified, 'stop')
  assert.deepEqual(generated.content, [{ type: 'text', text: '{"ok":true}' }])

  await assert.rejects(
    runWithAccessContext(
      makeCtx({ enforce: true, username: 'member', isAdmin: false, isLoopback: true }),
      () => resolveScriptVideoTextModel('gemini-4-neon-high', AGY_CLI_VIRTUAL_CONFIG_ID, false),
    ),
    /仅限授权本机单人账号使用/,
  )

  assert.throws(
    () => assertAgyCliAllowed(makeCtx({ enforce: true, username: 'member', isAdmin: false, isLoopback: true })),
    /仅限授权本机单人账号使用/,
  )

  // 4) /agy-cli/status hides CLI for remote/unauthorized requests and exposes models for owner.
  process.env.AGY_OWNER_USER = 'jiwen'
  const deniedResp = await agyCliRoute.request('/status', {
    headers: { Host: 'example.com' },
  })
  assert.equal(deniedResp.status, 200)
  assert.equal(((await deniedResp.json()) as any).data.enabled, false)

  // 5) Mid-stream internal retry after unexpected EOF must NEVER concatenate partial + full JSON.
  await fs.writeFile(modeFile, 'mid-stream-retry')
  let resetCount = 0
  const retriedDirect = await runAgyCliStream({
    model: 'gemini-4-neon-high',
    prompt: 'test',
    onStepReset: () => { resetCount++ },
  })
  assert.equal(resetCount, 1)
  assert.deepEqual(JSON.parse(retriedDirect.text), { segments: [{ title: '完整成稿' }], episodeCompleted: true })

  const retriedStreamed = await receiveScriptVideoModelStream(model, {
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }],
    responseFormat: {
      type: 'json',
      name: 'storyboard',
      schema: { type: 'object', properties: { segments: { type: 'array' } } },
    },
  })
  assert.equal(retriedStreamed.finishReason.unified, 'stop')
  const streamedText = retriedStreamed.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('')
  assert.deepEqual(JSON.parse(streamedText), { segments: [{ title: '完整成稿' }], episodeCompleted: true })

  restoreEnv()
})
