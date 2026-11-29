import { readFile } from 'node:fs/promises'
import {
  parseScriptVideoCodexPackages, scriptVideoCodexAssetDigest, scriptVideoCodexCatalogOf,
  ScriptVideoCodexPackageError, validateScriptVideoCodexCatalog, validateScriptVideoCodexStoryboards,
  type ScriptVideoCodexCatalog,
} from '../src/services/script-video-codex-package.js'
import { episodeAssetSourceDigest } from '../src/services/script-video-episode-assets.js'
import { scriptVideoAssetSourceScenes } from '../src/services/script-video-asset-scenes.js'
import { renderScriptVideoPrompt } from '../src/services/script-video-format.js'
import { getScriptVideoContentWarnings } from '../src/services/script-video-types.js'
import type { ScriptVideoCodexImportPreview } from '../src/services/script-video-codex-import.js'

const help = [
  '制作包工具（Node.js 22.13 及以上）',
  'node validate-codex-production.mjs 项目资产.json [分集分镜.json ...]',
  'node validate-codex-production.mjs --digests 项目资产.json',
  'node validate-codex-production.mjs --scenes 分集剧本.txt',
  'node validate-codex-production.mjs --render 项目资产.json 分集分镜草稿.json',
  'node validate-codex-production.mjs --preview 本机服务地址 [--project=项目ID] [--decision=冲突编号=import|keep] 项目资产.json [分集分镜.json ...]',
  '结果写入标准输出。渲染按镜头字段生成建议提示词，输入文件保留原样。',
].join('\n')

async function readPackage(file: string): Promise<unknown> {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, ''))
  } catch (error) {
    throw new Error(`无法读取制作包「${file}」：${error instanceof Error ? error.message : String(error)}`)
  }
}

function episodeAssets(catalog: ScriptVideoCodexCatalog, episodeId: string) {
  return catalog.episodes.get(episodeId)!.allowedAssetIds.map(id => {
    const asset = catalog.assets.get(id)!
    const subject = catalog.subjects.get(asset.subjectId)!
    return { ...asset, kind: subject.kind, assetIdentity: subject.name }
  })
}

function withDraftPrompts(draft: unknown) {
  if (!draft || typeof draft !== 'object' || !('cards' in draft) || !Array.isArray(draft.cards)) return draft
  return { ...draft, cards: draft.cards.map(card =>
    card && typeof card === 'object' && (card.prompt === undefined || card.prompt === '')
      ? { ...card, prompt: '待根据镜头字段生成' } : card) }
}

