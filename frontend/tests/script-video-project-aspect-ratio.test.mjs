import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, ref } from 'vue'
import {
  normalizeScriptVideoAspectRatio,
  resolveScriptVideoAspectRatio,
  SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS,
} from '../../backend/src/services/script-video-aspect-ratio.ts'
import { applyScriptVideoChanges, diffScriptVideoChanges } from '../../backend/src/services/script-video-sync.ts'

const pageSource = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const modalSource = readFileSync(new URL('../app/components/ScriptVideoProjectSettingsModal.vue', import.meta.url), 'utf8')
const start = pageSource.indexOf('const projectAspectRatioOptions =')
const end = pageSource.indexOf('const textOptions =', start)
assert.ok(start >= 0 && end > start)
const { outputText } = ts.transpileModule(pageSource.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
})

function controlsFor(project) {
  const currentProject = ref(project)
  const canEditSharedProject = ref(true)
  const controls = runInNewContext(`${outputText}\n;({ projectAspectRatio, projectAspectRatioOptions })`, {
    computed, currentProject, canEditSharedProject, normalizeScriptVideoAspectRatio, SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS,
  })
  return { currentProject, canEditSharedProject, ...controls }
}

test('项目设置弹窗提供「项目默认视频比例」配置并与页面双向同步', () => {
  assert.match(modalSource, /<strong>项目默认视频比例<\/strong>/u)
  assert.match(modalSource, /aria-label="项目默认视频比例"/u)
  assert.match(pageSource, /<ScriptVideoProjectSettingsModal[\s\S]*:project-aspect-ratio="projectAspectRatio"[\s\S]*@update:project-aspect-ratio="projectAspectRatio = \$event"/u)
  assert.match(pageSource, /v-model="aspectRatioSelection"[\s\S]*aria-label="画幅"/u)
})

test('项目默认视频比例按项目存储、支持恢复模型默认，并按覆盖/项目/历史顺序解析', () => {
  const legacy = {
    id: 'p1', title: '测试项目', settings: { defaultVideoResolution: '720P' }, assets: [],
    episodes: [{ id: 'ep-1', aspectRatio: '16:9', cards: [] }],
  }
  const view = controlsFor(structuredClone(legacy))
  assert.equal(view.projectAspectRatio.value, '')
  assert.deepEqual(Array.from(view.projectAspectRatioOptions, option => option.value), ['', ...SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS])

  view.projectAspectRatio.value = '9:16'
  const changes = diffScriptVideoChanges(legacy, view.currentProject.value)
  assert.deepEqual(changes, [{ target: 'project', fields: { 'settings.defaultVideoAspectRatio': '9:16' }, unset: [] }])
  const saved = applyScriptVideoChanges(legacy, changes)
  assert.equal(saved.settings.defaultVideoAspectRatio, '9:16')
  assert.equal(saved.settings.defaultVideoResolution, '720P')

  // 无分集覆盖时跟随项目默认比例，有覆盖时分集优先，模型不支持时自动回落
  assert.equal(
    resolveScriptVideoAspectRatio({ projectDefault: '9:16', legacy: '16:9', supported: ['16:9', '9:16', '1:1'] }),
    '9:16',
  )
  assert.equal(
    resolveScriptVideoAspectRatio({ override: '4:3', projectDefault: '9:16', legacy: '16:9', supported: ['16:9', '9:16', '4:3'] }),
    '4:3',
  )
  assert.equal(
    resolveScriptVideoAspectRatio({ projectDefault: '21:9', legacy: '16:9', supported: ['16:9', '9:16', '1:1'] }),
    '16:9',
  )

  // 无效值与只读项目拒绝写入
  view.projectAspectRatio.value = 'invalid'
  assert.equal(view.projectAspectRatio.value, '9:16')
  view.canEditSharedProject.value = false
  view.projectAspectRatio.value = '4:3'
  assert.equal(view.projectAspectRatio.value, '9:16')
})
