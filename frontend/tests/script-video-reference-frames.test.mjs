import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import { useScriptVideoReferenceFrames } from '../app/composables/useScriptVideoReferenceFrames.ts'
import { DEFAULT_FRAME_INSTRUCTION } from '../../backend/src/services/script-video-reference-settings.ts'

const clip = '/static/videos/source.mp4'
const next = () => new Promise(resolve => setImmediate(resolve))
const rows = () => ({
  tail: { kind: 'tail', mode: 'auto', state: 'ready', videoUrl: clip, imageUrl: '/static/tail.jpg' },
  lighting: [{ kind: 'lighting', startShot: 2, endShot: 3, sceneName: '院落', mode: 'auto', state: 'ready', videoUrl: clip, imageUrl: '/static/light.jpg' }],
})

test('参考帧只有手动选择或移除，准备提示词预览时仍可提交视频', () => {
  const picker = readFileSync(new URL('../app/components/ScriptVideoReferenceFrames.vue', import.meta.url), 'utf8')
  const editor = readFileSync(new URL('../app/components/ScriptVideoPreviewEditor.vue', import.meta.url), 'utf8')
  const generateButton = editor.split('<button').find(button => button.includes('@click="$emit(\'generate\')"'))
  assert.ok(generateButton)
  assert.match(generateButton, /:disabled="isGenerating \|\| .*actionWarnings\.length"/u)
  assert.doesNotMatch(generateButton.split('>')[0], /waitingForFinalPrompt/u)
  assert.doesNotMatch(picker, /恢复自动/u)
  assert.match(picker, /row\.mode === 'manual'.*change\(row, 'clear'\)/u)
})

async function setup(t, candidate, read = rows) {
  const scope = effectScope(), selected = ref({ projectId: 'p', episodeId: 'e', card: { id: 'b' } })
  const revision = ref('1'), calls = [], saved = []
  t.after(() => scope.stop())
  const app = scope.run(() => useScriptVideoReferenceFrames(() => selected.value, () => revision.value,
    async () => { saved.push(JSON.stringify(selected.value.card.referenceFrameSettings)) },
    async (path, body, signal) => {
      calls.push({ path, body, signal })
      return body.kind ? candidate(body) : read(body)
    }))
  await next()
  return { app, selected, revision, calls, saved }
}

test('定位时准备一次，重复相同上游状态不额外请求；切卡或上一段出片后重新读取', async t => {
  const { app, calls, revision, selected } = await setup(t)
  assert.equal(app.frames.value.tail.videoUrl, clip)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, { scope: 'selected' })
  selected.value = { ...selected.value, card: { id: 'other' } }
  await next()
  assert.equal(calls.length, 2)
  assert.match(calls.at(-1).path, /cards\/other\/reference-frames$/u)
  revision.value = '2'
  await nextTick()
  revision.value = '3'
  await new Promise(resolve => setTimeout(resolve, 560))
  assert.equal(calls.length, 3)
})

test('未选帧时不附加图片，点选帧才读取成片且打开来源不保存设置', async t => {
  const source = { cardId: 'other', sourceEpisodeId: 'another-episode', videoUrl: clip, sourceLabel: '第 5 集 · 第 1 段' }
  const summary = () => ({
    tail: { kind: 'tail', mode: 'off', state: 'off' },
    lighting: [{ kind: 'lighting', startShot: 1, mode: 'off', state: 'off' }],
  })
  const catalog = () => ({ ...summary(), projectSources: [source], previousPlayableSource: source })
  const { app, calls } = await setup(t, undefined, body => body.scope === 'selected' ? summary() : catalog())
  const selections = [], picker = framePlayer(t, () => app.frames.value, selections, undefined, app.loadSources)
  assert.equal(app.frames.value.projectSources, undefined)
  assert.equal(picker.frameStatus(app.frames.value.tail), '未选帧')
  assert.equal(picker.frameStatus(app.frames.value.lighting[0]), '未选帧')
  assert.equal(calls.length, 1)
  await picker.openPicker(app.frames.value.tail)
  assert.deepEqual(calls.map(call => call.body), [{ scope: 'selected' }, {}])
  assert.equal(picker.pickedSource.value, clip)
  assert.equal(picker.sourceOptions.value.length, 1)
  assert.deepEqual(selections, [])
  await app.refresh()
  assert.deepEqual(calls.at(-1).body, { scope: 'selected' })
  assert.equal(picker.pickedSource.value, clip)
  assert.equal(picker.sourceOptions.value.length, 1)
})

