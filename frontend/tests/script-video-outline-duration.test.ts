import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'

const page = readFileSync(new URL('../app/pages/preview/script-to-video.vue', import.meta.url), 'utf8')
const setupScript = parse(page).descriptor.scriptSetup!.content
const tree = ts.createSourceFile('script-to-video.ts', setupScript, ts.ScriptTarget.Latest)
const runHandlers = ['monitorAIJob',
  'beginTextRun', 'finishTextRun', 'submitTextRun', 'monitorTextRun', 'summarizeAIError']
const handlers = tree.statements.filter(node => {
  if (ts.isFunctionDeclaration(node)) return runHandlers.includes(node.name?.text || '')
  return ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => declaration.name.getText(tree) === 'revisionRequester')
})
assert.equal(handlers.length, runHandlers.length + 1)
const { outputText } = ts.transpileModule(handlers.map(node => node.getText(tree)).join('\n'), {
  compilerOptions: {target: ts.ScriptTarget.ES2022},
})

function createEpisode() {
  const card = { id: 'card-1', duration: 30, prompt: '守卫推开木门。' }
  const episode = {
    id: 'episode-1', number: 1, script: '守卫开门。', confirmedScript: '', confirmed: false,
    cards: [card], stage: 'production',
  }
  const project = {id: 'project-1', settings: {systemPrompt: '旧项目指令', textSelection: '2:review-model', combatEnabled: false}}
  const requests: string[] = [], errors: string[] = []
  const payloads: unknown[] = []
  const aiErrors: Record<string, string> = {}
  const revision = { card: { ...card, prompt: '从门轴特写开始。' }, summary: '调整景别' }
  const context = {
    currentEpisode: {value: episode}, currentProject: {value: project},
    projects: {value: [project]}, episodeLock: {owns: () => true}, computed: (get: () => unknown) => ({get value() { return get() }}),
    textRuns: {value: {}}, reactive: (run: object) => run, AbortController, AbortSignal,
    busy: {value: false}, aiErrors: {value: aiErrors}, aiProgress: {value: {}}, alive: true, requestController: new AbortController(),
    saveProjectNow: async (projectId: string) => { requests.push('保存 ' + projectId) },
    waitScriptVideoJob: async (_projectId: string, jobId: string) => {
      return {result: jobId === 'revisions' ? revision : {summary: '对白完整'}, updatedAt: '2026-11-29'}
    },
    scriptVideoRequest: async (path: string, method: string, options: unknown) => {
      requests.push(method + ' ' + path)
      payloads.push(JSON.parse(JSON.stringify(options)))
      const action = path.split('/').at(-1)
      return {id: action, action}
    },
    toast: {success: () => {}, error: (message: string) => errors.push(message)},
  }
  const actions = runInNewContext(outputText + '\n;({revisionRequester})', context)
  return {actions, episode, card, revision, requests, errors, payloads, aiErrors, runs: context.textRuns.value}
}

test('单段修订只提交目标片段、修改要求和原提示词，随后返回候选版本', async () => {
  const result = createEpisode()
  const candidate = await result.actions.revisionRequester.value(result.card, '从特写开始')
  assert.deepEqual(result.requests, ['保存 project-1', 'POST /projects/project-1/episodes/episode-1/revisions'])
  assert.deepEqual(result.payloads, [{cardId: 'card-1', instruction: '从特写开始', sourcePrompt: '守卫推开木门。'}])
  assert.equal(candidate, result.revision)
  assert.equal(result.episode.cards[0].prompt, '守卫推开木门。')
  assert.deepEqual(result.runs, {})
})
