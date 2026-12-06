import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import { scriptVideoEpisodeProgress } from '../app/utils/scriptVideoPreview'

const draft = { shots: [], prompt: '', status: 'draft' as const }
const storyboard = {
  ...draft,
  shots: [{ id: 'shot-1', duration: 5, camera: '近景', action: '转身', dialogue: '' }],
  prompt: '近景，角色转身。',
}

test('项目栏保留新增分集与分集选择，支持上移/下移分集，移除批量剧本导入', () => {
  const source = readFileSync(new URL('../app/components/ScriptVideoPreviewProjectBar.vue', import.meta.url), 'utf8')
  const { descriptor } = parse(source)
  const template = descriptor.template!.content
  assert.match(template, /@click="emit\('addEpisode'\)"[^>]*>\s*<Plus[^>]*\/>新增分集/)
  assert.match(template, /@update:model-value="requestEpisode"/)
  assert.match(template, /requestEpisodeMove\(option\.value,\s*-1\)/)
  assert.match(template, /requestEpisodeMove\(option\.value,\s*1\)/)
  assert.doesNotMatch(template, /批量导入剧本|importEpisodes/)
})

test('counts saved milestones when the episode is open on an earlier step', () => {
  const episode = { confirmed: true, outlineConfirmed: false, stage: 'materials', cards: [draft] }
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [] }), '制作中-分镜')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, confirmed: false }), undefined)
  assert.equal(scriptVideoEpisodeProgress(episode), '制作中-分镜')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, outlineConfirmed: true }), '制作中-分镜')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [storyboard] }), '制作中-视频制作')
})

test('marks completion only when every current segment has a ready video', () => {
  const ready = { ...storyboard, status: 'ready' as const, videoUrl: '/video.mp4' }
  const episode = { confirmed: true, outlineConfirmed: true, cards: [ready, ready] }
  assert.equal(scriptVideoEpisodeProgress(episode), '已完成')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [ready, { ...ready, status: 'draft' }] }), '制作中-视频制作')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [{ ...ready, videoUrl: undefined }] }), '制作中-视频制作')
})

test('editing the source draft does not move a saved storyboard or completed episode backward', () => {
  const episode = { confirmed: false, cards: [storyboard] }
  assert.equal(scriptVideoEpisodeProgress(episode), '制作中-视频制作')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [{ ...storyboard, status: 'ready', videoUrl: '/video.mp4' }] }), '已完成')
})

test('a new blank manual segment does not move a legacy storyboard out of video production', () => {
  const episode = { confirmed: true, outlineConfirmed: true, cards: [storyboard, { ...draft, manuallyAdded: true as const }] }
  assert.equal(scriptVideoEpisodeProgress(episode), '制作中-视频制作')
  assert.equal(scriptVideoEpisodeProgress({ ...episode, cards: [storyboard, draft] }), '制作中-分镜')
})
