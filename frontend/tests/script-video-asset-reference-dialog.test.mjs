import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require(resolve('frontend/node_modules/@vue/compiler-sfc'))

const dialogPath = resolve('frontend/app/components/ScriptVideoAssetReferenceDialog.vue')
const pagePath = resolve('frontend/app/pages/preview/script-to-video.vue')

test('ScriptVideoAssetReferenceDialog.vue compiles cleanly and enforces child-asset creation + default-image + upload + blend contract', () => {
  const source = readFileSync(dialogPath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: dialogPath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'ref-dialog-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: dialogPath,
    id: 'ref-dialog-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  // Child asset metadata (default versionLabel + full name + variant presets)
  assert.match(source, /垫图生成子资产/)
  assert.match(source, /const initVersion = asset\.defaultVersionLabel\?\.trim\(\) \|\| '垫图变体'/)
  assert.match(source, /const initChildName = asset\.defaultChildName\?\.trim\(\) \|\| `\$\{subjectName\}-\$\{initVersion\}`/)
  assert.match(source, /function applyVariantPreset\(preset: string\)/)
  assert.match(source, /sourceAssetId: targetAsset\.value\.id/)
  assert.match(source, /childName: nextChildName/)
  assert.match(source, /versionLabel: nextVersionLabel/)
  // Defaults to asset.image when opened
  assert.match(source, /const defaultImage = asset\.image\?\.trim\(\) \|\| ''/)
  assert.match(source, /references\.value = defaultImage \? \[defaultImage\] : \[\]/)
  // Supports restoring default asset image after removal
  assert.match(source, /恢复当前资产图/)
  assert.match(source, /function restoreDefaultImage\(/)
  // Supports upload via click, drag-and-drop, and clipboard paste
  assert.match(source, /@drop\.prevent="onDrop"/)
  assert.match(source, /@paste="onDialogPaste"/)
  assert.match(source, /@click\.stop/)
  assert.match(source, /uploadAPI\.image\(await prepareImageUpload\(file\)\)/)
  // Supports primary reference switching and up to 4 references
  assert.match(source, /const MAX_REFERENCES = 4/)
  assert.match(source, /function makePrimary\(index: number\)/)
  // Handles mj_blend 2-image requirement cleanly
  assert.match(source, /const isBlendModel = computed\(\(\) => selectedModelOption\.value\?\.model === 'mj_blend'\)/)
  assert.match(source, /if \(isBlendModel\.value\) return references\.value\.length === 2/)
  // Teleports BaseSelect menu inside dialog top layer
  assert.match(source, /:teleport-to="menuHost \|\| dialog \|\| 'body'"/)
})

test('script-to-video.vue creates child asset under current subject on 垫图生成 and rolls back on failure', () => {
  const source = readFileSync(pagePath, 'utf8')
  const { descriptor, errors } = parse(source, { filename: pagePath })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'script-to-video-ref-test' })
  const tpl = compileTemplate({
    source: descriptor.template.content,
    filename: pagePath,
    id: 'script-to-video-ref-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(tpl.errors, [])

  assert.match(source, /<ScriptVideoAssetReferenceDialog[\s\S]*?@submit="submitAssetReferenceImageGeneration"/)
  assert.match(source, /@click="openAssetReferenceDialog\(asset, \$event\)"[\s\S]*?垫图生成子资产/)
  assert.match(source, /scriptVideoRequest<ProjectModelOption\[\]>\('\/asset-image-models\?mode=reference'\)/)
  // Creates new child asset linked to subjectId + versionLabel + assetIdentity
  assert.match(source, /const childId = previewId\('asset'\)/)
  assert.match(source, /subjectId,\s*versionLabel,\s*image: '',\s*assetIdentity: `\$\{subjectName\}｜\$\{versionLabel\}`/)
  assert.match(source, /\.\.\.\(linkedBaseAssetId && \{ baseAssetId: linkedBaseAssetId \}\)/)
  // Generates image for the newly created childId (never overwriting sourceAssetId)
  assert.match(source, /assetIds: \[childId\]/)
  assert.match(source, /referenceImages: payload\.referenceImages/)
  assert.match(source, /editingAssetId\.value = childId/)
  // Rolls back child asset and previousSubjectIds on failure
  assert.match(source, /if \(idx !== -1\) project\.assets\.splice\(idx, 1\)/)
  assert.match(source, /for \(const entry of previousSubjectIds\) entry\.asset\.subjectId = entry\.subjectId/)
})
