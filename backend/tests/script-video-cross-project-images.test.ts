import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { registerScriptVideoCrossProjectImageRoutes } from '../src/routes/script-video-cross-project-images.js'
import {
  listCrossProjectAssetImages,
  normalizeReplaceableStaticImageUrl,
} from '../src/services/script-video-cross-project-images.js'
import { ScriptVideoMediaRetention } from '../src/services/script-video-media-retention.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import type { AccessContext } from '../src/services/user-access.js'

function makeAccessContext(overrides: Partial<AccessContext> = {}): AccessContext {
  const groups = overrides.groups ?? []
  return {
    enforce: true,
    username: 'alice',
    isAdmin: false,
    groups,
    groupIds: overrides.groupIds ?? new Set(groups.map(g => g.id)),
    ...overrides,
  }
}

test('normalizeReplaceableStaticImageUrl 校验并规范化本地静态图片地址', () => {
  assert.equal(normalizeReplaceableStaticImageUrl('/static/images/hero_1.png'), '/static/images/hero_1.png')
  assert.equal(normalizeReplaceableStaticImageUrl('static/uploads/abc-123.webp'), '/static/uploads/abc-123.webp')
  assert.equal(normalizeReplaceableStaticImageUrl(''), null)
  assert.equal(normalizeReplaceableStaticImageUrl('https://example.com/a.png'), null)
  assert.equal(normalizeReplaceableStaticImageUrl('/static/../secret.png'), null)
  assert.equal(normalizeReplaceableStaticImageUrl('/static/images/a.png?token=1'), null)
  assert.equal(normalizeReplaceableStaticImageUrl('/static/uploads/voice.mp3'), null)
  assert.equal(normalizeReplaceableStaticImageUrl('/static/uploads/clip.mp4'), null)
})