async function previewImport([server, ...args]: string[]) {
  if (!server) throw new Error(help)
  const url = new URL(server)
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password)
    throw new Error('导入预检仅接受本机小李短剧服务地址。')

  const files: string[] = []
  const decisions: [string, 'keep' | 'import'][] = []
  let targetProjectId: string | undefined
  for (const arg of args) {
    if (arg.startsWith('--project=')) {
      targetProjectId = arg.slice('--project='.length)
      if (!/^[A-Za-z0-9_-]{1,100}$/u.test(targetProjectId)) throw new Error('项目 ID 无效。')
    } else if (arg.startsWith('--decision=')) {
      const choice = /^--decision=(.+)=(keep|import)$/u.exec(arg)
      if (!choice) throw new Error('预检选择应为 --decision=冲突编号=import 或 --decision=冲突编号=keep。')
      decisions.push([choice[1], choice[2] === 'import' ? 'import' : 'keep'])
    } else if (arg.startsWith('--')) throw new Error(help)
    else files.push(arg)
  }
  if (!files.length) throw new Error('导入预检需要至少一份制作包。')
  if (decisions.length && !targetProjectId) throw new Error('指定冲突选择时请提供 --project=项目ID。')
  const packages = await Promise.all(files.map(readPackage))
  const result = await fetch(new URL('/api/v1/script-video/codex-import/preview', url), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ packages, targetProjectId, decisions: Object.fromEntries(decisions) }),
  })
  const response = await result.json() as { data?: ScriptVideoCodexImportPreview; message?: string; issues?: unknown }
  if (!result.ok) {
    console.error(JSON.stringify({ canCommit: false, message: response.message, issues: response.issues }, null, 2))
    process.exitCode = 1
    return
  }
  const report = response.data
  if (!report || !Array.isArray(report.issues) || !Array.isArray(report.conflicts))
    throw new Error('小李短剧预检响应缺少结果。')
  const { canCommit, targetProjectTitle, conflicts, issues, changes } = report
  console.log(JSON.stringify({ canCommit, targetProjectTitle, conflicts, changes: changes.length,
    issues: issues.filter(item => item.code !== 'IMAGE_PENDING' && item.code !== 'VOICE_PENDING') }, null, 2))
  if (!canCommit) process.exitCode = 1
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === '--help') { console.log(help); return }
  if (args[0] === '--preview') { await previewImport(args.slice(1)); return }
  if (args[0] === '--scenes' && args.length === 2) {
    const script = (await readFile(args[1], 'utf8')).trim()
    console.log(JSON.stringify({ scenes: scriptVideoAssetSourceScenes(script) }, null, 2))
    return
  }
  if (args[0] === '--digests' && args.length === 2) {
    const draft = await readPackage(args[1])
    if (typeof draft !== 'object' || draft === null || !('episodes' in draft) || !Array.isArray(draft.episodes))
      throw new Error('摘要模式需要一份包含 episodes 数组的项目资产包。')
    const episodes = draft.episodes.map(episode => typeof episode?.script === 'string'
      ? { ...episode, scriptDigest: episodeAssetSourceDigest(episode.script) }
      : episode)
    const { assetPackage } = parseScriptVideoCodexPackages([{ ...draft, episodes }])
    if (!assetPackage) throw new Error('请提供项目资产包。')
    console.log(JSON.stringify({
      episodes: assetPackage.episodes.map(episode => ({ episodeId: episode.id, scriptDigest: episode.scriptDigest })),
      assets: assetPackage.assets.map(asset => ({ assetId: asset.id, digest: scriptVideoCodexAssetDigest(asset) })),
    }, null, 2))
    return
  }
  const render = args[0] === '--render' && args.length === 3
  const files = render ? args.slice(1) : args
  if (!files.length || files.some(arg => arg.startsWith('--'))) throw new Error(help)
  const packages = await Promise.all(files.map(readPackage))
  if (render) packages[1] = withDraftPrompts(packages[1])
  const parsed = parseScriptVideoCodexPackages(packages)
  if (!parsed.assetPackage) throw new Error('本地校验需要一份含相关分集和版本的资产包。小李可用已经导入的来源清单校验单份分镜包。')
  const catalog = scriptVideoCodexCatalogOf(parsed.assetPackage)
  validateScriptVideoCodexCatalog(catalog)
  validateScriptVideoCodexStoryboards(parsed, catalog)
  if (render) {
    const [board] = parsed.storyboardPackages
    if (!board) throw new Error('渲染需要一份项目资产包和一份分集分镜草稿。')
    const assets = episodeAssets(catalog, board.episodeId)
    const cards = board.cards.map(card => {
      const shots = card.shots.map(shot => ({
        ...shot, dialogue: [shot.dialogue, ...(shot.soundNotes ?? []).filter(note => !shot.dialogue.includes(note))
          .map(note => '音效：' + note)].join('\n'),
      }))
      const prompt = renderScriptVideoPrompt({ ...card, shots, status: 'draft', version: 1 }, assets, board.production)
      return { id: card.id, prompt }
    })
    console.log(JSON.stringify({ episodeId: board.episodeId, cards }, null, 2))
    return
  }
  const warnings = parsed.storyboardPackages.flatMap(board => {
    const episode = catalog.episodes.get(board.episodeId)!
    const assets = episodeAssets(catalog, board.episodeId)
    const cards = board.cards.map(card => ({ ...card, status: 'draft' as const, version: 1 }))
    return getScriptVideoContentWarnings({ script: episode.script, episodeNumber: episode.number, assets, cards, production: board.production })
      .map(warning => ({ ...warning, episodeId: episode.id }))
  })
  console.log(JSON.stringify({
    valid: true, projectKey: parsed.projectKey, episodes: catalog.episodes.size, assets: catalog.assets.size,
    storyboards: parsed.storyboardPackages.length, warnings,
  }, null, 2))
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof ScriptVideoCodexPackageError ? JSON.stringify({ valid: false, issues: error.issues }, null, 2) : error.message)
  process.exitCode = 1
})
