import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require(resolve('frontend/node_modules/@vue/compiler-sfc'))

function compileSfc(filePath, id) {
  const source = readFileSync(filePath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: filePath })
  assert.deepEqual(errors, [], `${filePath} parse errors`)
  const script = compileScript(descriptor, { id })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: filePath,
    id,
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [], `${filePath} template compile errors`)
  return source
}

test('ScriptVideoAssetExtractionTemplateModal.vue compiles cleanly and matches template editor contract', () => {
  const source = compileSfc(
    resolve('frontend/app/components/ScriptVideoAssetExtractionTemplateModal.vue'),
    'asset-ext-tpl-modal-test',
  )
  assert.match(source, /自定义提取模板/)
  assert.match(source, /内置标准资产提取/)
  assert.match(source, /toCustomAssetExtractionMode/)
  assert.match(source, /emit\('select-mode', toCustomAssetExtractionMode\(saved\.id\)\)/)
  assert.match(source, /emit\('select-mode', 'builtin'\)/)
  assert.match(source, /accept="\.txt,\.md,text\/plain,text\/markdown"/)
})

test('ScriptVideoProjectSettingsModal.vue includes 资产提取 tab with dropdown and custom template manager', () => {
  const source = compileSfc(
    resolve('frontend/app/components/ScriptVideoProjectSettingsModal.vue'),
    'project-settings-asset-ext-test',
  )
  assert.match(source, /export type ProjectSettingsTab = 'general' \| 'asset-extraction' \| 'storyboard' \| 'combat'/)
  assert.match(source, /activeTab === 'asset-extraction'/)
  assert.match(source, /<span>资产提取<\/span>/)
  assert.match(source, /<ScriptVideoAssetExtractionTemplateModal[\s\S]*?@select-mode="emit\('update:assetExtractionMode', \$event\)"/)
  assert.match(source, /assetExtractionModeOptions/)
})

test('ScriptVideoEpisodeActions.vue and script-to-video.vue wire assetExtractionMode end-to-end', () => {
  const actionsSource = compileSfc(
    resolve('frontend/app/components/ScriptVideoEpisodeActions.vue'),
    'episode-actions-asset-ext-test',
  )
  assert.match(actionsSource, /assetExtractionMode\?: ScriptVideoAssetExtractionMode/)
  assert.match(actionsSource, /提取·\$\{found\.name\}/)

  const pageSource = compileSfc(
    resolve('frontend/app/pages/preview/script-to-video.vue'),
    'script-to-video-asset-ext-test',
  )
  assert.match(pageSource, /\/asset-extraction-templates/)
  assert.match(pageSource, /projectAssetExtractionMode/)
  assert.match(pageSource, /:asset-extraction-mode="projectAssetExtractionMode"/)
  assert.match(pageSource, /@update:asset-extraction-mode="projectAssetExtractionMode = \$event"/)
  assert.match(pageSource, /assetExtractionMode: projectAssetExtractionMode\.value/)
  assert.match(pageSource, /if \(customAssetExtractionTemplateId\(currentProject\.value\.settings\?\.assetExtractionMode\) === id\)/)
})