test('读取全剧成片时切换分集，迟到的目录不会落到新分集', async t => {
  const pending = Promise.withResolvers()
  const { app, calls, selected } = await setup(t, undefined, body => body.scope === 'selected' ? rows() : pending.promise)
  const loading = app.loadSources()
  await next()
  const catalog = calls.at(-1)
  assert.deepEqual(catalog.body, {})
  selected.value = { projectId: 'p', episodeId: 'next', card: { id: 'b' } }
  await next()
  assert.equal(catalog.signal.aborted, true)
  pending.resolve({ ...rows(), projectSources: [] })
  assert.equal(await loading, undefined)
  assert.equal(app.frames.value.projectSources, undefined)
})

test('同一片段的来源状态变化时，保留旧参考行直到确认成片消失', async t => {
  const previous = Promise.withResolvers()
  const empty = { tail: { kind: 'tail', mode: 'auto', state: 'missing' }, lighting: [] }
  let reads = 0
  const { app, calls, revision } = await setup(t, undefined, () => {
    reads++
    return reads === 1 ? rows() : reads === 2 ? previous.promise : empty
  })
  const refreshing = app.refresh()
  await next()
  const interrupted = calls.at(-1)
  assert.equal(app.frames.value.tail.videoUrl, clip)
  revision.value = '2'
  await nextTick()
  assert.equal(app.frames.value.tail.videoUrl, clip)
  assert.equal(interrupted.signal.aborted, false)

  previous.resolve(rows())
  await refreshing
  await new Promise(resolve => setTimeout(resolve, 560))
  assert.equal(calls.length, 3)
  assert.deepEqual(app.frames.value, empty)
})

test('仅保存服务端截取成功的正确视频时间，保留并发更新的其它行，移除最后一项时清理设置', async t => {
  const reply = Promise.withResolvers()
  const { app, selected, calls, saved } = await setup(t, () => reply.promise)
  const row = app.frames.value.lighting[0]
  const applying = app.choose(row, 'manual', 1.23456)
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
  assert.deepEqual(calls.at(-1).body, { kind: 'lighting', startShot: 2, seconds: 1.23456, expectedVideoUrl: clip })
  selected.value.card.referenceFrameSettings = { tail: { mode: 'off' } }
  reply.resolve({ ...rows(), candidate: { imageUrl: '/static/picked.jpg', videoUrl: clip, seconds: 1.235 } })
  assert.equal(await applying, true)
  assert.deepEqual(selected.value.card.referenceFrameSettings, { tail: { mode: 'off' }, lighting: { 2: { mode: 'manual', videoUrl: clip, seconds: 1.235 } } })
  assert.match(saved.at(-1), /1\.235/u)
  await app.choose(app.frames.value.lighting[0], 'clear')
  assert.deepEqual(selected.value.card.referenceFrameSettings, { tail: { mode: 'off' } })
  await app.choose(app.frames.value.tail, 'clear')
  assert.equal(Object.hasOwn(selected.value.card, 'referenceFrameSettings'), false)
})

test('首段可从上一集早段选尾帧或风格帧，保存对应片段和成片时间', async t => {
  const earlier = { cardId: 'previous-first', videoUrl: '/static/videos/earlier.mp4', sourceLabel: '上一集 · 第 1 段' }
  const state = () => ({
    tail: { kind: 'tail', mode: 'auto', state: 'missing' },
    lighting: [{ kind: 'lighting', startShot: 2, mode: 'auto', state: 'missing' }],
    previousEpisodeSources: [earlier],
  })
  const { app, selected, calls } = await setup(t, () => ({
    ...state(), candidate: { imageUrl: '/static/early.jpg', videoUrl: earlier.videoUrl, seconds: 1.125, sourceCardId: earlier.cardId },
  }), state)
  assert.equal(await app.choose(app.frames.value.tail, 'manual', 1.125, earlier), true)
  assert.deepEqual(calls.find(call => call.body.kind === 'tail').body,
    { kind: 'tail', seconds: 1.125, expectedVideoUrl: earlier.videoUrl, sourceCardId: earlier.cardId })
  assert.equal(await app.choose(app.frames.value.lighting[0], 'manual', 1.125, earlier), true)
  const selection = { mode: 'manual', videoUrl: earlier.videoUrl, seconds: 1.125, sourceCardId: earlier.cardId }
  assert.deepEqual(selected.value.card.referenceFrameSettings, { tail: selection, lighting: { 2: selection } })
})