test('listCrossProjectAssetImages 按用户与分组权限隔离并提取主体、版本与轻量图片元数据', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'script-video-cross-images-'))
  const store = new ScriptVideoStore(directory)
  try {
    const p1 = await store.create('楚逸', undefined, { ownerUsername: 'alice', ownerGroupId: 'group-a' })
    const p2 = await store.create('楚逸2', undefined, { ownerUsername: 'alice', ownerGroupId: 'group-a' })
    const pOtherUser = await store.create('他人私有项目', undefined, { ownerUsername: 'bob', ownerGroupId: null })
    const pOtherGroup = await store.create('其他组项目', undefined, { ownerUsername: 'bob', ownerGroupId: 'group-b' })

    await store.mutateAssets(p1.id, () => ({
      assets: [
        {
          id: 'c1',
          name: '楚逸_龙袍',
          kind: 'character',
          image: '/static/images/chuyi_dragon.png',
          imagePrompt: '超长提示词不应出现在跨项目轻量列表中',
          aliases: ['皇帝楚逸'],
        },
        {
          id: 's1',
          name: '皇帝寝宫_殿内_白天',
          kind: 'scene',
          image: '/static/uploads/palace_day.webp',
        },
        {
          id: 'no-img',
          name: '无图道具',
          kind: 'prop',
          image: '',
          imagePrompt: '待生图',
        },
        {
          id: 'aud',
          name: '环境音',
          kind: 'audio',
          image: '',
          voiceAudio: { url: '/static/uploads/bgm.mp3', name: 'bgm.mp3' },
        },
      ],
      result: undefined,
    }))

    await store.mutateAssets(p2.id, () => ({
      assets: [
        { id: 'p1', name: '青瓷茶盏', kind: 'prop', image: '/static/images/cup.png' },
      ],
      result: undefined,
    }))

    await store.mutateAssets(pOtherUser.id, () => ({
      assets: [
        { id: 'secret1', name: '机密角色', kind: 'character', image: '/static/images/secret1.png' },
      ],
      result: undefined,
    }))

    await store.mutateAssets(pOtherGroup.id, () => ({
      assets: [
        { id: 'secret2', name: 'B组角色', kind: 'character', image: '/static/images/secret2.png' },
      ],
      result: undefined,
    }))

    const aliceCtx = makeAccessContext({
      username: 'alice',
      groups: [{ id: 'group-a', name: 'A组' }],
      activeGroupHeader: 'group-a',
    })
    const library = await listCrossProjectAssetImages(store, aliceCtx, { includeGallery: false })

    assert.equal(library.projects.length, 2)
    assert.deepEqual(
      library.projects.map(p => ({ title: p.title, imageCount: p.imageCount })).sort((a, b) => a.title.localeCompare(b.title)),
      [
        { title: '楚逸', imageCount: 2 },
        { title: '楚逸2', imageCount: 1 },
      ],
    )
    assert.equal(library.items.length, 3)

    const hero = library.items.find(item => item.assetId === 'c1')
    assert.ok(hero)
    assert.equal(hero.name, '楚逸_龙袍')
    assert.equal(hero.subjectName, '楚逸')
    assert.equal(hero.image, '/static/images/chuyi_dragon.png')
    assert.deepEqual(hero.aliases, ['皇帝楚逸'])
    assert.equal('imagePrompt' in hero, false)

    // 验证用项目 A 的图片替换项目 B 的资产：仅替换图片并清理旧失败状态，保留名称和提示词
    await store.mutateAssets(p2.id, current => ({
      assets: [
        ...current,
        {
          id: 'c2',
          name: '楚逸_龙袍',
          kind: 'character',
          image: '',
          imagePrompt: '楚逸2专属提示词',
          imageStatus: 'failed',
          imageError: '旧错误',
          imageTaskId: 99,
        },
      ],
      result: undefined,
    }))

    await store.applyChanges(p2.id, {
      clientId: 'replace-test',
      sequence: 1,
      changes: [{ target: 'asset', id: 'c2', fields: { image: hero.image } }],
    })

    const updated = (await store.summary(p2.id)).assets.find(item => item.id === 'c2')
    assert.ok(updated)
    assert.equal(updated.image, '/static/images/chuyi_dragon.png')
    assert.equal(updated.name, '楚逸_龙袍')
    assert.equal(updated.imagePrompt, '楚逸2专属提示词')
    assert.equal(updated.imageStatus, 'completed')
    assert.equal(updated.imageError, undefined)
    assert.equal(updated.imageTaskId, undefined)

    // 路由层返回结构校验
    const app = new Hono()
    registerScriptVideoCrossProjectImageRoutes(app, store, (c, err) => c.json({ message: String(err) }, 500))
    const res = await app.request('/asset-image-library')
    assert.equal(res.status, 200)
    const body = await res.json() as { code: number; data: { projects: unknown[]; items: unknown[] } }
    assert.equal(body.code, 200)
    assert.ok(Array.isArray(body.data.projects))
    assert.ok(Array.isArray(body.data.items))
  } finally {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('跨项目复用上传图片时，源项目删除图片不会误删仍被当前项目引用的底层文件', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'script-video-cross-retention-'))
  const storageRoot = join(directory, 'storage')
  const uploadsDir = join(storageRoot, 'uploads')
  await mkdir(uploadsDir, { recursive: true })

  const sharedFile = '12345678-1234-4123-8123-123456789abc.png'
  const sharedUrl = `/static/uploads/${sharedFile}`
  const filePath = join(uploadsDir, sharedFile)
  await writeFile(filePath, 'png-bytes')

  const taskDb = new Database(join(directory, 'tasks.sqlite'))
  taskDb.exec(`
    CREATE TABLE sys_task (id INTEGER PRIMARY KEY, status TEXT, result_url TEXT, error_code TEXT, task_id TEXT, error_msg TEXT, params TEXT);
    CREATE TABLE dramas (thumbnail TEXT, metadata TEXT);
    CREATE TABLE episodes (thumbnail TEXT, video_url TEXT);
    CREATE TABLE characters (image_url TEXT, local_path TEXT, reference_images TEXT);
    CREATE TABLE scenes (image_url TEXT, local_path TEXT, reference_images TEXT);
    CREATE TABLE props (image_url TEXT, local_path TEXT, reference_images TEXT);
    CREATE TABLE storyboards (composed_image TEXT, first_frame_image TEXT, last_frame_image TEXT, reference_images TEXT, video_url TEXT, subtitle_url TEXT, composed_video_url TEXT);
    CREATE TABLE assets (url TEXT, thumbnail_url TEXT, local_path TEXT);
    CREATE TABLE video_merges (scenes TEXT, merged_url TEXT);
  `)

  const catalogDb = new Database(join(directory, 'catalog.sqlite'))
  catalogDb.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, assets TEXT NOT NULL)')
  const retention = new ScriptVideoMediaRetention(catalogDb, { storageRoot, taskDb })

  try {
    const projectAAssets = [{ id: 'a1', image: sharedUrl }]
    const projectBAssets = [{ id: 'b1', image: sharedUrl }]
    catalogDb.prepare('INSERT INTO projects VALUES (?, ?)').run('proj-a', JSON.stringify(projectAAssets))
    catalogDb.prepare('INSERT INTO projects VALUES (?, ?)').run('proj-b', JSON.stringify(projectBAssets))

    // 源项目 A 删除了该图片，但项目 B 仍在引用
    catalogDb.prepare('UPDATE projects SET assets=? WHERE id=?').run('[]', 'proj-a')
    retention.replaceProjectAssets('proj-a', projectAAssets, [])
    await retention.cleanup()

    const stillExists = await stat(filePath).then(() => true, () => false)
    assert.equal(stillExists, true)

    // 当项目 B 也移除引用后，文件才被正常回收
    catalogDb.prepare('UPDATE projects SET assets=? WHERE id=?').run('[]', 'proj-b')
    retention.replaceProjectAssets('proj-b', projectBAssets, [])
    await retention.cleanup()

    const afterBothRemoved = await stat(filePath).then(() => true, () => false)
    assert.equal(afterBothRemoved, false)
  } finally {
    retention.dispose()
    catalogDb.close()
    taskDb.close()
    await rm(directory, { recursive: true, force: true })
  }
})
