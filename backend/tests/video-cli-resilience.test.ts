import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'
import { videoCliFailure } from '../src/services/video-cli-errors.js'
import { ConcurrencyLimiter } from '../src/services/video-cli-resilience.js'

test('即梦与 LibTV 错误码自动映射为中文原因，不再只返回裸错误码或生硬英文', () => {
  const jimeng40012 = videoCliFailure('jimeng', {
    code: 40012,
    message: 'The operation outcome could not be confirmed.',
  }, '即梦请求失败')
  assert.match(jimeng40012, /即梦服务端未返回确认回执/u)
  assert.match(jimeng40012, /40012/u)
  assert.doesNotMatch(jimeng40012, /The operation outcome could not be confirmed/u)

  const jimengBareCode = videoCliFailure('jimeng', { code: 20020 }, '即梦请求失败')
  assert.match(jimengBareCode, /安全审核/u)
  assert.match(jimengBareCode, /20020/u)

  const jimengTimeoutCode = videoCliFailure('jimeng', { code: 40008 }, '即梦请求失败')
  assert.match(jimengTimeoutCode, /处理超时/u)
  assert.match(jimengTimeoutCode, /40008/u)

  const libtvBare429 = videoCliFailure('libtv', { code: 429 }, '调用失败')
  assert.match(libtvBare429, /并发额度已满|过于频繁/u)
  assert.match(libtvBare429, /429/u)

  const libtvBare504 = videoCliFailure('libtv', { code: 504 }, '调用失败')
  assert.match(libtvBare504, /响应超时/u)
  assert.match(libtvBare504, /504/u)

  const libtvSpecific = videoCliFailure('libtv', { code: 422, failedReason: '参考音频超过时长限制' }, '调用失败')
  assert.match(libtvSpecific, /参考音频超过时长限制/u)
  assert.match(libtvSpecific, /422/u)
})