test('跨集截帧期间所选早段成片发生变化，拒绝保存已失效的旧来源', async t => {
  const earlier = { cardId: 'previous-first', videoUrl: '/static/videos/earlier.mp4', sourceLabel: '上一集 · 第 1 段' }
  const updated = { ...earlier, videoUrl: '/static/videos/earlier-remade.mp4' }
  const reply = Promise.withResolvers()
  let reads = 0
  const { app, selected, revision } = await setup(t, () => reply.promise, () => ({
    ...rows(), previousEpisodeSources: [reads++ ? updated : earlier],
  }))
  const applying = app.choose(app.frames.value.tail, 'manual', 1, earlier)
  revision.value = '2'
  await nextTick()
  reply.resolve({ ...rows(), candidate: { imageUrl: '/static/early.jpg', videoUrl: earlier.videoUrl, seconds: 1, sourceCardId: earlier.cardId } })
  assert.equal(await applying, false)
  assert.match(app.error.value, /来源成片已变化/u)
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
})

test('截帧校验不因其它分集继续同步而拒绝仍可用的来源', async t => {
  const capture = Promise.withResolvers(), recheck = Promise.withResolvers()
  let reads = 0
  const { app, selected, revision } = await setup(t, () => capture.promise, () => ++reads === 2 ? recheck.promise : rows())
  const applying = app.choose(app.frames.value.tail, 'manual', 1.125)
  revision.value = '2'
  await nextTick()
  capture.resolve({ ...rows(), candidate: { imageUrl: '/static/picked.jpg', videoUrl: clip, seconds: 1.125 } })
  await next()
  assert.equal(reads, 2)
  revision.value = '3'
  await nextTick()
  recheck.resolve(rows())
  assert.equal(await applying, true)
  assert.deepEqual(selected.value.card.referenceFrameSettings?.tail, { mode: 'manual', videoUrl: clip, seconds: 1.125 })
})

test('中间片段可从项目任意集为尾帧和风格帧手选来源，保存分集归属', async t => {
  const future = { cardId: 'future-part', sourceEpisodeId: 'episode-99', videoUrl: '/static/videos/future.mp4', sourceLabel: '第99集 · 第2段 · 雨夜' }
  const state = () => ({ ...rows(), projectSources: [future], previousEpisodeSources: [] })
  const { app, selected, calls } = await setup(t, body => ({
    ...state(), candidate: { imageUrl: '/static/picked.jpg', videoUrl: future.videoUrl, seconds: body.seconds,
      sourceCardId: future.cardId, sourceEpisodeId: future.sourceEpisodeId },
  }), state)
  for (const kind of ['tail', 'lighting']) {
    const row = kind === 'tail' ? app.frames.value.tail : app.frames.value.lighting[0]
    assert.equal(await app.choose(row, 'manual', 0.75, future), true)
  }
  const manual = { mode: 'manual', videoUrl: future.videoUrl, seconds: 0.75,
    sourceCardId: future.cardId, sourceEpisodeId: future.sourceEpisodeId }
  assert.deepEqual(selected.value.card.referenceFrameSettings, { tail: manual, lighting: { 2: manual } })
  assert.equal(calls.filter(call => call.body.sourceEpisodeId === future.sourceEpisodeId).length, 2)
})

