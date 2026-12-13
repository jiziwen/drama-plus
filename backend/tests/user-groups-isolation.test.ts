import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'

const GATEWAY_ORIGIN = 'https://private.example.test'
const PROXY_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef'

function gatewayHeaders(username: string, options: { activeGroup?: string; contentType?: string } = {}) {
  return {
    Host: 'private.example.test',
    Origin: GATEWAY_ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    'X-Drama-Jimeng-Private-Proxy': PROXY_SECRET,
    'X-Drama-Authenticated-User': username,
    ...(options.activeGroup ? { 'X-Drama-Active-Group': options.activeGroup } : {}),
    ...(options.contentType ? { 'Content-Type': options.contentType } : {}),
  }
}

test('多组用户分组管理与全站全页面 API 严格数据隔离', async t => {
  const root = await mkdtemp(join(tmpdir(), 'user-groups-isolation-'))
  process.env.SQLITE_PATH = ':memory:'
  process.env.HUOBAO_DATA_DIR = root
  process.env.JIMENG_PRIVATE_ORIGIN = GATEWAY_ORIGIN
  process.env.JIMENG_PRIVATE_PROXY_SECRET = PROXY_SECRET
  process.env.RELEASE_NOTES_ADMIN_USER = 'admin'
  delete process.env.DRAMA_LOCAL_SITE_ACCOUNTS
  delete process.env.DRAMA_LOCAL_SITE_ADMIN_PASSWORD
  delete process.env.DRAMA_LOCAL_SITE_MEMBER_PASSWORD

  let closeStore: (() => Promise<void>) | undefined
  t.after(async () => {
    delete process.env.JIMENG_PRIVATE_ORIGIN
    delete process.env.JIMENG_PRIVATE_PROXY_SECRET
    delete process.env.RELEASE_NOTES_ADMIN_USER
    await closeStore?.()
    await rm(root, { recursive: true, force: true })
  })

  const [
    { db, schema },
    { ScriptVideoStore },
    { createScriptVideoRoutes, scriptVideoStore },
    { createAssetGalleryRoutes },
    { createUserGroupRoutes },
    { createNovelStoryboardRoutes },
    { createDownmarketDramaRoutes },
    { createAiChatRoutes },
    { default: tasksRoutes },
    { default: apiCallLogsRoutes },
    { default: aiConfigsRoutes },
    { attachRequestOwnerContext, resetSiteUserTouchCache },
  ] = await Promise.all([
    import('../src/db/index.js'),
    import('../src/services/script-video-store.js'),
    import('../src/routes/script-video.js'),
    import('../src/routes/asset-gallery.js'),
    import('../src/routes/user-groups.js'),
    import('../src/routes/novel-storyboard.js'),
    import('../src/routes/downmarket-drama.js'),
    import('../src/routes/ai-chat.js'),
    import('../src/routes/tasks.js'),
    import('../src/routes/apiCallLogs.js'),
    import('../src/routes/aiConfigs.js'),
    import('../src/services/user-access.js'),
  ])

  resetSiteUserTouchCache()
  const store = new ScriptVideoStore(join(root, 'storyboards'))
  closeStore = async () => {
    await store.close()
    await scriptVideoStore.close()
    db.$client.close()
  }
  const api = new Hono()
  api.use('*', attachRequestOwnerContext)
  api.route('/user-groups', createUserGroupRoutes(store))
  api.route('/script-video', createScriptVideoRoutes(store))
  api.route('/asset-gallery', createAssetGalleryRoutes(store))
  api.route('/novel-storyboard', createNovelStoryboardRoutes())
  api.route('/downmarket-drama', createDownmarketDramaRoutes(store))
  api.route('/ai-chat', createAiChatRoutes())
  api.route('/tasks', tasksRoutes)
  api.route('/api-call-logs', apiCallLogsRoutes)
  api.route('/ai-configs', aiConfigsRoutes)

  const req = (user: string, path: string, init: RequestInit & { activeGroup?: string } = {}) => {
    const { activeGroup, ...rest } = init
    const isForm = rest.body instanceof FormData
    const headers = gatewayHeaders(user, {
      activeGroup,
      contentType: !isForm && rest.body ? 'application/json' : undefined,
    })
    return api.request(`https://private.example.test${path}`, {
      ...rest,
      headers: { ...headers, ...(rest.headers as Record<string, string> | undefined) },
    })
  }
  const json = async (res: Response) => (await res.json()).data

  // 1. Seed legacy ungrouped data across every module before groups exist.
  const ts = new Date().toISOString()
  const legacyScriptProject = await store.create('历史存量剧本')
  const legacyTemplate = await store.createStoryboardTemplate({ name: '历史存量分镜模板', content: '历史规则正文' })
  const legacyDrama = db.insert(schema.dramas).values({ title: '历史旧画廊', createdAt: ts, updatedAt: ts }).returning().get()
  db.insert(schema.props).values({ dramaId: legacyDrama.id, name: '历史道具', description: '旧物', createdAt: ts, updatedAt: ts }).run()
  db.insert(schema.aiChats).values({
    id: 'legacy-chat-1', title: '历史存量对话', document: JSON.stringify({ model: null, compressedUntil: 0, messages: [] }),
    createdAt: ts, updatedAt: ts,
  }).run()
  db.insert(schema.downmarketDramas).values({
    id: 'legacy-dm-1', title: '历史下沉剧', revision: 1,
    document: JSON.stringify({ brief: { reference: '', direction: '', chapterCount: 15, chapterWords: 2800, runtimeMinutes: 65, style: 'live', humor: false }, outlineConfirmed: false, chapters: [], pacing: {}, finalized: false, assets: [], assetsCurrent: false }),
    leaseUntil: 0, updatedAt: ts,
  }).run()
  db.insert(schema.novelProjects).values({
    id: 'legacy-novel-1', title: '历史小说项目', fileName: 'legacy.txt', revision: 1,
    document: JSON.stringify({ pace: 'fast', assets: [], assetsCurrent: false }), leaseUntil: 0, updatedAt: ts,
  }).run()
  const legacyTask = db.insert(schema.sysTask).values({
    type: 'image', dramaId: legacyDrama.id, status: 'completed', createdAt: ts, updatedAt: ts,
  }).returning().get()
  const legacyLog = db.insert(schema.apiCallLogs).values({
    provider: 'openai', category: 'text', method: 'POST', url: 'https://example.test/v1/chat', status: 'success', createdAt: ts,
  }).returning().get()

  // Seed an active image model for gallery asset creation.
  const imgConfig = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image', provider: 'openai', name: '测试生图', baseUrl: 'https://example.test',
    apiKey: 'test-key', model: JSON.stringify(['gpt-image-1']), isActive: true, createdAt: ts, updatedAt: ts,
  }).returning().get()

  // 2. Non-admin cannot access admin group endpoints.
  assert.equal((await req('alice', '/user-groups/admin/overview')).status, 403)
  assert.equal((await req('alice', '/user-groups/admin/groups', { method: 'POST', body: JSON.stringify({ name: '非法组' }) })).status, 403)

  // 3. Admin creates Group A, Group B, Group C and assigns multi-group membership.
  const groupA = await json(await req('admin', '/user-groups/admin/groups', { method: 'POST', body: JSON.stringify({ name: '制作一组', description: '一组协作' }) }))
  const groupB = await json(await req('admin', '/user-groups/admin/groups', { method: 'POST', body: JSON.stringify({ name: '制作二组' }) }))
  const groupC = await json(await req('admin', '/user-groups/admin/groups', { method: 'POST', body: JSON.stringify({ name: '机密三组' }) }))

  await req('admin', `/user-groups/admin/groups/${groupA.id}/members`, {
    method: 'POST', body: JSON.stringify({ usernames: ['alice', 'bob', 'dave'] }),
  })
  await req('admin', `/user-groups/admin/groups/${groupB.id}/members`, {
    method: 'POST', body: JSON.stringify({ usernames: ['carol', 'dave'] }),
  })

  // 3.5 Administrators do not participate in groups (cannot be added, pre-registered, or listed in user matrix).
  assert.equal((await req('admin', `/user-groups/admin/groups/${groupA.id}/members`, {
    method: 'POST', body: JSON.stringify({ usernames: ['admin'] }),
  })).status, 400)
  assert.equal((await req('admin', '/user-groups/admin/users/admin/groups', {
    method: 'PUT', body: JSON.stringify({ groupIds: [groupA.id] }),
  })).status, 400)
  // Stale admin row in DB is automatically purged and excluded from overview.users.
  db.insert(schema.userGroupMembers).values({ groupId: groupC.id, username: 'admin', createdAt: ts }).onConflictDoNothing().run()
  const initialOverview = await json(await req('admin', '/user-groups/admin/overview'))
  assert.equal(initialOverview.users.some((u: any) => u.username === 'admin'), false)
  assert.equal(initialOverview.groups.find((g: any) => g.id === groupC.id)?.members.length, 0)

  // Empty (0-member) groups cannot be assigned resources.
  assert.equal((await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({ targetGroupId: groupC.id, items: [{ kind: 'script_project', id: legacyScriptProject.id }] }),
  })).status, 400)

  // Verify /mine reflects multi-group membership accurately.
  const daveMine = await json(await req('dave', '/user-groups/mine'))
  assert.deepEqual(daveMine.groups.map((g: any) => g.id).sort(), [groupA.id, groupB.id].sort())
  assert.equal(daveMine.administrator, false)

  const adminMine = await json(await req('admin', '/user-groups/mine'))
  assert.equal(adminMine.administrator, true)
  assert.deepEqual(adminMine.groups, [])
  assert.equal(adminMine.allGroups.length, 3)

  // 4. Legacy ungrouped data is hidden from all non-admins and visible to admin.
  for (const user of ['alice', 'carol', 'dave', 'solo']) {
    assert.deepEqual(await json(await req(user, '/script-video/projects?view=summary')), [])
    assert.equal((await req(user, `/script-video/projects/${legacyScriptProject.id}`)).status, 404)
    assert.deepEqual(await json(await req(user, '/asset-gallery/projects')), [])
    assert.equal((await req(user, `/asset-gallery/legacy:${legacyDrama.id}`)).status, 404)
    assert.deepEqual(await json(await req(user, '/ai-chat/sessions')), [])
    assert.equal((await req(user, '/ai-chat/sessions/legacy-chat-1')).status, 404)
    assert.deepEqual(await json(await req(user, '/downmarket-drama')), [])
    assert.equal((await req(user, '/downmarket-drama/legacy-dm-1')).status, 404)
    assert.deepEqual(await json(await req(user, '/novel-storyboard')), [])
    assert.equal((await req(user, '/novel-storyboard/legacy-novel-1')).status, 404)
    assert.deepEqual((await json(await req(user, '/script-video/storyboard-templates'))).templates, [])
    assert.equal((await req(user, `/tasks/${legacyTask.id}`)).status, 404)
    assert.equal((await req(user, `/api-call-logs/${legacyLog.id}`)).status, 404)
    // Legacy ungrouped AI service config is hidden & unusable for non-admins.
    assert.deepEqual(await json(await req(user, '/ai-configs')), [])
    assert.deepEqual(await json(await req(user, '/asset-gallery/models')), [])
    assert.equal((await req(user, `/ai-configs/${imgConfig.id}`)).status, 404)
    assert.equal((await req(user, '/ai-configs/default/image', {
      method: 'PUT', body: JSON.stringify({ configId: imgConfig.id, model: 'gpt-image-1' }),
    })).status, 404)
  }
  assert.equal((await json(await req('admin', '/script-video/projects?view=summary'))).length, 1)
  assert.equal((await json(await req('admin', '/ai-configs'))).length, 1)
  assert.equal((await req('admin', `/tasks/${legacyTask.id}`)).status, 200)
  assert.equal((await req('admin', `/api-call-logs/${legacyLog.id}`)).status, 200)

  // 4.5 AI service configs & per-group default models are strictly isolated across groups.
  const textCfgA = await json(await req('alice', '/ai-configs', {
    method: 'POST',
    body: JSON.stringify({ service_type: 'text', provider: 'openai', name: '一组GPT', base_url: 'https://group-a.test', api_key: 'sk-a', model: ['gpt-a-1', 'gpt-a-2'] }),
  }))
  const textCfgB = await json(await req('carol', '/ai-configs', {
    method: 'POST',
    body: JSON.stringify({ service_type: 'text', provider: 'openai', name: '二组GPT', base_url: 'https://group-b.test', api_key: 'sk-b', model: ['gpt-b-1', 'gpt-b-2'] }),
  }))
  // Same group (bob) sees & updates Group A config and sets Group A default model.
  assert.equal((await json(await req('bob', '/ai-configs'))).map((c: any) => c.id).includes(textCfgA.id), true)
  assert.equal((await json(await req('bob', '/ai-configs'))).map((c: any) => c.id).includes(textCfgB.id), false)
  assert.equal((await req('bob', '/ai-configs/default/text', {
    method: 'PUT', body: JSON.stringify({ configId: textCfgA.id, model: 'gpt-a-2' }),
  })).status, 200)
  // Group B (carol) cannot read, mutate, delete, or select Group A config as default, and keeps its own default.
  assert.equal((await req('carol', `/ai-configs/${textCfgA.id}`)).status, 404)
  assert.equal((await req('carol', `/ai-configs/${textCfgA.id}`, { method: 'DELETE' })).status, 404)
  assert.equal((await req('carol', '/ai-configs/default/text', {
    method: 'PUT', body: JSON.stringify({ configId: textCfgA.id, model: 'gpt-a-1' }),
  })).status, 404)
  assert.equal((await req('carol', '/ai-configs/default/text', {
    method: 'PUT', body: JSON.stringify({ configId: textCfgB.id, model: 'gpt-b-2' }),
  })).status, 200)
  assert.equal((await json(await req('alice', '/ai-chat/models'))).defaultModel?.model, 'gpt-a-2')
  assert.equal((await json(await req('carol', '/ai-chat/models'))).defaultModel?.model, 'gpt-b-2')
  // Admin sees every AI config and can assign legacy ungrouped AI config to Group A.
  assert.equal((await json(await req('admin', '/ai-configs'))).length, 3)
  assert.equal((await json(await req('admin', '/user-groups/admin/resources?kind=ai_config'))).length, 3)
  await req('admin', '/user-groups/admin/assign', {
    method: 'POST', body: JSON.stringify({ targetGroupId: groupA.id, items: [{ kind: 'ai_config', id: String(imgConfig.id) }] }),
  })
  assert.equal((await json(await req('alice', '/asset-gallery/models'))).length, 1)
  assert.equal((await json(await req('carol', '/asset-gallery/models'))).length, 0)

  // 4.6 Admin can share one AI config across multiple groups without leaking to other groups;
  // per-group defaults remain isolated, cross-group configs are read-only for single-group members,
  // and deleting/emptying one group preserves access for the remaining shared group.
  const sharedTextCfg = await json(await req('admin', '/ai-configs', {
    method: 'POST',
    body: JSON.stringify({
      service_type: 'text',
      provider: 'openai',
      name: '跨组共享GPT',
      base_url: 'https://shared.test',
      api_key: 'sk-shared',
      model: ['gpt-shared-1', 'gpt-shared-2'],
      owner_group_ids: [groupA.id, groupB.id],
    }),
  }))
  assert.deepEqual(sharedTextCfg.owner_group_ids.sort(), [groupA.id, groupB.id].sort())
  // Both Group A (alice) and Group B (carol) see & use it; ungrouped user (solo) still cannot see it.
  const aliceCfgs = await json(await req('alice', '/ai-configs'))
  const carolCfgs = await json(await req('carol', '/ai-configs'))
  assert.equal(aliceCfgs.find((c: any) => c.id === sharedTextCfg.id)?.can_manage, false)
  assert.equal(carolCfgs.find((c: any) => c.id === sharedTextCfg.id)?.can_manage, false)
  assert.equal((await json(await req('solo', '/ai-configs'))).some((c: any) => c.id === sharedTextCfg.id), false)
  // Admin viewing Group A or Group B sees the shared config; viewing Group C does not.
  assert.equal((await json(await req('admin', '/ai-configs', { activeGroup: groupA.id }))).some((c: any) => c.id === sharedTextCfg.id), true)
  assert.equal((await json(await req('admin', '/ai-configs', { activeGroup: groupB.id }))).some((c: any) => c.id === sharedTextCfg.id), true)
  assert.equal((await json(await req('admin', '/ai-configs', { activeGroup: groupC.id }))).some((c: any) => c.id === sharedTextCfg.id), false)
  // Single-group members cannot edit or delete cross-group shared configs, but can set their own group's default model.
  assert.equal((await req('alice', `/ai-configs/${sharedTextCfg.id}`, {
    method: 'PUT', body: JSON.stringify({ name: '试图改名' }),
  })).status, 403)
  assert.equal((await req('alice', `/ai-configs/${sharedTextCfg.id}`, { method: 'DELETE' })).status, 403)
  assert.equal((await req('carol', '/ai-configs/default/text', {
    method: 'PUT', body: JSON.stringify({ configId: sharedTextCfg.id, model: 'gpt-shared-2' }),
  })).status, 200)
  // Carol's change only updates Group B's default; Group A keeps gpt-a-2.
  assert.equal((await json(await req('alice', '/ai-chat/models'))).defaultModel?.model, 'gpt-a-2')
  assert.equal((await json(await req('carol', '/ai-chat/models'))).defaultModel?.model, 'gpt-shared-2')
  // Admin can also add-share an existing single-group AI config to Group B via /admin/assign mode='add'.
  await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({ targetGroupId: groupB.id, mode: 'add', items: [{ kind: 'ai_config', id: String(imgConfig.id) }] }),
  })
  assert.equal((await json(await req('alice', '/asset-gallery/models'))).length, 1)
  assert.equal((await json(await req('carol', '/asset-gallery/models'))).length, 1)
  // Restore imgConfig back to Group A only via PUT /admin/ai-configs/:id/groups.
  const narrowed = await json(await req('admin', `/user-groups/admin/ai-configs/${imgConfig.id}/groups`, {
    method: 'PUT', body: JSON.stringify({ groupIds: [groupA.id] }),
  }))
  assert.deepEqual(narrowed.groupIds, [groupA.id])
  assert.equal((await json(await req('carol', '/asset-gallery/models'))).length, 0)

  // 5. Same-group collaboration vs cross-group strict isolation across ALL modules.
  const emptyCustomStyle = { id: 'custom-00000000-0000-4000-8000-000000000099' as const, name: '无风格前缀', prefix: '' }
  const projA = await json(await req('alice', '/script-video/projects', {
    method: 'POST', body: JSON.stringify({ title: '一组剧本', stylePreset: emptyCustomStyle }),
  }))
  // Group A members see previously created custom styles when creating new projects; Group B does not.
  assert.equal((await json(await req('bob', '/script-video/custom-style-presets'))).some((s: any) => s.id === emptyCustomStyle.id && s.prefix === ''), true)
  assert.equal((await json(await req('carol', '/script-video/custom-style-presets'))).some((s: any) => s.id === emptyCustomStyle.id), false)
  const tplA = (await json(await req('alice', '/script-video/storyboard-templates', {
    method: 'POST', body: JSON.stringify({ name: '一组分镜模板', content: '一组专用分镜规范' }),
  }))).template
  const extTplA = (await json(await req('alice', '/script-video/asset-extraction-templates', {
    method: 'POST', body: JSON.stringify({ name: '一组提取模板', content: '一组专用提取规范' }),
  }))).template
  const chatA = await json(await req('alice', '/ai-chat/sessions', { method: 'POST', body: JSON.stringify({ title: '一组脑暴' }) }))
  const dmA = await json(await req('alice', '/downmarket-drama', { method: 'POST', body: JSON.stringify({ title: '一组下沉剧' }) }))
  const novelForm = new FormData()
  novelForm.set('file', new File(['第一章 开端\n林晚走进古宅。'], 'groupA.txt', { type: 'text/plain' }))
  novelForm.set('pace', 'fast')
  const novelA = await json(await req('alice', '/novel-storyboard', { method: 'POST', body: novelForm }))

  // Group A API call log & task
  const taskA = db.insert(schema.sysTask).values({
    type: 'image', ownerUsername: 'alice', ownerGroupId: groupA.id, status: 'completed', createdAt: ts, updatedAt: ts,
  }).returning().get()
  const logA = db.insert(schema.apiCallLogs).values({
    provider: 'openai', category: 'text', ownerUsername: 'alice', ownerGroupId: groupA.id,
    method: 'POST', url: 'https://example.test/v1/group-a', status: 'success', createdAt: ts,
  }).returning().get()

  // Bob (same Group A) can read and operate on every Group A resource!
  assert.equal((await req('bob', `/script-video/projects/${projA.id}`)).status, 200)
  assert.equal((await req('bob', `/asset-gallery/${projA.id}`)).status, 200)
  assert.equal((await req('bob', `/ai-chat/sessions/${chatA.id}`, {
    method: 'PATCH', body: JSON.stringify({ title: '一组脑暴-已编辑' }),
  })).status, 200)
  assert.equal((await req('bob', `/downmarket-drama/${dmA.id}`)).status, 200)
  assert.equal((await req('bob', `/novel-storyboard/${novelA.id}`)).status, 200)
  assert.equal((await req('bob', `/script-video/storyboard-templates/${tplA.id}`, {
    method: 'PUT', body: JSON.stringify({ name: '一组分镜模板-修订' }),
  })).status, 200)
  assert.equal((await req('bob', `/tasks/${taskA.id}`)).status, 200)
  assert.equal((await req('bob', `/api-call-logs/${logA.id}`)).status, 200)
  assert.equal((await json(await req('bob', '/api-call-logs'))).items.length, 1)

  // Carol (Group B) gets 404 on every Group A resource and sees empty lists.
  assert.deepEqual(await json(await req('carol', '/script-video/projects?view=summary')), [])
  assert.equal((await req('carol', `/script-video/projects/${projA.id}`)).status, 404)
  assert.equal((await req('carol', `/script-video/projects/${projA.id}/episodes/${projA.episodes[0].id}`)).status, 404)
  assert.equal((await req('carol', `/asset-gallery/${projA.id}`)).status, 404)
  assert.equal((await req('carol', `/asset-gallery/${projA.id}`, {
    method: 'POST', body: JSON.stringify({ kind: 'characters', name: '越权角色', prompt: '测试', aspect: '16:9', model: 'gpt-image-1', configId: imgConfig.id }),
  })).status, 404)
  assert.equal((await req('carol', `/ai-chat/sessions/${chatA.id}`)).status, 404)
  assert.equal((await req('carol', `/downmarket-drama/${dmA.id}`)).status, 404)
  assert.equal((await req('carol', `/novel-storyboard/${novelA.id}`)).status, 404)
  assert.equal((await req('carol', `/script-video/storyboard-templates/${tplA.id}`, {
    method: 'DELETE',
  })).status, 404)
  assert.equal((await req('carol', `/tasks/${taskA.id}`)).status, 404)
  assert.equal((await req('carol', `/api-call-logs/${logA.id}`)).status, 404)
  assert.equal((await json(await req('carol', '/api-call-logs'))).items.length, 0)

  // Carol cannot smuggle Group A's custom asset extraction template ID into Carol's own project.
  const projB = await json(await req('carol', '/script-video/projects', { method: 'POST', body: JSON.stringify({ title: '二组剧本' }) }))
  const smuggleRes = await req('carol', `/script-video/projects/${projB.id}/assets/extract`, {
    method: 'POST',
    body: JSON.stringify({
      sources: [{ title: '第1集', script: '林晚出现。' }],
      assetExtractionMode: `custom:${extTplA.id}`,
    }),
  })
  assert.equal(smuggleRes.status, 404)

  // 6. Multi-group user Dave (Group A + Group B): sees both, filters by active group, creates in chosen group, blocked from Group C.
  const daveAll = await json(await req('dave', '/script-video/projects?view=summary'))
  assert.deepEqual(daveAll.map((p: any) => p.id).sort(), [projA.id, projB.id].sort())

  const daveOnlyB = await json(await req('dave', '/script-video/projects?view=summary', { activeGroup: groupB.id }))
  assert.deepEqual(daveOnlyB.map((p: any) => p.id), [projB.id])

  const daveProjInB = await json(await req('dave', '/script-video/projects', {
    method: 'POST', activeGroup: groupB.id, body: JSON.stringify({ title: 'Dave建在二组的项目' }),
  }))
  assert.equal((await req('carol', `/script-video/projects/${daveProjInB.id}`)).status, 200)
  assert.equal((await req('alice', `/script-video/projects/${daveProjInB.id}`)).status, 404)

  // Forging Group C header fails with 403 on create and returns empty on list.
  assert.equal((await req('dave', '/script-video/projects', {
    method: 'POST', activeGroup: groupC.id, body: JSON.stringify({ title: '越权建在三组' }),
  })).status, 403)
  assert.deepEqual(await json(await req('dave', '/script-video/projects?view=summary', { activeGroup: groupC.id })), [])

  // 7. Ungrouped user Solo only sees their own items; Admin sees everything.
  const soloProj = await json(await req('solo', '/script-video/projects', { method: 'POST', body: JSON.stringify({ title: 'Solo个人项目' }) }))
  assert.deepEqual((await json(await req('solo', '/script-video/projects?view=summary'))).map((p: any) => p.id), [soloProj.id])
  assert.equal((await req('alice', `/script-video/projects/${soloProj.id}`)).status, 404)
  assert.equal((await req('admin', `/script-video/projects/${soloProj.id}`)).status, 200)
  assert.equal((await json(await req('admin', '/script-video/projects?view=summary'))).length, 5)
  assert.equal((await json(await req('admin', '/script-video/projects?view=summary', { activeGroup: 'ungrouped' }))).length, 2)

  // 8. Admin assigns legacy ungrouped resources to Group A -> Alice immediately sees them, Carol still gets 404.
  const assignRes = await json(await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({
      targetGroupId: groupA.id,
      items: [
        { kind: 'script_project', id: legacyScriptProject.id },
        { kind: 'legacy_drama', id: String(legacyDrama.id) },
        { kind: 'ai_chat', id: 'legacy-chat-1' },
        { kind: 'downmarket_drama', id: 'legacy-dm-1' },
        { kind: 'novel_project', id: 'legacy-novel-1' },
        { kind: 'storyboard_template', id: legacyTemplate.id },
      ],
    }),
  }))
  assert.equal(assignRes.updated, 6)
  assert.equal((await req('alice', `/script-video/projects/${legacyScriptProject.id}`)).status, 200)
  assert.equal((await req('alice', `/asset-gallery/legacy:${legacyDrama.id}`)).status, 200)
  assert.equal((await req('alice', '/ai-chat/sessions/legacy-chat-1')).status, 200)
  assert.equal((await req('alice', '/downmarket-drama/legacy-dm-1')).status, 200)
  assert.equal((await req('alice', '/novel-storyboard/legacy-novel-1')).status, 200)
  assert.equal((await req('carol', `/script-video/projects/${legacyScriptProject.id}`)).status, 404)

  // 9. Deleting Group A returns its exclusive resources to the ungrouped pool,
  // while multi-group shared AI configs keep remaining populated groups (Group B).
  assert.equal((await req('admin', `/user-groups/admin/groups/${groupA.id}`, { method: 'DELETE' })).status, 200)
  // Admin still sees every project; former group members (alice & bob) lose access now that group data is back in the stock pool.
  assert.equal((await json(await req('admin', '/script-video/projects?view=summary'))).length, 5)
  assert.equal((await req('bob', `/script-video/projects/${projA.id}`)).status, 404)
  assert.equal((await req('bob', `/ai-configs/${imgConfig.id}`)).status, 404)
  assert.equal((await req('bob', `/ai-configs/${sharedTextCfg.id}`)).status, 404)
  assert.equal((await req('carol', `/ai-configs/${sharedTextCfg.id}`)).status, 200)
  assert.deepEqual((await json(await req('carol', `/ai-configs/${sharedTextCfg.id}`))).owner_group_ids, [groupB.id])
  assert.equal((await req('alice', `/script-video/projects/${projA.id}`)).status, 404)
  assert.equal((await req('alice', `/script-video/projects/${legacyScriptProject.id}`)).status, 404)

  // 10. Boundary: removing the sole member from a group automatically returns its resources to the ungrouped stock pool (not left attached to an empty group).
  const singleGroup = await json(await req('admin', '/user-groups/admin/groups', {
    method: 'POST', body: JSON.stringify({ name: '单人验证组' }),
  }))
  await req('admin', `/user-groups/admin/groups/${singleGroup.id}/members`, {
    method: 'POST', body: JSON.stringify({ usernames: ['solo'] }),
  })
  await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({ targetGroupId: singleGroup.id, items: [{ kind: 'script_project', id: legacyScriptProject.id }] }),
  })
  assert.equal((await req('solo', `/script-video/projects/${legacyScriptProject.id}`)).status, 200)

  // Remove the only member -> solo loses access immediately, singleGroup has 0 resources, and project returns to ungrouped pool.
  const rmRes = await json(await req('admin', `/user-groups/admin/groups/${singleGroup.id}/members/solo`, { method: 'DELETE' }))
  assert.equal(rmRes.members.length, 0)
  assert.equal(rmRes.releasedResourceCount, 1)
  assert.equal((await req('solo', `/script-video/projects/${legacyScriptProject.id}`)).status, 404)
  const overviewAfterRemove = await json(await req('admin', '/user-groups/admin/overview'))
  assert.equal(overviewAfterRemove.groups.find((g: any) => g.id === singleGroup.id)?.resourceCount, 0)
  const ungroupedAfterRemove = await json(await req('admin', '/user-groups/admin/resources?group=ungrouped'))
  assert.ok(ungroupedAfterRemove.some((item: any) => item.kind === 'script_project' && item.id === legacyScriptProject.id && item.ownerGroupId === null))

  // Same invariant via user multi-group toggle (PUT /admin/users/:username/groups).
  await req('admin', `/user-groups/admin/groups/${singleGroup.id}/members`, {
    method: 'POST', body: JSON.stringify({ usernames: ['solo'] }),
  })
  await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({ targetGroupId: singleGroup.id, items: [{ kind: 'script_project', id: legacyScriptProject.id }] }),
  })
  const toggleRes = await json(await req('admin', '/user-groups/admin/users/solo/groups', {
    method: 'PUT', body: JSON.stringify({ groupIds: [] }),
  }))
  assert.equal(toggleRes.releasedResourceCount, 1)
  assert.equal((await req('solo', `/script-video/projects/${legacyScriptProject.id}`)).status, 404)

  // Reassign from ungrouped stock pool to Group B succeeds cleanly.
  await req('admin', '/user-groups/admin/assign', {
    method: 'POST',
    body: JSON.stringify({ targetGroupId: groupB.id, items: [{ kind: 'script_project', id: legacyScriptProject.id }] }),
  })
  assert.equal((await req('carol', `/script-video/projects/${legacyScriptProject.id}`)).status, 200)

  // 11. Boundary: pre-existing resource attached to a 0-member group OR orphaned owner_group_id is auto-reconciled into the ungrouped pool.
  db.insert(schema.aiChats).values({
    id: 'orphan-chat-1', title: '孤儿分组会话', ownerGroupId: 'grp-nonexistent',
    document: JSON.stringify({ model: null, compressedUntil: 0, messages: [] }),
    createdAt: ts, updatedAt: ts,
  }).run()
  db.insert(schema.aiChats).values({
    id: 'empty-grp-chat-1', title: '空组遗留会话', ownerGroupId: singleGroup.id,
    document: JSON.stringify({ model: null, compressedUntil: 0, messages: [] }),
    createdAt: ts, updatedAt: ts,
  }).run()
  const ungroupedItems = await json(await req('admin', '/user-groups/admin/resources?group=ungrouped'))
  assert.ok(ungroupedItems.some((item: any) => item.kind === 'ai_chat' && item.id === 'orphan-chat-1' && item.ownerGroupId === null))
  assert.ok(ungroupedItems.some((item: any) => item.kind === 'ai_chat' && item.id === 'empty-grp-chat-1' && item.ownerGroupId === null))
})