test('即梦准备阶段遇 40012 时按冻结原 ID 只读回查或幂等重试，node run 绝不重复提交', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-jimeng-40012-'))
  const binary = path.join(folder, 'fake-dreamina-canvas')
  const stateFile = path.join(folder, 'state.json')
  const logFile = path.join(folder, 'commands.jsonl')
  const sampleImage = path.join(folder, 'sample.png')
  await fs.writeFile(sampleImage, 'png-bytes')
  const previous = {
    JIMENG_CLI_BIN: process.env.JIMENG_CLI_BIN,
    DREAMINA_CANVAS_STATE_DIR: process.env.DREAMINA_CANVAS_STATE_DIR,
    VIDEO_CLI_ACCOUNTS_DIR: process.env.VIDEO_CLI_ACCOUNTS_DIR,
    VIDEO_CLI_RETRY_DELAY_MS: process.env.VIDEO_CLI_RETRY_DELAY_MS,
  }
  Object.assign(process.env, {
    JIMENG_CLI_BIN: binary,
    DREAMINA_CANVAS_STATE_DIR: folder,
    VIDEO_CLI_ACCOUNTS_DIR: path.join(folder, 'profiles'),
    VIDEO_CLI_RETRY_DELAY_MS: '5',
  })
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(folder, { recursive: true, force: true })
  })
  await fs.writeFile(binary, String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const folder = process.env.DREAMINA_CANVAS_STATE_DIR;
const stateFile = path.join(folder, 'state.json');
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(5);
const cmd = args.slice(0, 2).join(' ');
const flag = name => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
fs.appendFileSync(path.join(folder, 'commands.jsonl'), JSON.stringify({ cmd, args }) + '\n');
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const ok = data => console.log(JSON.stringify({ ok: true, data }));
const err40012 = () => {
  console.error(JSON.stringify({ ok: false, error: { code: 40012, message: 'The operation outcome could not be confirmed.' } }));
  process.exitCode = 20;
};
const subject = { userId: '999', kind: 'personal' };
switch (cmd) {
  case 'space current': ok(subject); break;
  case 'model ls': ok({ items: [{ model: 'seedance_2.5', displayName: 'Seedance 2.5' }] }); break;
  case 'canvas create': {
    state.canvasAttempts = (state.canvasAttempts || 0) + 1;
    save();
    if (state.canvasAttempts === 1) return err40012();
    ok({ project: { projectId: flag('project-id'), webUrl: 'https://jimeng.jianying.com/ai-tool/ai-canvas/' + flag('project-id') } });
    break;
  }
  case 'resource upload': {
    state.uploadAttempts = (state.uploadAttempts || 0) + 1;
    const rid = flag('resource-id');
    state.lastUploadId = rid;
    if (state.uploadMode === 'landed-on-first' && state.uploadAttempts === 1) {
      state.savedResources[rid] = { resourceId: rid, type: flag('type'), status: 'succeeded' };
      save();
      return err40012();
    }
    if (state.uploadMode === 'retry-second' && state.uploadAttempts === 1) {
      save();
      return err40012();
    }
    state.savedResources[rid] = { resourceId: rid, type: flag('type'), status: 'succeeded' };
    save();
    ok({ resourceId: rid, mediaType: flag('type') });
    break;
  }
  case 'resource get': {
    const rid = args.at(-1);
    const saved = state.savedResources[rid];
    if (!saved) {
      console.error(JSON.stringify({ ok: false, error: { code: 404, message: 'Not found' } }));
      process.exitCode = 1;
    } else ok(saved);
    break;
  }
  case 'node create': {
    state.createAttempts = (state.createAttempts || 0) + 1;
    const nid = flag('node-id');
    if (!/^node_[0-9a-hjkmnp-tv-z]{10}$/.test(nid)) {
      console.error(JSON.stringify({
        ok: false,
        error: {
          code: 2,
          message: 'The request parameters are invalid.',
          diagnostics: [{ detail: 'node-id does not match node_ followed by 10 lowercase Crockford Base32 characters.' }],
        },
      }));
      process.exitCode = 2;
      break;
    }
    const node = {
      nodeId: nid, type: 'video',
      generation: { model: flag('model'), mode: flag('mode'), prompt: flag('prompt'), durationSeconds: Number(flag('duration')), ratio: flag('ratio'), resolution: flag('resolution'), outputCount: 1, references: [] },
    };
    state.savedNodes[nid] = node;
    save();
    if (state.createAttempts === 1) return err40012();
    ok({ node });
    break;
  }
  case 'node show': {
    const nid = flag('node-id');
    const saved = state.savedNodes[nid];
    if (!saved) {
      console.error(JSON.stringify({ ok: false, error: { code: 404, message: 'Not found' } }));
      process.exitCode = 1;
    } else ok({ nodes: [{ result: 'FOUND', node: saved }] });
    break;
  }
  case 'node quote': ok({ consumptionSubject: subject, totalMaxCredits: 10, items: [{ nodeId: flag('node-id'), maxCredits: 10 }], confirmable: true, draftVersion: 1 }); break;
  case 'node confirm': {
    state.confirmAttempts = (state.confirmAttempts || 0) + 1;
    save();
    if (state.confirmAttempts === 1) return err40012();
    ok({ consumptionSubject: subject, creditCeiling: Number(flag('credit-ceiling')), creditConfirmationToken: 'ok-token' });
    break;
  }
  case 'node run': {
    state.runAttempts = (state.runAttempts || 0) + 1;
    save();
    ok({ items: [{ nodeId: flag('node-id'), submitId: flag('submit-id'), state: 'ACCEPTED' }] });
    break;
  }
}
`, { mode: 0o700 })

  const reset = async (extra: Record<string, unknown> = {}) => {
    await fs.writeFile(stateFile, JSON.stringify({ savedResources: {}, savedNodes: {}, ...extra }))
    await fs.writeFile(logFile, '')
  }
  const commands = async () => (await fs.readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))

  const { createJimengCanvas, uploadJimengReference, createJimengVideoDraft, runJimengVideo } = await import('../src/services/jimeng-cli.js')

  await reset()
  const canvas = await createJimengCanvas('重试画布')
  const canvasCmds = (await commands()).filter(entry => entry.cmd === 'canvas create')
  assert.equal(canvasCmds.length, 2)
  assert.ok(canvasCmds.every(entry => entry.args.includes(`--project-id=${canvas.projectId}`)), 'canvas create 重试必须复用同一 project-id')

  await reset({ uploadMode: 'landed-on-first' })
  const landedId = await uploadJimengReference(canvas.projectId, sampleImage, 'image', '图片1')
  const landedCmds = await commands()
  assert.equal(landedCmds.filter(entry => entry.cmd === 'resource upload').length, 1, '回查已落库后不再重复上传')
  assert.equal(landedCmds.filter(entry => entry.cmd === 'resource get').length, 1)
  assert.ok(landedId)

  await reset({ uploadMode: 'retry-second' })
  const retriedId = await uploadJimengReference(canvas.projectId, sampleImage, 'image', '图片1')
  const retryUploads = (await commands()).filter(entry => entry.cmd === 'resource upload')
  assert.equal(retryUploads.length, 2)
  assert.ok(retryUploads.every(entry => entry.args.includes(`--resource-id=${retriedId}`)), '上传重试必须沿用同一冻结 resource-id')

  await reset()
  const draft = await createJimengVideoDraft({
    projectId: canvas.projectId, model: 'jimeng-seedance-2.5', mode: 't2v',
    prompt: '测试草稿回查', duration: 4, aspectRatio: '16:9', resolution: '720p',
  }, '999')
  const draftCmds = await commands()
  assert.equal(draftCmds.filter(entry => entry.cmd === 'node create').length, 1, 'node create 40012 后通过 node show 回查确认已落库，不再重复创建')
  assert.match(draft.nodeId, /^node_[0-9a-hjkmnp-tv-z]{10}$/, '冻结的 node-id 必须符合官方 canonical Node ID 规范')

  await runJimengVideo(draft)
  const runCmds = await commands()
  assert.equal(runCmds.filter(entry => entry.cmd === 'node confirm').length, 2, 'node confirm 遇 40012 自动重试')
  assert.equal(runCmds.filter(entry => entry.cmd === 'node run').length, 1, 'node run 严格只提交一次')
})

test('LibTV 支持 10 并发运行、同画布素材上传缓存与查询原任务轮询恢复', async t => {
  const limiter = new ConcurrencyLimiter(10)
  let inFlight = 0
  let peak = 0
  await Promise.all(Array.from({ length: 12 }, () => limiter.run(async () => {
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise(resolve => setTimeout(resolve, 25))
    inFlight--
  })))
  assert.equal(peak, 10, '并发控制器应精确允许 10 路并行并对超出部分排队')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-libtv-resilience-'))
  const { STORAGE_ROOT } = await import('../src/utils/paths.js')
  const sharedUploadName = `resilience-shared-${randomUUID()}.png`
  const sharedUploadFile = path.join(STORAGE_ROOT, 'uploads', sharedUploadName)
  const project = randomUUID()
  const cli = path.join(root, 'libtv')
  const log = path.join(root, 'commands.jsonl')
  const counterFile = path.join(root, 'counter.json')
  const previous = {
    SQLITE_PATH: path.join(root, 'test.sqlite3'),
    HUOBAO_DATA_DIR: root,
    VIDEO_CLI_ACCOUNTS_DIR: path.join(root, 'accounts'),
    MYSQL_AUTO_IMPORT: 'false',
    LIBTV_PROJECT_ID: project,
    LIBTV_CLI_BIN: cli,
    LIBTV_CONFIG_DIR: root,
    LIBTV_RECOVERY_POLL_MS: '15',
    VIDEO_CLI_RETRY_DELAY_MS: '5',
  }
  const before = Object.fromEntries(Object.keys(previous).map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  let closeDb: (() => void) | undefined
  t.after(async () => {
    closeDb?.()
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(sharedUploadFile, { force: true })
    await fs.rm(root, { recursive: true, force: true })
  })
  Object.assign(process.env, previous)
  await fs.mkdir(path.dirname(sharedUploadFile), { recursive: true })
  await fs.writeFile(sharedUploadFile, 'shared-image-bytes')
  await fs.writeFile(path.join(root, 'credentials.json'), JSON.stringify({ usertoken: 'tok', useruuid: 'u1', webid: 'w1' }))
  await fs.writeFile(counterFile, JSON.stringify({ nodeSeq: 0, queries: 0 }))
  const videoUrl = 'https://tv-res.newtake.cloud/resilience/final.mp4'
  const videoBytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)])
  await fs.writeFile(cli, String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'commands.jsonl'), JSON.stringify(args) + '\n');
const counterPath = path.join(__dirname, 'counter.json');
const state = JSON.parse(fs.readFileSync(counterPath, 'utf8'));
if (args[0] === 'account' && args[1] === 'info') {
  console.log(JSON.stringify({ user: { uuid: 'fixture-platform-account' } }));
} else if (args[0] === 'project') {
  console.log(JSON.stringify({ uuid: args[1] }));
} else if (args[0] === 'upload') {
  console.log(JSON.stringify({ nodeKey: 'media-node-shared' }));
} else if (args[1] === 'create') {
  state.nodeSeq++;
  fs.writeFileSync(counterPath, JSON.stringify(state));
  console.log(JSON.stringify({ newNodeKey: 'video-node-' + state.nodeSeq }));
} else if (args.includes('--run')) {
  // 模拟短时中断后交由恢复查询接管
  process.exitCode = 1;
} else if (args[0] === 'node') {
  state.queries++;
  fs.writeFileSync(counterPath, JSON.stringify(state));
  if (state.queries < 3) {
    console.log(JSON.stringify({ nodeKey: args[1], data: { type: 'video', taskInfo: { status: 'processing', taskId: 'up-1' } } }));
  } else {
    console.log(JSON.stringify({ nodeKey: args[1], data: { type: 'video', url: [${JSON.stringify(videoUrl)}], taskInfo: { status: 'completed', taskId: 'up-1' } } }));
  }
}
`, { mode: 0o700 })

  let progressPolls = 0
  globalThis.fetch = async input => {
    const target = String(input)
    if (target === videoUrl) return new Response(videoBytes as BodyInit, { headers: { 'content-type': 'video/mp4' } })
    if (target.includes('/api/canvas/project/detail?')) return Response.json({ code: 0, data: { projectMeta: { teamId: 0 } } })
    progressPolls++
    return Response.json({
      code: 0,
      data: {
        progresses: [{
          taskId: 'up-1',
          status: progressPolls < 3 ? 1 : 2,
          taskResult: progressPolls >= 3 ? JSON.stringify({ videos: [{ videoUrl }] }) : undefined,
        }],
      },
    })
  }

  const { db, schema } = await import('../src/db/index.js')
  closeDb = () => db.$client.close()
  const { createLibTVVideoNode, LIBTV_MAX_CONCURRENCY } = await import('../src/services/libtv-cli.js')
  const { generateVideo, recoverVideoTask, isGenerationTaskActive } = await import('../src/services/generation.js')
  assert.equal(LIBTV_MAX_CONCURRENCY, 10)

  const baseParams = {
    model: 'star-video2.5-flash', prompt: '参考@图片1生成镜头', duration: 6, aspectRatio: '16:9', resolution: '720p',
    referenceImageUrls: [`/static/uploads/${sharedUploadName}`],
  }
  await createLibTVVideoNode(baseParams, 1, project)
  await createLibTVVideoNode(baseParams, 2, project)
  const callsAfterTwo = (await fs.readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(callsAfterTwo.filter(args => args[0] === 'upload').length, 1, '同一画布复用已上传参考素材，不重复上传')

  const now = new Date().toISOString()
  const config = db.insert(schema.aiServiceConfigs).values({
    provider: 'libtv', name: 'resilience', baseUrl: '', apiKey: '', serviceType: 'video',
    model: '["star-video2.5-flash"]', isActive: true, createdAt: now, updatedAt: now,
  }).returning().get()
  const taskId = await generateVideo({ ...baseParams, configId: config.id, allowLibTV: true })
  const waitUntilIdle = async (id: number) => {
    for (let i = 0; i < 200 && isGenerationTaskActive(id); i++) await new Promise(r => setTimeout(r, 15))
    return db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!
  }
  const uncertain = await waitUntilIdle(taskId)
  assert.equal(uncertain.errorCode, 'submission_unknown')

  // 点击「查询原任务」后应自动轮询 pending 状态直至完成取回成片，而不是只查一次就失败
  await recoverVideoTask(taskId)
  const recovered = await waitUntilIdle(taskId)
  assert.equal(recovered.status, 'completed', recovered.errorMsg || '')
  assert.ok(progressPolls >= 3, '查询原任务应持续轮询直到原任务完成')
  if (recovered.localPath) await fs.rm(path.join(STORAGE_ROOT, recovered.localPath.replace(/^static\//u, '')), { force: true })
})