test('同名片段跨集选帧不能接收另一集的候选，空项目目录不会退回旧来源', async t => {
  const source = { cardId: 'same-part', sourceEpisodeId: 'episode-99', videoUrl: clip, sourceLabel: '第99集 · 第1段' }
  const { app, selected } = await setup(t, () => ({
    ...rows(), projectSources: [source], candidate: { imageUrl: '/static/wrong.jpg', videoUrl: clip, seconds: 1,
      sourceCardId: source.cardId, sourceEpisodeId: 'episode-1' },
  }), () => ({ ...rows(), projectSources: [source] }))
  assert.equal(await app.choose(app.frames.value.tail, 'manual', 1, source), false)
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
  const empty = await setup(t, () => { throw new Error('不应截帧') }, () => ({
    ...rows(), projectSources: [], previousEpisodeSources: [source],
  }))
  assert.equal(await empty.app.choose(empty.app.frames.value.tail, 'manual', 1, source), false)
})

test('截帧出错或返回另一条视频时不改参考设置，错误可见', async t => {
  for (const candidate of [
    () => { throw new Error('无法截帧') },
    () => ({ ...rows(), candidate: { imageUrl: '/static/other.jpg', videoUrl: '/static/videos/other.mp4', seconds: 2 } }),
  ]) {
    const { app, selected } = await setup(t, candidate)
    assert.equal(await app.choose(app.frames.value.tail, 'manual', 2), false)
    assert.ok(app.error.value)
    assert.equal(selected.value.card.referenceFrameSettings, undefined)
  }
})

test('截帧期间上一段视频失效，保留错误并刷新成空槽', async t => {
  const pending = Promise.withResolvers()
  const empty = { tail: { kind: 'tail', mode: 'auto', state: 'missing' }, lighting: [] }
  let reads = 0
  const { app, selected, revision, saved } = await setup(t, () => pending.promise, () => reads++ ? empty : rows())
  const initialSaves = [...saved]
  const applying = app.choose(app.frames.value.tail, 'manual', 1)
  revision.value = '2'
  await nextTick()
  assert.equal(app.frames.value.tail.videoUrl, clip)

  pending.reject(new Error('来源成片已更新'))
  assert.equal(await applying, false)
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
  assert.deepEqual(saved, initialSaves)
  assert.match(app.error.value, /来源成片已更新/u)
  assert.deepEqual(app.frames.value, empty)
})

test('截帧中切换片段，迟到的结果与原片段按钮无法修改新片段', async t => {
  const reply = Promise.withResolvers()
  const { app, selected, calls } = await setup(t, () => reply.promise)
  const oldCard = selected.value.card, oldRow = app.frames.value.tail
  const applying = app.choose(oldRow, 'manual', 3)
  const capture = calls.at(-1)
  selected.value = { projectId: 'p', episodeId: 'other', card: { id: 'c' } }
  await next()
  assert.equal(capture.signal.aborted, true)
  reply.resolve({ ...rows(), candidate: { imageUrl: '/static/old.jpg', videoUrl: clip, seconds: 3 } })
  assert.equal(await applying, false)
  assert.equal(await app.choose(oldRow, 'clear'), false)
  assert.equal(oldCard.referenceFrameSettings, undefined)
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
})

function framePlayer(t, frames, calls, choose = async () => true, loadSources) {
  const component = readFileSync(new URL('../app/components/ScriptVideoReferenceFrames.vue', import.meta.url), 'utf8')
  const body = component.split('<script setup lang="ts">')[1].split('</script>')[0].replace(/^import .*$/gm, '')
  const script = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const props = { get frames() { return typeof frames === 'function' ? frames() : frames }, loadSources,
    choose: (...params) => { calls.push(params); return choose(...params) } }
  const scope = effectScope()
  t.after(() => scope.stop())
  return scope.run(() => runInNewContext(script + '\n;({ rows, openPicker, metadata, readTime, useFrame, videos, canPick, frameStatus, pickedKey, pickedSource, sourceOptions, changeSource, sourceMenuOpeningValue, ready, seconds })', {
    URL, computed, ref, watch, defineProps: () => props, defineEmits: () => () => {},
  }))
}

test('续接帧优先，风格参考跟随各自起始镜头的顺序显示', t => {
  const frames = rows()
  frames.lighting.unshift({ ...frames.lighting[0], startShot: 5, endShot: 6 })
  const picker = framePlayer(t, frames, [])
  assert.deepEqual(Array.from(picker.rows.value, row => row.startShot ?? row.kind), ['tail', 2, 5])
  assert.deepEqual(frames.lighting.map(row => row.startShot), [5, 2])
})

