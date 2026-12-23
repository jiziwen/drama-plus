import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'

const root = resolve(import.meta.dirname, '..')
const modalPath = resolve(root, 'app/components/ScriptVideoMultiEpisodeBatchModal.vue')
const composablePath = resolve(root, 'app/composables/useMultiEpisodeVideoBatch.ts')
const pagePath = resolve(root, 'app/pages/preview/script-to-video.vue')

test('ScriptVideoMultiEpisodeBatchModal compiles cleanly, obeys 500-line ceiling, and uses BaseSelect', () => {
  const modalSource = readFileSync(modalPath, 'utf8')
  const composableSource = readFileSync(composablePath, 'utf8')
  const pageSource = readFileSync(pagePath, 'utf8')

  assert.ok(modalSource.split(/\r?\n/u).length < 500, 'Modal SFC must stay under 500 lines')
  assert.ok(composableSource.split(/\r?\n/u).length < 500, 'Composable must stay under 500 lines')
  assert.ok(!modalSource.includes('<select'), 'Modal must use BaseSelect instead of native <select>')
  assert.ok(modalSource.includes('BaseSelect'), 'Modal uses BaseSelect')
  assert.ok(modalSource.includes('toggleSelectAll'), 'Modal supports select-all toggle')
  assert.ok(modalSource.includes('selectPendingOnly'), 'Modal supports quick pending-only selection')
  assert.ok(pageSource.includes('多集批量生成视频（全选 / 多选）'), 'Workspace exposes multi-episode batch trigger')

  const { descriptor, errors } = parse(modalSource, { filename: modalPath })
  assert.equal(errors.length, 0)
  const compiledScript = compileScript(descriptor, { id: 'sv-multi-ep-batch-modal' })
  const compiledTpl = compileTemplate({
    source: descriptor.template.content,
    filename: modalPath,
    id: 'sv-multi-ep-batch-modal',
    compilerOptions: { bindingMetadata: compiledScript.bindings },
  })
  assert.equal(compiledTpl.errors.length, 0)
})
