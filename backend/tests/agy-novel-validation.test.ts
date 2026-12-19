import assert from 'node:assert/strict'
import childProcess, { type ExecFileOptions, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { createAgyJob } from '../src/services/agy-workflow-jobs.js'
import { executeNovelToScriptJob, runPythonScript } from '../src/services/agy-workflow-novel.js'
import type { AgyWorkflowSkill } from '../src/services/agy-workflow-skills.js'

function restoreProcesses(t: TestContext) {
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
}

test('校验脚本在后台直接运行，保留中文错误及非零退出码', async t => {
  restoreProcesses(t)
  const args = ['带空格的目录/validate_script.py', '第一集.md']
  t.mock.method(childProcess, 'execFile', (
    _bin: string, argv: string[], options: ExecFileOptions,
    done: (error: Error, stdout: string, stderr: string) => void,
  ) => {
    assert.equal(options.windowsHide, true)
    assert.equal(options.env?.PYTHONUTF8, '1')
    assert.ok(!options.shell)
    assert.deepEqual(argv, args)
    done(Object.assign(new Error('校验失败'), { code: 2 }), '', '第 5 行缺少场景')
  })
  syncBuiltinESMExports()
  assert.deepEqual(await runPythonScript(args), { code: 2, stdout: '', stderr: '第 5 行缺少场景' })
})

// 只替换两个外部进程，实际走规划、复用会话、写盘、校验和合并。
async function runSample(t: TestContext, options: {
  write: (prompt: string, target: string) => void
  validate: (file: string) => string
}) {
  restoreProcesses(t)
  const { job, workDir, controller } = createAgyJob({
    kind: 'novel-to-script', title: '测试', skillId: 'sample', skillName: '样例',
    model: 'local-fixture', concurrency: 1,
    steps: ['registry', 'write', 'validate'].map(id => ({ id, label: id, status: 'pending' })),
  })
  const skill: AgyWorkflowSkill = {
    id: 'sample', name: '样例', category: 'novel', description: '', updatedAt: '',
    sourceDir: workDir, relDir: '.', skillMdPath: path.join(workDir, 'SKILL.md'),
    scripts: ['validate_script.py'], references: [],
  }
  fs.mkdirSync(path.join(workDir, 'scripts'))
  fs.writeFileSync(path.join(workDir, 'scripts', 'validate_script.py'), '')
  fs.writeFileSync(skill.skillMdPath, '每集必须校验，格式不正确时修复。')
  const launches: { args: string[]; hidden?: boolean }[] = []
  const spawn = childProcess.spawn
  t.mock.method(childProcess, 'spawn', (_bin: string, args: string[], opts: SpawnOptions) => {
    const prompt = args[args.indexOf('-p') + 1]!
    launches.push({ args, hidden: opts.windowsHide })
    if (!fs.existsSync(path.join(workDir, 'episode_plan.json'))) {
      fs.writeFileSync(path.join(workDir, 'episode_plan.json'), '[{"episode":1,"title":"重逢"}]')
      fs.writeFileSync(path.join(workDir, 'registries.json'), '{}')
    } else {
      const target = prompt.includes('测试_标准剧本.md') ? '测试_标准剧本.md' : 'ep001.md'
      options.write(prompt, path.join(workDir, target))
    }
    const result = { event: 'result', result: { status: 'SUCCESS', conversation_id: 'test' } }
    return spawn(process.execPath, ['-e', 'console.log(JSON.stringify(' + JSON.stringify(result) + '))'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
  })
  t.mock.method(childProcess, 'execFile', (
    bin: string, args: string[], _opts: ExecFileOptions,
    done: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    if (bin === '/usr/sbin/scutil') return done(null, '', '')
    const error = options.validate(args[1]!)
    done(error ? Object.assign(new Error(error), { code: 1 }) : null, error ? '' : '通过', error)
  })
  syncBuiltinESMExports()
  await executeNovelToScriptJob({
    job, workDir, signal: controller.signal, dramaName: '测试', novelText: '第一章 重逢\n又见面了。', skill,
  })
  return { job, launches }
}

test('有校验器的小说任务仅让代理读写文件，由后台完成分集与全剧校验', async t => {
  const checked = new Set<string>()
  const { job, launches } = await runSample(t, {
    write: (_, file) => fs.writeFileSync(file, '第1集：重逢\n'),
    validate: file => { checked.add(path.basename(file)); return '' },
  })
  assert.equal(job.status, 'done', job.error)
  assert.deepEqual(checked, new Set(['ep001.md', '测试_标准剧本.md']))
  for (const { args, hidden } of launches) {
    assert.equal(hidden, true)
    assert.ok(!args.includes('--dangerously-skip-permissions'))
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
    assert.ok(settings.permissions.deny.includes('command(*)'))
    assert.doesNotMatch(args[args.indexOf('-p') + 1]!, /python3 |通过终端执行|按 SKILL.md 指示直接运行/u)
  }
})

test('解释器启动失败时直接报告错误，不把环境问题交给代理反复修稿', async t => {
  restoreProcesses(t)
  t.mock.method(childProcess, 'execFile', (
    _bin: string, _args: string[], _options: ExecFileOptions,
    done: (error: Error, stdout: string, stderr: string) => void,
  ) => done(Object.assign(new Error('spawn python ENOENT'), { code: 'ENOENT' }), '', ''))
  syncBuiltinESMExports()
  await assert.rejects(runPythonScript(['validate_script.py', '第一集.md']), /Python.*ENOENT/u)
})

test('逐集和跨集错误会原样交给代理，最后一次修复仍由后台复检', async t => {
  const { job, launches } = await runSample(t, {
    write(prompt, file) {
      const text = prompt.includes('道具不一致') ? '已完成'
        : prompt.includes('音色不一致') ? '缺道具'
        : prompt.includes('第 5 行缺少场景') ? '缺音色'
        : '缺场景'
      fs.writeFileSync(file, '第1集：重逢\n' + text)
    },
    validate(file) {
      const text = fs.readFileSync(file, 'utf8')
      if (text.includes('缺场景')) return '第 5 行缺少场景'
      if (file.endsWith('ep001.md')) return ''
      if (text.includes('缺音色')) return '音色不一致'
      if (text.includes('缺道具')) return '道具不一致'
      return ''
    },
  })
  assert.equal(job.status, 'done', job.error)
  assert.match(String(job.result?.scriptText), /已完成/u)
  assert.equal(job.result?.validationSummary, '通过')
  for (const { args } of launches) {
    assert.ok(args.includes('--settings'))
    assert.doesNotMatch(args[args.indexOf('-p') + 1]!, /重跑校验|python3 /u)
  }
})

test('整剧经过两次修复仍有错误时终止，保留失败原因', async t => {
  const { job } = await runSample(t, {
    write: (_, file) => fs.writeFileSync(file, '第1集：重逢\n'),
    validate: file => file.endsWith('ep001.md') ? '' : '角色名称冲突',
  })
  assert.equal(job.status, 'failed')
  assert.equal(job.steps.find(s => s.id === 'validate')?.status, 'failed')
  assert.match(job.error ?? '', /角色名称冲突/u)
  assert.equal(job.events.filter(e => e.kind === 'retry').length, 2)
})
