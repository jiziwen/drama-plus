import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { computed, ref } from 'vue'
import { DEFAULT_VIDEO_PROMPT_MODE, isVideoPromptMode } from '../../backend/src/services/video-prompt-mode.ts'
import { applyScriptVideoChanges, diffScriptVideoChanges } from '../../backend/src/services/script-video-sync.ts'

const pageSource = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const modalSource = readFileSync(new URL('../app/components/ScriptVideoProjectSettingsModal.vue', import.meta.url), 'utf8')

const start = pageSource.indexOf('const videoPromptMode = computed<ScriptVideoPromptMode>({')
const end = pageSource.indexOf('\n})', start) + 3
assert.ok(start >= 0 && end > start)
const { outputText } = ts.transpileModule(pageSource.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
})

function setupProjectSettings(project) {
  const currentProject = ref(project)
  const canEditSharedProject = ref(true)
  const controls = runInNewContext(`${outputText}\n;({ videoPromptMode })`, {
    computed, currentProject, canEditSharedProject, DEFAULT_VIDEO_PROMPT_MODE, isVideoPromptMode,
  })
  return { currentProject, canEditSharedProject, ...controls }
}

test('提示词入参模式已从右侧出片参数栏移入项目设置弹窗', () => {
  assert.doesNotMatch(pageSource, /vp-video-prompt-mode/)
  assert.match(pageSource, /<ScriptVideoProjectSettingsModal[\s\S]*:video-prompt-mode="videoPromptMode"[\s\S]*@update:video-prompt-mode="videoPromptMode = \$event"/)
  assert.match(modalSource, /<strong>提示词入参模式<\/strong>/)
  assert.match(modalSource, /aria-label="提示词入参模式"/)
  assert.match(modalSource, /素材说明置前/)
  assert.match(modalSource, /逐处素材引用/)
  assert.match(modalSource, /emit\('update:videoPromptMode',\s*option\.value\)/)
})

test('提示词入参模式按项目持久化存储，跨项目隔离，只读或无效值保持不变', () => {
  const legacy = {
    id: 'first', title: '第一个项目', settings: { combatEnabled: false }, assets: [],
    episodes: [{ id: 'episode-1', cards: [{ id: 'card-1' }] }],
  }
  const view = setupProjectSettings(structuredClone(legacy))
  assert.equal(view.videoPromptMode.value, 'reference-guide')

  view.videoPromptMode.value = 'inline'
  const changes = diffScriptVideoChanges(legacy, view.currentProject.value)
  assert.deepEqual(changes, [{ target: 'project', fields: { 'settings.videoPromptMode': 'inline' }, unset: [] }])
  const saved = applyScriptVideoChanges(legacy, changes)
  assert.equal(saved.settings.combatEnabled, false)
  assert.equal(saved.settings.videoPromptMode, 'inline')

  view.currentProject.value = { ...legacy, id: 'second' }
  assert.equal(view.videoPromptMode.value, 'reference-guide')
  view.currentProject.value = structuredClone(saved)
  assert.equal(view.videoPromptMode.value, 'inline')

  view.videoPromptMode.value = 'invalid'
  assert.equal(view.videoPromptMode.value, 'inline')
  view.canEditSharedProject.value = false
  view.videoPromptMode.value = 'reference-guide'
  assert.equal(view.videoPromptMode.value, 'inline')
})
