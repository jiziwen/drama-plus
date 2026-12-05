import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hash } from 'bcryptjs'
import { Hono } from 'hono'

const ORIGIN = 'https://private.example.test'
const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef'

function basicHeader(username: string, password: string) {
  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
}

test('管理员新建/改密/停用/删除普通用户 + 动态登录 + access.caddy 兼容与登录限流', async t => {
  const root = await mkdtemp(join(tmpdir(), 'site-user-mgmt-'))
  const accessFile = join(root, 'access.caddy')
  const ownerHash = await hash('owner-caddy-secret', 4)
  const legacyHash = await hash('legacy-caddy-secret', 4)
  await writeFile(accessFile, `basic_auth {\n    owner ${ownerHash}\n    legacy-user ${legacyHash}\n}\n`, 'utf8')

  const envPatch: Record<string, string | undefined> = {
    SQLITE_PATH: ':memory:',
    HUOBAO_DATA_DIR: root,
    NODE_ENV: 'production',
    JIMENG_PRIVATE_ORIGIN: ORIGIN,
    JIMENG_PRIVATE_PROXY_SECRET: SECRET,
    RELEASE_NOTES_ADMIN_USER: 'owner',
    SITE_ACCESS_CADDY_FILE: accessFile,
    DRAMA_LOCAL_SITE_ACCOUNTS: undefined,
    DRAMA_LOCAL_SITE_ADMIN_PASSWORD: undefined,
    DRAMA_LOCAL_SITE_MEMBER_PASSWORD: undefined,
  }
  const previous = Object.keys(envPatch).map(k => [k, process.env[k]] as const)
  for (const [k, v] of Object.entries(envPatch)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  t.after(async () => {
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(root, { recursive: true, force: true })
  })

  const [
    { ScriptVideoStore },
    { default: siteSessionRoutes },
    { createUserGroupRoutes },
    { createScriptVideoRoutes },
    { attachRequestOwnerContext, resetSiteUserTouchCache },
    { resetAllLoginRateLimits },
  ] = await Promise.all([
    import('../src/services/script-video-store.js'),
    import('../src/routes/site-session.js'),
    import('../src/routes/user-groups.js'),
    import('../src/routes/script-video.js'),
    import('../src/services/user-access.js'),
    import('../src/services/site-user-auth.js'),
  ])

  resetSiteUserTouchCache()
  resetAllLoginRateLimits()
  const store = new ScriptVideoStore(join(root, 'storyboards'))
  const app = new Hono()
  app.route('/api/v1/site-session', siteSessionRoutes)
  app.use('/api/v1/*', attachRequestOwnerContext)
  app.route('/api/v1/user-groups', createUserGroupRoutes(store))
  app.route('/api/v1/script-video', createScriptVideoRoutes(store))

  const baseHeaders = {
    Host: 'private.example.test',
    Origin: ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    'X-Drama-Jimeng-Private-Proxy': SECRET,
  }
  const login = (username: string, password: string, ip = '10.0.0.1') =>
    app.request(`${ORIGIN}/api/v1/site-session/login`, {
      method: 'POST',
      headers: { ...baseHeaders, Authorization: basicHeader(username, password), 'X-Forwarded-For': ip },
    })
  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? ''
  const adminReq = (path: string, init: RequestInit = {}) =>
    app.request(`${ORIGIN}/api/v1${path}`, {
      ...init,
      headers: {
        ...baseHeaders,
        'X-Drama-Authenticated-User': 'owner',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    })
  const userReq = (user: string, path: string, init: RequestInit = {}) =>
    app.request(`${ORIGIN}/api/v1${path}`, {
      ...init,
      headers: {
        ...baseHeaders,
        'X-Drama-Authenticated-User': user,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    })

  // 1. Existing Caddy admin & static user log in via Basic Auth seamlessly.
  const ownerRes = await login('owner', 'owner-caddy-secret')
  assert.equal(ownerRes.status, 200)
  assert.deepEqual((await ownerRes.json()).data, { username: 'owner', administrator: true })

  const legacyRes = await login('legacy-user', 'legacy-caddy-secret')
  assert.equal(legacyRes.status, 200)
  assert.deepEqual((await legacyRes.json()).data, { username: 'legacy-user', administrator: false })

  // Overview exposes static non-admin users immediately and excludes admin.
  const ov0 = (await (await adminReq('/user-groups/admin/overview')).json()).data
  assert.equal(ov0.users.some((u: any) => u.username === 'owner'), false)
  const staticEntry = ov0.users.find((u: any) => u.username === 'legacy-user')
  assert.ok(staticEntry && staticEntry.source === 'static')

  // 2. Create a group and a brand-new dynamic user assigned to that group.
  const groupA = (await (await adminReq('/user-groups/admin/groups', {
    method: 'POST', body: JSON.stringify({ name: '剪辑一组' }),
  })).json()).data

  // Non-admin cannot create users; admin cannot create duplicate or admin username.
  assert.equal((await userReq('legacy-user', '/user-groups/admin/users', {
    method: 'POST', body: JSON.stringify({ username: 'hacker', password: 'password123' }),
  })).status, 403)
  assert.equal((await adminReq('/user-groups/admin/users', {
    method: 'POST', body: JSON.stringify({ username: 'owner', password: 'password123' }),
  })).status, 400)
  assert.equal((await adminReq('/user-groups/admin/users', {
    method: 'POST', body: JSON.stringify({ username: 'legacy-user', password: 'password123' }),
  })).status, 409)

  const createdRes = await adminReq('/user-groups/admin/users', {
    method: 'POST',
    body: JSON.stringify({ username: 'newhire', password: 'init-pass-123', groupIds: [groupA.id] }),
  })
  assert.equal(createdRes.status, 201)
  const createdUser = (await createdRes.json()).data
  assert.equal(createdUser.username, 'newhire')
  assert.deepEqual(createdUser.groupIds, [groupA.id])
  assert.equal(createdUser.source, 'managed')

  // 3. New dynamic user logs in immediately, passes /me and /check, and belongs to groupA.
  assert.equal((await login('newhire', 'wrong-pass')).status, 401)
  const newhireLogin = await login('newhire', 'init-pass-123')
  assert.equal(newhireLogin.status, 200)
  const newhireCookie = cookieOf(newhireLogin)
  assert.ok(newhireCookie.startsWith('__Host-drama-plus-session='))
  const me1 = await app.request(`${ORIGIN}/api/v1/site-session/me`, {
    headers: { ...baseHeaders, Cookie: newhireCookie },
  })
  assert.equal(me1.status, 200)
  assert.deepEqual((await me1.json()).data, { username: 'newhire', administrator: false })
  const check1 = await app.request(`${ORIGIN}/api/v1/site-session/check`, {
    headers: { ...baseHeaders, Cookie: newhireCookie },
  })
  assert.equal(check1.status, 204)
  assert.equal(check1.headers.get('X-Drama-Authenticated-User'), 'newhire')

  const newhireMine = (await (await userReq('newhire', '/user-groups/mine')).json()).data
  assert.deepEqual(newhireMine.groups.map((g: any) => g.id), [groupA.id])

  // 4. Password reset immediately revokes old sessions and activates new password.
  const resetRes = await adminReq('/user-groups/admin/users/newhire/password', {
    method: 'PUT', body: JSON.stringify({ password: 'rotated-pass-456' }),
  })
  assert.equal(resetRes.status, 200)
  assert.equal((await app.request(`${ORIGIN}/api/v1/site-session/me`, {
    headers: { ...baseHeaders, Cookie: newhireCookie },
  })).status, 401)
  assert.equal((await login('newhire', 'init-pass-123')).status, 401)
  const newhireLogin2 = await login('newhire', 'rotated-pass-456')
  assert.equal(newhireLogin2.status, 200)
  const newhireCookie2 = cookieOf(newhireLogin2)

  // 5. Disabling user immediately revokes sessions and blocks login; re-enabling restores login.
  assert.equal((await adminReq('/user-groups/admin/users/newhire/status', {
    method: 'PATCH', body: JSON.stringify({ disabled: true }),
  })).status, 200)
  assert.equal((await app.request(`${ORIGIN}/api/v1/site-session/me`, {
    headers: { ...baseHeaders, Cookie: newhireCookie2 },
  })).status, 401)
  assert.equal((await login('newhire', 'rotated-pass-456')).status, 401)
  assert.equal((await adminReq('/user-groups/admin/users/newhire/status', {
    method: 'PATCH', body: JSON.stringify({ disabled: false }),
  })).status, 200)
  assert.equal((await login('newhire', 'rotated-pass-456')).status, 200)

  // 6. Static access.caddy user: DB password override & disable work, direct delete is rejected.
  assert.equal((await adminReq('/user-groups/admin/users/legacy-user/password', {
    method: 'PUT', body: JSON.stringify({ password: 'override-pass-789' }),
  })).status, 200)
  assert.equal((await login('legacy-user', 'legacy-caddy-secret')).status, 401)
  assert.equal((await login('legacy-user', 'override-pass-789')).status, 200)
  assert.equal((await adminReq('/user-groups/admin/users/legacy-user/status', {
    method: 'PATCH', body: JSON.stringify({ disabled: true }),
  })).status, 200)
  assert.equal((await login('legacy-user', 'override-pass-789')).status, 401)
  assert.equal((await adminReq('/user-groups/admin/users/legacy-user', { method: 'DELETE' })).status, 400)

  // 7. Deleting managed sole member releases group resources & personal resources to ungrouped pool.
  const proj = (await (await userReq('newhire', '/script-video/projects', {
    method: 'POST', body: JSON.stringify({ title: '新同事一组项目' }),
  })).json()).data
  const delRes = await adminReq('/user-groups/admin/users/newhire', { method: 'DELETE' })
  assert.equal(delRes.status, 200)
  const delData = (await delRes.json()).data
  assert.equal(delData.releasedResourceCount, 1)
  assert.equal((await login('newhire', 'rotated-pass-456')).status, 401)
  const ungrouped = (await (await adminReq('/user-groups/admin/resources?group=ungrouped')).json()).data
  assert.ok(ungrouped.some((r: any) => r.kind === 'script_project' && r.id === proj.id && r.ownerGroupId === null && r.ownerUsername === null))

  // 8. Brute-force rate limiting blocks excessive failures per IP+username.
  for (let i = 0; i < 10; i++) {
    assert.equal((await login('brute-target', 'bad-pass', '10.9.9.9')).status, 401)
  }
  assert.equal((await login('brute-target', 'bad-pass', '10.9.9.9')).status, 429)

  // 9. Local snapshot mode also authenticates newly created DB users seamlessly.
  const { createSiteUserAccount } = await import('../src/services/user-group-service.js')
  await createSiteUserAccount({ username: 'local-teammate', password: 'local-pass-999', groupIds: [groupA.id] }, 'owner')
  const { verifyDbSiteUser } = await import('../src/services/site-user-auth.js')
  assert.equal(await verifyDbSiteUser('local-teammate', 'local-pass-999'), 'valid')
  assert.equal(await verifyDbSiteUser('local-teammate', 'wrong-pass'), 'invalid')
})