test('后台慢刷新和连续状态同步期间可保留并保存当前帧', async t => {
  const pending = Promise.withResolvers()
  let reads = 0
  const { app, revision, selected } = await setup(t, body => ({
    ...rows(), candidate: { imageUrl: '/static/picked.jpg', videoUrl: clip, seconds: body.seconds },
  }), () => ++reads === 2 ? pending.promise : rows())
  let applying
  const calls = [], picker = framePlayer(t, () => app.frames.value, calls, (...params) => {
    applying = app.choose(...params)
    return applying
  })
  const row = app.frames.value.tail
  picker.openPicker(row)
  picker.videos.value = [{ currentSrc: 'https://test.invalid' + clip, baseURI: 'https://test.invalid/', duration: 5,
    currentTime: 0, pause() {} }]
  const video = picker.videos.value[0]
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.seconds.value, 5)
  video.currentTime = 2.875
  picker.readTime({ currentTarget: video })
  await nextTick()

  const refreshing = app.refresh()
  await next()
  for (const update of ['2', '3', '4']) {
    revision.value = update
    await nextTick()
  }
  assert.equal(app.loading.value, false)
  assert.equal(picker.ready.value, true)
  assert.equal(picker.seconds.value, 2.875)
  assert.equal(reads, 2)
  assert.equal(app.frames.value.tail, row)
  picker.useFrame(row)
  assert.deepEqual(calls, [[row, 'manual', 2.875]])
  assert.equal(await applying, true)
  assert.deepEqual(selected.value.card.referenceFrameSettings?.tail, { mode: 'manual', videoUrl: clip, seconds: 2.875 })

  pending.resolve(rows())
  await refreshing
})

test('播放器用当前停帧的时间提交，另一视频元素的时间不会套用到新行', async t => {
  const frames = rows(), calls = []
  const picker = framePlayer(t, frames, calls)
  const row = frames.lighting[0]
  picker.openPicker(row)
  let paused = false
  picker.videos.value = [{ currentSrc: 'https://test.invalid' + clip, baseURI: 'https://test.invalid/', duration: 5,
    currentTime: 0, pause() { paused = true } }]
  const video = picker.videos.value[0]
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.seconds.value, 0)
  video.currentTime = 2.875
  video.currentSrc = 'https://test.invalid/static/videos/other.mp4'
  picker.useFrame(row)
  assert.deepEqual(calls, [])
  video.currentSrc = 'https://test.invalid' + clip
  picker.useFrame(row)
  assert.deepEqual(calls, [[row, 'manual', 2.875]])
  assert.equal(paused, true)
})

test('拖到30秒片尾时提交精确结束时间，交由后台截取最后显示的一帧', t => {
  const frames = rows(), calls = [], picker = framePlayer(t, frames, calls)
  const row = frames.lighting[0]
  picker.openPicker(row)
  picker.videos.value = [{ currentSrc: 'https://test.invalid' + clip, baseURI: 'https://test.invalid/',
    duration: 30, currentTime: 30, pause() {} }]
  picker.metadata({ currentTarget: picker.videos.value[0] }, row)
  picker.useFrame(row)
  assert.deepEqual(calls, [[row, 'manual', 30]])
})

