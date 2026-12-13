import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { listCrossProjectAudio } from '../src/services/script-video-cross-project-audio.js'
import { ScriptVideoStore } from '../src/services/script-video-store.js'
import type { AccessContext } from '../src/services/user-access.js'

const ctx: AccessContext = { enforce: true, username: 'alice', isAdmin: false, groups: [], groupIds: new Set(['a']) }
const voiceAudio = { url: '/static/uploads/voice-1.mp3', name: '旁白.mp3', mimeType: 'audio/mpeg', duration: 7 }
const speaker = { id: 'speaker', name: '旁白', kind: 'character', image: '', imagePrompt: '人像', voiceAudio }

test('项目音频库只返回可见项目内可用的角色、生物和独立音频，过滤无效地址和无关字段', async () => {
  const row = (id: string, ownerUsername: string, ownerGroupId: string | null, assets: unknown[]) => ({
    id, title: id, ownerUsername, ownerGroupId, assets: JSON.stringify(assets), shared: '{}', revision: 1,
  })
  const store = { listProjectAssetRows: async () => [
    row('mine', 'alice', null, [speaker, { ...speaker, id: 'missing', voiceAudio: undefined },
      { ...speaker, voiceAudio: { ...voiceAudio, url: 'https://example.com/test.mp3' } },
      { ...speaker, voiceAudio: { ...voiceAudio, url: '/static/uploads/../test.wav' } },
      { ...speaker, kind: 'prop' }]),
    row('shared', 'bob', 'a', [{ ...speaker, kind: 'creature' }, { ...speaker, kind: 'audio', id: 'sound' }]),
    row('private', 'bob', null, [speaker]), row('other', 'bob', 'b', [speaker]),
  ] }
  const items = await listCrossProjectAudio(store, ctx)
  assert.deepEqual(items.map(i => [i.projectId, i.kind]), [['mine', 'character'], ['shared', 'creature'], ['shared', 'audio']])
  assert.deepEqual(items[0]?.audio, voiceAudio)
  assert.equal('imagePrompt' in items[0]!, false)
  assert.deepEqual((await listCrossProjectAudio(store, { ...ctx, activeGroupHeader: 'a' })).map(i => i.projectId), ['shared', 'shared'])
})

test('选用已有音频后单独保存目标角色，不改来源项目和原提示词', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sv-audio-picker-'))
  const store = new ScriptVideoStore(dir)
  try {
    const source = await store.create('来源', undefined, { ownerUsername: 'alice' })
    const target = await store.create('目标', undefined, { ownerUsername: 'alice' })
    await store.mutateAssets(source.id, () => ({ assets: [speaker], result: undefined }))
    const role = { id: 'actor', kind: 'character', name: '书生', image: '', imagePrompt: '长衫' }
    await store.mutateAssets(target.id, () => ({ assets: [role], result: undefined }))
    const original = await store.get(source.id)
    const [item] = await listCrossProjectAudio(store, ctx)
    await store.updateCharacterVoice(target.id, target.episodes[0]!.id, role.id, null, 'voiceAudio', null, item!.audio)
    const saved = (await store.get(target.id)).assets[0]
    assert.deepEqual(saved.voiceAudio, voiceAudio)
    assert.equal(saved.name, role.name)
    assert.equal(saved.imagePrompt, role.imagePrompt)
    assert.deepEqual(await store.get(source.id), original)
  } finally {
    await store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
