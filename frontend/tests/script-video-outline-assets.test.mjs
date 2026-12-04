import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const { template, scriptSetup } = parse(page).descriptor

test('剧本与资产页移除 Codex 制作包入口，提供剧本导入、多集并发资产提取、无损合并与一步直出分镜', () => {
  assert.doesNotMatch(template.content, /Codex 制作包|ScriptVideoCodexImport|openCodexImport/)
  assert.match(template.content, /@click="openScriptImport"[^>]*>[\s\S]*?导入剧本/)
  assert.match(template.content, /<ScriptVideoScriptImport\b/)
  assert.match(template.content, /<ScriptVideoEpisodeActions\b/)
  assert.match(template.content, /添加别名/)
  assert.match(template.content, /合并到…/)
  assert.match(scriptSetup.content, /loadTextModelOptions/)
  assert.match(scriptSetup.content, /assets\/extract\/batch/)
  assert.match(scriptSetup.content, /assets\/extract\/jobs/)
  assert.match(scriptSetup.content, /merge-into/)
  assert.match(scriptSetup.content, /async function extractEpisodeAssets\b/)
  assert.match(scriptSetup.content, /async function generateEpisodeStoryboard\b/)
  assert.match(template.content, /<ModelSelect\s+[^>]*label="生图模型"/)
  assert.match(template.content, /:request-revision="revisionRequester"/)
})

test('顶部入口统一收敛为项目设置弹框，左下角仅保留模型选择与资产/分镜生成', () => {
  assert.match(template.content, /@click="openProjectSettingsDialog\('general'\)"[^>]*>[\s\S]*?项目设置/)
  assert.match(template.content, /<ScriptVideoProjectSettingsModal\b/)
  assert.match(template.content, /:episode-storyboard-mode="currentEpisode\.storyboardMode"/)
  assert.doesNotMatch(template.content, /class="vp-menu-context"/)
})

test('空分镜进入制作页时提示生成分镜，有分镜的分集直接进入制作', () => {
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
  assert.deepEqual(messages, ['请先生成本集分镜'])
  currentTextRun.value = { action: 'storyboard' }
  navigate('production')
  assert.equal(stage.value, 'materials')
  assert.equal(messages.length, 1)
  hasStoryboard.value = true
  navigate('production')
  assert.equal(stage.value, 'production')
})

test('生成本集分镜校验先提取资产门禁，资产就绪后自动确认剧本快照并一步直出到制作阶段', async () => {
  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const handler = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'generateEpisodeStoryboard')
  assert.ok(handler)
  const { outputText } = ts.transpileModule(handler.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const episode = { id: 'ep1', number: 1, script: '少年推门而入。', confirmed: false, confirmedScript: '', assetExtractionReady: false }
  const project = { id: 'proj1', settings: { storyboardMode: 'cultivation', combatEnabled: true } }
  const submitted = []
  const toasts = []
  const restoredStage = { value: 'materials' }
  const hasStoryboard = { value: false }
  const run = runInNewContext(outputText + '\ngenerateEpisodeStoryboard', {
    alive: true,
    requireSharedProjectEdit: () => true,
    currentProject: { value: project },
    currentEpisode: { value: episode },
    currentEpisodeExtractionJob: { value: null },
    scriptDraftEdited: { value: true },
    episodeKey: { value: 'proj1/ep1' },
    projectStoryboardMode: { value: 'cultivation' },
    projectCombatEnabled: { value: true },
    projectCombatMode: { value: 'builtin' },
    projectAssetExtractionMode: { value: 'builtin' },
    projectSystemPrompt: { value: '紧凑镜头' },
    textRequestOptions: () => ({ configId: 7, model: 'gemini-test' }),
    beginTextRun: (projectId, episodeId, action) => ({ projectId, episodeId, action }),
    submitTextRun: async (_run, body) => {
      submitted.push(body)
      hasStoryboard.value = true
    },
    finishTextRun: () => {},
    restoredStage,
    hasStoryboard,
    aiErrors: { value: {} },
    aiProgress: { value: {} },
    pendingStoryboardRestart: { value: null },
    dialog: { value: null },
    isSelectedEpisode: () => true,
    restoreEpisodeAIJobs: async () => {},
    summarizeAIError: message => message,
    toast: { info: m => toasts.push(m), success: m => toasts.push(m), error: m => toasts.push(m) },
  })
  // Option 1 strict prerequisite: unextracted script is blocked with clear toast
  await run()
  assert.equal(submitted.length, 0)
  assert.deepEqual(toasts, ['请先提取本集资产，核对后再生成分镜'])

  // Once extracted, auto-confirms snapshot and submits formal storyboard directly
  toasts.length = 0
  episode.assetExtractionReady = true
  await run()
  assert.equal(episode.confirmed, true)
  assert.equal(episode.confirmedScript, '少年推门而入。')
  assert.deepEqual(JSON.parse(JSON.stringify(submitted)), [{
    storyboardMode: 'cultivation',
    configId: 7,
    model: 'gemini-test',
    combatEnabled: true,
    combatMode: 'builtin',
    assetExtractionMode: 'builtin',
    systemPrompt: '紧凑镜头',
  }])
  assert.equal(restoredStage.value, 'production')
  assert.deepEqual(toasts, ['第 1 集分镜已生成'])
})