test('上一集尾段没有成片时仍可打开选帧，切到其他段会重置播放器', t => {
  const first = { cardId: 'previous-1', videoUrl: '/static/videos/previous-1.mp4', sourceLabel: '第 1 段' }
  const third = { cardId: 'previous-3', videoUrl: '/static/videos/previous-3.mp4', sourceLabel: '第 3 段' }
  const row = { kind: 'tail', mode: 'auto', state: 'missing' }
  const calls = []
  const picker = framePlayer(t, { tail: row, lighting: [], previousEpisodeSources: [first, third] }, calls)
  assert.equal(picker.canPick(row), true)
  picker.openPicker(row)
  assert.equal(picker.pickedSource.value, third.videoUrl)
  assert.equal(picker.sourceMenuOpeningValue.value, undefined)
  const video = source => ({ currentSrc: 'https://test.invalid' + source.videoUrl, baseURI: 'https://test.invalid/',
    duration: source === third ? 5 : 8, currentTime: 0, pause() {} })
  const oldVideo = video(third)
  picker.videos.value = [oldVideo]
  const wrappedOld = picker.videos.value[0]
  picker.metadata({ currentTarget: wrappedOld }, row)
  assert.equal(picker.ready.value, true)
  assert.equal(picker.seconds.value, 5)
  picker.changeSource(picker.sourceOptions.value[0].value)
  assert.equal(picker.pickedSource.value, first.videoUrl)
  assert.equal(picker.ready.value, false)
  picker.readTime({ currentTarget: wrappedOld })
  assert.equal(picker.seconds.value, undefined)
  picker.useFrame(row)
  assert.deepEqual(calls, [])
  picker.videos.value = [video(first)]
  const newVideo = picker.videos.value[0]
  picker.metadata({ currentTarget: wrappedOld }, row)
  assert.equal(picker.ready.value, false)
  picker.metadata({ currentTarget: newVideo }, row)
  assert.equal(picker.seconds.value, 8)
  picker.useFrame(row)
  assert.deepEqual(calls, [[row, 'manual', 8, first]])
})

test('尾帧等到有限时长后定位片尾，后续 metadata 不覆盖手动拖动', t => {
  const frames = rows(), calls = [], picker = framePlayer(t, frames, calls)
  const row = frames.tail
  picker.openPicker(row)
  picker.videos.value = [{ currentSrc: 'https://test.invalid' + clip, baseURI: 'https://test.invalid/',
    duration: Infinity, currentTime: 0, readyState: 0, pause() {} }]
  const video = picker.videos.value[0]
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.ready.value, false)
  assert.equal(picker.seconds.value, undefined)
  video.readyState = 1
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.ready.value, false)
  video.duration = 7.5
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.ready.value, true)
  assert.equal(video.currentTime, 7.5)
  video.currentTime = 1.375
  picker.readTime({ currentTarget: video })
  video.duration = 8
  picker.metadata({ currentTarget: video }, row)
  assert.equal(picker.seconds.value, 1.375)
  picker.useFrame(row)
  assert.deepEqual(calls, [[row, 'manual', 1.375]])
})

test('两个选帧都默认定位上一段，即使已经保存了其他来源', t => {
  const adjacent = { cardId: 'prior', sourceEpisodeId: 'episode-25', videoUrl: clip, sourceLabel: '第25集 · 第1段' }
  const first = { cardId: 'first', sourceEpisodeId: 'episode-25', videoUrl: '/static/videos/first.mp4', sourceLabel: '第25集 · 第2段' }
  const future = { cardId: 'future', sourceEpisodeId: 'episode-99', videoUrl: '/static/videos/future.mp4', sourceLabel: '第99集 · 第3段' }
  const frames = { ...rows(), projectSources: [first, adjacent, future], previousPlayableSource: adjacent }
  for (const row of [frames.tail, frames.lighting[0]]) {
    Object.assign(row, { mode: 'manual', sourceCardId: future.cardId, sourceEpisodeId: future.sourceEpisodeId, videoUrl: future.videoUrl, seconds: 1 })
  }
  const calls = [], picker = framePlayer(t, frames, calls)
  picker.openPicker(frames.lighting[0])
  assert.equal(picker.pickedSource.value, clip)
  picker.openPicker(frames.tail)
  assert.equal(picker.pickedSource.value, clip)
  assert.equal(picker.sourceOptions.value.length, 3)
  assert.equal(picker.sourceMenuOpeningValue.value, picker.sourceOptions.value[0].value)
  assert.deepEqual(calls, [])
  picker.changeSource(picker.sourceOptions.value[2].value)
  assert.equal(picker.pickedSource.value, future.videoUrl)
  assert.equal(picker.sourceMenuOpeningValue.value, picker.sourceOptions.value[0].value, '改选后重开菜单仍从第一条开始')
  assert.deepEqual(calls, [], '浏览其他分集的成片不应保存设置')
  const video = { currentSrc: 'https://test.invalid' + future.videoUrl, baseURI: 'https://test.invalid/', duration: 5, currentTime: 0, pause() {} }
  picker.videos.value = [video]
  picker.metadata({ currentTarget: picker.videos.value[0] }, frames.tail)
  assert.equal(picker.seconds.value, 1)
  picker.useFrame(frames.tail)
  assert.deepEqual(calls, [[frames.tail, 'manual', 1, future]])
})

