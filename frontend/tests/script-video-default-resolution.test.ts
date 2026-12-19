import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, ref } from 'vue'
import { AICOST_VIDEO_RATIOS, aicostVideoModelCapabilities } from '../../backend/src/services/aicost-video-models'
import { LIBTV_VIDEO_RATIOS, libtvVideoModel } from '../../backend/src/services/libtv-video-models'
import { normalizeScriptVideoResolution, resolveScriptVideoResolution, scriptVideoModelResolutions } from '../../backend/src/services/script-video-resolution'
import { resolveScriptVideoCardDuration, scriptVideoCapabilities, scriptVideoModelDuration } from '../../backend/src/services/script-video-capabilities'
import { seedanceModelLimits } from '../../backend/src/services/seedance-models'
import { updreamVideoModel } from '../../backend/src/services/updream-video-models'
import { usesJimengVideo } from '../app/utils/jimengVideo'

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const slice = (from: string, to: string) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)))
const setup = ts.transpileModule([
  slice('let nextPreviewId', 'const loadingProjects'),
  'const currentEpisode = ref(makeEpisode("新分集", 1))',
  'const currentProject = ref({ settings: {} })',
  'const selectedCard = ref({ id: "first" })',
  'const episodeOpen = ref(true), selectedVideoRun = ref(), videoSelectionPending = ref(false)',
  slice('const videoModel =', 'const assetInput ='),
  slice('function videoDurationIssue(', 'async function generateCard('),
  slice('function setVideoModel(', 'function beginTextRun('),
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function editor() {
  const state = runInNewContext(setup + '\n;({ currentEpisode, currentProject, selectedCard, videoModel, videoResolution, inheritedVideoResolution, effectiveVideoResolution, videoResolutionOptions, videoResolutionHint, setVideoModel, aspectRatioOptions, videoDuration, videoDurationOptions, selectedVideoDurationIssue })', {
    computed, ref, usesJimengVideo, libtvVideoModel, seedanceModelLimits, normalizeScriptVideoResolution,
    resolveScriptVideoResolution, scriptVideoModelResolutions, aicostVideoModelCapabilities, AICOST_VIDEO_RATIOS, LIBTV_VIDEO_RATIOS,
    updreamVideoModel, resolveScriptVideoCardDuration, scriptVideoModelDuration,
  })
  // The picker first updates the episode's model key, then emits the selected model's capabilities.
  function select(model: string, provider: string, configId = 1) {
    const key = `config:${configId}:${model}`
    state.videoModel.value = key
    state.setVideoModel({ key, model, provider, configId, label: model, minDuration: 4, maxDuration: 30,
      wholeSeconds: true, maxAudioReferences: 10, maxAudioDuration: 15, ...scriptVideoCapabilities(provider, model) })
  }
  return { ...state, select }
}

test('Updream Seedance 2.0 使用模型画幅，超长分镜需选择有效出片时长', () => {
  const view = editor()
  view.selectedCard.value = { id: 'long-shot', duration: 19.1, shots: [] }
  view.select('sed2', 'updream')

  assert.deepEqual(Array.from(view.aspectRatioOptions.value, (option: { value: string }) => option.value), [...updreamVideoModel('sed2')!.ratios])
  assert.equal(view.videoDurationOptions.value[0].label, '跟随分镜（20 秒）')
  assert.deepEqual(Array.from(view.videoDurationOptions.value.slice(1), (option: { value: number }) => option.value),
    Array.from({ length: 12 }, (_, index) => index + 4))
  assert.match(view.selectedVideoDurationIssue.value, /最多 15 秒/u)

  view.videoDuration.value = 15
  assert.equal(view.videoDuration.value, 15)
  assert.equal(view.selectedVideoDurationIssue.value, '')
  assert.equal(view.selectedCard.value.duration, 19.1)
})

test('即梦和 LibTV 的 Seedance 2.6 与 Flash 按各自的参考额度和分辨率切换，均可选 4–30 秒', () => {
  const view = editor()
  const episode = view.currentEpisode.value
  const values = (items: { value: unknown }[]) => Array.from(items.slice(1), option => option.value)
  for (const [provider, model, images, audios, total, resolutions] of [
    ['jimeng', 'jimeng-seedance-2.6', 30, 10, 50, ['720P', '1080P', '4K']],
    ['jimeng', 'jimeng-seedance-2.6-flash', 10, 5, 20, ['720P', '1080P']],
    ['libtv', 'star-video2.6', 30, 10, 50, ['720P', '1080P', '4K']],
    ['libtv', 'star-video2.6-flash', 10, 5, 20, ['720P', '1080P']],
  ] as const) {
    view.select(model, provider)
    assert.equal(view.inheritedVideoResolution.value, '720P')
    assert.deepEqual(values(view.videoResolutionOptions.value), resolutions)
    assert.deepEqual(values(view.videoDurationOptions.value), Array.from({ length: 27 }, (_, index) => index + 4))
    assert.deepEqual([episode.modelMaxReferences, episode.modelMaxAudioReferences, episode.modelMaxTotalReferences], [images, audios, total])
  }
})

test('未设置项目分辨率时保持已存分集兼容值和新模型初始化规则', () => {
  const view = editor()
  assert.equal(view.currentEpisode.value.resolution, '480P')
  view.select('doubao-seedance-2-5', 'volcengine')
  for (const saved of ['720P', '1080P', '720p']) {
    view.currentEpisode.value.resolution = saved
    view.select('doubao-seedance-2-5', 'volcengine')
    assert.equal(view.currentEpisode.value.resolution, saved)
    assert.equal(view.inheritedVideoResolution.value, saved.toUpperCase())
  }
  view.select('doubao-seedance-2-5-flash', 'volcengine')
  assert.equal(view.inheritedVideoResolution.value, '480P')
})

test('不支持480P的模型采用支持清单的第一项，已存的不兼容选项也回退为合法值', () => {
  const view = editor()
  view.select('seedance2.5-ae', 'aicost')
  assert.equal(view.inheritedVideoResolution.value, '720P')
  view.select('minimax-h3', 'aicost')
  assert.equal(view.inheritedVideoResolution.value, '1440P')
  view.currentEpisode.value.resolution = '1080P'
  view.select('minimax-h3', 'aicost')
  assert.equal(view.inheritedVideoResolution.value, '1440P')
})

test('跟随全局默认缓存生效模型但不固定分集模型键', () => {
  const view = editor()
  view.setVideoModel({ key: '', model: 'doubao-seedance-2-5', provider: 'volcengine', configId: 12,
    label: '全局', minDuration: 4, maxDuration: 30, wholeSeconds: true, maxAudioReferences: 10, maxAudioDuration: 15 })
  assert.equal(view.videoModel.value, '')
  assert.equal(view.currentEpisode.value.modelConfigId, 12)
  assert.equal(view.currentEpisode.value.modelName, 'doubao-seedance-2-5')
  assert.equal(view.inheritedVideoResolution.value, '480P')
})

test('分段跟随最新项目默认，指定分辨率只覆盖当前片段', () => {
  const view = editor()
  view.select('doubao-seedance-2-5', 'volcengine')
  view.currentEpisode.value.resolution = '480P'
  view.currentProject.value.settings.defaultVideoResolution = '720P'
  assert.equal(view.videoResolution.value, '')
  assert.equal(view.videoResolutionOptions.value[0].label, '跟随项目（720P）')

  view.videoResolution.value = '1080P'
  assert.equal(view.currentEpisode.value.videoResolutions.first, '1080P')
  assert.equal(view.currentEpisode.value.resolution, '480P')
  view.selectedCard.value = { id: 'second' }
  assert.equal(view.videoResolution.value, '')
  view.videoResolution.value = '480P'
  assert.equal(view.currentEpisode.value.videoResolutions.second, '480P')
  view.currentProject.value.settings.defaultVideoResolution = '1080P'
  assert.equal(view.videoResolutionOptions.value[0].label, '跟随项目（1080P）')

  view.selectedCard.value = { id: 'first' }
  view.videoResolution.value = ''
  assert.equal(view.currentEpisode.value.videoResolutions.first, undefined)
  assert.equal(view.currentEpisode.value.videoResolutions.second, '480P')
  assert.equal(view.effectiveVideoResolution(view.currentEpisode.value, view.currentProject.value, 'first'), '1080P')
  assert.equal(view.effectiveVideoResolution(view.currentEpisode.value, view.currentProject.value, 'second'), '480P')
})

test('不支持的项目默认和分段覆盖按模型回退，换回模型后恢复受支持的覆盖', () => {
  const view = editor()
  view.select('doubao-seedance-2-5', 'volcengine')
  view.currentEpisode.value.resolution = '720P'
  view.currentProject.value.settings.defaultVideoResolution = '720P'
  view.videoResolution.value = '1080P'
  view.select('doubao-seedance-2-5-flash', 'volcengine')
  assert.equal(view.videoResolution.value, '')
  assert.equal(view.effectiveVideoResolution(view.currentEpisode.value, view.currentProject.value, 'first'), '720P')

  view.currentProject.value.settings.defaultVideoResolution = '1080P'
  view.select('minimax-h3', 'aicost')
  assert.equal(view.videoResolution.value, '')
  assert.equal(view.inheritedVideoResolution.value, '1440P')
  assert.match(view.videoResolutionHint.value, /1080P.*1440P/u)
  assert.equal(view.effectiveVideoResolution(view.currentEpisode.value, view.currentProject.value, 'first'), '1440P')
  assert.equal(view.currentEpisode.value.videoResolutions.first, '1080P')
  assert.equal(view.currentEpisode.value.resolution, '720P')
  view.videoResolution.value = '480P'
  assert.equal(view.currentEpisode.value.videoResolutions.first, '1080P')
  view.select('doubao-seedance-2-5', 'volcengine')
  assert.equal(view.videoResolution.value, '1080P')
})