test('存在已保存分段断点时，主按钮默认续传，重头生成必须弹出二次确认避免误清进度', async () => {
  const actionsSource = readFileSync(new URL('../app/components/ScriptVideoEpisodeActions.vue', import.meta.url), 'utf8')
  const { template: actionsTemplate } = parse(actionsSource).descriptor
  assert.match(actionsTemplate.content, /hasResumableStoryboard[\s\S]*?resumePrimaryLabel/)
  assert.match(actionsTemplate.content, /canApplyStaleStoryboard[\s\S]*?采用已生成的/)
  assert.match(actionsTemplate.content, /从第 1 段重新生成/)
  assert.match(template.content, /dialog === 'storyboard-restart'/)
  assert.match(template.content, /@apply-stale="applyStaleStoryboard"/)
  assert.doesNotMatch(template.content, /@click\.self/)

  const tree = ts.createSourceFile('page.ts', scriptSetup.content, ts.ScriptTarget.Latest)
  const handler = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'generateEpisodeStoryboard')
  assert.ok(handler)
  const { outputText } = ts.transpileModule(handler.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const episode = { id: 'ep27', number: 27, script: '第27集剧本', confirmed: true, confirmedScript: '第27集剧本', assetExtractionReady: true }
  const project = { id: 'proj1', settings: { storyboardMode: 'custom:tpl-1', combatEnabled: true } }
  const submitted = []
  const dialog = { value: null }
  const pendingStoryboardRestart = { value: null }
  const aiProgress = {
    value: {
      'proj1/ep27': {
        status: 'failed',
        progress: { phase: 'generating', completed: 7, total: 0, batchSize: 1 },
        jobId: 'job-ep27',
        resumable: true,
      },
    },
  }
  const run = runInNewContext(outputText + '\ngenerateEpisodeStoryboard', {
    alive: true,
    requireSharedProjectEdit: () => true,
    currentProject: { value: project },
    currentEpisode: { value: episode },
    currentEpisodeExtractionJob: { value: null },
    scriptDraftEdited: { value: false },
    episodeKey: { value: 'proj1/ep27' },
    projectStoryboardMode: { value: 'custom:tpl-1' },
    projectCombatEnabled: { value: true },
    projectCombatMode: { value: 'builtin' },
    projectAssetExtractionMode: { value: 'builtin' },
    projectSystemPrompt: { value: '' },
    textRequestOptions: () => ({ configId: 7, model: 'gpt-6.2' }),
    beginTextRun: (projectId, episodeId, action) => ({ projectId, episodeId, action }),
    submitTextRun: async (_run, body) => { submitted.push(body) },
    finishTextRun: () => {},
    restoredStage: { value: 'materials' },
    hasStoryboard: { value: false },
    aiErrors: { value: {} },
    aiProgress,
    pendingStoryboardRestart,
    dialog,
    isSelectedEpisode: () => true,
    restoreEpisodeAIJobs: async () => {},
    summarizeAIError: message => message,
    toast: { info: () => {}, success: () => {}, error: () => {} },
  })

  // Unconfirmed restartFromScript with 7 saved segments MUST open confirmation modal instead of wiping checkpoint
  await run({ restartFromScript: true })
  assert.equal(submitted.length, 0)
  assert.equal(dialog.value, 'storyboard-restart')
  assert.deepEqual(JSON.parse(JSON.stringify(pendingStoryboardRestart.value)), { episodeId: 'ep27', episodeNumber: 27, savedSegments: 7 })

  // Resuming from checkpoint submits resumeFromJobId directly without restartFromScript
  await run({ resumeFromJobId: 'job-ep27' })
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].resumeFromJobId, 'job-ep27')
  assert.equal(submitted[0].restartFromScript, undefined)

  // Confirmed restart explicitly submits restartFromScript: true
  await run({ restartFromScript: true, confirmedRestart: true })
  assert.equal(submitted.length, 2)
  assert.equal(submitted[1].restartFromScript, true)

  // Unconfirmed restart when STALE preserved cards exist also requires confirmation
  dialog.value = null
  pendingStoryboardRestart.value = null
  aiProgress.value['proj1/ep27'] = {
    status: 'failed',
    progress: { phase: 'generating', completed: 0, total: 0 },
    jobId: 'job-stale',
    code: 'STALE',
    staleResult: true,
    staleCardCount: 8,
  }
  await run({ restartFromScript: true })
  assert.equal(submitted.length, 2)
  assert.equal(dialog.value, 'storyboard-restart')
  assert.deepEqual(JSON.parse(JSON.stringify(pendingStoryboardRestart.value)), {
    episodeId: 'ep27',
    episodeNumber: 27,
    savedSegments: 8,
    isStaleResult: true,
  })
})