test('前面没有成片时，菜单从首条开始，播放器等用户选中来源', async t => {
  const self = { cardId: 'self', sourceEpisodeId: 'episode-1', videoUrl: clip, sourceLabel: '第1集 · 第1段' }
  const future = { cardId: 'future', sourceEpisodeId: 'episode-99', videoUrl: '/static/videos/future.mp4', sourceLabel: '第99集 · 第3段' }
  const frames = { ...rows(), projectSources: [self, future] }
  const picker = framePlayer(t, frames, [])
  picker.openPicker(frames.tail)
  await nextTick()
  assert.equal(picker.pickedKey.value, 'tail')
  assert.equal(picker.pickedSource.value, '')
  assert.equal(picker.sourceMenuOpeningValue.value, picker.sourceOptions.value[0].value)
  picker.changeSource(picker.sourceOptions.value[1].value)
  assert.equal(picker.pickedSource.value, future.videoUrl)
})

test('选帧列表中已选历史版本跟随所属分集，分集不在列表时追加到最后', t => {
  const sources = [
    { cardId: 'near', sourceEpisodeId: 'near-episode', videoUrl: '/static/videos/near.mp4', sourceLabel: '最近的成片' },
    { cardId: 'prior-1', sourceEpisodeId: 'prior-episode', videoUrl: '/static/videos/prior-1.mp4', sourceLabel: '上一集第1段' },
    { cardId: 'prior-2', sourceEpisodeId: 'prior-episode', videoUrl: '/static/videos/prior-2.mp4', sourceLabel: '上一集第2段' },
    { cardId: 'later', sourceEpisodeId: 'later-episode', videoUrl: '/static/videos/later.mp4', sourceLabel: '随后成片' },
  ]
  const frames = { ...rows(), projectSources: sources, previousPlayableSource: sources[0] }
  Object.assign(frames.tail, { mode: 'manual', sourceCardId: 'prior-1', sourceEpisodeId: 'prior-episode',
    videoUrl: '/static/videos/history.mp4', sourceLabel: '上一集第1段旧成片', seconds: 1 })
  Object.assign(frames.lighting[0], { mode: 'manual', sourceCardId: 'old', sourceEpisodeId: 'old-episode',
    videoUrl: '/static/videos/old.mp4', sourceLabel: '其他历史成片', seconds: 1 })
  const picker = framePlayer(t, frames, [])
  picker.openPicker(frames.tail)
  assert.deepEqual(Array.from(picker.sourceOptions.value, option => option.label), [
    '最近的成片', '上一集第1段', '上一集第2段', '上一集第1段旧成片（已选版本）', '随后成片',
  ])
  assert.equal(picker.sourceMenuOpeningValue.value, picker.sourceOptions.value[0].value)
  picker.openPicker(frames.lighting[0])
  assert.deepEqual(Array.from(picker.sourceOptions.value, option => option.label), [
    '最近的成片', '上一集第1段', '上一集第2段', '随后成片', '其他历史成片（已选版本）',
  ])
})

