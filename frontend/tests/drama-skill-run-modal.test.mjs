import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'

const root = resolve(import.meta.dirname, '..')
const runModalPath = resolve(root, 'app/components/DramaSkillRunModal.vue')
const accessModalPath = resolve(root, 'app/components/DramaBridgeAccessModal.vue')
const pagePath = resolve(root, 'app/pages/novel-to-script.vue')
const utilsPath = resolve(root, 'app/utils/dramaSkills.ts')
const promptsPath = resolve(root, 'app/utils/dramaSkillPrompts.ts')

function assertCleanSfc(filePath, id) {
  const source = readFileSync(filePath, 'utf8')
  assert.ok(!source.includes('<select'), `${id} must use BaseSelect instead of native <select>`)
  const { descriptor, errors } = parse(source, { filename: filePath })
  assert.equal(errors.length, 0, `${id} parse errors: ${errors.map(e => e.message).join('; ')}`)
  const compiledScript = compileScript(descriptor, { id })
  const compiledTpl = compileTemplate({
    source: descriptor.template.content,
    filename: filePath,
    id,
    compilerOptions: { bindingMetadata: compiledScript.bindings },
  })
  assert.equal(compiledTpl.errors.length, 0, `${id} template errors: ${compiledTpl.errors.join('; ')}`)
  return source
}

test('DramaSkillRunModal and DramaBridgeAccessModal compile cleanly without native select', () => {
  const runModalSource = assertCleanSfc(runModalPath, 'drama-skill-run-modal')
  assert.ok(runModalSource.includes('scriptWorkflowMode'), 'exposes scriptWorkflowMode binding')
  assert.ok(runModalSource.includes('workspaceMode'), 'exposes workspaceMode binding')
  assert.ok(runModalSource.includes('先聊剧本再推送'), 'offers co-create mode option')
  assert.ok(runModalSource.includes('issueDramaBridgeBindCodeApi'), 'mints 15-min single-use bind code on copy')

  const accessModalSource = assertCleanSfc(accessModalPath, 'drama-bridge-access-modal')
  assert.ok(accessModalSource.includes('ConfirmDialog'), 'uses unified ConfirmDialog for device revocation')
  assert.ok(accessModalSource.includes('rotateDramaBridgePersonalTokenApi'), 'supports personal backup token rotation')

  for (const [compName, id] of [
    ['DramaSkillNavigator.vue', 'drama-skill-navigator'],
    ['DramaSkillDiffViewer.vue', 'drama-skill-diff-viewer'],
    ['DramaSkillTuningBox.vue', 'drama-skill-tuning-box'],
    ['DramaSkillDocReader.vue', 'drama-skill-doc-reader'],
    ['DramaPushSkillModal.vue', 'drama-push-skill-modal'],
    ['DramaSkillInspectorPanel.vue', 'drama-skill-inspector-panel'],
    ['DramaSkillShelfPanel.vue', 'drama-skill-shelf-panel'],
    ['DramaSkillSuiteBar.vue', 'drama-skill-suite-bar'],
  ]) {
    const compPath = resolve(root, 'app/components', compName)
    const src = assertCleanSfc(compPath, id)
    assert.ok(src.split('\n').length < 500, `${compName} must stay under 500 lines`)
    if (compName === 'DramaSkillDocReader.vue') {
      assert.ok(src.includes('parsed.frontmatter'), 'must render YAML frontmatter header in view mode')
    }
    if (compName === 'DramaSkillInspectorPanel.vue') {
      assert.ok(!src.includes('simulateAiChangeDemo'), 'demo diff helper must be removed')
      assert.ok(!src.includes('试一下「改后对比」'), 'demo diff menu item must be removed')
    }
    if (compName === 'DramaSkillShelfPanel.vue') {
      assert.ok(src.includes('!inspectedSkill.builtin'), 'built-in skills must be protected from deletion in UI')
      const shelfComposable = readFileSync(resolve(root, 'app/composables/useDramaSkillShelf.ts'), 'utf8')
      assert.ok(shelfComposable.split('\n').length < 500, 'useDramaSkillShelf.ts must stay under 500 lines')
      assert.ok(shelfComposable.includes('fetchDramaSkillRevisions'), 'polls lightweight /revisions endpoint')
    }
  }

  const pageSource = readFileSync(pagePath, 'utf8')
  const { descriptor: pageDesc, errors: pageParseErrors } = parse(pageSource, { filename: pagePath })
  assert.equal(pageParseErrors.length, 0)
  const pageTpl = compileTemplate({
    source: pageDesc.template.content,
    filename: pagePath,
    id: 'novel-to-script-page',
  })
  assert.equal(pageTpl.errors.length, 0, `novel-to-script.vue template errors: ${pageTpl.errors.map(e => e.message).join('; ')}`)
})

test('dramaSkillPrompts builders include pure Node zero-code bootstrap, pull-novel, push-skill, and co-create branches', () => {
  const utilsSource = readFileSync(utilsPath, 'utf8')
  const promptsSource = readFileSync(promptsPath, 'utf8')
  assert.ok(utilsSource.includes("export type DramaScriptWorkflowMode = 'direct' | 'co-create'"))
  assert.ok(promptsSource.includes("export type DramaWorkspaceMode = 'team-zero-code' | 'local-repo'"))
  assert.ok(promptsSource.includes('【零代码工作区自动同步（纯 Node · 无需仓库源码与 Python）】'))
  assert.ok(promptsSource.includes('drama-bridge.mjs'))
  assert.ok(promptsSource.includes('pull-novel --novel'))
  assert.ok(promptsSource.includes('push-skill'))
  assert.ok(promptsSource.includes('【先聊剧本再推送】本轮请先不要直接写盘、打包或推送！'))
  assert.ok(promptsSource.includes('【先聊剧本再推送 + 分步验收铁律】'))
  assert.ok(promptsSource.includes('buildQuickConnectWorkspacePrompt'))
  assert.ok(promptsSource.includes('isLocalStudioOrigin'))
  assert.ok(promptsSource.includes('当前线上项目'))
})
