import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require(fileURLToPath(new URL('../node_modules/@vue/compiler-sfc', import.meta.url)))

const actionsPath = fileURLToPath(new URL('../app/components/ScriptVideoEpisodeActions.vue', import.meta.url))
const pagePath = fileURLToPath(new URL('../app/pages/preview/script-to-video.vue', import.meta.url))

test('ScriptVideoEpisodeActions.vue compiles and exposes one-click batch asset extraction and storyboard generation controls', () => {
  const source = readFileSync(actionsPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: actionsPath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'ep-actions-batch-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: actionsPath,
    id: 'ep-actions-batch-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /emit\('extract-all-episodes'\)/)
  assert.match(source, /emit\('cancel-all-extractions'\)/)
  assert.match(source, /emit\('generate-all-storyboards'\)/)
  assert.match(source, /emit\('cancel-all-storyboards'\)/)
  assert.match(source, /一键提取全部资产/)
  assert.match(source, /一键生成全部分镜/)
  assert.match(source, /后台另有 \{\{ otherRunningStoryboardCount \}\} 集分镜生成中/)
})

test('script-to-video.vue wires one-click extraction & storyboard batch APIs and counts unloaded episodes via hasScript/hasStoryboard', () => {
  const source = readFileSync(pagePath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: pagePath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'page-batch-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: pagePath,
    id: 'page-batch-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /@extract-all-episodes="extractAllPendingAssets\(\)"/)
  assert.match(source, /@cancel-all-extractions="cancelAllAssetExtractions\(\)"/)
  assert.match(source, /@generate-all-storyboards="generateAllPendingStoryboards\(\)"/)
  assert.match(source, /@cancel-all-storyboards="cancelAllBatchStoryboards\(\)"/)
  assert.match(source, /\/storyboards\/batch/)
  assert.match(source, /\/storyboards\/jobs/)
  assert.match(source, /\/storyboards\/cancel-all/)

  const tree = ts.createSourceFile('page.ts', descriptor.scriptSetup.content, ts.ScriptTarget.Latest)
  const fns = tree.statements
    .filter(node => ts.isFunctionDeclaration(node) && (node.name?.text === 'episodeHasScript' || node.name?.text === 'episodeHasStoryboard'))
    .map(node => node.getText(tree))
  assert.equal(fns.length, 2)
  const { outputText } = ts.transpileModule(fns.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const api = runInNewContext(
    `${outputText}\n({ episodeHasScript, episodeHasStoryboard })`,
    { hasScriptVideoStoryboard: ep => Boolean(ep.cards?.length) },
  )

  // Unloaded newly imported episode with hasScript=true must be counted as pending extraction!
  assert.equal(api.episodeHasScript({ _loaded: false, hasScript: true, confirmed: false, cardCount: 0 }), true)
  assert.equal(api.episodeHasScript({ _loaded: false, hasScript: false, confirmed: false, cardCount: 0 }), false)
  assert.equal(api.episodeHasScript({ _loaded: true, script: '  第一集剧本  ', confirmedScript: '' }), true)
  assert.equal(api.episodeHasStoryboard({ _loaded: false, hasStoryboard: true, cardCount: 3 }), true)
  assert.equal(api.episodeHasStoryboard({ _loaded: false, hasStoryboard: false, cardCount: 0 }), false)
})