test('连续添加、单独编辑、换帧和移除后，保留每张参考帧的用途与顺序', async t => {
  const source = { cardId: 'a', sourceEpisodeId: 'e', videoUrl: clip, sourceLabel: '上段' }
  let active
  const read = () => ({
    lighting: [], projectSources: [source], previousPlayableSource: source,
    frames: Object.entries(active?.value.card.referenceFrameSettings?.frames ?? {}).map(([frameId, frame]) => ({
      ...frame, frameId, kind: 'frame', state: 'ready', imageUrl: '/static/' + frame.seconds + '.jpg',
    })),
  })
  const { app, selected, calls } = await setup(t, body => ({ ...read(), candidate: {
    videoUrl: clip, sourceEpisodeId: 'e', sourceCardId: 'a', seconds: body.seconds, imageUrl: '/static/test.jpg',
  } }), read)
  active = selected
  const picker = framePlayer(t, () => app.frames.value, [])
  assert.equal(picker.rows.value.length, 0)
  const blank = { kind: 'frame', state: 'off', mode: 'off' }
  picker.openPicker(blank)
  assert.equal(picker.pickedSource.value, clip)
  assert.equal(picker.rows.value.length, 1)
  assert.ok(picker.canPick(blank))
  for (const time of [1, 2, 3, 4]) assert.ok(await app.choose(blank, 'manual', time, source))
  const frames = () => app.frames.value.frames
  const ids = frames().map(row => row.frameId)
  assert.equal(new Set(ids).size, 4)
  assert.deepEqual(calls.filter(call => call.body.kind).map(call => call.body.frameId), ids)
  assert.equal(DEFAULT_FRAME_INSTRUCTION, '本帧不参与任何画面生成，只用于参考同场人物的受光方向、阴影、曝光与色调；机位、构图、人物站位和动作全部按本镜分镜。')
  assert.ok(frames().every(row => row.instruction === DEFAULT_FRAME_INSTRUCTION))
  app.setInstruction(frames()[2], '只参考手部动作。')
  app.setInstruction(frames()[0], '只参考运镜。')
  assert.equal(frames()[2].instruction, '只参考手部动作。')
  assert.ok(await app.choose(frames()[2], 'manual', 5, source))
  assert.ok(await app.choose(frames()[1], 'clear'))
  await app.refresh()
  assert.deepEqual(frames().map(row => [row.frameId, row.seconds, row.instruction]), [
    [ids[0], 1, '只参考运镜。'], [ids[2], 5, '只参考手部动作。'], [ids[3], 4, DEFAULT_FRAME_INSTRUCTION],
  ])
  while (frames().length) assert.ok(await app.choose(frames()[0], 'clear'))
  assert.equal(selected.value.card.referenceFrameSettings, undefined)
})

test('打开旧项目不改旧帧，修改某一帧用途才转为独立普通参考图', async t => {
  const manual = { mode: 'manual', videoUrl: clip, seconds: 1 }
  const { app, selected } = await setup(t, undefined, () => ({
    ...rows(), frames: [], tail: { ...rows().tail, ...manual }, lighting: [{ ...rows().lighting[0], ...manual }],
  }))
  selected.value.card.referenceFrameSettings = { tail: manual, lighting: { 2: manual } }
  const picker = framePlayer(t, () => app.frames.value, [])
  assert.equal(picker.rows.value.length, 2)
  const id = app.setInstruction(picker.rows.value[0], '只看服饰。')
  assert.ok(id)
  assert.deepEqual(selected.value.card.referenceFrameSettings, {
    lighting: { 2: manual }, frames: { [id]: { ...manual, instruction: '只看服饰。' } },
  })
  assert.deepEqual(Array.from(picker.rows.value, row => row.kind), ['lighting', 'frame'])
  app.setInstruction(picker.rows.value[1], '只看鞋子。')
  assert.equal(selected.value.card.referenceFrameSettings.frames[id].instruction, '只看鞋子。')
})

test('应用旧的AI正文或历史文本时沿用当前片段的参考帧设置', () => {
  const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
  const start = page.indexOf('function updateCard(')
  const body = page.slice(start, page.indexOf('\n}', start) + 2)
  const script = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const current = { tail: { mode: 'off' } }, stale = { lighting: { 1: { mode: 'off' } } }
  for (const setting of [undefined, current, { frames: { 'frame-a': { mode: 'manual', videoUrl: clip, seconds: 1, instruction: '参考衣服。' } } }]) {
    const currentEpisode = ref({ cards: [{ id: 'b', version: 1, referenceFrameSettings: setting }] })
    const apply = runInNewContext(script + '\nupdateCard', { currentEpisode, stage: ref('production') })
    apply({ id: 'b', prompt: '新正文', referenceFrameSettings: stale })
    assert.equal(currentEpisode.value.cards[0].prompt, '新正文')
    assert.deepEqual(currentEpisode.value.cards[0].referenceFrameSettings, setting)
  }
})
