import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const { template, scriptSetup } = parse(page).descriptor

test('剧本与资产页使用 Codex 制作包，旧编排与提取入口不再显示', () => {
  assert.match(template.content, /@click="openCodexImport"[^>]*>[\s\S]*?导入 Codex 制作包/)
  assert.doesNotMatch(template.content, /Agent 与 Skills|编排文字模型|一键提取资产|只提取当前集|openAssetExtraction|assetExtractionButtonLabel|asset-extract/)
  assert.doesNotMatch(scriptSetup.content, /loadTextModelOptions|assets\/extract|readScriptVideoZip/)
  assert.doesNotMatch(template.content, /vp-material-footer|@click="(?:makeStoryboard|extractCurrentEpisodeAssets)"|确认本集剧本，生成分镜与提示词/)
  assert.match(template.content, /<ModelSelect\s+[^>]*label="生图模型"/)
  assert.doesNotMatch(template.content, /runEpisodeReview|整集 AI 复核|选择本段素材|openBindingDialog/)
  assert.match(template.content, /:request-revision="revisionRequester"/)
})

test('分镜模式显示当前集保存的模式', () => {
  const context = template.content.match(/class="vp-menu-context">([\s\S]*?)<\/div>/)?.[1]
  assert.match(context, /currentEpisode\.storyboardMode/)
  assert.match(context, /修仙分镜/)
  assert.match(context, /原有分镜/)
  assert.doesNotMatch(context, /v-model|<BaseSelect/)
})

test('空分镜进入制作页时提示导入，有分镜的分集直接进入制作', () => {
  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const handler = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'navigateStage')
  assert.ok(handler)
  const { outputText } = ts.transpileModule(handler.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const hasStoryboard = { value: false }, stage = { value: 'materials' }, currentTextRun = { value: undefined }
  const messages = []
  const navigate = runInNewContext(outputText + '\nnavigateStage', {
    hasStoryboard, stage, currentTextRun, toast: { info: message => messages.push(message) },
  })
  navigate('production')
  assert.equal(stage.value, 'materials')
  assert.deepEqual(messages, ['请先导入本集的 Codex 分镜包'])
  currentTextRun.value = { action: 'storyboard' }
  navigate('production')
  assert.equal(stage.value, 'materials')
  assert.equal(messages.length, 1)
  hasStoryboard.value = true
  navigate('production')
  assert.equal(stage.value, 'production')
})
