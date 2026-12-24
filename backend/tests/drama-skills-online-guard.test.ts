import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Hono } from 'hono'
import { createDramaSkillsRoutes } from '../src/routes/drama-skills.js'
import { extractSkillZipBuffer } from '../src/services/drama-skill-archive.js'
import { DEFAULT_REPO_ROOT } from '../src/services/drama-skill-catalog.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import { pushLocalSkillToServer } from '../../.agents/skills/drama-plus-bridge/scripts/lib/standalone-remote-io.js'

test('线上短剧工坊禁止通过 Agent(bridge) 修改 Skill，但允许网页端手动编辑、允许本地 Agent 修改，且放行小说/制作包', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'drama-skills-online-guard-'))
  const skillsRoot = path.join(tmpDir, 'skills')
  const dataRoot = path.join(tmpDir, 'data')
  const store = new ScriptVideoStore(path.join(dataRoot, 'projects'))

  try {
    const skillDir = path.join(skillsRoot, '.agents', 'skills', '01-script', 'demo-script-skill')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: demo-script-skill\ntitle: 测试剧本规则\n---\n\n# 原文\n', 'utf8')
    await fs.writeFile(path.join(skillDir, 'TUNING.md'), '# 实战调优规则\n\n- [x] 第一条\n', 'utf8')

    // 1. Online mode (Host: shuiqing.tech)
    const app = new Hono()
    app.route('/drama-skills', createDramaSkillsRoutes(store, { rootDir: skillsRoot, dataRoot }))

    const onlineHeaders = { Host: 'shuiqing.tech', 'Content-Type': 'application/json' }
    const agentOnlineHeaders = { ...onlineHeaders, 'X-Drama-Bridge-Token': 'dpb_fake_agent_token_123456' }

    // 1a. Agent on online CAN read rules & bundle
    const getRes = await app.request('https://shuiqing.tech/drama-skills', { headers: agentOnlineHeaders })
    assert.equal(getRes.status, 200)

    // 1b. Agent on online CANNOT edit Skill file, edit rules, create Skill, or delete Skill (all 403!)
    const putFileAgent = await app.request('https://shuiqing.tech/drama-skills/novel/demo-script-skill/file', {
      method: 'PUT',
      headers: agentOnlineHeaders,
      body: JSON.stringify({ path: 'SKILL.md', content: '# Agent 试图篡改线上规则\n' }),
    })
    assert.equal(putFileAgent.status, 403)
    const putFileJson = (await putFileAgent.json()) as { message: string }
    assert.match(putFileJson.message, /线上环境已锁定短剧工坊规则库/u)

    const putRulesAgent = await app.request('https://shuiqing.tech/drama-skills/novel/demo-script-skill/rules', {
      method: 'PUT',
      headers: agentOnlineHeaders,
      body: JSON.stringify({ rules: [{ enabled: true, text: 'Agent 新增规则' }] }),
    })
    assert.equal(putRulesAgent.status, 403)

    const createSkillAgent = await app.request('https://shuiqing.tech/drama-skills', {
      method: 'POST',
      headers: agentOnlineHeaders,
      body: JSON.stringify({ mode: 'blank', stage: 'novel', displayName: 'Agent 尝试线上建规则' }),
    })
    assert.equal(createSkillAgent.status, 403)

    const deleteSkillAgent = await app.request('https://shuiqing.tech/drama-skills/novel/demo-script-skill', {
      method: 'DELETE',
      headers: agentOnlineHeaders,
    })
    assert.equal(deleteSkillAgent.status, 403)

    // 1c. Human web user on online (NO bridge token) CAN manually edit & save Skill!
    const putFileHuman = await app.request('https://shuiqing.tech/drama-skills/novel/demo-script-skill/file', {
      method: 'PUT',
      headers: onlineHeaders,
      body: JSON.stringify({ path: 'SKILL.md', content: '---\nname: demo-script-skill\ntitle: 测试剧本规则\n---\n\n# 网页端人工手动编辑成功\n' }),
    })
    assert.equal(putFileHuman.status, 200)

    // 1d. Agent on online CAN still upload novels (not a Skill catalog edit)
    const novelForm = new FormData()
    novelForm.set('file', new File(['第一章 线上小说测试内容'], 'online_test.txt', { type: 'text/plain' }))
    const uploadNovelAgent = await app.request('https://shuiqing.tech/drama-skills/novels', {
      method: 'POST',
      headers: { Host: 'shuiqing.tech', 'X-Drama-Bridge-Token': 'dpb_fake_agent_token_123456' },
      body: novelForm,
    })
    assert.equal(uploadNovelAgent.status, 201)

    // 2. Local mode (Host: localhost:3013) -> Agent Bridge CAN still edit Skill!
    const putFileLocalAgent = await app.request('http://localhost:3013/drama-skills/novel/demo-script-skill/file', {
      method: 'PUT',
      headers: {
        Host: 'localhost:3013',
        'Content-Type': 'application/json',
        'X-Drama-Bridge-Token': 'dpb_fake_agent_token_123456',
      },
      body: JSON.stringify({ path: 'SKILL.md', content: '---\nname: demo-script-skill\ntitle: 测试剧本规则\n---\n\n# 本地 Agent 修改成功\n' }),
    })
    assert.equal(putFileLocalAgent.status, 200)

    // 3. Bridge CLI client-side guard immediately rejects push-skill to online origin
    await assert.rejects(
      () => pushLocalSkillToServer({
        auth: { baseUrl: 'https://shuiqing.tech', token: 'dpb_test', headers: {}, source: 'config' },
        stage: 'novel',
        skillId: 'demo-script-skill',
        cwd: tmpDir,
      }),
      /线上环境（https:\/\/shuiqing\.tech）已禁止通过 Agent 修改或推送 Skill/u,
    )

    // 4. Universal drama-plus-push Skill bundle & downloadable zip (plain + embedded token)
    const repoApp = new Hono()
    repoApp.route('/drama-skills', createDramaSkillsRoutes(store, { rootDir: DEFAULT_REPO_ROOT, dataRoot }))

    const bundleRes = await repoApp.request('/drama-skills/push-skill/bundle')
    assert.equal(bundleRes.status, 200)
    const bundleData = ((await bundleRes.json()) as { data: { name: string; files: Array<{ path: string; content: string }> } }).data
    assert.equal(bundleData.name, 'drama-plus-push')
    const bundlePaths = bundleData.files.map(f => f.path).sort()
    assert.deepEqual(bundlePaths, ['SKILL.md', 'references/format-adapter.md', 'scripts/drama-bridge.mjs'])

    const zipRes = await repoApp.request('/drama-skills/push-skill/download')
    assert.equal(zipRes.status, 200)
    assert.equal(zipRes.headers.get('content-type'), 'application/zip')
    const entries = await extractSkillZipBuffer(Buffer.from(await zipRes.arrayBuffer()))
    assert.ok(entries.has('SKILL.md'))
    assert.ok(entries.has('references/format-adapter.md'))
    assert.ok(entries.has('scripts/drama-bridge.mjs'))
    assert.equal(entries.has('.drama-bridge.json'), false, 'generic zip must not embed personal credentials')

    const readyZipRes = await repoApp.request('https://shuiqing.tech/drama-skills/push-skill/download?embedToken=1', {
      headers: { Host: 'shuiqing.tech', 'X-Forwarded-Proto': 'https' },
    })
    assert.equal(readyZipRes.status, 200)
    const readyEntries = await extractSkillZipBuffer(Buffer.from(await readyZipRes.arrayBuffer()))
    assert.ok(readyEntries.has('.drama-bridge.json'), 'ready zip embeds .drama-bridge.json')
    const embeddedCfg = JSON.parse(readyEntries.get('.drama-bridge.json')!.toString('utf8'))
    assert.equal(embeddedCfg.serverUrl, 'https://shuiqing.tech')
    assert.match(embeddedCfg.token, /^dbr_/u)
  } finally {
    await store.close()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
