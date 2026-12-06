import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const frontendDir = resolve(import.meta.dirname, '..')
const { parse, compileScript, compileTemplate } = require(resolve(frontendDir, 'node_modules/@vue/compiler-sfc'))

const pickerPath = resolve(frontendDir, 'app/components/ScriptVideoAssetBasePicker.vue')
const pagePath = resolve(frontendDir, 'app/pages/preview/script-to-video.vue')

test('ScriptVideoAssetBasePicker.vue compiles cleanly and prioritizes parent asset ahead of siblings and all other assets', () => {
  const source = readFileSync(pickerPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: pickerPath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'asset-base-picker-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: pickerPath,
    id: 'asset-base-picker-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  // UI shows parent quick-link suggestion, parent badge, search across all kinds, and clear/change actions
  assert.match(source, /关联资产（底图）/)
  assert.match(source, /设为底图/)
  assert.match(source, /父资产/)
  assert.match(source, /同主体/)
  assert.match(source, /取消关联/)

  // Verify candidatePriority + sorting places parent asset first (even without image), then siblings, then other kinds with images
  const fnMatch = script.content.match(/function candidatePriority\([\s\S]*?\n\}/)
  assert.ok(fnMatch, 'candidatePriority helper should exist')
  const { outputText } = ts.transpileModule(fnMatch[0], { compilerOptions: { target: ts.ScriptTarget.ES2022 } })

  const current = { id: 'child-10', kind: 'character', name: '楚逸-10', image: '' }
  const parent = { id: 'parent-1', kind: 'character', name: '楚逸', image: '' }
  const siblingWithImage = { id: 'child-2', kind: 'character', name: '楚逸-2', image: '/static/s2.png' }
  const sceneWithImage = { id: 'scene-1', kind: 'scene', name: '宫殿大堂', image: '/static/scene.png' }
  const otherCharWithImage = { id: 'char-2', kind: 'character', name: '苏清雪', image: '/static/su.png' }
  const propNoImage = { id: 'prop-1', kind: 'prop', name: '玉玺', image: '' }
  const audioAsset = { id: 'audio-1', kind: 'audio', name: '旁白', image: '' }

  const candidatePriority = runInNewContext(
    `${outputText}\ncandidatePriority`,
    {
      props: { asset: current, parentAsset: parent },
      isParent: item => item.id === parent.id,
      isSibling: item => item.id !== parent.id && ['parent-1', 'child-2', 'child-10'].includes(item.id),
    },
  )

  const candidates = [propNoImage, sceneWithImage, otherCharWithImage, siblingWithImage, parent, current, audioAsset]
    .filter(item => item.id !== current.id && item.kind !== 'audio')
    .map((item, index) => ({ item, index, priority: candidatePriority(item) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map(entry => entry.item.id)

  assert.deepEqual(candidates, ['parent-1', 'child-2', 'char-2', 'scene-1', 'prop-1'])
})

test('script-to-video.vue integrates ScriptVideoAssetBasePicker with parentAsset resolution and deletion cleanup', () => {
  const source = readFileSync(pagePath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: pagePath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'script-to-video-base-picker-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: pagePath,
    id: 'script-to-video-base-picker-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /<ScriptVideoAssetBasePicker[\s\S]*?:parent-asset="parentAsset"[\s\S]*?@select="setManagedAssetBaseAsset\(asset, \$event\)"/)
  assert.match(source, /parentAsset: primary \? undefined : primaryVersion\.asset/)
  assert.match(source, /function setManagedAssetBaseAsset\(asset: PreviewAsset, baseAssetId\?: string\)/)
  assert.match(source, /a\.baseAssetId !== b\.baseAssetId/)
  assert.match(source, /if \(remaining\.baseAssetId && batchIds\.has\(remaining\.baseAssetId\)\) delete remaining\.baseAssetId/)
})
